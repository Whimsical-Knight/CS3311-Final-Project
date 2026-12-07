require("dotenv").config();

const crypto = require("node:crypto");
const path = require("node:path");
const bcrypt = require("bcryptjs");
const connectPgSimple = require("connect-pg-simple");
const express = require("express");
const { rateLimit } = require("express-rate-limit");
const session = require("express-session");
const helmet = require("helmet");
const nodemailer = require("nodemailer");
const { Pool } = require("pg");

const PORT = Number(process.env.PORT || 3000);
const SESSION_SECRET = process.env.SESSION_SECRET;
const SESSION_COOKIE = "data_unicorn.sid";
const REMEMBER_COOKIE = "data_unicorn.remember";
const DEFAULT_SESSION_MAX_AGE = 7 * 24 * 60 * 60 * 1000;
const REMEMBER_MAX_AGE = 30 * 24 * 60 * 60 * 1000;
const LOGIN_ATTEMPT_WINDOW_MINUTES = 10;
const LOGIN_LOCKOUT_MINUTES = 10;
const MAX_LOGIN_ATTEMPTS = 5;
const RESET_TOKEN_LIFETIME_MINUTES = 30;
const VERIFICATION_TOKEN_LIFETIME_HOURS = 24;
const MAX_OBSERVATIONS = 10000;
const ROOT = __dirname;
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const app = express();
const PgSessionStore = connectPgSimple(session);

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL is required. Copy .env.example to .env and configure PostgreSQL.");
}
if (!SESSION_SECRET || SESSION_SECRET.length < 32) {
  throw new Error("SESSION_SECRET must contain at least 32 characters.");
}

app.disable("x-powered-by");
app.set("trust proxy", process.env.TRUST_PROXY === "1" ? 1 : false);
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "https://cdn.jsdelivr.net"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", "data:"],
      connectSrc: ["'self'"],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      frameAncestors: ["'none'"],
      formAction: ["'self'"]
    }
  }
}));
app.use(express.json({ limit: "5mb" }));
app.use(session({
  name: SESSION_COOKIE,
  store: new PgSessionStore({
    pool,
    createTableIfMissing: true,
    tableName: "user_sessions"
  }),
  secret: SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: DEFAULT_SESSION_MAX_AGE,
    path: "/"
  }
}));

const authRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Too many account attempts. Try again in 15 minutes." }
});

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function requireCsrf(req, res, next) {
  const expected = req.session.csrfToken;
  const provided = req.get("X-CSRF-Token");
  if (typeof expected !== "string" || typeof provided !== "string") {
    return res.status(403).json({ error: "The security token is missing or expired. Refresh and try again." });
  }
  const expectedBytes = Buffer.from(expected);
  const providedBytes = Buffer.from(provided);
  if (expectedBytes.length !== providedBytes.length ||
      !crypto.timingSafeEqual(expectedBytes, providedBytes)) {
    return res.status(403).json({ error: "The security token is invalid. Refresh and try again." });
  }
  return next();
}

function requireUser(req, res, next) {
  if (!req.session.userId) {
    return res.status(401).json({ error: "Log in to access your saved data." });
  }
  return next();
}

function requireObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new HttpError(400, "Provide valid JSON data.");
  }
}

function validateEmail(value) {
  const email = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new HttpError(400, "Enter a valid email address.");
  }
  return email;
}

function validatePassword(value, label = "Password") {
  if (typeof value !== "string" ||
      Buffer.byteLength(value, "utf8") < 12 ||
      Buffer.byteLength(value, "utf8") > 72) {
    throw new HttpError(400, `${label} must be between 12 and 72 UTF-8 bytes.`);
  }
  return value;
}

function validateName(value, label) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > 60) {
    throw new HttpError(400, `${label} must contain between 1 and 60 characters.`);
  }
  return value.trim();
}

function validateCoordinates(xValues, yValues) {
  if (!Array.isArray(xValues) || !Array.isArray(yValues) ||
      xValues.length === 0 || xValues.length !== yValues.length ||
      xValues.length > MAX_OBSERVATIONS ||
      !xValues.every(value => typeof value === "number" && Number.isFinite(value)) ||
      !yValues.every(value => typeof value === "number" && Number.isFinite(value))) {
    throw new HttpError(
      400,
      `X and Y must contain the same 1–${MAX_OBSERVATIONS} finite numeric values.`
    );
  }
}

