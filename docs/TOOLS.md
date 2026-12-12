# Tool choices and why

I had a short deadline and a product that moves money, so every choice came down to one question: *what lets me build this correctly, quickly, and with the fewest moving parts?* The brief asked for a smaller, correct API over a large, broken one, and that's what I aimed for.

## Language and framework: TypeScript + NestJS

TypeScript and NestJS are what I work with mostly, so I could spend my time on getting the money logic right instead of learning a new stack.

NestJS also fits this kind of project well. Each part of the app (auth, KYC, ledger, split engine, admin) lives in its own module. Guards let me make every route protected by default and declare roles and verification tiers per route, so security isn't something I could forget on one endpoint. DTOs validate every input. And `@nestjs/swagger` generates the API documentation straight from the code, so the docs can't drift away from what the API actually does.

## Database: PostgreSQL (on Neon) + Prisma

A money app needs a database that can guarantee correctness, so I chose PostgreSQL. A lot of the safety lives in the database itself rather than only in code:

- unique constraints stop the same salary being recorded or split twice, and the same transfer being sent twice
- row locks (`SELECT … FOR UPDATE`) stop two processes spending the same balance at the same time
- check constraints keep user balances from ever going negative
- triggers stop anyone editing or deleting past ledger entries

I hosted it on **Neon** because the free tier doesn't expire, and I put it in Frankfurt, close to the Cloud Run server, so queries are fast.

I used **Prisma** for typed queries and migrations. It handles big integers well, which matters because every amount is stored in kobo. Where I needed full control (locking rows, claiming jobs, the grouped ledger queries) I wrote raw SQL.

## Background jobs: a Postgres table + Cloud Scheduler

Salary has to be detected, split and transferred in the background. The usual answer is a queue like Redis with BullMQ, but Cloud Run only gives an app CPU while it's handling a request, so a worker running in the background wouldn't be reliable there.

So I kept it simple: each job is a row in a `Job` table, and Cloud Scheduler calls a protected endpoint every minute to process the jobs that are due. Jobs are claimed with `FOR UPDATE SKIP LOCKED`, so two runs never pick up the same job, and they retry with backoff when something fails. A job is saved in the same database transaction as the money movement it belongs to, so neither can exist without the other. It also means one less service to set up, secure and pay for.

## Payments: HePaid (test mode)

HePaid was the gateway provided in the brief, so I used it. Each user gets a **HePaid wallet** with its own bank account number, which is their salary account. Transfers to beneficiaries go out from that wallet after HePaid confirms the account name. For the demo, the admin "test salary" credits the user's real HePaid wallet, so the salary goes through exactly the same path a real one would.

HePaid sits behind a `PaymentProvider` interface, so another gateway could replace it without touching the split engine.

The HePaid test key is **shared by every candidate**, which shaped a few decisions:

- Every reference and idempotency key I send starts with my own prefix, so they never clash with anyone else's.
- I only ever look records up by my own reference, never through "list everything" endpoints that would show other candidates' data.
- I never send the user's phone number when creating a wallet. If it matched a HePaid app user, that person could take control of withdrawals.
- **I couldn't register a webhook**, because the console belongs to the assessor. Instead, a poller checks each salary account every minute and records each credit exactly once. Checking with the provider like this is also how fintechs reconcile when webhooks get lost. I still built the webhook endpoint with signature verification, so it can be switched on with a webhook secret.

**Why the internal Wallets aren't separate HePaid wallets:** HePaid allows one open wallet per customer, and moving real money between wallets for every "Savings" or "Rent" pot would add fees, delays and more ways to fail. So the money stays in the user's one HePaid wallet, and my ledger records which part belongs to which Wallet. An admin reconciliation endpoint proves it adds up: each user's ledger total matches their real HePaid balance to the kobo.

## Identity (KYC): Dojah (sandbox)

The brief asks Nigerian candidates for NIN/BVN plus a liveness check, and Dojah covers both: an ID lookup, then a selfie compared with the ID photo plus a liveness check. I didn't just trust a "pass" flag; PaySplit applies its own minimum scores to Dojah's results. The sandbox has fixed test numbers, which made the full flow testable end to end.

I also looked at Smile ID, but its sandbox only unlocks NIN and BVN after funding a wallet, so it wasn't practical for this.

## Authentication: built myself

I built auth myself, with argon2 password hashing, short-lived JWT access tokens (15 minutes) and refresh tokens that rotate on every use. For a money app I wanted full control over the details: refresh tokens are stored hashed, and if an old one is ever reused (a sign that it was stolen), the whole session is signed out. Verification and reset codes are hashed, expire, and limit attempts. Sign-in and password reset never reveal whether an email has an account. A hosted auth service would have meant another dependency, plan limits and less control. The only external part is email delivery.

## Email: Resend

Simple API, a free tier, and I already had a verified domain on it. It sends verification and reset codes, salary-received and split summaries, receipts and failure notices.

## Hosting: Google Cloud Run

I deploy most of my projects on Cloud Run, so I knew it well. It has a free tier, HTTPS out of the box, and scales to zero when idle. I limited it to one instance, which keeps the in-memory rate limiter consistent. Secrets live in **Secret Manager**, readable only by the service's own account, and **Cloud Scheduler** runs the one-minute job tick.

## Security tools

- **helmet** for safe HTTP headers, and a **CORS** allow-list
- **@nestjs/throttler** for rate limits, stricter on sign-in, sign-up, codes and KYC
- **class-validator** to validate every input and reject unknown fields
- **Node's crypto module** to encrypt NIN/BVN and account numbers (AES-256-GCM) and verify webhook signatures
- **pino** for structured logs, with tokens, passwords and ID numbers redacted

## Docs and testing

- **Swagger / OpenAPI**, generated from the code, at `/docs`. This is the contract the web and mobile teams build from.
- **Postman**, generated from the same OpenAPI file, with tokens and IDs saved automatically so the main flow runs without copying values.
- **Vitest + Supertest.** Unit tests cover the parts where a bug would cost money: the split calculation (including the PRD's worked examples), rounding, statuses and reconciliation. End-to-end tests run the real flows against the real HePaid and Dojah sandboxes, and check that my ledger matches HePaid's actual balance.
- **pdfkit** for PDF receipts.
