# Tools and why

Each tool, sandbox and platform used to build PaySplit's backend, and why it was chosen. The rule behind every choice was the brief's own: a smaller, correct, well-built API over a large, broken one. Money correctness came first.

## Language and framework

| Tool | Why |
|---|---|
| **TypeScript** | Types catch money and status mistakes at compile time (amounts are `bigint` kobo end to end, statuses are unions), and it is the stack I work in daily, so time went into correctness, not learning. |
| **NestJS 12** | Modules keep each domain (auth, KYC, ledger, split engine, admin…) separate. Global guards make every route authenticated unless it opts out, and roles and verification tiers are declared per route with decorators. Pipes and DTOs validate every input, and `@nestjs/swagger` builds the OpenAPI spec from the same code, so the docs can't drift from the API. |

## Data

| Tool | Why |
|---|---|
| **PostgreSQL** | A ledger needs ACID transactions, unique constraints and row locks. Double-spend and double-split protection lives in the database itself: unique indexes on provider references, one automatic split per pay cycle and per salary payment, `SELECT … FOR UPDATE` on the balance being spent, `CHECK` constraints that keep customer balances non-negative, and triggers that make ledger entries append-only. |
| **Neon** (free tier, Frankfurt) | Managed Postgres that doesn't expire and resumes by itself after idling. It sits in Frankfurt, about 13 ms from Cloud Run in Belgium. |
| **Prisma 7** (node-postgres adapter) | A typed client and versioned SQL migrations, with native `BigInt` for money. Raw SQL is used where it matters: row locks, `SKIP LOCKED` job claiming, and the grouped ledger queries behind the dashboard and reconciliation. Migrations are additive so a running revision keeps working while the next one deploys. |

## Background work

| Tool | Why |
|---|---|
| **A Postgres `Job` table + Cloud Scheduler** (no Redis, no queue service) | Cloud Run gives a container CPU only while it is handling a request, so a long-running queue worker is unreliable there. Jobs are rows claimed with `FOR UPDATE SKIP LOCKED`, retried with exponential backoff, and processed when Cloud Scheduler calls a secret-protected tick endpoint every minute. A job and the money movement it belongs to commit in the same transaction, so neither can exist without the other. It also means one less service to run, pay for and secure. |

## Providers (all real sandboxes; nothing in the running service is mocked)

| Tool | Why |
|---|---|
| **HePaid** (test mode) — payments | The gateway named in the brief. Each customer gets a HePaid **wallet** with its own bank account number: that is their salary account. Transfers to beneficiaries leave from that wallet after HePaid's name enquiry, and the organisation-balance credit powers the admin test pay-in. HePaid sits behind a `PaymentProvider` interface, so another gateway could replace it without touching the split engine. |
| **Dojah** (sandbox) — identity | Covers what Nigerian onboarding needs: NIN or BVN lookup, then a selfie matched against the ID photo plus a liveness check. PaySplit applies its own thresholds to Dojah's scores rather than trusting a pass flag. Deterministic sandbox test numbers made the flow testable end to end. |
| **Resend** — email | A simple API and a free tier. It sends verification and reset codes, salary-received and split summaries, receipts and failure notices from a verified domain. The e2e tests send to Resend's `delivered@resend.dev` test inbox. |

### How the shared HePaid key shaped the design

The HePaid test key is shared by every candidate on the same organisation. That decided several things:

- **Every HePaid reference and `Idempotency-Key` starts with a private prefix** (`HEPAID_REF_PREFIX`), followed by our own id. HePaid scopes idempotency keys to the whole organisation, so an unprefixed key could collide with someone else's.
- **Records are only ever looked up by our own reference**, never through list-all endpoints, which would expose other candidates' data and could mix it with ours.
- **The customer's phone number is never sent when a wallet is created.** A phone matching a HePaid app user would let that person take control of withdrawals.
- **Webhooks can't be registered** (the console belongs to the assessor), so a **poller** is the source of truth. Every minute it reads each active salary account's movements by our own reference and records each credit exactly once, keyed by the provider reference. The signed webhook endpoint is built, verifies `HePaid-Signature` over the raw body, and feeds the same idempotent handler. It switches on as soon as a webhook secret is configured. Transfer outcomes are always confirmed with `GET /transfers/{ref}`; webhooks and statement lines only trigger that read.

