# Data Unicorn

Data Unicorn is a browser-based graphing app that creates scatter plots, line graphs, bar charts, and histograms from entered or uploaded CSV and Excel data.

Accounts, sessions, saved graphs, and saved datasets are stored in PostgreSQL.

## Requirements

- Node.js 20 or later
- PostgreSQL 14 or later
- An SMTP email account for account verification and password resets

## Setup

For an existing deployment, configure the server and database once. The application reads secrets injected at runtime from environment variables, such as `DATABASE_URL` and `SESSION_SECRET`; no `.env` file is required.

1. Install dependencies:

   ```powershell
   npm install
   ```

2. Create or initialize the database tables:

   ```powershell
   npm run db:migrate
   ```

   This uses the injected `DATABASE_URL`.

3. Start the server with your runtime environment variables or secret manager:

   ```powershell
   npm start
   ```

4. Open the server's public URL.

Do not open the HTML files directly; the app requires the Node.js server and PostgreSQL database.

For local development only, create a `.env` file with `DATABASE_URL`, `SESSION_SECRET`, `NODE_ENV=development`, `PORT=3000`, `APP_BASE_URL=http://localhost:3000`, and the SMTP variables. Generate a local session secret with:

```powershell
node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"
```

If Doppler or another secret manager injects these variables at runtime, do not create `.env`.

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

Inject `DATABASE_URL`, `SESSION_SECRET`, `NODE_ENV=production`, `PORT`, `APP_BASE_URL`, and the SMTP variables through Doppler or another secret manager. No `.env` file is needed when these values are available to the server process at runtime.

- Use an HTTPS URL for `APP_BASE_URL`.
- Use a unique session secret of at least 32 characters.
- Configure SMTP before using account verification or password reset.
- Serve the app over HTTPS.
- Do not commit `.env` or credentials.
