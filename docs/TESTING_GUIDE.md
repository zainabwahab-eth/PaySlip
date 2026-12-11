# Testing the PaySplit API in Postman

Step-by-step instructions for trying each part of the API. Every section lists the exact values to use in the sandboxes.

## Getting started with Postman

1. **Import the collection.** In Postman choose **Import** and select `docs/postman/PaySplit.postman_collection.json`.
2. **Import an environment.** Import `docs/postman/PaySplit.production.postman_environment.json` (the live API) and, if you run the API on your machine, `docs/postman/PaySplit.local.postman_environment.json`.
3. **Pick the environment** in the top-right environment selector: *PaySplit Production* or *PaySplit Local*. Its `baseUrl` is used by every request.
   - Production: `https://paysplit-api-598920525559.europe-west1.run.app`
   - Local: `http://localhost:8080`
4. **Authentication** (from Task 1): the collection sends `Authorization: Bearer {{accessToken}}` on every request. Running the sign-in request saves `accessToken` and `refreshToken` automatically, so later requests just work.
5. **Reading responses:** every response is `{ "success": true, "data": … }` or `{ "success": false, "error": { "code", "message" } }`. Amounts are in **kobo**: `60000000` means ₦600,000.00.

If the collection is ever out of date, run `npm run docs:export` and import it again.

You can also try every endpoint in the browser at `{{baseUrl}}/docs`.

## Task 0: Health check

| Step | Request | Expect |
|---|---|---|
| 1 | **Health → Service health** (`GET {{baseUrl}}/api/v1/health`) | `200` with `data.status = "ok"` and `data.database = "up"` |
| 2 | Change the URL to `{{baseUrl}}/api/v1/does-not-exist` and send | `404` with `error.code = "not_found"` (the standard error envelope) |

No sandbox values are needed yet. The first request after the service has been idle can take a few seconds while Cloud Run starts an instance.

## Task 1: Accounts, email verification and sign-in

Use a real inbox you can read: the 6-digit codes arrive by email (sent through Resend) and expire after 15 minutes. Passwords need at least 8 characters with an uppercase letter, a lowercase letter and a digit, for example `Str0ngPass`.

| Step | Request | Body / action | Expect |
|---|---|---|---|
| 1 | **Auth → Create an account** | `firstName`, `lastName`, your `email`, `password` and `confirmPassword` = `Str0ngPass` | `202` and a generic message. An email with a 6-digit code arrives. |
| 2 | Send step 1 again with the same email | same body | `202` with the **identical** body: the API never reveals whether an email is registered. No new email within 60 seconds of the last code. |
| 3 | **Auth → Sign in (customers)** | your email and password | `403`, `error.code = "email_not_verified"` |
| 4 | **Auth → Verify email with the 6-digit code** | your email and a wrong code such as `000000` | `400`, `error.code = "invalid_code"`, `details.remainingAttempts = 4`. After 5 wrong tries the code is locked; request a new one. |
| 5 | **Auth → Verify email with the 6-digit code** | your email and the code from the email | `200` with `accessToken`, `refreshToken`. Postman saves both. |
| 6 | **Me → Current user** | (none) | `200` with your profile, `emailVerified: true`, `tier: "TIER_0"`, `kycStatus: "NOT_STARTED"` |
| 7 | Clear the Authorization header (Auth tab → No Auth) and resend step 6 | | `401`, `error.code = "unauthorized"` |
| 8 | **Admin: auth → Current administrator** with your customer token | | `403`, `error.code = "forbidden"` |
| 9 | **Auth → Get a new token pair** | body is prefilled with `{{refreshToken}}` | `200` with a new pair; Postman saves it. Copy the **old** refresh token before sending if you want to try step 10. |
| 10 | **Auth → Get a new token pair** with the old (already used) refresh token pasted in | | `401`, `error.code = "refresh_token_reused"`. The whole session is revoked, so the newest refresh token also stops working. Sign in again. |
| 11 | **Auth → Sign out** | prefilled with `{{refreshToken}}` | `200`. Refreshing with that token now gives `401`. |
| 12 | **Auth → Sign in (customers)** with a wrong password, then with an email that has no account | | Both `401` with the identical `error.code = "invalid_credentials"` body |
| 13 | **Auth → Request a password reset code** | your email (then try an unknown email) | `202` with the same message for both. A reset code arrives for your email. |
| 14 | **Auth → Set a new password with the reset code** | `email`, `code`, `newPassword` and `confirmPassword` = `N3wStr0ngPass` | `200`. A "password changed" email arrives. Every existing session is signed out: the old access token gets `401` on step 6. |
| 15 | **Auth → Sign in (customers)** with the new password | | `200` |
| 16 | Send **Sign in (customers)** with a wrong password 6 times within a minute | | the 6th answers `429`, `error.code = "rate_limited"` |

