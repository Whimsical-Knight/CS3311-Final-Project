const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const test = require("node:test");
const { Pool } = require("pg");
const bcrypt = require("bcryptjs");

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

function getSetCookieHeaders(headers) {
  const setCookies = headers.getSetCookie?.() || [];
  if (setCookies.length) {
    return setCookies;
  }
  const combined = headers.get("set-cookie");
  return combined ? combined.split(/,(?=\s*data_unicorn\.)/) : [];
}

function createSmtpServer() {
  const messages = [];
  const server = net.createServer(socket => {
    let buffer = "";
    let messageLines;
    socket.write("220 localhost ESMTP test\r\n");
    socket.on("data", chunk => {
      buffer += chunk.toString("utf8");
      let endOfLine;
      while ((endOfLine = buffer.indexOf("\r\n")) !== -1) {
        const line = buffer.slice(0, endOfLine);
        buffer = buffer.slice(endOfLine + 2);
        if (messageLines) {
          if (line === ".") {
            messages.push(messageLines.join("\r\n"));
            messageLines = undefined;
            socket.write("250 2.0.0 Message accepted\r\n");
          } else {
            messageLines.push(line.startsWith("..") ? line.slice(1) : line);
          }
        } else if (/^(EHLO|HELO)\s/i.test(line)) {
          socket.write("250-localhost\r\n250 SIZE 10000000\r\n");
        } else if (/^(MAIL FROM|RCPT TO):/i.test(line)) {
          socket.write("250 2.1.0 Accepted\r\n");
        } else if (line.toUpperCase() === "DATA") {
          messageLines = [];
          socket.write("354 End data with <CR><LF>.<CR><LF>\r\n");
        } else if (line.toUpperCase() === "RSET" || line.toUpperCase() === "NOOP") {
          socket.write("250 2.0.0 OK\r\n");
        } else if (line.toUpperCase() === "QUIT") {
          socket.write("221 2.0.0 Bye\r\n");
          socket.end();
        } else {
          socket.write("500 5.5.1 Unsupported command\r\n");
        }
      }
    });
  });
  return { server, messages };
}

function extractTokenFromEmail(message, page) {
  const normalizedMessage = message.replace(/=\r?\n/g, "").replace(/=3d/gi, "=");
  const pattern = new RegExp(
    `http://127\\.0\\.0\\.1:\\d+/${page.replace(".", "\\.")}\\?token=([a-f0-9]{64})`,
    "i"
  );
  return normalizedMessage.match(pattern)?.[1];
}

function createCookieJar() {
  const cookies = new Map();
  return {
    header() {
      return [...cookies].map(([name, value]) => `${name}=${value}`).join("; ");
    },
    get(name) {
      return cookies.get(name);
    },
    delete(name) {
      cookies.delete(name);
    },
    update(headers) {
      for (const header of getSetCookieHeaders(headers)) {
        const [cookie] = header.split(";");
        const separator = cookie.indexOf("=");
        if (separator < 1) {
          continue;
        }
        const name = cookie.slice(0, separator);
        const value = cookie.slice(separator + 1);
        if (!value || /max-age=0/i.test(header)) {
          cookies.delete(name);
        } else {
          cookies.set(name, value);
        }
      }
    }
  };
}

