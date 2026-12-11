# PaySplit API

Backend for PaySplit: it routes a user's incoming salary into savings Wallets and external Beneficiaries according to split rules the user defines, and keeps an auditable double-entry record of every movement.

- **Live API:** https://paysplit-api-598920525559.europe-west1.run.app
- **Swagger UI:** https://paysplit-api-598920525559.europe-west1.run.app/docs (JSON at `/docs-json`)
- **OpenAPI file:** [`docs/openapi.json`](docs/openapi.json)
- **Postman:** [`docs/postman/`](docs/postman) (collection plus Local and Production environments)
- **Tool choices and why:** [`docs/TOOLS.md`](docs/TOOLS.md)
- **curl examples:** [`docs/CURL_EXAMPLES.md`](docs/CURL_EXAMPLES.md)

Everything described below is deployed. Payments run on the HePaid sandbox and identity checks on the Dojah sandbox; nothing in the running service is mocked.

## How it works

```
 Employer / admin test pay-in
            │  bank transfer or HePaid credit
            ▼
 ┌─────────────────────┐   poller every minute (+ signed webhooks)   ┌──────────────────────┐
 │ HePaid wallet       │ ───────────────────────────────────────────▶ │ Salary intake        │
 │ (salary account)    │                                              │ records it once,     │
 └─────────────────────┘                                              │ ledger + email       │
            ▲                                                         └──────────┬───────────┘
            │ transfers (amount + fee held until the bank answers)               │ job
            │                                                         ┌──────────▼───────────┐
 ┌──────────┴──────────┐   wallet allocations settle in the ledger    │ Split engine         │
 │ Beneficiary banks   │ ◀─────────────────────────────────────────── │ active rules by      │
 └─────────────────────┘                                              │ priority, all-or-    │
                                                                      │ nothing per rule     │
                                                                      └──────────┬───────────┘
                                                                                 ▼
                                   Double-entry ledger (Postgres) → history, receipts, statements,
                                   dashboard, admin reconciliation against HePaid balances
```

- **One API, one database.** A NestJS service on Cloud Run (max one instance) and PostgreSQL on Neon. Background work (salary polling, splits, transfer sending and reconciliation) is a `Job` table processed when Cloud Scheduler calls a protected tick endpoint every minute.
- **Money is integer kobo and moves only through the ledger.** Every movement is a balanced posting written in the same database transaction as the record it belongs to; balances are derived from ledger entries.
- **Providers sit behind interfaces** (`PaymentProvider`, the KYC provider), so HePaid or Dojah could be replaced without touching the engine.

## Stack

TypeScript · NestJS 12 · PostgreSQL (Neon) · Prisma 7 · Vitest + Supertest · oxlint · Google Cloud Run · HePaid (payments, test mode) · Dojah (KYC sandbox) · Resend (email).

## API conventions

| Topic | Rule |
|---|---|
| Base path | `/api/v1`, JSON only |
| Amounts | Integers in **kobo** (₦1 = 100 kobo) with `currency: "NGN"`. Never decimals |
| Success | `{ "success": true, "data": …, "meta"?: { "page", "limit", "total" } }` |
| Error | `{ "success": false, "error": { "code", "message", "details"? } }`. Branch on `code` |
| Auth | `Authorization: Bearer <accessToken>`. Every route needs it unless documented as public |
| Sessions | Access tokens (JWT, 15 min) plus rotating refresh tokens (7 days). Reusing a rotated refresh token signs out the whole session |
| Idempotency | Money-moving POSTs require an `Idempotency-Key` header |

## Project layout

```
src/
  main.ts, app.module.ts, setup-app.ts   bootstrap, middleware, Swagger
  config/          validated environment (the app refuses to start on bad config)
  prisma/          Prisma client (node-postgres driver adapter)
  common/          response envelope, error codes, exception filter, validation, logging,
                   idempotency, field encryption, masking, Lagos time helpers
  auth/ users/     sign-up, sessions, password reset, guards (JWT, roles, tiers), profile
  kyc/             Dojah NIN/BVN lookup and selfie liveness, tiers
  salary-account/  the user's HePaid wallet (dedicated account number)
  salary-intake/   poller and webhook → salary payments
  ledger/          double-entry postings and balances
  wallets/ beneficiaries/ split-rules/   the user's configuration
  split-engine/ transfers/               calculation, execution, HePaid transfers, reconciliation
  transactions/ statements/ dashboard/   reading money back (history, receipts, CSV, summary)
  notifications/   Resend emails and preferences
  jobs/            Job table runner and the cron tick
  admin/           admin views, test pay-ins, ledger-vs-HePaid reconciliation
  audit/           audit log
  providers/       PaymentProvider interface and the HePaid client
  docs/            OpenAPI + Postman export
prisma/            schema and migrations (additive)
scripts/           deploy, admin seed, sandbox credit, provider spikes
test/              end-to-end tests against the real sandboxes (Supertest)
docs/              OpenAPI, Postman, testing guide, tools, demo script, curl examples, provider notes
```