function validateUuid(value) {
  if (typeof value !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
    throw new HttpError(400, "Invalid record ID.");
  }
  return value;
}

function validateCredentials(body, isRegistration) {
  requireObject(body);
  const email = validateEmail(body.email);
  const password = validatePassword(body.password);
  let displayName;
  if (isRegistration) {
    displayName = typeof body.displayName === "string" ? body.displayName.trim() : "";
    if (!displayName || displayName.length > 40) {
      throw new HttpError(400, "Display name must contain between 1 and 40 characters.");
    }
  }
  return { email, password, displayName };
}

function cookieOptions() {
  return {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/"
  };
}

function setRememberCookie(res, token, expiresAt) {
  res.cookie(REMEMBER_COOKIE, token, {
    ...cookieOptions(),
    expires: expiresAt
  });
}

function clearRememberCookie(res) {
  res.clearCookie(REMEMBER_COOKIE, cookieOptions());
}

function clearSessionCookie(res) {
  res.clearCookie(SESSION_COOKIE, cookieOptions());
}

function readRememberToken(req) {
  const cookieHeader = req.get("Cookie") || "";
  const match = cookieHeader.match(/(?:^|;\s*)data_unicorn\.remember=([a-f0-9]{64})(?:;|$)/i);
  return match ? match[1].toLowerCase() : null;
}

async function revokeRememberToken(token) {
  if (!token || !/^[a-f0-9]{64}$/i.test(token)) {
    return;
  }
  await pool.query("DELETE FROM remember_tokens WHERE token_hash = $1", [
    crypto.createHash("sha256").update(token).digest("hex")
  ]);
}

async function createRememberToken(userId) {
  await pool.query("DELETE FROM remember_tokens WHERE expires_at <= NOW()");
  const token = crypto.randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + REMEMBER_MAX_AGE);
  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  await pool.query(
    "INSERT INTO remember_tokens (user_id, token_hash, expires_at) VALUES ($1, $2, $3)",
    [userId, tokenHash, expiresAt]
  );
  return { token, expiresAt };
}

async function restoreRememberedSession(req, res, next) {
  if (req.session.userId) {
    return next();
  }
  const token = readRememberToken(req);
  if (!token) {
    if (/(?:^|;\s*)data_unicorn\.remember=/.test(req.get("Cookie") || "")) {
      clearRememberCookie(res);
    }
    return next();
  }

  try {
    const replacementToken = crypto.randomBytes(32).toString("hex");
    const expiresAt = new Date(Date.now() + REMEMBER_MAX_AGE);
    const result = await pool.query(
      `UPDATE remember_tokens
       SET token_hash = $1, expires_at = $2
       WHERE token_hash = $3 AND expires_at > NOW()
       RETURNING user_id`,
      [
        crypto.createHash("sha256").update(replacementToken).digest("hex"),
        expiresAt,
        crypto.createHash("sha256").update(token).digest("hex")
      ]
    );
    if (!result.rowCount) {
      clearRememberCookie(res);
      return next();
    }

    await regenerateSession(req, result.rows[0].user_id);
    setRememberCookie(res, replacementToken, expiresAt);
    return next();
  } catch (error) {
    return next(error);
  }
}

function regenerateSession(req, userId) {
  return new Promise((resolve, reject) => {
    req.session.regenerate(error => {
      if (error) {
        reject(error);
        return;
      }
      req.session.userId = userId;
      req.session.csrfToken = crypto.randomBytes(32).toString("hex");
      req.session.save(saveError => saveError ? reject(saveError) : resolve());
    });
  });
}

function destroySession(req) {
  return new Promise((resolve, reject) => {
    req.session.destroy(error => error ? reject(error) : resolve());
  });
}

function createMailTransport() {
  const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD, SMTP_FROM } = process.env;
  if (!SMTP_HOST || !SMTP_FROM) {
    throw new HttpError(503, "Password reset email is not configured. Contact the administrator.");
  }
  if (Boolean(SMTP_USER) !== Boolean(SMTP_PASSWORD)) {
    throw new HttpError(503, "Password reset email credentials are incomplete. Contact the administrator.");
  }
  const port = Number(SMTP_PORT || 465);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new HttpError(503, "Password reset email settings are invalid. Contact the administrator.");
  }
  return nodemailer.createTransport({
    host: SMTP_HOST,
    port,
    secure: process.env.SMTP_SECURE === "true",
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
    auth: SMTP_USER && SMTP_PASSWORD ? { user: SMTP_USER, pass: SMTP_PASSWORD } : undefined
  });
}

