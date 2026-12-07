require("dotenv").config();

const nodemailer = require("nodemailer");

async function sendSmokeEmail() {
  if (process.env.CONFIRM_EMAIL_SMOKE !== "send") {
    throw new Error("Set CONFIRM_EMAIL_SMOKE=send to authorize a real test email.");
  }
  const { EMAIL_SMOKE_TEST_TO, SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD, SMTP_FROM } = process.env;
  if (!EMAIL_SMOKE_TEST_TO || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(EMAIL_SMOKE_TEST_TO)) {
    throw new Error("Set EMAIL_SMOKE_TEST_TO to a valid inbox you control.");
  }
  if (!SMTP_HOST || !SMTP_FROM) {
    throw new Error("Set SMTP_HOST and SMTP_FROM before running the live email test.");
  }
  if (Boolean(SMTP_USER) !== Boolean(SMTP_PASSWORD)) {
    throw new Error("SMTP_USER and SMTP_PASSWORD must either both be set or both be empty.");
  }
  const port = Number(SMTP_PORT || 465);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("SMTP_PORT must be a valid TCP port.");
  }

  const transport = nodemailer.createTransport({
    host: SMTP_HOST,
    port,
    secure: process.env.SMTP_SECURE === "true",
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
    auth: SMTP_USER && SMTP_PASSWORD ? { user: SMTP_USER, pass: SMTP_PASSWORD } : undefined
  });
  try {
    await transport.verify();
    await transport.sendMail({
      from: SMTP_FROM,
      to: EMAIL_SMOKE_TEST_TO,
      subject: "Data Unicorn SMTP delivery test",
      text: "This message confirms that the Data Unicorn SMTP configuration can deliver email."
    });
    console.log("The SMTP delivery test was accepted by the configured mail server.");
  } finally {
    transport.close();
  }
}

sendSmokeEmail().catch(error => {
  console.error("SMTP delivery test failed.", error.message);
  process.exitCode = 1;
});