### Admin sign-in

There is no admin signup. Create the admin once with the seed script (from your machine, against the same database):

```bash
ADMIN_SEED_EMAIL=you@example.com ADMIN_SEED_PASSWORD='Adm1nPass!' npm run seed:admin
```

| Step | Request | Expect |
|---|---|---|
| 1 | **Admin: auth → Sign in (administrators)** with the seeded email and password | `200`; Postman saves the tokens |
| 2 | **Admin: auth → Current administrator** | `200` with `role: "ADMIN"` |
| 3 | **Auth → Sign in (customers)** with the admin credentials | `401`: each portal only accepts its own role |

## Task 2: Profile, identity verification (KYC) and salary account

Start signed in as a customer (Task 1). Verification runs against the real Dojah and HePaid sandboxes.

**Sandbox values**

| What | Value |
|---|---|
| Country / phone | `NG` / `08031234567` (any Nigerian mobile: 11 digits starting 07, 08 or 09) |
| NIN that verifies | `70123456789` |
| BVN that verifies | `22222222222` |
| NIN or BVN that is not found | any other 11 digits, e.g. `12345678901` |
| Selfie | already filled in on **KYC → Selfie liveness and face match** (`docs/postman/sandbox-selfie.jpg.b64`, a small noise JPEG). The Dojah sandbox passes every image, so any JPEG or PNG between 2 KB and 5 MB works. To use your own photo: `base64 -i photo.jpg \| pbcopy` and paste it as `selfieImage`. |

Every test user shares the same sandbox NIN and BVN. That is allowed only for these published sandbox numbers; any other ID number can be verified on just one account.

| Step | Request | Body / action | Expect |
|---|---|---|---|
| 1 | **Salary account → My salary account** | | `403`, `error.code = "kyc_required"`, `details.currentTier = "TIER_0"`, `requiredTier = "TIER_2"` |
| 2 | **KYC → Verification status** | | `200`, `status: "NOT_STARTED"`, `nextStep: "complete_profile"` |
| 3 | **KYC → Verify NIN or BVN (Nigeria)** | `{ "idType": "NIN", "idNumber": "70123456789" }` | `422 profile_incomplete` |
| 4 | **Me → Set country and phone** | `{ "country": "GB", "phone": "+447911123456" }`, then repeat step 3 | `200`, then `422 country_not_supported` (only Nigeria is supported) |
| 5 | **Me → Set country and phone** | `{ "country": "NG", "phone": "0603123456" }` | `400 validation_failed` (not a Nigerian mobile) |
| 6 | **Me → Set country and phone** | `{ "country": "NG", "phone": "08031234567" }` | `200`, `phone: "+2348031234567"` |
| 7 | **Me → Set expected salary day** | `{ "expectedSalaryDay": 31 }` | `200` with `nextExpectedSalaryDate` (in a 30-day month or February it falls on the last day) and `isEstimate: true` |
| 8 | **Me → Next expected salary date** | | Same values as step 7 |
| 9 | **KYC → Selfie liveness and face match** | (prefilled) | `409 kyc_step_not_available`, `details.nextStep = "submit_identity"` |
| 10 | **KYC → Verify NIN or BVN (Nigeria)** | `{ "idType": "NIN", "idNumber": "12345678901" }` | `422 identity_not_found`; status becomes `ACTION_REQUIRED` |
| 11 | **KYC → Verify NIN or BVN (Nigeria)** | `{ "idType": "NIN", "idNumber": "70123456789" }` (or BVN `22222222222`) | `200`, `status: "IN_PROGRESS"`, `tier: "TIER_1"`, `idNumberMasked: "*******6789"`, `nextStep: "submit_liveness"` |
| 12 | Repeat step 11 | | `409 kyc_step_not_available`: completed steps are not repeated |
| 13 | **Salary account → My salary account** | | Still `403 kyc_required` (`TIER_1` is not enough) |
| 14 | **KYC → Selfie liveness and face match** with `selfieImage` set to `"aGVsbG8="` | | `422 invalid_image` (`details.reason = "too_small"`); this does not use an attempt |
| 15 | **KYC → Selfie liveness and face match** | (prefilled) | `200`, `status: "APPROVED"`, `tier: "TIER_2"`, and `salaryAccount` with `status: "ACTIVE"`, bank name, a 10-digit account number and account name. An "Identity verified" email arrives. Takes about 5 seconds (two Dojah checks and the HePaid account). |
| 16 | **Salary account → My salary account** | | `200`, the same account. `accounts` lists every number that pays into it (Sterling and Wema in the sandbox) |
| 17 | **Me → Current user** | | `kycStatus: "APPROVED"`, `tier: "TIER_2"` |
| 18 | **Salary account → Retry salary account setup** | | `409 salary_account_not_retryable` (it is already active) |
| 19 | **KYC → Verify NIN or BVN (Nigeria)** | any body | `409 kyc_already_approved` |
| 20 | **Me → Set country and phone** | `{ "country": "GB", "phone": "+447911123456" }` | `409`: the country can't change after the ID is verified |