function authActionUrl(page, token) {
  let baseUrl;
  try {
    const configuredBaseUrl = process.env.APP_BASE_URL ||
      (process.env.NODE_ENV === "production" ? "" : "http://localhost:3000");
    baseUrl = new URL(configuredBaseUrl);
  } catch {
    throw new HttpError(503, "The account email link is not configured. Contact the administrator.");
  }
  if (!["http:", "https:"].includes(baseUrl.protocol) ||
      baseUrl.username || baseUrl.password || baseUrl.pathname !== "/" ||
      baseUrl.search || baseUrl.hash ||
      (process.env.NODE_ENV === "production" && baseUrl.protocol !== "https:")) {
    throw new HttpError(503, "The account email link is not configured securely. Contact the administrator.");
  }
  return new URL(`/${page}?token=${encodeURIComponent(token)}`, baseUrl).toString();
}

function validateProductionEmailConfig() {
  if (process.env.NODE_ENV !== "production") {
    return;
  }
  if (!process.env.APP_BASE_URL) {
    throw new Error("APP_BASE_URL must be an HTTPS URL in production.");
  }
  authActionUrl("verify-email.html", "configuration-check");
  createMailTransport();
}

async function issueVerificationEmail(userId, email, mailer = createMailTransport()) {
  await pool.query("DELETE FROM email_verification_tokens WHERE expires_at <= NOW()");
  await pool.query("DELETE FROM email_verification_tokens WHERE user_id = $1", [userId]);
  const token = crypto.randomBytes(32).toString("hex");
  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  const expiresAt = new Date(Date.now() + VERIFICATION_TOKEN_LIFETIME_HOURS * 60 * 60 * 1000);
  await pool.query(
    "INSERT INTO email_verification_tokens (user_id, token_hash, expires_at) VALUES ($1, $2, $3)",
    [userId, tokenHash, expiresAt]
  );
  const verificationUrl = authActionUrl("verify-email.html", token);
  try {
    await mailer.sendMail({
      from: process.env.SMTP_FROM,
      to: email,
      subject: "Verify your Data Unicorn email address",
      text: `Confirm your email address using this one-time link. It expires in ${VERIFICATION_TOKEN_LIFETIME_HOURS} hours:\n\n${verificationUrl}\n\nIf you did not create this account, you can ignore this message.`,
      html: `<p>Confirm your email address using this one-time link. It expires in ${VERIFICATION_TOKEN_LIFETIME_HOURS} hours:</p><p><a href="${verificationUrl}">Verify your email address</a></p><p>If you did not create this account, you can ignore this message.</p>`
    });
  } catch (error) {
    console.error("Email verification delivery failed.", error);
    try {
      await pool.query("DELETE FROM email_verification_tokens WHERE token_hash = $1", [tokenHash]);
    } catch (cleanupError) {
      console.error("Unable to remove the undelivered email verification token.", cleanupError);
    }
    throw new HttpError(503, "Could not send a verification email right now. Please try again later.");
  }
}

async function revokeUserSessions(client, userId, exceptSessionId) {
  if (exceptSessionId) {
    await client.query(
      "DELETE FROM user_sessions WHERE sess->>'userId' = $1 AND sid <> $2",
      [userId, exceptSessionId]
    );
  } else {
    await client.query(
      "DELETE FROM user_sessions WHERE sess->>'userId' = $1",
      [userId]
    );
  }
}

validateProductionEmailConfig();

app.use(restoreRememberedSession);

function sendAccount(req, res) {
  return pool.query(
    `SELECT id, email, display_name, email_verified, email_verified_at, created_at,
      (SELECT COUNT(*)::int FROM saved_graphs WHERE user_id = users.id) AS graph_count,
      (SELECT COUNT(*)::int FROM datasets WHERE user_id = users.id) AS dataset_count
     FROM users WHERE id = $1`,
    [req.session.userId]
  ).then(result => {
    if (!result.rowCount) {
      return res.status(401).json({ error: "Account not found. Please log in again." });
    }
    return res.json({ user: result.rows[0] });
  });
}

