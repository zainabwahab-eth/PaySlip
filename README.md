# PaySplit API

Backend for PaySplit: it routes a user's incoming salary into savings Wallets and external Beneficiaries according to split rules the user defines, and keeps an auditable double-entry record of every movement.

- **Live API:** https://paysplit-api-598920525559.europe-west1.run.app
- **Swagger UI:** https://paysplit-api-598920525559.europe-west1.run.app/docs (JSON at `/docs-json`)
- **OpenAPI file:** [`docs/openapi.json`](docs/openapi.json)
- **Postman:** [`docs/postman/`](docs/postman) (collection plus Local and Production environments), walkthrough in [`docs/TESTING_GUIDE.md`](docs/TESTING_GUIDE.md)
- **Provider findings:** [`docs/provider-notes.md`](docs/provider-notes.md)

> Status: platform, deployment and accounts (signup, email verification, sign-in, sessions, password reset, admin sign-in) are live. Feature modules are added task by task; the API reference above always reflects what is deployed.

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
  config/        validated environment (the app refuses to start on bad config)
  prisma/        Prisma client (node-postgres driver adapter)
  common/        response envelope, error codes, exception filter, validation, logging
  health/        GET /api/v1/health
  docs/          OpenAPI + Postman export
prisma/          schema and migrations
scripts/         provider spikes, deploy script
test/            end-to-end tests (Supertest)
docs/            OpenAPI, Postman, testing guide, provider notes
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
npm run test:e2e     # end-to-end tests: real database, real Resend sends to its delivered@resend.dev test inbox
npm run lint         # oxlint
npm run typecheck
npm run build
```

## API docs and Postman

```bash
npm run docs:export
```

This writes `docs/openapi.json` and regenerates `docs/postman/PaySplit.postman_collection.json` plus Local and Production environment files. The collection uses a `baseUrl` variable and bearer auth `{{accessToken}}`; sign-in, email verification and refresh save the tokens automatically.

## Provider sandboxes

```bash
npm run spike:hepaid              # read-only HePaid checks
npm run spike:hepaid -- --write   # also creates a test wallet, credit and transfer
npm run spike:dojah               # Dojah NIN/BVN lookups and selfie verification
```

The HePaid test key is shared with other teams, so every HePaid `reference` and `Idempotency-Key` starts with `HEPAID_REF_PREFIX`, and records are looked up only by our own reference.

## Deploy (Google Cloud Run)

The service runs in an existing GCP project; every resource is prefixed `paysplit-`.

| Resource | Name |
|---|---|
| Cloud Run service | `paysplit-api` (europe-west1, min 0, max 1 instance) |
| Service account | `paysplit-run-sa` (can read only the two secrets below) |
| Secrets | `paysplit-database-url`, `paysplit-hepaid-secret-key` |
| Image repository | Artifact Registry `paysplit-images` (europe-west1) |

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
npm run db:deploy                              # migrations run from your machine, not on container start
GCP_PROJECT_ID=<gcp-project-id> ./scripts/deploy.sh
```

`deploy.sh` builds the image with Cloud Build, deploys it, and calls `/api/v1/health` on the new revision.
