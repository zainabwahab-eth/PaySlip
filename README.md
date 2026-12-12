# PaySplit API

PaySplit takes a user's salary when it arrives and automatically splits it into savings **Wallets** and transfers to **Beneficiaries** (family, landlord…), using rules the user sets. Every naira is tracked in a double-entry ledger.

This repository is the backend: the API and the engine behind it. The web and mobile apps are built separately on top of it.

| | |
|---|---|
| **Live API** | https://paysplit-api-598920525559.europe-west1.run.app |
| **API docs (Swagger)** | https://paysplit-api-598920525559.europe-west1.run.app/docs |
| **OpenAPI spec** | [docs/openapi.json](docs/openapi.json) |
| **Postman collection** | [docs/postman/](docs/postman) (collection + Local and Production environments) |
| **curl examples** | [docs/CURL_EXAMPLES.md](docs/CURL_EXAMPLES.md) |
| **Tool choices** | [docs/TOOLS.md](docs/TOOLS.md) |

Payments run on the **HePaid** sandbox and identity checks on the **Dojah** sandbox. Nothing in the running service is mocked.

---

## How it works

```
Salary arrives in the user's HePaid wallet (their dedicated salary account)
      │   a background job checks HePaid every minute
      ▼
Salary is recorded once  →  ledger entry  →  "salary received" email
      │
      ▼
Split engine runs the user's active rules, in priority order
      ├── Wallets (Savings, Rent…)  → moved instantly inside the ledger
      └── Beneficiaries             → real bank transfer through HePaid
                                      (held as "pending" until the bank confirms)
      │
      ▼
Whatever isn't allocated stays in the salary balance
```

The user journey: **sign up → verify email → KYC (NIN/BVN + selfie) → get a salary account → create wallets, beneficiaries and split rules → salary arrives → it's split automatically.**

## My approach

- **Money is never a float.** All amounts are whole numbers in kobo (₦1 = 100 kobo).
- **A double-entry ledger is the source of truth.** Every money movement is recorded as entries that add up to zero, so money can't appear or disappear. Balances are calculated from the ledger, never edited directly. The database itself blocks negative balances and edits to past entries.
- **The split engine follows the PRD's rules exactly.** Rules run by priority (ties go to the older rule). Percentages are taken from the full salary and rounded down. A rule that can't be fully paid is skipped, never part-paid. The leftover stays in the salary balance. The calculation is a pure function with unit tests for the PRD's worked examples.
- **Nothing happens twice.** The same salary can't be recorded or split twice, and a retried request can't send money twice. This is enforced with unique constraints in the database and `Idempotency-Key` headers on every money endpoint.
- **Background jobs fit Cloud Run.** Cloud Run only runs code while handling a request, so jobs (salary checks, splits, transfers) are rows in a Postgres table, processed when Cloud Scheduler calls a protected endpoint every minute.
- **Transfers are handled honestly.** A transfer shows as pending until HePaid confirms it. If the outcome is unclear (e.g. a timeout), the app checks with HePaid before trying again, and never sends twice.
- **Reconciliation.** An admin endpoint compares each user's ledger total with their real HePaid wallet balance, to the kobo.
- **Security by default.** Every route needs a token unless marked public. Roles and verification tiers are checked on the server. Users can only see their own data. NIN/BVN and beneficiary account numbers are encrypted and only ever shown masked.

## Stack

TypeScript · NestJS · PostgreSQL (Neon) · Prisma · Google Cloud Run + Cloud Scheduler · HePaid (payments) · Dojah (KYC) · Resend (email) · Vitest + Supertest

Why each one: [docs/TOOLS.md](docs/TOOLS.md)

---

## Run it locally

Requirements: **Node 22+** and a **PostgreSQL** database (a free Neon project works).

```bash
npm install
cp .env.example .env      # fill in the values (database, JWT secret, Resend, HePaid, Dojah)
npm run db:deploy         # apply database migrations
npm run seed:admin        # optional: create the admin account
npm run start:dev         # API docs at http://localhost:8080/docs
```

The app checks its environment variables at startup and refuses to start if something required is missing. See `.env.example` for the full list.

To process background jobs locally (salary checks, splits, transfers), run:

```bash
npm run jobs:tick
```

To put test money into a user's salary account (sandbox only):

```bash
npm run sandbox:credit -- <email> <amount-in-kobo>
```

## Tests

```bash
npm test             # unit tests
npm run test:e2e     # end-to-end tests against a real database and the real HePaid and Dojah sandboxes
npm run lint
npm run typecheck
```

## Try the API

1. Import the collection and environment from [docs/postman/](docs/postman) into Postman.
2. Choose the **Production** environment.
3. Run the requests in order. Tokens and IDs are saved automatically, and money requests get a fresh `Idempotency-Key`.

A step-by-step guide is in [docs/TESTING_GUIDE.md](docs/TESTING_GUIDE.md). To regenerate the OpenAPI file and the Postman collection after changes: `npm run docs:export`.

## API conventions

| | |
|---|---|
| Base path | `/api/v1` (JSON) |
| Auth | `Authorization: Bearer <accessToken>`. Access tokens last 15 min, with rotating refresh tokens (7 days) |
| Amounts | Integers in kobo, with `currency: "NGN"` |
| Success | `{ "success": true, "data": …, "meta"?: … }` |
| Errors | `{ "success": false, "error": { "code", "message", "details"? } }`. Clients should branch on `code` |
| Money endpoints | Require an `Idempotency-Key` header |

## Deployment

Deployed on Google Cloud Run (`europe-west1`, one instance), with secrets in Secret Manager and a Cloud Scheduler job calling the job tick every minute. Every resource is prefixed `paysplit-`.

```bash
GCP_PROJECT_ID=<project-id> ./scripts/deploy.sh
```

The script applies database migrations, builds and deploys the image, then checks `/api/v1/health` on the new version.

---

## Sandbox limits

These come from the sandboxes, not the design. They're documented here rather than worked around with fake data.

- **HePaid webhooks can't be registered** on the shared test key, so a poller (every minute) is the source of truth. The webhook endpoint is built and verifies signatures; it switches on once a webhook secret is set.
- **Only one bank account resolves in the HePaid sandbox:** Sterling (232) `0068687503`. All demo beneficiaries use it, which is why several can share one account number.
- **Dojah's sandbox passes every selfie**, so the liveness-failure path is built to the rules but can't be triggered with real responses. All test users share Dojah's test NIN `70123456789` and BVN `22222222222`.
- **Sandbox transfers can stay pending** from a few seconds to several minutes. A transfer reversed by the bank after success is handled in code but can't be produced in the sandbox.
- **The HePaid test key is shared with other candidates**, so every reference and idempotency key carries a private prefix, and records are only looked up by our own reference.

## Known limitations

- International users aren't supported yet (only Nigerian KYC).
- Statements are CSV and JSON only, not PDF. Receipts are available as PDF.
- Push and SMS notification preferences are saved, but only email is actually sent.
- Runs on one instance, so rate limiting and the bank-list cache live in memory. Scaling out would need a shared store such as Redis.
- Percentage rules can add up to more than 100%. The engine skips what can't be funded, but there's no warning yet.
- Not built (design-side features): two-factor auth, avatar upload, account deletion, international document upload, and the home screen's one-off "Transfer". "Add Money" shows the salary account details.
- The Create Account design has no password field, but the PRD requires one, so sign-up takes a password.