## Run locally

Requirements: Node 22+ and a PostgreSQL database (a free Neon project works).

```bash
npm install                 # also generates the Prisma client
cp .env.example .env        # fill in DATABASE_URL, JWT_ACCESS_SECRET, RESEND_API_KEY, EMAIL_FROM, HEPAID_*
npm run db:deploy           # apply migrations
npm run seed:admin          # optional: create the admin (ADMIN_SEED_EMAIL, ADMIN_SEED_PASSWORD)
npm run start:dev           # http://localhost:8080/docs
```

Required variables are validated at startup; see [`.env.example`](.env.example) for every variable and which task makes it required.

## Test and lint

```bash
npm test             # unit tests
npm run test:e2e     # end-to-end tests: real database, Dojah and HePaid sandboxes; emails recorded, not sent
npm run lint         # oxlint
npm run typecheck
npm run build
```

End-to-end runs set `EMAIL_DELIVERY=off`, so each email is stored with status `SKIPPED` and Resend is not called; this keeps test runs from using up the email quota that the deployed app shares. Every other provider call is real. The app refuses to start with `EMAIL_DELIVERY=off` in production.

## API docs and Postman

```bash
npm run docs:export
```

This writes `docs/openapi.json` and regenerates `docs/postman/PaySplit.postman_collection.json` plus Local and Production environment files. The collection uses a `baseUrl` variable and bearer auth `{{accessToken}}`; sign-in, email verification and refresh save the tokens automatically.

## Identity verification and eligibility