app.use("/api", (req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});

app.get("/api/auth/csrf", (req, res) => {
  if (!req.session.csrfToken) {
    req.session.csrfToken = crypto.randomBytes(32).toString("hex");
  }
  res.set("Cache-Control", "no-store");
  res.json({ csrfToken: req.session.csrfToken });
});

app.get("/api/auth/me", (req, res, next) => {
  if (!req.session.userId) {
    return res.json({ user: null });
  }
  return sendAccount(req, res).catch(next);
});

app.post("/api/auth/register", authRateLimit, requireCsrf, async (req, res, next) => {
  try {
    const { email, password, displayName } = validateCredentials(req.body, true);
    const mailer = createMailTransport();
    authActionUrl("verify-email.html", "configuration-check");
    const passwordHash = await bcrypt.hash(password, 12);
    const userId = crypto.randomUUID();
    await pool.query(
      "INSERT INTO users (id, email, display_name, password_hash) VALUES ($1, $2, $3, $4)",
      [userId, email, displayName, passwordHash]
    );
    await issueVerificationEmail(userId, email, mailer);
    return res.status(201).json({
      message: "Your account was created. Verify your email before signing in."
    });
  } catch (error) {
    if (error.code === "23505") {
      return res.status(409).json({ error: "An account with that email already exists." });
    }
    return next(error);
  }
});

app.post("/api/auth/email-verification/request", authRateLimit, requireCsrf, async (req, res, next) => {
  try {
    requireObject(req.body);
    const email = validateEmail(req.body.email);
    const mailer = createMailTransport();
    authActionUrl("verify-email.html", "configuration-check");
    const result = await pool.query(
      "SELECT id, email_verified FROM users WHERE email = $1",
      [email]
    );
    if (result.rowCount && !result.rows[0].email_verified) {
      await issueVerificationEmail(result.rows[0].id, email, mailer);
    }
    return res.json({
      message: "If the address belongs to an unverified account, a verification link has been sent."
    });
  } catch (error) {
    return next(error);
  }
});

app.post("/api/auth/email-verification/confirm", authRateLimit, requireCsrf, async (req, res, next) => {
  let client;
  let transactionActive = false;
  try {
    requireObject(req.body);
    const token = req.body.token;
    if (typeof token !== "string" || !/^[a-f0-9]{64}$/i.test(token)) {
      throw new HttpError(400, "This verification link is invalid or has expired. Request a new one.");
    }
    client = await pool.connect();
    await client.query("BEGIN");
    transactionActive = true;
    const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
    const result = await client.query(
      `SELECT user_id FROM email_verification_tokens
       WHERE token_hash = $1 AND expires_at > NOW() FOR UPDATE`,
      [tokenHash]
    );
    if (!result.rowCount) {
      await client.query("ROLLBACK");
      transactionActive = false;
      throw new HttpError(400, "This verification link is invalid or has expired. Request a new one.");
    }
    const userId = result.rows[0].user_id;
    await client.query(
      "UPDATE users SET email_verified = TRUE, email_verified_at = NOW() WHERE id = $1",
      [userId]
    );
    await client.query("DELETE FROM email_verification_tokens WHERE user_id = $1", [userId]);
    await client.query("COMMIT");
    transactionActive = false;
    return res.json({ message: "Email verified. You can now sign in." });
  } catch (error) {
    if (transactionActive && client) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        console.error("Email verification transaction rollback failed.", rollbackError);
      }
    }
    return next(error);
  } finally {
    client?.release();
  }
});

