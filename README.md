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
   Copy-Item .env.example .env
   ```

3. Edit `.env` and set `DATABASE_URL` and a private random `SESSION_SECRET` of at least 32 characters. Configure the `SMTP_*` settings and `APP_BASE_URL` to enable password-reset email. Generate a secret with:

   ```powershell
   node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"
   ```

4. Create the application tables and start the web server:

   ```powershell
   npm run db:migrate
   npm start
   ```

5. Open `http://localhost:3000`. Do not open the HTML files directly from disk; accounts and saved data require the API server.

The migration creates users, saved graphs, datasets, and the token tables used by password reset and Remember Me. The session store creates its PostgreSQL table on its first session save. Back up the database regularly; saved records cascade-delete if their account is deleted directly from the database.

## Accounts and saved data

Users can register with an email, display name, and password (12–72 UTF-8 bytes), or log in from another device. Passwords are hashed with bcrypt. Sessions are stored in PostgreSQL and use an HTTP-only, SameSite=Lax cookie. Five incorrect passwords within ten minutes temporarily lock the account for ten minutes. The optional 30-day Remember Me cookie contains a random token whose hash is stored server-side; tokens rotate when used and are revoked on logout or password change.

The profile page displays account details and supports changing the display name and password. Password reset uses an emailed, single-use link that expires after 30 minutes. Reset requests do not reveal whether an email address has an account. SMTP must be configured for reset emails; the link origin comes from `APP_BASE_URL`.

Graph and dataset uploads are limited to 10,000 paired, finite numeric observations. CSV and Excel files are parsed in the browser; only data that the user explicitly saves is sent to the server.

Existing browser-only profiles and saved graphs are not imported automatically. They remain in that browser's local storage; copy any data that needs to be retained into the new account before clearing the old browser storage.

## Deployment

Set `DATABASE_URL`, a unique `SESSION_SECRET`, `NODE_ENV=production`, and `PORT` in the hosting environment. For password resets, also set an HTTPS `APP_BASE_URL` and valid `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_FROM`, and (if required) `SMTP_USER`/`SMTP_PASSWORD` values. Serve the app over HTTPS. If a single trusted HTTPS reverse proxy sits in front of Node, set `TRUST_PROXY=1` so Express can correctly set secure session cookies. Do not expose the database or commit `.env`.

The account flow does not include email verification. Configure a trusted SMTP provider and serve the app over HTTPS before using password resets in production.

## Tests

Run `npm test` for validation tests and `npm start` after configuring PostgreSQL for a local server smoke test.
