# Data Unicorn

Data Unicorn is a browser-based data graphing app with a Node.js API and PostgreSQL account storage.

## Requirements

- Node.js 20 or later
- PostgreSQL 14 or later

## Local setup

1. Create a PostgreSQL role and database, for example:

   ```sql
   CREATE ROLE data_unicorn LOGIN PASSWORD 'use-a-unique-local-password';
   CREATE DATABASE data_unicorn OWNER data_unicorn;
   ```

2. Install dependencies and configure the environment:

   ```powershell
   npm install
   if (-not (Test-Path .env)) { New-Item .env -ItemType File }
   ```

3. Add `DATABASE_URL` and a private random `SESSION_SECRET` of at least 32 characters to `.env`. For local development, set `NODE_ENV=development`, `PORT=3000`, and `APP_BASE_URL=http://localhost:3000`. Configure `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, and `SMTP_FROM` (plus `SMTP_USER` and `SMTP_PASSWORD` if required by your provider) to enable account verification and password-reset email. Generate a secret with:

   ```powershell
   node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"
   ```

4. Create the application tables and start the web server:

   ```powershell
   npm run db:migrate
   npm start
   ```

5. Open `http://localhost:3000`. Do not open the HTML files directly from disk; accounts and saved data require the API server.

The migration creates users, saved graphs, datasets, and the token tables used by email verification, password reset, and Remember Me. Existing user rows are marked unverified by the migration and must complete email verification before signing in. The session store creates its PostgreSQL table on its first session save. Back up the database regularly; saved records cascade-delete if their account is deleted directly from the database.

## Accounts and saved data

Users can register with an email, display name, and password (12–72 UTF-8 bytes), or log in from another device. Passwords are hashed with bcrypt. Sessions are stored in PostgreSQL and use an HTTP-only, SameSite=Lax cookie. Five incorrect passwords within ten minutes temporarily lock the account for ten minutes. The optional 30-day Remember Me cookie contains a random token whose hash is stored server-side; tokens rotate when used and are revoked on logout or password change.

The profile page displays account details and supports changing the display name and password. New accounts must verify their email before signing in; verification links are single-use and expire after 24 hours. Users can request a replacement verification email. Password reset uses an emailed, single-use link that expires after 30 minutes. Reset requests and verification-email requests do not reveal whether an email address has an account. SMTP must be configured for these emails; the link origin comes from `APP_BASE_URL`.

Graph and dataset uploads are limited to 10,000 paired, finite numeric observations. CSV and Excel files are parsed in the browser; only data that the user explicitly saves is sent to the server.

Existing browser-only profiles and saved graphs are not imported automatically. They remain in that browser's local storage; copy any data that needs to be retained into the new account before clearing the old browser storage.

## Deployment

Set `DATABASE_URL`, a unique `SESSION_SECRET` of at least 32 characters, `NODE_ENV=production`, and `PORT` in the hosting environment or secret manager. Production startup requires an HTTPS `APP_BASE_URL` and valid `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, and `SMTP_FROM`; configure `SMTP_USER`/`SMTP_PASSWORD` when required by the provider. Use the exact public origin in `APP_BASE_URL`, without credentials, query, or fragment. Serve the app over HTTPS. If a single trusted HTTPS reverse proxy sits in front of Node, set `TRUST_PROXY=1` so Express can correctly set secure session cookies. Do not expose the database or commit `.env` or provider credentials.

Existing accounts are intentionally required to verify their email at their next sign-in; communicate this before deployment. Make sure users can access the registered inbox and that SMTP delivery and HTTPS are operational before switching production traffic. Keep environment values in `.env` locally or in the hosting provider's secret manager; do not commit credentials.

## Tests

Run `npm test` for validation tests. The end-to-end authentication test uses a local PostgreSQL database and a fake SMTP server:

```powershell
$env:TEST_DATABASE_URL = "postgres://user:password@localhost:5432/test_db"
npm run test:integration
```

It creates and drops a uniquely named temporary schema, so it does not modify application tables. The database user must be allowed to create schemas. Configure the normal application database separately with `DATABASE_URL`.

An optional live SMTP delivery test sends a real message only when explicitly authorized. Configure the SMTP environment variables above and a recipient inbox you control, then run:

```powershell
$env:EMAIL_SMOKE_TEST_TO = "you@example.com"
$env:CONFIRM_EMAIL_SMOKE = "send"
npm run test:email-smoke
```

The regular test suites use a local fake SMTP server and never send real email. Do not commit SMTP credentials or the live-test recipient.