app.post("/api/auth/login", authRateLimit, requireCsrf, async (req, res, next) => {
  try {
    const { email, password } = validateCredentials(req.body, false);
    const result = await pool.query(
      `SELECT id, password_hash, locked_until, email_verified
       FROM users WHERE email = $1`,
      [email]
    );
    const user = result.rows[0];
    if (user && !user.email_verified) {
      return res.status(403).json({
        error: "Verify your email address before signing in. You can request another verification link."
      });
    }
    if (user?.locked_until && new Date(user.locked_until) > new Date()) {
      return res.status(429).json({
        error: `Too many failed sign-in attempts. Try again in ${LOGIN_LOCKOUT_MINUTES} minutes.`
      });
    }
    if (!user || !(await bcrypt.compare(password, user.password_hash))) {
      if (user) {
        const failure = await pool.query(
          `UPDATE users
           SET failed_login_attempts = CASE
                 WHEN last_failed_login_at IS NULL
                   OR last_failed_login_at < NOW() - ($3::double precision * INTERVAL '1 minute')
                 THEN 1 ELSE failed_login_attempts + 1
               END,
               last_failed_login_at = NOW(),
               locked_until = CASE
                 WHEN (CASE
                   WHEN last_failed_login_at IS NULL
                     OR last_failed_login_at < NOW() - ($3::double precision * INTERVAL '1 minute')
                   THEN 1 ELSE failed_login_attempts + 1
                 END) >= $2
                 THEN NOW() + ($4::double precision * INTERVAL '1 minute')
                 ELSE NULL
               END
           WHERE id = $1
           RETURNING locked_until`,
          [
            user.id,
            MAX_LOGIN_ATTEMPTS,
            LOGIN_ATTEMPT_WINDOW_MINUTES,
            LOGIN_LOCKOUT_MINUTES
          ]
        );
        if (failure.rows[0]?.locked_until) {
          return res.status(429).json({
            error: `Too many failed sign-in attempts. Try again in ${LOGIN_LOCKOUT_MINUTES} minutes.`
          });
        }
      }
      return res.status(401).json({ error: "Email or password is incorrect." });
    }
    await pool.query(
      `UPDATE users SET failed_login_attempts = 0, last_failed_login_at = NULL,
       locked_until = NULL WHERE id = $1`,
      [user.id]
    );
    await regenerateSession(req, user.id);
    const priorToken = readRememberToken(req);
    if (req.body.rememberMe === true) {
      await revokeRememberToken(priorToken);
      const { token, expiresAt } = await createRememberToken(user.id);
      setRememberCookie(res, token, expiresAt);
    } else {
      await revokeRememberToken(priorToken);
      clearRememberCookie(res);
    }
    return sendAccount(req, res);
  } catch (error) {
    return next(error);
  }
});

app.post("/api/auth/password-reset/request", authRateLimit, requireCsrf, async (req, res, next) => {
  try {
    requireObject(req.body);
    const email = validateEmail(req.body.email);
    const mailer = createMailTransport();
    authActionUrl("reset-password.html", "configuration-check");
    await pool.query("DELETE FROM password_reset_tokens WHERE expires_at <= NOW()");
    const result = await pool.query(
      "SELECT id FROM users WHERE email = $1 AND email_verified = TRUE",
      [email]
    );
    if (result.rowCount) {
      const token = crypto.randomBytes(32).toString("hex");
      const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
      const userId = result.rows[0].id;
      const expiresAt = new Date(Date.now() + RESET_TOKEN_LIFETIME_MINUTES * 60 * 1000);
      await pool.query("DELETE FROM password_reset_tokens WHERE user_id = $1", [userId]);
      await pool.query(
        "INSERT INTO password_reset_tokens (user_id, token_hash, expires_at) VALUES ($1, $2, $3)",
        [userId, tokenHash, expiresAt]
      );
      const resetUrl = authActionUrl("reset-password.html", token);
      try {
        await mailer.sendMail({
          from: process.env.SMTP_FROM,
          to: email,
          subject: "Reset your Data Unicorn password",
          text: `Use this one-time link to reset your password. It expires in ${RESET_TOKEN_LIFETIME_MINUTES} minutes:\n\n${resetUrl}\n\nIf you did not request this, you can ignore this message.`,
          html: `<p>Use this one-time link to reset your password. It expires in ${RESET_TOKEN_LIFETIME_MINUTES} minutes:</p><p><a href="${resetUrl}">Reset your password</a></p><p>If you did not request this, you can ignore this message.</p>`
        });
      } catch (error) {
        console.error("Password reset email delivery failed.", error);
        try {
          await pool.query("DELETE FROM password_reset_tokens WHERE token_hash = $1", [tokenHash]);
        } catch (cleanupError) {
          console.error("Unable to remove the undelivered password reset token.", cleanupError);
        }
        throw new HttpError(503, "Could not send a password reset email right now. Please try again later.");
      }
    }
    return res.json({
      message: "If an account exists for that email, a password reset link has been sent."
    });
  } catch (error) {
    return next(error);
  }
});