- **Flow (Nigeria):** profile (country and phone) → NIN or BVN check → selfie liveness check and face match against the ID photo → `APPROVED`. Each completed step is saved, so the flow resumes where the user stopped. `GET /kyc/status` always gives the `nextStep`.
- **Tiers** are enforced on the server with `@RequiresTier()`: `TIER_0` (email verified: configure only), `TIER_1` (ID verified), `TIER_2` (KYC approved: salary account, rule activation, transfers). A missing tier fails with `403 kyc_required` and the next step.
- **Liveness rule:** a selfie passes only when Dojah's liveness check and face match both pass **and** their scores clear PaySplit's own thresholds (`KYC_LIVENESS_MIN_PROBABILITY`, `KYC_FACE_MATCH_MIN_CONFIDENCE`, default 90). Images are checked first (JPEG/PNG, 2 KB to 5 MB). Five failed attempts end in `REJECTED`.
- **Identity data:** the NIN/BVN is stored encrypted (AES-256-GCM), masked (`*******6789`) and as a keyed hash used to stop one ID number being approved on two accounts. Nothing else from the ID record (name, date of birth, phone, photo) is kept, and selfies are never stored or logged.
- **Salary account:** on approval PaySplit opens a HePaid wallet for the user (reference `<prefix>sa_<userId>`, customer `<prefix>user_<userId>`, the user's phone is never sent). `GET /salary-account` shows the bank name, account number and account name; a failed setup can be retried with `POST /salary-account/retry`.
- **International users** are not supported yet: `country_not_supported`.

## Money: ledger, salary intake and background jobs

- **Double-entry ledger.** Every movement is a posting whose entries sum to zero. Accounts: `USER_SALARY`, `USER_WALLET` (one per Wallet), `USER_PAYOUT_PENDING` per user, and one system `PROVIDER_CLEARING` that mirrors the money held at HePaid. Postings lock the accounts they touch (`FOR UPDATE`, fixed order) and refuse to take a user balance below zero. The database backs this up: a `CHECK` keeps user balances non-negative, and triggers make postings and entries append-only.
- **Transactions** are the user-facing records (`SALARY_IN`, `WALLET_ALLOCATION`, `BENEFICIARY_TRANSFER`, …). Statuses only move forward; the one exit from a final status is `SUCCESSFUL → REVERSED`. The move is a conditional update, so a late provider event can't undo a final status.
- **Salary intake.** A job reads each active salary account's HePaid statement (looked up by our own reference) and records every `TopUp` or `Credit`. A signed `wallet.credited` webhook feeds the same handler. A credit is recorded once, keyed by the provider's reference, which the webhook and the statement share; this makes the record, transaction, ledger posting and follow-up job all-or-nothing. Webhooks are off until `HEPAID_WEBHOOK_SECRET` is set: the shared sandbox doesn't let us register an endpoint, so polling is the source of truth.
- **Background jobs** live in a `Job` table. `POST /api/v1/internal/cron/tick` (header `X-Cron-Secret`, not in the API docs) runs due jobs with `FOR UPDATE SKIP LOCKED` inside a 45-second budget, with exponential backoff and a maximum number of attempts. Recurring jobs are scheduled only when none is already waiting. Cloud Scheduler calls the tick every minute in production; locally run `npm run jobs:tick`.
- **Idempotency.** Money endpoints require an `Idempotency-Key` header: a repeat with the same body returns the stored response (`Idempotent-Replayed: true`), and a different body gets `422 idempotency_key_reused`. Keys are remembered for 7 days, then pruned by the job runner; after that the same key counts as a new request. Money stays protected beyond that by permanent unique keys: one admin pay-in per admin and key, one transfer per HePaid reference, one automatic split per salary and pay cycle.
- **Test money:** `npm run sandbox:credit -- <email> <kobo>` credits a user's salary account from the sandbox organisation balance (test environment only).

## Wallets, beneficiaries and split rules

- **Wallets** are ledger-only sub-accounts of the salary account (Savings, Rent, …). The money stays in the user's HePaid wallet; each Wallet has its own `USER_WALLET` ledger account, so its balance always comes from ledger entries. A target amount is informational only. A wallet holding money or with movements in progress can't be archived (`409 wallet_not_empty`). `POST /wallets/:id/move-to-salary` ("Move", needs `Idempotency-Key`) returns money to the unallocated salary balance in one ledger posting; nothing goes to a bank, and more than the wallet holds answers `422 insufficient_funds`. `GET /wallets/:id/activity` (`flow=moneyIn|moneyOut`, `q`) is the wallet's history. Each wallet can have an `accentColor`.
- **Beneficiaries** are saved bank accounts. Every one passes HePaid's name enquiry before it is saved; there is no "unverified" state. The bank's account name is stored, the account number is encrypted (AES-256-GCM) and only ever returned masked (`******7503`). Changing the bank details checks them again; removing a beneficiary hides it but keeps its history. `GET /banks` comes from HePaid and is cached for a day.
- **Split rules** have one destination (a Wallet or a Beneficiary), a `FIXED` amount in kobo or a `PERCENTAGE` in basis points (`1000` = 10%), and a priority 1–10 (1 runs first; ties by creation time). Each destination has at most one live rule, enforced by a partial unique index, so a destination can get a new rule after its old one is deleted (`409 rule_exists_for_destination` returns the existing rule's id). Rules start as `DRAFT`; activating needs `TIER_2` and `confirm: true`, and editing the allocation of an active rule needs `confirm: true` too. Each rule reports `willRun` and `blockers` (draft, paused, KYC, removed destination, over the single-transfer limit), so it is never shown as working when it won't run. Saving or editing a rule never moves money.
- **Salary partition:** `GET /split-rules/summary` (also `salaryPartition` on the dashboard) applies the active rules to the monthly salary baseline (the declared salary, else the last salary received) with the split engine's own calculation: wallets, beneficiaries, total allocated, the spend-account remainder, percentages and one segment per rule. It is a plan and moves nothing. A rule can be created already active with `activate: true` and `confirm: true` (needs `TIER_2`). `GET /beneficiaries/:id/transfers` (`flow`, `q`) is a beneficiary's transfer history.
- **Ownership:** every query is scoped to the signed-in user; another user's wallet, beneficiary or rule is a `404`.

## Split engine and transfers

- **When it runs.** A confirmed salary triggers one automatic split (`AUTO`). At most one runs per salary payment and per user per pay cycle (the calendar month in Africa/Lagos), enforced by partial unique indexes; a second credit in the same month stays unallocated for Run Now. `POST /split/run` (Run Now, `TIER_2`, `Idempotency-Key` required) splits whatever is unallocated now. `POST /split/preview` shows the result first and moves nothing.
- **The rules** (`calculateSplit`, a pure function with unit tests for the PRD's worked examples): only `ACTIVE` rules run, by priority, with ties going to the older rule. A percentage is of the base and rounded **down** to the kobo. The base is the salary amount for automatic splits and the unallocated amount for Run Now, and it doesn't shrink as rules run. Each rule must fit in what is left. A rule that doesn't fit is **skipped, never paid in part**, and the next rule is tried. Skip reasons: `INSUFFICIENT_FUNDS`, `INELIGIBLE` (beneficiary transfers need `TIER_2`), `LIMIT_EXCEEDED` (single or daily transfer limit), `DESTINATION_REMOVED`, `ZERO_AMOUNT`. Whatever isn't allocated stays in the salary balance.
- **One run, one database transaction.** The run holds a lock on the user's `USER_SALARY` ledger account, so an automatic split and a Run Now never overlap. Each wallet's ledger account and each beneficiary row is locked and re-read, so a wallet archived or a beneficiary removed a moment ago is skipped, not paid. Every allocation stores a snapshot of its rule, so history survives later edits and deletes.
- **Wallet allocations** settle at once (`USER_SALARY → USER_WALLET`). **Beneficiary transfers** reserve the amount plus `TRANSFER_FEE_ESTIMATE_KOBO` (`USER_SALARY → USER_PAYOUT_PENDING`) and are queued in the same transaction, then sent to HePaid right after commit. The HePaid reference is `${prefix}trf_${executionRef}_${ruleId}`, which is also the `Idempotency-Key`, so a retry never sends twice. Every provider call is recorded as a `TransferAttempt`. On a timeout or 5xx the outcome is marked uncertain, and the transfer is looked up (`GET`) before anything is sent again.
- **Outcomes** come from `GET /transfers/{ref}`. The reconciler re-reads pending transfers on every tick; transfer webhooks and returned-withdrawal movements on the statement trigger the same check. `Succeeded`: the amount and the real fee (as a separate `FEE` transaction) go to `PROVIDER_CLEARING`, and any unused fee reserve returns to the salary balance. `Failed`: the amount and the fee return to the salary balance, and the user is emailed. `Reversed`: a new posting returns the amount; HePaid keeps the fee. Every move is conditional on the current status, so seeing an outcome twice changes nothing.
- **Status.** An execution is `PENDING` while any transfer awaits the bank, then `SUCCESSFUL` (everything succeeded), `PARTIALLY_COMPLETED` (some succeeded, some were skipped or failed) or `FAILED` (none succeeded). A summary email goes out once the status is final.
- **History:** `GET /split/executions` and `GET /split/executions/:id` give the allocation breakdown (requested and actual amounts, status, skip reason, transaction reference, transfer). `GET /split-rules/:id` shows each rule's recent allocations.
- **Tested against the real sandbox** (`test/split.e2e-spec.ts`): salary → automatic split → wallets credited and transfer pending → settled → `SUCCESSFUL`, with our ledger equal to HePaid's real wallet balance. Also covered: processing the same salary again creates nothing; Run Now with nothing to split is refused, and an `Idempotency-Key` replay doesn't run twice. Three failures come from the sandbox itself, and each releases the funds and emails the user: `validation_failed` (a transfer under ₦1) and `insufficient_balance` (money taken out of the HePaid wallet outside PaySplit), both refused at create; and a transfer the gateway accepts and later fails (two identical transfers to the same account in a row: the second ends `Failed`, "Duplicate request"). **Not exercised against the provider:** a transfer reversed by the bank after success, and `wallet_not_active` (the sandbox produces neither). They follow the same rules and code path.

## History, receipts, statements and dashboard

- **Transaction history:** `GET /transactions`, newest first and paginated. Filters: `group` (`all`, `wallets`, `transfers`: the history tabs), `type`, `status`, `direction` (`IN` salary and returned transfers, `OUT` transfers and fees, `INTERNAL` wallet moves), `walletId`, `beneficiaryId`, and `from`/`to` (Lagos days, inclusive). `q` searches the reference and description. Each item names its counterparty (wallet, beneficiary, salary sender). `GET /transactions/:reference` adds the split and rule that created it, the provider reference, the transfer (bank, masked account), the failure reason in plain words and what happens next. Another user's reference returns 404. A transfer whose outcome is unknown stays `PENDING`/`PROCESSING` and is never shown as failed.
- **Receipts:** `GET /transactions/:reference/receipt` returns JSON, and `?format=pdf` returns a one-page PDF (pdfkit). Receipts exist only for `SUCCESSFUL` transactions; anything else gets `422 receipt_unavailable`. The built-in PDF fonts have no naira sign, so PDFs write `NGN`.
- **Statements:** `GET /statements?from=&to=` covers the salary balance, or one wallet with `walletId`. It is built from ledger entries: the opening balance (entries before the period), each entry with a running balance, totals, and the closing balance (opening + credits - debits). The totals therefore reconcile with the ledger. `format=csv` downloads a CSV with amounts in naira. Text cells are protected against spreadsheet formulas. The period can be at most 366 days.
- **Dashboard:** `GET /dashboard` shows:
  - the salary account;
  - balances: unallocated salary, wallets, and money in transit to the bank;
  - this month and the last six months: salary received, to wallets, to beneficiaries, fees, returned;
  - the next expected salary date and, when a rule is active, the next expected split date (both labelled `expected`);
  - `canRunNow` with the reason when it is false;
  - the setup checklist, wallets, and the latest splits and transactions.

  All amounts come from one grouped ledger query. Moves into wallets are not income, and a transfer counts as sent only once the bank confirms it. `GET /dashboard/cash-flow?from=&to=&granularity=day|month` gives the same figures for any range (up to 92 days or 24 months) for the cash-flow chart.
- **Notification preferences:** `GET/PATCH /me/notification-preferences`. The design's Push / SMS / Email switches are stored (`channels`); only email is delivered (`deliveredChannels: ["email"]`), and `email: false` stops every optional email. Optional emails can also be turned off one by one: salary received, split summary, transfer receipt, failed or returned transfer. Security emails (verification and reset codes, password changed, identity result, sign-up attempt) are always sent. The check is in `NotificationsService.send`, so every sender respects it.
- **Tested against the real sandbox** (`test/history.e2e-spec.ts`): a real salary and an automatic split with one real transfer. Covers filters, detail, 404 for another user's data, JSON and PDF receipts, and statements and the dashboard equal to the ledger, both while the transfer is pending and after the bank confirms it. With the split summary turned off, the summary email is not sent but the transfer receipt is.

## Analytics

- `GET /analytics/summary?from=&to=` gives the four cards. **Total Confirmed Inflow:** salary received, number of payments, and the share already split. **Total Funds Distributed:** to wallets plus bank-confirmed transfers, and its ratio to the inflow. **Rule Execution Success:** settled allocations out of all finished ones, with held, skipped, failed and returned counts. **Monthly Target Attainment:** active rules paid this Lagos month, and wallets at their target.
- `GET /analytics/cash-flow?from=&to=&granularity=month|day` gives to-wallets against to-beneficiaries per period, the totals, the same totals for the equal period just before, and the percent change ("+18% from last month").
- Amounts come from the dashboard's ledger query, so both screens agree. The default range is the last 6 months; the maximum is 24 months or 92 days.

## Profile, security and notifications

- **Profile:** `PATCH /me/name`, `PATCH /me/profile` (country and phone), and `GET/PATCH /me/salary-income`: employer, monthly salary (kobo) and salary day, with the next expected salary date. Every customer has a short reference (`accountId`, e.g. `USER0000042`, the profile "Account ID") that admins can search by. The declared monthly salary can be previewed with `POST /split/preview {"basis": "DECLARED_SALARY"}`; `includeDrafts: true` also shows draft rules, so a plan can be checked before any rule is active.
- **Onboarding:** `GET /me/onboarding` gives the three "Complete Account Setup" steps (sign up, identity verification, setup checklist), the four checklist items (salary income, first wallet, first beneficiary, first rule), a percentage and the next step.
- **Password:** `PATCH /me/password` (customers and admins) needs the current password (a confirmation is optional), signs every device out, emails a confirmation and returns a new token pair for the current device. `passwordUpdatedAt` is on `GET /me`.
- **Signed-in devices:** each sign-in is a session with a device label read from the User-Agent at sign-in ("Chrome on macOS"). `GET /me/sessions` lists them and marks the current one; `DELETE /me/sessions/:id` signs one out; `POST /me/sessions/revoke-all` signs out everywhere. Refresh tokens stop working at once; access tokens expire within 15 minutes. `location` is always null: Cloud Run passes no location, and client IPs are not sent to a third-party lookup.
- **Notification feed:** `GET /notifications` (newest first, `status=all|unread|read`), `GET /notifications/unread-count`, `PATCH /notifications/:id/read` and `POST /notifications/read-all`. Salary received, split finished, transfer completed/failed/returned, identity result and password changed appear here even when the matching email is turned off. Each item says what to open (`TRANSACTION` by reference, or `SPLIT_EXECUTION`). Verification and reset codes are email only.

## Admin: customers, salary transactions and test pay-ins

All `/admin/*` routes need an admin token (`POST /admin/auth/signin`); customer tokens get `403 forbidden`. Admins are created with `npm run seed:admin`; there is no admin signup.

- **Overview:** `GET /admin/overview` counts customers, verified customers (with the verification rate), customers pending verification and customers eligible for a test pay-in, and lists the 5 newest customers and the 5 latest salaries. Confirmed customer salary and admin test salary are totalled separately, so test money never inflates real figures.
- **Customers:** `GET /admin/users` searches by name, email or customer reference (`q`) and filters by `kycStatus`, `verified` or `payinEligible`. Rows include the salary details, the masked salary account, total salary received and what arrived this cycle. `GET /admin/users/:id/transactions` is the customer's transaction history with the same filters as `/transactions`. Each row carries `payin.eligible` and, when false, the reason (`email_not_verified`, `identity_not_verified`, `no_salary_account`, `salary_account_not_active`). `GET /admin/users/:id` adds the header cards (`summary`: active wallets and their balance, beneficiaries and categories, active rules, salary day), KYC, the salary account, ledger balances, recent salary payments, wallets, masked beneficiaries, rules and recent splits. Each detail view is written to the audit log.
- **Salary transactions:** `GET /admin/salary-transactions` lists every confirmed salary across customers. Filters: customer, status, source (`EMPLOYER` or `ADMIN`), test flag and Lagos date range. `GET /admin/salary-transactions/:id` adds the pay-in that created it and the automatic split, allocation by allocation. `GET /admin/executions/:id` shows any split.
- **Test pay-ins:** `GET /admin/payins/preview?userId=&amount=` shows eligibility and how the customer's active rules would split the amount (moves nothing). `POST /admin/payins` (needs `Idempotency-Key`) credits the customer's real HePaid wallet from the organisation balance. It refuses an ineligible customer with `422 payin_not_eligible`. Nothing is recorded or split at submission. The credit goes through the same path as an employer salary: the poller detects it, the ledger records it as test salary (`source: ADMIN`, `isTest: true`), the customer is emailed and the rules split it. `GET /admin/payins` and `GET /admin/payins/:id` show the run with one `overallStatus`. It reads `AWAITING_CONFIRMATION` until the credit is confirmed, and `SUCCESSFUL` only once every transfer of the split is final. One automatic split runs per pay cycle, so a second pay-in in the same month is credited but shown as `NOT_SPLIT` with the reason. The customer can still use Run Now.
- **Safety:** a pay-in is created once per (admin, key). Reusing a key with a different customer or amount returns `422`. A HePaid refusal marks the run `FAILED` (`422 payin_rejected`). No answer returns `503` with the run left as submitting; retry with the same key. The HePaid reference is prefixed with `HEPAID_REF_PREFIX`. Pay-ins are capped at ₦10,000,000.
- **Profile:** `PATCH /admin/me` updates the first name, last name and phone (audited).
- **Reconciliation:** `GET /admin/reconciliation` (read-only) checks that every posting sums to zero, that cached balances equal their entries, and that customer balances equal −`PROVIDER_CLEARING`. It then compares each customer's ledger total (salary + wallets + money held for transfers) with the **real HePaid wallet balance** (available + in transit, read by our own wallet reference), and the sum of those wallets with −`PROVIDER_CLEARING`. A difference while a transfer is still with the bank is reported as `IN_FLIGHT`; anything else is `MISMATCH`, logged as an error, and never corrected automatically. `?userId=` checks one customer.
- **Tested against the real sandbox** (`test/admin.e2e-spec.ts`). Covers: role checks; an ineligible customer refused with its reason; a real pay-in confirmed, recorded as test salary and split, with the same key returning the same run; overview totals; a second pay-in in the same cycle shown as not split; and reconciliation showing the customer's ledger equal to their HePaid wallet to the kobo.

## Security

- **Secure by default:** a global JWT guard protects every route; public routes (sign-up and sign-in, health, the signed webhook and the cron tick with its secret) opt out explicitly. Roles (`ADMIN`) and verification tiers are checked on the server for every restricted action.
- **Ownership:** every customer query is scoped to the signed-in user; another user's record answers `404`.
- **Sessions:** argon2id passwords; 15-minute access tokens; refresh tokens rotated on every use and stored hashed, with reuse detection that revokes the session family. Users can see and end their sessions, and a password change or reset ends all of them. Verification and reset codes are hashed, expire in 15 minutes and allow 5 attempts. Sign-in and forgot-password answers don't reveal whether an email exists.
- **Input and output:** validation rejects unknown fields; responses never include password or token hashes, encrypted fields or raw provider payloads. NIN/BVN and bank account numbers are encrypted at rest (AES-256-GCM) and only returned masked; admin views mask them too.
- **Transport and abuse:** `helmet` headers, a CORS allow-list from `CORS_ORIGINS` (empty: no browser origins), rate limits (120 requests a minute per client; 5 a minute on sign-up, sign-in, codes, KYC and salary account setup; 20 on refresh and logout), and body size limits.
- **Webhooks:** `HePaid-Signature` HMAC-SHA256 over the raw body, constant-time comparison, rejected when older than 5 minutes; events are deduplicated.
- **Logs and audit:** structured logs carry no request bodies, headers or query strings, and redact tokens, passwords and identity numbers. The audit log records sign-ups, sign-ins, password resets and changes, devices signed out, refresh-token reuse, KYC results, salary account setup, rule changes, Run Now, transfers, admin sign-ins, admin pay-ins and admin views of a customer.
- **Secrets** live in Secret Manager and are read only by the service's own service account.

## Provider sandboxes

```bash
npm run spike:hepaid              # read-only HePaid checks
npm run spike:hepaid -- --write   # also creates a test wallet, credit and transfer
npm run spike:dojah               # Dojah NIN/BVN lookups, selfie match and liveness
```

The HePaid test key is shared with other teams, so every HePaid `reference` and `Idempotency-Key` starts with `HEPAID_REF_PREFIX`, and records are looked up only by our own reference.

**Sandbox limits that affect testing:**
- The Dojah sandbox approves every selfie (liveness and face match return a fixed pass), so the liveness failure and rejection paths are built to the rules above but cannot be triggered with real sandbox responses.
- All test users share Dojah's published sandbox NIN `70123456789` and BVN `22222222222`; these two numbers alone are exempt from the one-account-per-ID rule, and only while `DOJAH_BASE_URL` is the sandbox.
- **Only one bank account resolves in the HePaid sandbox:** Sterling (`232`) `0068687503` ("DAMILARE SAMUEL OGUNNAIKE"). Every sandbox and demo beneficiary uses it, which is why several beneficiaries may share one account number. Other numbers answer `422 account_not_resolved`.
- The end-to-end tests open one real HePaid sandbox wallet per run (prefixed reference). HePaid has no delete for wallets, so these stay in the shared sandbox.
- **Sandbox transfers are slow and shared.** A transfer can stay `Pending` from a few seconds to several minutes, so the split suite takes a while. The gateway also refuses a transfer that repeats a recent one (same account and amount) with "Duplicate request". Every candidate pays the same sandbox account, so use distinct amounts in demos.

## Deploy (Google Cloud Run)

The service runs in an existing GCP project; every resource is prefixed `paysplit-`.

| Resource | Name |
|---|---|
| Cloud Run service | `paysplit-api` (europe-west1, min 0, max 1 instance) |
| Service account | `paysplit-run-sa` (can read only the secrets below) |
| Secrets | `paysplit-database-url`, `paysplit-hepaid-secret-key`, `paysplit-jwt-access-secret`, `paysplit-resend-api-key`, `paysplit-field-encryption-key`, `paysplit-dojah-secret-key`, `paysplit-cron-secret` |
| Image repository | Artifact Registry `paysplit-images` (europe-west1) |
| Cloud Scheduler job | `paysplit-cron-tick` (europe-west1, every minute): `POST /api/v1/internal/cron/tick` with the `X-Cron-Secret` header |

Background jobs: Cloud Run gives the app CPU only during a request, so Cloud Scheduler calls the tick every minute (salary polling, automatic splits, transfer sending and reconciliation):

```bash
gcloud services enable cloudscheduler.googleapis.com --project $PROJECT
SECRET="$(gcloud secrets versions access latest --secret paysplit-cron-secret --project $PROJECT)"
gcloud scheduler jobs create http paysplit-cron-tick --project $PROJECT --location europe-west1 \
  --schedule "* * * * *" --time-zone Africa/Lagos --http-method POST --attempt-deadline 90s \
  --uri "https://<service-url>/api/v1/internal/cron/tick" \
  --headers "X-Cron-Secret=${SECRET},Content-Type=application/json" --message-body "{}"
```

One-time setup:

```bash
PROJECT=<gcp-project-id>
gcloud iam service-accounts create paysplit-run-sa --project $PROJECT
printf '%s' "$DATABASE_URL" | gcloud secrets create paysplit-database-url --project $PROJECT --data-file=-
printf '%s' "$HEPAID_SECRET_KEY" | gcloud secrets create paysplit-hepaid-secret-key --project $PROJECT --data-file=-
for s in paysplit-database-url paysplit-hepaid-secret-key; do
  gcloud secrets add-iam-policy-binding $s --project $PROJECT \
    --member serviceAccount:paysplit-run-sa@$PROJECT.iam.gserviceaccount.com \
    --role roles/secretmanager.secretAccessor
done
gcloud artifacts repositories create paysplit-images --project $PROJECT \
  --location europe-west1 --repository-format docker
```

Each release:

```bash
GCP_PROJECT_ID=<gcp-project-id> ./scripts/deploy.sh
```

`deploy.sh` first applies pending migrations to the production database (the URL is read from the `paysplit-database-url` secret and never printed; migrations are additive, so the running revision keeps working), then builds the image with Cloud Build, deploys it, and calls `/api/v1/health` on the new revision. `SKIP_MIGRATIONS=1` skips the migration step.

## Known limitations

**Sandbox behaviour (documented, not worked around with fake data):**
- HePaid webhooks can't be registered on the shared test key, so the poller (every minute) is the source of truth. The webhook endpoint is built and tested with signed requests, and switches on when `HEPAID_WEBHOOK_SECRET` is set.
- The Dojah sandbox passes every selfie, so the liveness failure paths can't be triggered with real responses. Only Sterling `232` / `0068687503` resolves in the HePaid sandbox, and sandbox account names come back truncated.
- Sandbox transfers can stay `Pending` from seconds to several minutes, so a split can show `PENDING` for a while. Bank reversals and `wallet_not_active` can't be produced; they follow the same tested code path.
- Test wallets can't be deleted in HePaid, so each e2e run leaves one prefixed sandbox wallet behind.

**Design limits at this scale:**
- One Cloud Run instance (`max-instances=1`): rate limiting and the bank-list cache are in memory. Scaling out would need a shared store.
- Every salary posting locks the single `PROVIDER_CLEARING` row, so postings are serialised. Fine at this scale; a sharded clearing account would remove the hot spot.
- The poller reads up to 4 pages of 50 movements per active account per tick on a rate limit shared with other HePaid users.
- A bank reversal after a transfer succeeded is noticed through the returned-withdrawal line on the wallet statement (read by the poller) or a webhook; settled transfers are not re-read on every tick, to spare the shared rate limit.
- The cron secret is stored in the Cloud Scheduler job's header; an OIDC-authenticated call would avoid it.
- A 1-minute tick keeps the Neon free-tier database awake; over a full month that exceeds the free compute hours.
- After a password reset, an access token issued in the same second stays valid for up to one second (JWT `iat` is in whole seconds); refresh tokens are revoked at once.

**Not built or partly built:**
- International users (`country_not_supported`); statements as PDF (CSV and JSON only).
- A failed salary-account setup is retried by the user (`POST /salary-account/retry`), not automatically. An admin pay-in left `SUBMITTING` after a `503` is resolved by retrying with the same key.
- Percentage rules may add up to more than 100%; the engine skips what can't be funded, but there is no warning yet.
- `npm audit` reports a high-severity issue in a dependency of the Prisma CLI (`effect`, used for config loading only, not on any request path); no Prisma 7 release fixes it yet.
- Malformed ids in a path answer `400` rather than `404`.
- Left to the design side, not in the API: two-factor authentication, the biometrics toggle (a device setting, client-side), avatar upload, account deletion, usernames, international KYC with document upload, the home "Transfer" one-off payment, rule "condition" and "mode", BVN OTP, card or bank linking, showing a beneficiary's full account number, a "Super Admin" role, suspending users, and admin deletion of users. "Add Money" shows the salary account details (`GET /salary-account`).
- Design differences kept on purpose: the Create Account screen has no password field, but the PRD requires one, so sign-up takes `password` and `confirmPassword`. The setup checklist says "Complete 5 steps" but draws four; the API has four.
- The notification feed starts with this release: earlier events were only emailed.
