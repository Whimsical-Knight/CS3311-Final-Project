# Data Unicorn

Data Unicorn is a browser-based graphing app that creates scatter plots, line graphs, bar charts, and histograms from entered or uploaded CSV and Excel data.

Accounts, sessions, saved graphs, and saved datasets are stored in PostgreSQL.

## Requirements

- Node.js 20 or later
- PostgreSQL 14 or later
- An SMTP email account for account verification and password resets

## Setup

1. Create a PostgreSQL database and user:

   ```sql
   CREATE ROLE data_unicorn LOGIN PASSWORD 'use-a-unique-local-password';
   CREATE DATABASE data_unicorn OWNER data_unicorn;
   ```

2. Install dependencies:

   ```powershell
   npm install
   ```

3. Create `.env` in the project folder:

   ```dotenv
   DATABASE_URL=postgres://data_unicorn:use-a-unique-local-password@localhost:5432/data_unicorn
   SESSION_SECRET=replace-with-a-random-secret-of-at-least-32-characters
   NODE_ENV=development
   PORT=3000
   APP_BASE_URL=http://localhost:3000
   SMTP_HOST=smtp.example.com
   SMTP_PORT=465
   SMTP_SECURE=true
   SMTP_FROM=Data Unicorn <no-reply@example.com>
   SMTP_USER=your-smtp-username
   SMTP_PASSWORD=your-smtp-password
   ```

   Generate `SESSION_SECRET` with:

   ```powershell
   node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"
   ```

   Remove `SMTP_USER` and `SMTP_PASSWORD` if your SMTP provider does not require authentication.

4. Create the database tables and start the server:

   ```powershell
   npm run db:migrate
   npm start
   ```

5. Open [http://localhost:3000](http://localhost:3000).

Do not open the HTML files directly; the app requires the Node.js server and PostgreSQL database.

## Features

- Enter paired X/Y values or upload CSV and Excel data
- Create scatter, line, bar, and histogram charts
- Save graphs and datasets to an account
- Register and verify an account
- Reset forgotten passwords by email
- Change a display name or password
- Use optional Remember Me login

Saved data is limited to 10,000 paired, finite numeric observations.

## Tests

Run the regular test suite:

```powershell
npm test
```

For authentication integration tests, set a local PostgreSQL test database and run:

```powershell
$env:TEST_DATABASE_URL = "postgres://user:password@localhost:5432/test_db"
npm run test:integration
```

The integration test uses a temporary database schema and fake SMTP server.

## Production

Set `DATABASE_URL`, `SESSION_SECRET`, `NODE_ENV=production`, `PORT`, `APP_BASE_URL`, and the SMTP variables in the hosting environment or secret manager.

- Use an HTTPS URL for `APP_BASE_URL`.
- Use a unique session secret of at least 32 characters.
- Configure SMTP before using account verification or password reset.
- Serve the app over HTTPS.
- Do not commit `.env` or credentials.