app.post("/api/auth/password-reset/confirm", authRateLimit, requireCsrf, async (req, res, next) => {
  let client;
  let transactionActive = false;
  try {
    requireObject(req.body);
    const token = req.body.token;
    if (typeof token !== "string" || !/^[a-f0-9]{64}$/i.test(token)) {
      throw new HttpError(400, "This reset link is invalid or has expired. Request a new one.");
    }
    const password = validatePassword(req.body.newPassword, "New password");
    if (password !== req.body.confirmPassword) {
      throw new HttpError(400, "The new passwords do not match.");
    }
    client = await pool.connect();
    await client.query("BEGIN");
    transactionActive = true;
    const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
    const result = await client.query(
      `SELECT user_id FROM password_reset_tokens
       WHERE token_hash = $1 AND expires_at > NOW() FOR UPDATE`,
      [tokenHash]
    );
    if (!result.rowCount) {
      await client.query("ROLLBACK");
      transactionActive = false;
      throw new HttpError(400, "This reset link is invalid or has expired. Request a new one.");
    }
    const userId = result.rows[0].user_id;
    const passwordHash = await bcrypt.hash(password, 12);
    await client.query(
      `UPDATE users SET password_hash = $1, failed_login_attempts = 0,
       last_failed_login_at = NULL, locked_until = NULL WHERE id = $2`,
      [passwordHash, userId]
    );
    await client.query("DELETE FROM password_reset_tokens WHERE user_id = $1", [userId]);
    await client.query("DELETE FROM remember_tokens WHERE user_id = $1", [userId]);
    await revokeUserSessions(client, userId);
    await client.query("COMMIT");
    transactionActive = false;
    await destroySession(req);
    clearSessionCookie(res);
    clearRememberCookie(res);
    return res.json({ message: "Password updated. Please log in with your new password." });
  } catch (error) {
    if (transactionActive && client) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        console.error("Password reset transaction rollback failed.", rollbackError);
      }
    }
    return next(error);
  } finally {
    client?.release();
  }
});

app.post("/api/auth/password", requireCsrf, requireUser, async (req, res, next) => {
  let client;
  let transactionActive = false;
  try {
    requireObject(req.body);
    const currentPassword = typeof req.body.currentPassword === "string" &&
      Buffer.byteLength(req.body.currentPassword, "utf8") <= 72
      ? req.body.currentPassword
      : "";
    const newPassword = validatePassword(req.body.newPassword, "New password");
    if (newPassword !== req.body.confirmPassword) {
      throw new HttpError(400, "The new passwords do not match.");
    }
    const result = await pool.query(
      "SELECT password_hash FROM users WHERE id = $1",
      [req.session.userId]
    );
    if (!result.rowCount || !(await bcrypt.compare(currentPassword, result.rows[0].password_hash))) {
      throw new HttpError(400, "Current password is incorrect.");
    }
    const userId = req.session.userId;
    const passwordHash = await bcrypt.hash(newPassword, 12);
    client = await pool.connect();
    await client.query("BEGIN");
    transactionActive = true;
    await client.query(
      `UPDATE users SET password_hash = $1, failed_login_attempts = 0,
       last_failed_login_at = NULL, locked_until = NULL WHERE id = $2`,
      [passwordHash, userId]
    );
    await client.query("DELETE FROM password_reset_tokens WHERE user_id = $1", [userId]);
    await client.query("DELETE FROM remember_tokens WHERE user_id = $1", [userId]);
    await revokeUserSessions(client, userId, req.sessionID);
    await client.query("COMMIT");
    transactionActive = false;
    await regenerateSession(req, userId);
    clearRememberCookie(res);
    return sendAccount(req, res);
  } catch (error) {
    if (transactionActive && client) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        console.error("Password change transaction rollback failed.", rollbackError);
      }
    }
    return next(error);
  } finally {
    client?.release();
  }
});

app.post("/api/auth/profile", requireCsrf, requireUser, async (req, res, next) => {
  try {
    requireObject(req.body);
    const displayName = typeof req.body.displayName === "string"
      ? req.body.displayName.trim()
      : "";
    if (!displayName || displayName.length > 40) {
      throw new HttpError(400, "Display name must contain between 1 and 40 characters.");
    }
    await pool.query(
      "UPDATE users SET display_name = $1 WHERE id = $2",
      [displayName, req.session.userId]
    );
    return sendAccount(req, res);
  } catch (error) {
    return next(error);
  }
});