**Sandbox notes**
- The account name comes back shortened (for example `Smo` for "Smoke Kyc"). The HePaid sandbox gateway does this; it is not a PaySplit bug.
- Dojah's sandbox approves every selfie, so a failed liveness check (`422 liveness_failed` with `reason` and `attemptsRemaining`, then `REJECTED` after 5 failures) cannot be shown with sandbox responses.

## Task 3: Ledger, background jobs and salary intake (local)

Task 3 is tested **locally** (the live service is updated again with Task 5). Run the API on your machine and pick the *PaySplit Local* environment in Postman:

```bash
npm run start:dev                 # http://localhost:8080
```

Incoming salary is detected by a background job. In production Cloud Scheduler calls the tick every minute; locally you trigger it yourself with `npm run jobs:tick`. There are no new customer endpoints in this task (transaction lists and the dashboard come in Task 6), so results are checked in the tick output, your inbox and the database (`npx prisma studio`).

**You need** a customer who completed Task 2 (KYC `APPROVED`, salary account `ACTIVE`), signed in with an email inbox you can read.

| Step | Action | Expect |
|---|---|---|
| 1 | `npm run sandbox:credit -- <your email> 15000000` | `Credited 15000000 kobo …`. This pays ₦150,000.00 into your salary account from the HePaid sandbox's organisation balance (a real HePaid credit, the same call the admin pay-in will use). |
| 2 | `npm run jobs:tick` | `200` with `enqueued: ["POLL_SALARY_CREDITS"]` and `succeeded ≥ 1`. The poller reads your account's statement and records the credit. |
| 3 | `npm run jobs:tick` again | The "salary received" follow-up job runs: a **"Salary received: ₦150,000.00"** email arrives. |
| 4 | `npm run jobs:tick` a few more times | Nothing new: the credit is recorded once and the email is sent once. |
| 5 | In Prisma Studio: `SalaryPayment` | One row: `amount 15000000`, `source POLL`, `status PROCESSED`, `payCycle` = this month. |
| 6 | `Transaction` | One `SALARY_IN`, `SUCCESSFUL`, with a reference like `PS20261211…`. |
| 7 | `LedgerAccount` | `user:<your id>:salary` has `balance 15000000`; `system:provider_clearing` went down by the same amount. Every posting's `LedgerEntry` amounts sum to 0. |
| 8 | Postman: `POST {{baseUrl}}/api/v1/internal/cron/tick` without an `X-Cron-Secret` header | `401 unauthorized` (the tick is not public and not in the API docs). |
| 9 | Postman: `POST {{baseUrl}}/api/v1/webhooks/hepaid` with any body | `404` while `HEPAID_WEBHOOK_SECRET` is empty (webhooks are off; polling is the source of truth). With a secret set, an unsigned or wrongly signed body gets `400 invalid_signature`. |