### Internal Wallets are ledger-only

HePaid allows one open wallet per customer per currency, and moving money between real wallets for every "Savings" or "Rent" pot would add fees, latency and failure modes for no benefit. So the money stays in the customer's one HePaid wallet, and PaySplit's **double-entry ledger** records which part belongs to which Wallet: each Wallet is a `USER_WALLET` ledger account. `GET /admin/reconciliation` proves the model holds. For each customer, the ledger total (unallocated salary + Wallets + money held for transfers) must equal the real HePaid wallet balance, and the sum of all customers must equal the clearing account that mirrors HePaid.

### Sandbox limits

- **Only one bank account resolves in HePaid's sandbox:** Sterling (`232`) `0068687503`. Every demo and test beneficiary uses it, which is why several beneficiaries can share one account number.
- **Dojah's sandbox passes every selfie**, so liveness failures follow PaySplit's rules but can't be triggered with real responses.
- **Transfers can stay `Pending` from seconds to several minutes**, and the gateway refuses a transfer that repeats a recent one ("Duplicate request"). That second behaviour is used in the tests as a real failed-after-pending case.

## Authentication

| Tool | Why |
|---|---|
| **Built in-house** with `argon2` (argon2id), JWT access tokens (15 min) and rotating refresh tokens | Full control over flows that matter for a money app: refresh tokens are stored hashed and rotated on every use. Reusing an old one revokes the whole session family. Codes are hashed, expire and are attempt-limited, and sign-in and password reset never reveal whether an email exists. A hosted auth service would have added an external dependency, plan limits and less control. The only external piece is email delivery (Resend). |

## Security

| Tool | Why |
|---|---|
| `helmet`, CORS allow-list | Safe HTTP headers; browsers only from configured origins. |
| `@nestjs/throttler` | A global rate limit plus strict limits on sign-up, sign-in, codes, KYC and salary account setup. |
| `class-validator` / `class-transformer` | Every input is validated, and unknown fields are rejected. |
| Node `crypto` | AES-256-GCM field encryption for NIN/BVN and bank account numbers, keyed hashes for duplicate detection, HMAC-SHA256 webhook verification, constant-time comparisons. |
| `nestjs-pino` | Structured JSON logs (read by Cloud Logging) with redaction of tokens, passwords and identity numbers. Request bodies and query strings are never logged. |

## Hosting and delivery

| Tool | Why |
|---|---|
| **Google Cloud Run** (europe-west1, max one instance) | A free tier, HTTPS, scale-to-zero, and close to HePaid's test server. One instance keeps the in-memory rate limiter and bank cache consistent. |
| **Cloud Build + Artifact Registry** | Builds the Docker image from the repository. The runtime image has production dependencies only and runs as a non-root user. |
| **Secret Manager** | Every secret (database URL, provider keys, JWT and encryption keys, cron secret) is read only by the service's own service account. |
| **Cloud Scheduler** | The one-minute tick that drives background jobs. |

## Documentation and testing

| Tool | Why |
|---|---|
| **Swagger / OpenAPI** (`@nestjs/swagger`) | Swagger UI at `/docs` for trying every endpoint. `docs/openapi.json` is the contract the web and mobile teams build from. |
| **Postman** (generated with `openapi-to-postmanv2`) | Generated from the same OpenAPI file, then post-processed: tokens and created ids are saved automatically, and money requests get a fresh `Idempotency-Key`. A team can run the main flow without copying values by hand. |
| **Vitest + Supertest** | Unit tests on the pure parts where a bug costs money: the split calculation, including the PRD's worked examples, rounding, statuses, reconciliation and statement maths. End-to-end tests run the real flows against the real HePaid and Dojah sandboxes and a real database, and assert that the ledger equals HePaid's actual wallet balance. |
| **oxlint**, Prettier | Fast, type-aware linting and consistent formatting; the NestJS 12 starter ships with them. |
| **pdfkit** | Lightweight PDF receipts. |