app.post("/api/auth/logout", requireCsrf, async (req, res, next) => {
  try {
    await revokeRememberToken(readRememberToken(req));
    await destroySession(req);
    clearSessionCookie(res);
    clearRememberCookie(res);
    return res.json({ ok: true });
  } catch (error) {
    return next(error);
  }
});

app.get("/api/graphs", requireUser, async (req, res, next) => {
  try {
    const result = await pool.query(
      `SELECT id, name, jsonb_array_length(x_values)::int AS "pointCount",
        chart_type AS "chartType", histogram_axis AS "histogramAxis",
        saved_at AS "savedAt"
       FROM saved_graphs WHERE user_id = $1 ORDER BY saved_at DESC`,
      [req.session.userId]
    );
    return res.json({ graphs: result.rows });
  } catch (error) {
    return next(error);
  }
});

app.post("/api/graphs", requireCsrf, requireUser, async (req, res, next) => {
  try {
    requireObject(req.body);
    const name = validateName(req.body.name, "Graph name");
    const { xValues, yValues } = req.body;
    validateCoordinates(xValues, yValues);
    const chartType = req.body.chartType;
    const histogramAxis = req.body.histogramAxis;
    if (!["scatter", "line", "bar", "histogram"].includes(chartType) ||
        !["x", "y"].includes(histogramAxis)) {
      throw new HttpError(400, "Choose a valid graph type and histogram axis.");
    }
    const id = crypto.randomUUID();
    const result = await pool.query(
      `INSERT INTO saved_graphs
        (id, user_id, name, x_values, y_values, chart_type, histogram_axis)
       VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7)
       RETURNING id, name, x_values AS "xValues", y_values AS "yValues",
        chart_type AS "chartType", histogram_axis AS "histogramAxis",
        saved_at AS "savedAt"`,
      [id, req.session.userId, name, JSON.stringify(xValues), JSON.stringify(yValues), chartType, histogramAxis]
    );
    return res.status(201).json({ graph: result.rows[0] });
  } catch (error) {
    return next(error);
  }
});

app.get("/api/graphs/:id", requireUser, async (req, res, next) => {
  try {
    const id = validateUuid(req.params.id);
    const result = await pool.query(
      `SELECT id, name, x_values AS "xValues", y_values AS "yValues",
        chart_type AS "chartType", histogram_axis AS "histogramAxis",
        saved_at AS "savedAt"
       FROM saved_graphs WHERE id = $1 AND user_id = $2`,
      [id, req.session.userId]
    );
    if (!result.rowCount) {
      return res.status(404).json({ error: "Saved graph not found." });
    }
    return res.json({ graph: result.rows[0] });
  } catch (error) {
    return next(error);
  }
});

app.delete("/api/graphs/:id", requireCsrf, requireUser, async (req, res, next) => {
  try {
    const id = validateUuid(req.params.id);
    const result = await pool.query(
      "DELETE FROM saved_graphs WHERE id = $1 AND user_id = $2",
      [id, req.session.userId]
    );
    if (!result.rowCount) {
      return res.status(404).json({ error: "Saved graph not found." });
    }
    return res.json({ ok: true });
  } catch (error) {
    return next(error);
  }
});

app.get("/api/datasets", requireUser, async (req, res, next) => {
  try {
    const result = await pool.query(
      `SELECT id, name, x_label AS "xLabel", y_label AS "yLabel",
        jsonb_array_length(x_values)::int AS "pointCount", saved_at AS "savedAt"
       FROM datasets WHERE user_id = $1 ORDER BY saved_at DESC`,
      [req.session.userId]
    );
    return res.json({ datasets: result.rows });
  } catch (error) {
    return next(error);
  }
});