The webhook path, duplicate deliveries, the ledger guards and the `Idempotency-Key` behaviour are covered by the end-to-end tests (`npm run test:e2e`), because HePaid can't send webhooks to us from the shared sandbox and no customer money endpoint exists yet.

## Task 4: Wallets, beneficiaries and split rules (local)

Task 4 is also tested **locally** (`npm run start:dev`, *PaySplit Local* environment). The requests are in the **Wallets**, **Beneficiaries** and **Split rules** folders. Created ids are saved automatically into `walletId`, `beneficiaryId` and `ruleId`, so run the requests in this order. Amounts are integer **kobo** (`10000000` = ₦100,000.00) and percentages are **basis points** (`1000` = 10%).

**You need** a signed-in customer. Wallets, beneficiaries and draft rules only need a verified email; activating a rule needs a Task 2 customer (`TIER_2`).

| Step | Request | Expect |
|---|---|---|
| 1 | `POST /wallets` | `201`, `balance 0`, `targetProgressPercent 0`, `linkedRule null`. |
| 2 | `GET /wallets`, then `GET /wallets/{{walletId}}` | The wallet; details add `totalAllocated 0`, `pendingAmount 0`, `recentActivity []`. |
| 3 | `PATCH /wallets/{{walletId}}` | `200` with the new target. Send `"targetAmount": null` to remove it. |
| 4 | `GET /banks` | About 370 banks, including `232` Sterling bank. |
| 5 | `POST /beneficiaries/resolve` with `232` / `0068687503` | `200`, `accountName` `DAMILARE SAMUEL OGUNNAIKE`. Try `058` / `0123456789`: `422 account_not_resolved`. Try bank `999`: `422 bank_not_supported`. |
| 6 | `POST /beneficiaries` | `201`, `accountNumberMasked` `******7503` (the full number is never returned). **Sandbox: only Sterling `232` / `0068687503` resolves**, so use it for every beneficiary; several may share it. |
| 7 | `GET /beneficiaries/{{beneficiaryId}}` | Masked account, `linkedRule null`, `totalSent 0`, `recentTransfers []`. |
| 8 | `POST /split-rules` | `201` `DRAFT` rule for the beneficiary, `willRun false`, `blockers` include `draft`. Send it again: `409 rule_exists_for_destination` with `details.ruleId`. |
| 9 | `POST /split-rules/{{ruleId}}/activate` (`"confirm": true`) | As a `TIER_0`/`TIER_1` customer: `403 kyc_required` with the next step. As a `TIER_2` customer: `200`, `ACTIVE`, `willRun true`. Without `confirm: true`: `400`. |
| 10 | `PATCH /split-rules/{{ruleId}}` (`priority 2`, `confirm true`) | `200`. Without `confirm` on an active rule: `422 confirmation_required`. |
| 11 | `POST …/pause`, then `…/resume` | `PAUSED` (`blockers: ["paused"]`), then `ACTIVE` again. |
| 12 | `GET /split-rules?status=active` (also `paused`, `draft`, `all`) | Rules in execution order: priority, then oldest first. |
| 13 | `DELETE /split-rules/{{ruleId}}` | `204`. The destination can now get a new rule. |
| 14 | `DELETE /beneficiaries/{{beneficiaryId}}` and `DELETE /wallets/{{walletId}}` | `204`; a beneficiary's or wallet's rule is deleted with it. A wallet holding money gets `409 wallet_not_empty` (wallets get money from splits in Task 5). |
| 15 | Ownership | Sign in as a second customer and open the first customer's `/wallets/{id}`, `/beneficiaries/{id}` or `/split-rules/{id}`: `404`. |

Not testable yet: wallet balances and activity, beneficiary transfers and rule history stay empty until the split engine runs (Task 5).