test("auth routes cover lockout, password reset, remember tokens, profile, and logout", async t => {
  if (!testDatabaseUrl) {
    t.skip("Set TEST_DATABASE_URL to a local PostgreSQL database to run auth integration tests.");
    return;
  }

  const database = new URL(testDatabaseUrl);
  assert.ok(
    ["localhost", "127.0.0.1", "::1"].includes(database.hostname),
    "TEST_DATABASE_URL must point to a local PostgreSQL server."
  );

  const schemaName = `auth_test_${crypto.randomBytes(8).toString("hex")}`;
  const adminPool = new Pool({ connectionString: testDatabaseUrl, connectionTimeoutMillis: 5000 });
  let schemaPool;
  let appPool;
  let httpServer;
  let smtpServer;
  let schemaCreated = false;
  const legacyEmail = `legacy-${crypto.randomUUID()}@example.test`;
  const legacyPassword = "legacy-account-password";
  const legacyUserId = crypto.randomUUID();

  try {
    await adminPool.query(`CREATE SCHEMA "${schemaName}"`);
    schemaCreated = true;

    database.searchParams.set("options", `-c search_path=${schemaName}`);
    process.env.DATABASE_URL = database.toString();
    process.env.SESSION_SECRET = crypto.randomBytes(48).toString("base64url");
    process.env.NODE_ENV = "test";
    process.env.TRUST_PROXY = "1";

    schemaPool = new Pool({ connectionString: process.env.DATABASE_URL });
    await schemaPool.query(
      `CREATE TABLE users (
         id UUID PRIMARY KEY,
         email TEXT NOT NULL UNIQUE,
         display_name TEXT NOT NULL,
         password_hash TEXT NOT NULL,
         created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
       )`
    );
    await schemaPool.query(
      "INSERT INTO users (id, email, display_name, password_hash) VALUES ($1, $2, $3, $4)",
      [legacyUserId, legacyEmail, "Legacy Account", await bcrypt.hash(legacyPassword, 10)]
    );
    const schema = fs.readFileSync(
      path.join(__dirname, "..", "db", "schema.sql"),
      "utf8"
    );
    await schemaPool.query(schema);
    await schemaPool.end();
    schemaPool = undefined;

    const smtp = createSmtpServer();
    smtpServer = smtp.server;
    await new Promise((resolve, reject) => {
      smtpServer.once("error", reject);
      smtpServer.listen(0, "127.0.0.1", resolve);
    });
    const smtpPort = smtpServer.address().port;
    process.env.SMTP_HOST = "127.0.0.1";
    process.env.SMTP_PORT = String(smtpPort);
    process.env.SMTP_SECURE = "false";
    process.env.SMTP_USER = "";
    process.env.SMTP_PASSWORD = "";
    process.env.SMTP_FROM = "Data Unicorn <no-reply@example.test>";

    const { app, pool } = require("../server");
    appPool = pool;
    await new Promise(resolve => {
      httpServer = app.listen(0, "127.0.0.1", resolve);
    });
    const baseUrl = `http://127.0.0.1:${httpServer.address().port}`;
    process.env.APP_BASE_URL = baseUrl;

    async function request(url, jar, ip, options = {}) {
      const headers = {
        Accept: "application/json",
        "X-Forwarded-For": ip,
        ...(jar.header() ? { Cookie: jar.header() } : {}),
        ...options.headers
      };
      if (options.body !== undefined) {
        headers["Content-Type"] = "application/json";
      }
      const response = await fetch(`${baseUrl}${url}`, {
        ...options,
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body)
      });
      jar.update(response.headers);
      const responseText = await response.text();
      let body;
      try {
        body = JSON.parse(responseText);
      } catch {
        body = undefined;
      }
      return { status: response.status, body, text: responseText, headers: response.headers };
    }

    async function postJson(url, jar, ip, body) {
      const csrf = await request("/api/auth/csrf", jar, ip);
      assert.equal(csrf.status, 200);
      return request(url, jar, ip, {
        method: "POST",
        headers: { "X-CSRF-Token": csrf.body.csrfToken },
        body
      });
    }

    const verificationPage = await request("/verify-email.html", createCookieJar(), "198.51.100.1");
    assert.equal(verificationPage.status, 200);
    assert.match(verificationPage.text, /Resend verification link/);

    const legacyIp = "198.51.100.2";
    const legacyJar = createCookieJar();
    const legacyLoginBlocked = await postJson("/api/auth/login", legacyJar, legacyIp, {
      email: legacyEmail,
      password: legacyPassword
    });
    assert.equal(legacyLoginBlocked.status, 403);
    const legacyResend = await postJson(
      "/api/auth/email-verification/request",
      legacyJar,
      legacyIp,
      { email: legacyEmail }
    );
    assert.equal(legacyResend.status, 200);
    const legacyToken = extractTokenFromEmail(smtp.messages.at(-1), "verify-email.html");
    assert.ok(legacyToken, "Legacy account should receive a verification link.");
    const legacyTokenHash = crypto.createHash("sha256").update(legacyToken).digest("hex");
    const storedLegacyToken = await appPool.query(
      "SELECT token_hash FROM email_verification_tokens WHERE user_id = $1",
      [legacyUserId]
    );
    assert.equal(storedLegacyToken.rows[0].token_hash.trim(), legacyTokenHash);
    assert.notEqual(storedLegacyToken.rows[0].token_hash.trim(), legacyToken);
    const legacyVerification = await postJson(
      "/api/auth/email-verification/confirm",
      legacyJar,
      legacyIp,
      { token: legacyToken }
    );
    assert.equal(legacyVerification.status, 200);
    const verifiedLegacy = await appPool.query(
      "SELECT email_verified, email_verified_at FROM users WHERE id = $1",
      [legacyUserId]
    );
    assert.equal(verifiedLegacy.rows[0].email_verified, true);
    assert.ok(verifiedLegacy.rows[0].email_verified_at);
    assert.equal(
      (await postJson("/api/auth/email-verification/confirm", legacyJar, legacyIp, {
        token: legacyToken
      })).status,
      400
    );
    assert.equal(
      (await postJson("/api/auth/login", legacyJar, legacyIp, {
        email: legacyEmail,
        password: legacyPassword
      })).status,
      200
    );

    const lockoutIp = "198.51.100.11";
    const lockoutJar = createCookieJar();
    const lockedEmail = `lockout-${crypto.randomUUID()}@example.test`;
    const originalPassword = "original-password-long";
    const registration = await postJson("/api/auth/register", lockoutJar, lockoutIp, {
      email: lockedEmail,
      password: originalPassword,
      displayName: "Lockout Test"
    });
    assert.equal(registration.status, 201, JSON.stringify(registration.body));
    const lockedUser = await appPool.query("SELECT id FROM users WHERE email = $1", [lockedEmail]);
    const blockedBeforeVerify = await postJson("/api/auth/login", lockoutJar, lockoutIp, {
      email: lockedEmail,
      password: originalPassword
    });
    assert.equal(blockedBeforeVerify.status, 403);
    const lockedToken = extractTokenFromEmail(smtp.messages.at(-1), "verify-email.html");
    assert.ok(lockedToken);
    assert.equal((await postJson(
      "/api/auth/email-verification/confirm",
      lockoutJar,
      lockoutIp,
      { token: lockedToken }
    )).status, 200);
    assert.equal((await postJson("/api/auth/login", lockoutJar, lockoutIp, {
      email: lockedEmail,
      password: originalPassword
    })).status, 200);
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const failure = await postJson("/api/auth/login", lockoutJar, lockoutIp, {
        email: lockedEmail,
        password: "incorrect-password-long"
      });
      assert.equal(failure.status, attempt === 5 ? 429 : 401);
      assert.match(
        failure.body.error,
        attempt === 5 ? /failed sign-in attempts/i : /email or password is incorrect/i
      );
    }
    const blockedLogin = await postJson(
      "/api/auth/login",
      lockoutJar,
      "198.51.100.12",
      { email: lockedEmail, password: originalPassword }
    );
    assert.equal(blockedLogin.status, 429);
    const lockedAccount = await appPool.query(
      "SELECT failed_login_attempts, locked_until FROM users WHERE email = $1",
      [lockedEmail]
    );
    assert.equal(lockedAccount.rows[0].failed_login_attempts, 5);
    assert.ok(new Date(lockedAccount.rows[0].locked_until) > new Date());

    const signupIp = "198.51.100.22";
    const authJar = createCookieJar();
    const email = `auth-${crypto.randomUUID()}@example.test`;
    const resetPassword = "reset-password-new";
    const account = await postJson("/api/auth/register", authJar, signupIp, {
      email,
      password: "initial-password-long",
      displayName: "Profile Test"
    });
    assert.equal(account.status, 201, JSON.stringify(account.body));
    assert.match(account.body.message, /verify your email/i);
    assert.equal((await request("/api/auth/me", authJar, signupIp)).body.user, null);
    const accountRecord = await appPool.query(
      "SELECT id, email_verified FROM users WHERE email = $1",
      [email]
    );
    const accountId = accountRecord.rows[0].id;
    assert.equal(accountRecord.rows[0].email_verified, false);

    const unverifiedLogin = await postJson("/api/auth/login", authJar, signupIp, {
      email,
      password: "initial-password-long"
    });
    assert.equal(unverifiedLogin.status, 403);
    assert.match(unverifiedLogin.body.error, /verify your email/i);
    const resendResponse = await postJson(
      "/api/auth/email-verification/request",
      authJar,
      signupIp,
      { email }
    );
    assert.equal(resendResponse.status, 200);
    const signupMessages = smtp.messages.filter(message =>
      message.includes("Verify your Data Unicorn email address")
    );
    assert.equal(signupMessages.length, 4);
    const oldSignupToken = extractTokenFromEmail(signupMessages.at(-2), "verify-email.html");
    const signupToken = extractTokenFromEmail(signupMessages.at(-1), "verify-email.html");
    assert.ok(oldSignupToken && signupToken && oldSignupToken !== signupToken);
    const oldSignupVerification = await postJson(
      "/api/auth/email-verification/confirm",
      authJar,
      signupIp,
      { token: oldSignupToken }
    );
    assert.equal(oldSignupVerification.status, 400);
    const signupVerification = await postJson(
      "/api/auth/email-verification/confirm",
      authJar,
      signupIp,
      { token: signupToken }
    );
    assert.equal(signupVerification.status, 200);
    assert.match(signupVerification.body.message, /verified/i);
    const verifiedAccount = await appPool.query(
      "SELECT email_verified, email_verified_at FROM users WHERE id = $1",
      [accountId]
    );
    assert.equal(verifiedAccount.rows[0].email_verified, true);
    assert.ok(verifiedAccount.rows[0].email_verified_at);

    const unknownVerificationIp = "198.51.100.23";
    const unknownVerification = await postJson(
      "/api/auth/email-verification/request",
      createCookieJar(),
      unknownVerificationIp,
      { email: `missing-${crypto.randomUUID()}@example.test` }
    );
    assert.equal(unknownVerification.status, 200);
    assert.match(unknownVerification.body.message, /If the address belongs/i);

    assert.equal((await postJson("/api/auth/login", authJar, signupIp, {
      email,
      password: "initial-password-long"
    })).status, 200);
    const profileUpdate = await postJson("/api/auth/profile", authJar, signupIp, {
      displayName: "  <img src=x onerror=alert(1)>  "
    });
    assert.equal(profileUpdate.status, 200);
    assert.equal(profileUpdate.body.user.display_name, "<img src=x onerror=alert(1)>");
    assert.equal(profileUpdate.body.user.email_verified, true);
    const resetPage = await request("/reset-password.html", authJar, signupIp);
    assert.equal(resetPage.status, 200);
    assert.match(resetPage.text, /Request a reset link/);

    const resetIp = "198.51.100.24";
    const resetRequest = await postJson("/api/auth/password-reset/request", authJar, resetIp, {
      email
    });
    assert.equal(resetRequest.status, 200);
    assert.match(resetRequest.body.message, /If an account exists/i);
    const resetEmail = smtp.messages.at(-1);
    const unknownResetRequest = await postJson("/api/auth/password-reset/request", authJar, resetIp, {
      email: `missing-${crypto.randomUUID()}@example.test`
    });
    assert.equal(unknownResetRequest.status, 200);
    assert.equal(unknownResetRequest.body.message, resetRequest.body.message);
    assert.equal(smtp.messages.at(-1), resetEmail);
    const rawResetToken = extractTokenFromEmail(resetEmail, "reset-password.html");
    assert.ok(rawResetToken, "SMTP message should contain a password reset link.");
    const resetTokenHash = crypto.createHash("sha256").update(rawResetToken).digest("hex");
    const storedResetToken = await appPool.query(
      "SELECT token_hash FROM password_reset_tokens WHERE user_id = $1",
      [accountId]
    );
    assert.equal(storedResetToken.rowCount, 1);
    assert.equal(storedResetToken.rows[0].token_hash.trim(), resetTokenHash);
    assert.notEqual(storedResetToken.rows[0].token_hash.trim(), rawResetToken);

    const reset = await postJson("/api/auth/password-reset/confirm", authJar, resetIp, {
      token: rawResetToken,
      newPassword: resetPassword,
      confirmPassword: resetPassword
    });
    assert.equal(reset.status, 200, JSON.stringify(reset.body));
    assert.match(reset.body.message, /Please log in/i);
    const usedResetToken = await postJson("/api/auth/password-reset/confirm", authJar, resetIp, {
      token: rawResetToken,
      newPassword: "another-new-password",
      confirmPassword: "another-new-password"
    });
    assert.equal(usedResetToken.status, 400);
    assert.match(usedResetToken.body.error, /invalid or has expired/i);
    const accountAfterReset = await appPool.query(
      "SELECT password_hash, failed_login_attempts FROM users WHERE id = $1",
      [accountId]
    );
    assert.equal(accountAfterReset.rows[0].failed_login_attempts, 0);
    assert.ok(await bcrypt.compare(resetPassword, accountAfterReset.rows[0].password_hash));

    const rememberIp = "198.51.100.25";
    const login = await postJson("/api/auth/login", authJar, rememberIp, {
      email,
      password: resetPassword,
      rememberMe: true
    });
    assert.equal(login.status, 200, JSON.stringify(login.body));
    const initialRememberToken = authJar.get("data_unicorn.remember");
    assert.match(initialRememberToken, /^[a-f0-9]{64}$/i);
    const rememberCookie = getSetCookieHeaders(login.headers)
      .find(header => header.startsWith("data_unicorn.remember="));
    assert.match(rememberCookie || "", /HttpOnly/i);
    assert.match(rememberCookie || "", /SameSite=Lax/i);
    assert.equal(
      (await appPool.query(
        "SELECT token_hash FROM remember_tokens WHERE user_id = $1",
        [accountId]
      )).rows[0].token_hash.trim(),
      crypto.createHash("sha256").update(initialRememberToken).digest("hex")
    );
    assert.notEqual(authJar.get("data_unicorn.sid"), undefined);

    authJar.delete("data_unicorn.sid");
    const restored = await request("/api/auth/me", authJar, rememberIp);
    assert.equal(restored.status, 200);
    assert.equal(restored.body.user.email, email);
    const rotatedRememberToken = authJar.get("data_unicorn.remember");
    assert.notEqual(rotatedRememberToken, initialRememberToken);
    assert.equal(
      (await appPool.query(
        "SELECT token_hash FROM remember_tokens WHERE user_id = $1",
        [accountId]
      )).rows[0].token_hash.trim(),
      crypto.createHash("sha256").update(rotatedRememberToken).digest("hex")
    );

    const logout = await postJson("/api/auth/logout", authJar, rememberIp, {});
    assert.equal(logout.status, 200);
    assert.equal(authJar.get("data_unicorn.remember"), undefined);
    assert.equal((await appPool.query(
      "SELECT 1 FROM remember_tokens WHERE user_id = $1",
      [accountId]
    )).rowCount, 0);
    assert.equal((await request("/api/auth/me", authJar, rememberIp)).body.user, null);

    const passwordLogin = await postJson("/api/auth/login", authJar, rememberIp, {
      email,
      password: resetPassword,
      rememberMe: true
    });
    assert.equal(passwordLogin.status, 200);
    const otherJar = createCookieJar();
    const otherSessionLogin = await postJson("/api/auth/login", otherJar, rememberIp, {
      email,
      password: resetPassword
    });
    assert.equal(otherSessionLogin.status, 200);

    const changedPassword = "changed-password-new";
    const passwordChange = await postJson("/api/auth/password", authJar, rememberIp, {
      currentPassword: resetPassword,
      newPassword: changedPassword,
      confirmPassword: changedPassword
    });
    assert.equal(passwordChange.status, 200, JSON.stringify(passwordChange.body));
    assert.equal(authJar.get("data_unicorn.remember"), undefined);
    assert.equal((await request("/api/auth/me", otherJar, rememberIp)).body.user, null);
    const storedChangedPassword = await appPool.query(
      "SELECT password_hash FROM users WHERE id = $1",
      [accountId]
    );
    assert.ok(await bcrypt.compare(changedPassword, storedChangedPassword.rows[0].password_hash));
    assert.notEqual(storedChangedPassword.rows[0].password_hash, changedPassword);

    const finalLogout = await postJson("/api/auth/logout", authJar, rememberIp, {});
    assert.equal(finalLogout.status, 200);
    assert.equal((await request("/api/auth/me", authJar, rememberIp)).body.user, null);

    const finalLoginIp = "198.51.100.26";
    const oldPasswordLogin = await postJson("/api/auth/login", authJar, finalLoginIp, {
      email,
      password: resetPassword
    });
    assert.equal(oldPasswordLogin.status, 401);
    const changedPasswordLogin = await postJson("/api/auth/login", authJar, finalLoginIp, {
      email,
      password: changedPassword
    });
    assert.equal(changedPasswordLogin.status, 200);
  } finally {
    if (httpServer) {
      await new Promise(resolve => httpServer.close(resolve));
    }
    if (appPool) {
      await appPool.end();
    }
    if (schemaPool) {
      await schemaPool.end();
    }
    if (smtpServer?.listening) {
      await new Promise(resolve => smtpServer.close(resolve));
    }
    if (schemaCreated) {
      await adminPool.query(`DROP SCHEMA "${schemaName}" CASCADE`);
    }
    await adminPool.end();
  }
});