app.post("/api/datasets", requireCsrf, requireUser, async (req, res, next) => {
  try {
    requireObject(req.body);
    const name = validateName(req.body.name, "Dataset name");
    const { xValues, yValues } = req.body;
    validateCoordinates(xValues, yValues);
    const xLabel = validateName(req.body.xLabel || "X", "X label");
    const yLabel = validateName(req.body.yLabel || "Y", "Y label");
    const id = crypto.randomUUID();
    const result = await pool.query(
      `INSERT INTO datasets (id, user_id, name, x_label, y_label, x_values, y_values)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb)
       RETURNING id, name, x_label AS "xLabel", y_label AS "yLabel",
        x_values AS "xValues", y_values AS "yValues", saved_at AS "savedAt"`,
      [id, req.session.userId, name, xLabel, yLabel, JSON.stringify(xValues), JSON.stringify(yValues)]
    );
    return res.status(201).json({ dataset: result.rows[0] });
  } catch (error) {
    return next(error);
  }
});

app.get("/api/datasets/:id", requireUser, async (req, res, next) => {
  try {
    const id = validateUuid(req.params.id);
    const result = await pool.query(
      `SELECT id, name, x_label AS "xLabel", y_label AS "yLabel",
        x_values AS "xValues", y_values AS "yValues", saved_at AS "savedAt"
       FROM datasets WHERE id = $1 AND user_id = $2`,
      [id, req.session.userId]
    );
    if (!result.rowCount) {
      return res.status(404).json({ error: "Saved dataset not found." });
    }
    return res.json({ dataset: result.rows[0] });
  } catch (error) {
    return next(error);
  }
});

app.delete("/api/datasets/:id", requireCsrf, requireUser, async (req, res, next) => {
  try {
    const id = validateUuid(req.params.id);
    const result = await pool.query(
      "DELETE FROM datasets WHERE id = $1 AND user_id = $2",
      [id, req.session.userId]
    );
    if (!result.rowCount) {
      return res.status(404).json({ error: "Saved dataset not found." });
    }
    return res.json({ ok: true });
  } catch (error) {
    return next(error);
  }
});

const publicFiles = new Map([
  ["/index.html", "index.html"],
  ["/profile.html", "profile.html"],
  ["/reset-password.html", "reset-password.html"],
  ["/verify-email.html", "verify-email.html"],
  ["/saved-graphs.html", "saved-graphs.html"],
  ["/style.css", "style.css"],
  ["/code.js", "code.js"],
  ["/api.js", "api.js"],
  ["/profile.js", "profile.js"],
  ["/reset-password.js", "reset-password.js"],
  ["/verify-email.js", "verify-email.js"],
  ["/saved-graphs.js", "saved-graphs.js"]
]);

app.get("/", (req, res) => res.sendFile(path.join(ROOT, "index.html")));
for (const [url, filename] of publicFiles) {
  app.get(url, (req, res) => res.sendFile(path.join(ROOT, filename)));
}
app.use("/image", express.static(path.join(ROOT, "image"), {
  dotfiles: "deny",
  index: false
}));

app.use("/api", (req, res) => res.status(404).json({ error: "API endpoint not found." }));
app.use((req, res) => res.status(404).type("text").send("Page not found."));
app.use((error, req, res, next) => {
  if (res.headersSent) {
    return next(error);
  }
  if (error instanceof HttpError) {
    return res.status(error.status).json({ error: error.message });
  }
  if (error.type === "entity.parse.failed") {
    return res.status(400).json({ error: "Request body must be valid JSON." });
  }
  if (error.type === "entity.too.large") {
    return res.status(413).json({ error: "Request data is too large." });
  }
  console.error("Request failed.", error);
  return res.status(500).json({ error: "The server could not complete the request." });
});

async function start() {
  await pool.query("SELECT 1");
  const server = app.listen(PORT, () => {
    console.log(`Data Unicorn is listening on port ${PORT}.`);
  });

  const shutdown = signal => {
    console.log(`Received ${signal}; shutting down.`);
    server.close(async error => {
      if (error) {
        console.error("HTTP server shutdown failed.", error);
        process.exitCode = 1;
      }
      await pool.end();
    });
  };
  process.once("SIGINT", () => shutdown("SIGINT"));
  process.once("SIGTERM", () => shutdown("SIGTERM"));
}

if (require.main === module) {
  start().catch(error => {
    console.error("Unable to start Data Unicorn.", error);
    process.exitCode = 1;
  });
}

module.exports = {
  app,
  pool,
  validateCoordinates,
  validateCredentials,
  validateEmail,
  validateName,
  validatePassword
};
