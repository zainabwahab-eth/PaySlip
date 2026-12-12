# Testing the PaySplit API in Postman

Step-by-step instructions for trying each part of the API. Every section lists the exact values to use in the sandboxes.

## Getting started with Postman

1. **Import the collection.** In Postman choose **Import** and select `docs/postman/PaySplit.postman_collection.json`.
2. **Import an environment.** Import `docs/postman/PaySplit.production.postman_environment.json` (the live API) and, if you run the API on your machine, `docs/postman/PaySplit.local.postman_environment.json`.
3. **Pick the environment** in the top-right environment selector: *PaySplit Production* or *PaySplit Local*. Its `baseUrl` is used by every request.
   - Production: `https://paysplit-api-598920525559.europe-west1.run.app`
   - Local: `http://localhost:8080`
4. **Authentication:** the collection sends `Authorization: Bearer {{accessToken}}` on every request. Running the sign-in request saves `accessToken` and `refreshToken` automatically, so later requests just work.
5. **Reading responses:** every response is `{ "success": true, "data": … }` or `{ "success": false, "error": { "code", "message", "details"? } }`. Amounts are in **kobo**: `60000000` means ₦600,000.00.

If the collection is ever out of date, run `npm run docs:export` and import it again.

You can also try every endpoint in the browser at `{{baseUrl}}/docs`.

## Health check

| Step | Request | Expect |
|---|---|---|
| 1 | **Health → Service health** (`GET {{baseUrl}}/api/v1/health`) | `200` with `data.status = "ok"` and `data.database = "up"` |
| 2 | Change the URL to `{{baseUrl}}/api/v1/does-not-exist` and send | `404` with `error.code = "not_found"` (the standard error envelope) |

No sandbox values are needed yet. The first request after the service has been idle can take a few seconds while Cloud Run starts an instance.

## Accounts, email verification and sign-in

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
ADMIN_SEED_EMAIL=you@example.com ADMIN_SEED_PASSWORD='<choose-a-strong-password>' npm run seed:admin
```

| Step | Request | Expect |
|---|---|---|
| 1 | **Admin: auth → Sign in (administrators)** with the seeded email and password | `200`; Postman saves the tokens |
| 2 | **Admin: auth → Current administrator** | `200` with `role: "ADMIN"` |
| 3 | **Auth → Sign in (customers)** with the admin credentials | `401`: each portal only accepts its own role |

## Profile, identity verification (KYC) and salary account

Start signed in as a verified customer. Verification runs against the real Dojah and HePaid sandboxes.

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

## Ledger, background jobs and salary intake (local)

These steps use scripts that run on your machine against your own database, so run the API locally and pick the *PaySplit Local* environment in Postman:

```bash
npm run start:dev                 # http://localhost:8080
```

Incoming salary is detected by a background job. In production Cloud Scheduler calls the tick every minute; locally you trigger it yourself with `npm run jobs:tick`. Results are checked in the tick output, your inbox and the database (`npx prisma studio`).

**You need** a customer with KYC `APPROVED` and salary account `ACTIVE`, signed in with an email inbox you can read.

| Step | Action | Expect |
|---|---|---|
| 1 | `npm run sandbox:credit -- <your email> 15000000` | `Credited 15000000 kobo …`. This pays ₦150,000.00 into your salary account from the HePaid sandbox's organisation balance (a real HePaid credit, the same call the admin pay-in uses). |
| 2 | `npm run jobs:tick` | `200` with `enqueued: ["POLL_SALARY_CREDITS"]` and `succeeded ≥ 1`. The poller reads your account's statement and records the credit. |
| 3 | `npm run jobs:tick` again | The "salary received" follow-up job runs: a **"Salary received: ₦150,000.00"** email arrives. |
| 4 | `npm run jobs:tick` a few more times | Nothing new: the credit is recorded once and the email is sent once. |
| 5 | In Prisma Studio: `SalaryPayment` | One row: `amount 15000000`, `source POLL`, `status PROCESSED`, `payCycle` = this month. |
| 6 | `Transaction` | One `SALARY_IN`, `SUCCESSFUL`, with a reference like `PS20261211…`. |
| 7 | `LedgerAccount` | `user:<your id>:salary` has `balance 15000000`; `system:provider_clearing` went down by the same amount. Every posting's `LedgerEntry` amounts sum to 0. |
| 8 | Postman: `POST {{baseUrl}}/api/v1/internal/cron/tick` without an `X-Cron-Secret` header | `401 unauthorized` (the tick is not public and not in the API docs). |
| 9 | Postman: `POST {{baseUrl}}/api/v1/webhooks/hepaid` with any body | `404` while `HEPAID_WEBHOOK_SECRET` is empty (webhooks are off; polling is the source of truth). With a secret set, an unsigned or wrongly signed body gets `400 invalid_signature`. |

The webhook path, duplicate deliveries, the ledger guards and the `Idempotency-Key` behaviour are covered by the end-to-end tests (`npm run test:e2e`), because HePaid can't send webhooks to us from the shared sandbox.

## Wallets, beneficiaries and split rules

Use the *PaySplit Production* environment (or *Local* with `npm run start:dev`). The requests are in the **Wallets**, **Beneficiaries** and **Split rules** folders. Created ids are saved automatically into `walletId`, `beneficiaryId` and `ruleId`, so run the requests in this order. Amounts are integer **kobo** (`10000000` = ₦100,000.00) and percentages are **basis points** (`1000` = 10%).

**You need** a signed-in customer. Wallets, beneficiaries and draft rules only need a verified email; activating a rule needs a `TIER_2` customer (KYC approved).

| Step | Request | Expect |
|---|---|---|
| 1 | `POST /wallets` | `201`, `balance 0`, `targetProgressPercent 0`, `linkedRule null`. |
| 2 | `GET /wallets`, then `GET /wallets/{{walletId}}` | The wallet; details add `totalAllocated 0`, `pendingAmount 0`, `recentActivity []`. |
| 3 | `PATCH /wallets/{{walletId}}` | `200` with the new target. Send `"targetAmount": null` to remove it. |
| 4 | `GET /banks` | About 370 banks, including `232` Sterling bank. |
| 5 | `POST /beneficiaries/resolve` with `232` / `0068687503` | `200`, `accountName` `DAMILARE SAMUEL OGUNNAIKE`. Try `058` / `0123456789`: `422 account_not_resolved`. Try bank `999`: `422 bank_not_supported`. |
| 6 | `POST /beneficiaries` | `201`, `accountNumberMasked` `******7503` (the full number is never returned). **Sandbox: only Sterling `232` / `0068687503` resolves**, so use it for every beneficiary; several may share it. |
| 7 | `GET /beneficiaries/{{beneficiaryId}}` | Masked account, `linkedRule null`, `totalSent 0`, `recentTransfers []`. |
| 8 | `POST /split-rules` with `activate` and `confirm` removed from the body | `201` `DRAFT` rule for the beneficiary, `willRun false`, `blockers` include `draft`. Send it again: `409 rule_exists_for_destination` with `details.ruleId`. |
| 9 | `POST /split-rules/{{ruleId}}/activate` (`"confirm": true`) | As a `TIER_0`/`TIER_1` customer: `403 kyc_required` with the next step. As a `TIER_2` customer: `200`, `ACTIVE`, `willRun true`. Without `confirm: true`: `400`. |
| 10 | `PATCH /split-rules/{{ruleId}}` (`priority 2`, `confirm true`) | `200`. Without `confirm` on an active rule: `422 confirmation_required`. |
| 11 | `POST …/pause`, then `…/resume` | `PAUSED` (`blockers: ["paused"]`), then `ACTIVE` again. |
| 12 | `GET /split-rules?status=active` (also `paused`, `draft`, `all`) | Rules in execution order: priority, then oldest first. |
| 13 | `DELETE /split-rules/{{ruleId}}` | `204`. The destination can now get a new rule. |
| 14 | `DELETE /beneficiaries/{{beneficiaryId}}` and `DELETE /wallets/{{walletId}}` | `204`; a beneficiary's or wallet's rule is deleted with it. A wallet holding money gets `409 wallet_not_empty`. |
| 15 | Ownership | Sign in as a second customer and open the first customer's `/wallets/{id}`, `/beneficiaries/{id}` or `/split-rules/{id}`: `404`. |

## Split engine, transfers and reconciliation

Pick the *PaySplit Production* environment (or *Local* with `npm run start:dev`). In production Cloud Scheduler runs the background tick every minute, so salary detection, the automatic split and transfer confirmation happen on their own. Locally, run `npm run jobs:tick` where the table says "wait".

The requests are in the **Split** folder. `{{executionId}}` is saved automatically after `POST /split/run`. Amounts are **kobo**.

**You need** a `TIER_2` customer with an active salary account, two wallets (e.g. Rent and Savings) and one beneficiary (Sterling `232` / `0068687503`).

| Step | Request | Expect |
|---|---|---|
| 1 | Create three active rules (`POST /split-rules` with `"activate": true, "confirm": true`): beneficiary FIXED `50317` priority 1, Rent wallet PERCENTAGE `1000` priority 2, Savings wallet FIXED `100000` priority 3 | Three `ACTIVE` rules. Use an odd amount for the beneficiary: the sandbox gateway refuses a transfer that repeats a recent one ("Duplicate request"), and every candidate pays the same sandbox account. |
| 2 | `POST /split/run` | `422 nothing_to_split`: no salary yet. (`POST /split/preview` shows `canRunNow: false`, `runNowBlocker: nothing_to_split`.) |
| 3 | Pay in a salary of `300000` (₦3,000): in production use the admin pay-in (**Admin: test pay-ins → Send a test salary to a customer**, see below); locally `npm run sandbox:credit -- <your email> 300000` also works | A real HePaid credit. |
| 4 | Wait about a minute (locally: `npm run jobs:tick`), then `GET /split/executions` | One `AUTO` execution: `salaryAmount 300000`, `totalToWallets 130000`, `totalToBeneficiaries 50317`, `remainingAmount 119683`, `status PENDING` while the transfer is with the bank. You also get "Salary received". |
| 5 | `GET /split/executions/{{executionId}}` (copy the id from step 4) | Allocations in run order. Rent and Savings are `SUCCESSFUL` at once; the beneficiary is `PENDING` with a transfer (`status SUBMITTED`, `accountNumberMasked ******7503`). |
| 6 | Wait (sandbox transfers take from a few seconds to a few minutes), then repeat step 5 | Transfer `SUCCEEDED`, allocation `SUCCESSFUL`, execution `SUCCESSFUL`. A "Your salary was split" email arrives. `GET /wallets/{{walletId}}` shows the money. |
| 7 | `GET /split-rules/{{ruleId}}` | `history` lists the allocation. |
| 8 | `POST /split/preview` with `{"basis": "LAST_SALARY"}` | The rules-screen header: `baseAmount 300000`, `totalAllocated 180317`, `remaining 119683`. With `{"basis": "UNALLOCATED"}`: what Run Now would do with the ₦1,196.83 left. |
| 9 | `PATCH` the beneficiary rule to a new amount (e.g. `41129`, `"confirm": true`), then `POST /split/run` | `201`, a `MANUAL` execution on the unallocated ₦1,196.83. Savings (₦1,000) is `SKIPPED` with `INSUFFICIENT_FUNDS` and the `availableBefore` amount: never paid in part. |
| 10 | Send step 9 again with the **same** `Idempotency-Key` (Postman sends a new `{{$guid}}` each time: copy the key it used from **View → Show Postman Console**, and paste it in place of `{{$guid}}`) | The same response with header `Idempotent-Replayed: true`; no second split. A new key splits what is left. |
| 11 | Run Now as a `TIER_0`/`TIER_1` customer | `403 kyc_required`. |
| 12 | Credit a second salary in the same month (step 3 with `10000`), wait, then `GET /split/executions` | Still one `AUTO` execution: one automatic split per pay cycle. The ₦100 stays unallocated for Run Now. |

**Failures, live in the sandbox.** A beneficiary rule worth under ₦1 (e.g. PERCENTAGE `1` on a small balance) makes HePaid answer `validation_failed`. The transfer is `FAILED`, the money returns to the salary balance, and you get a "Transfer … failed" email. The end-to-end tests also produce `insufficient_balance` (they take money out of the HePaid wallet outside PaySplit first). A bank reversal is handled in code but can't be produced in the sandbox.

## History, receipts, statements, dashboard and email preferences

Use the *PaySplit Production* environment (or *Local*). Use the customer from the split section, after their split has run. The requests are in the **Transactions**, **Dashboard** and **Me** folders. Amounts are **kobo**.

| Step | Request | Expect |
|---|---|---|
| 1 | `GET /dashboard` | `balances` (`salary` = unallocated, `wallets`, `inTransit` = transfers the bank hasn't confirmed, `total`) and `thisMonth`: `salaryReceived` is the salary only (wallet moves are not income), `toBeneficiaries` counts confirmed transfers only. Also `monthly` (6 months for the chart), `nextExpectedSalaryDate` with `label: "expected"`, `canRunNow` / `runNowBlocker`, `setup` (checklist and percent), `wallets`, `recentExecutions` and `recentTransactions`. |
| 2 | `GET /transactions` | Every movement, newest first, with `direction` (`IN`, `OUT`, `INTERNAL`), `statusLabel` and `counterparty`. The newest reference is saved as `{{transactionReference}}`. |
| 3 | Same request, ticking one filter at a time in the Params tab: `direction=INTERNAL` (the Wallets tab), `direction=OUT` (Transfer tab), `walletId`, `beneficiaryId` (both use the saved ids), `type`, `status`, `from`/`to`, `q` (part of a reference, or e.g. `Rent`) | Only matching rows; `meta.total` changes with them. `from` after `to` gives `400 invalid_date_range`. |
| 4 | `GET /transactions/{{transactionReference}}` | Full detail. For a split movement: `split` (execution reference, trigger, rule name); for a transfer: `transfer` (bank, `******7503`), `providerReference`, `fee`; for a failed transfer: `failureReason` in plain words and `nextStep`. |
| 5 | `GET /transactions/{{transactionReference}}/receipt` | A receipt (`from`, `to`, `amount`, `fee`, `total`, `completedAtLocal` in WAT) for a `SUCCESSFUL` transaction; otherwise `422 receipt_unavailable`. |
| 6 | Step 5 with `format=pdf` ticked (Params) and **Send and Download** | A one-page PDF receipt. |
| 7 | `GET /statements` (dates prefilled to December 2026) | `openingBalance`, `lines` (each ledger entry and the running `balance`), `totalCredits`, `totalDebits`, `closingBalance` = opening + credits - debits = your salary balance on the dashboard (for a period ending today). A transfer appears as money held (amount + fee) and, if it failed, the release back. |
| 8 | Step 7 with `walletId` ticked | The statement for that wallet; its closing balance equals the wallet balance. |
| 9 | Step 7 with `format=csv` ticked, **Send and Download** | A CSV that opens in a spreadsheet: header rows, the entries with Debit/Credit/Balance in naira, totals and closing balance. |
| 10 | Sign in as another customer and repeat step 4 with the first customer's reference | `404 not_found`. |
| 11 | `GET /me/notification-preferences`, then `PATCH` with `{"splitSummary": false}` | All optional emails start on; after the PATCH the split summary is off. `mandatory` lists the security emails that are always sent. Run another split: no summary email arrives, but the transfer receipt does. |

## Admin: customers, salary transactions and test pay-ins

Use the *PaySplit Production* environment (or *Local*). You need the admin from the "Admin sign-in" section and a verified customer with an active salary account and at least one active rule. The requests are in the **Admin** and **Admin: test pay-ins** folders. Amounts are **kobo**.

| Step | Request | Expect |
|---|---|---|
| 1 | **Admin: auth → Sign in (administrators)** | `200`; the admin token is saved. |
| 2 | `GET /admin/overview` | Customer counts, `payinEligibleUsers`, `totalConfirmedSalary` (employer salary) and `totalTestSalary` (admin pay-ins), kept apart. |
| 3 | `GET /admin/users`, ticking `payinEligible=true` in Params (or `q` = part of your customer's email) | Customers only. Each row has `payin.eligible` and, when false, `payin.reason`/`reasonText`. The first row's id is saved as `{{customerId}}`. |
| 4 | `GET /admin/users/{{customerId}}` | Profile, KYC (masked ID), salary account, `balances` (same as the customer's dashboard), recent salary payments, wallets, beneficiaries (masked), rules, recent splits. |
| 5 | `GET /admin/payins/preview` (userId = `{{customerId}}`; tick `amount`, e.g. `30000000`) | `eligibility.eligible: true`, each rule with its amount, `expectedRemaining`. `willSplit: false` with `willNotSplitReason` if the customer already had an automatic split this month or has no active rule. |
| 6 | `POST /admin/payins` (body prefilled: `{{customerId}}`, ₦300,000) | `201` with `status: SUBMITTED` (or `CONFIRMED`) and `overallStatus` `AWAITING_CONFIRMATION`/`SPLITTING`, never `SUCCESSFUL` straight away. The id is saved as `{{payinId}}`. |
| 7 | Send step 6 again with the same `Idempotency-Key` (copy the key it used from **View → Show Postman Console** and paste it in place of `{{$guid}}`) | The same pay-in with header `Idempotent-Replayed: true`; no second credit. |
| 8 | `GET /admin/payins/{{payinId}}` after a minute (the poller runs every minute) | `status: CONFIRMED`, `salaryReference`, and either `split` (the automatic split; `overallStatus` becomes `SUCCESSFUL` once its transfers settle) or `overallStatus: NOT_SPLIT` with `notSplitReason`. The customer gets the salary email. |
| 9 | `GET /admin/salary-transactions` (tick `source=ADMIN`) | The pay-in as a salary payment with `isTest: true`; its id is saved. `GET /admin/salary-transactions/{{salaryPaymentId}}` shows `payinRunId` and the split. |
| 10 | Sign in as the customer and open `GET /transactions` and `GET /dashboard` | The test salary and its split appear like any salary (description "Test salary (admin pay-in)"). |
| 11 | `POST /admin/payins` for a customer who is not verified (pick one from step 3 with `payin.eligible: false`) | `422 payin_not_eligible` with `details.reason`. |
| 12 | Any `/admin/*` request with a customer token | `403 forbidden`. |
| 13 | `PATCH /admin/me` with `{"firstName": "Ops", "phone": "08031234567"}` | `200`, phone stored as `+2348031234567`. |


## Reconciliation and the final checks

Pick the *PaySplit Production* environment. curl versions of the main flow are in [`CURL_EXAMPLES.md`](CURL_EXAMPLES.md).

| Step | Request | Expect |
|---|---|---|
| 1 | **Admin → Reconcile the ledger with HePaid** (as admin) | `status: BALANCED` (or `IN_FLIGHT` while a transfer is with the bank). `ledger`: `unbalancedPostings: 0`, `cachedBalanceDrift: 0`, `clearingMatchesCustomers: true`. `provider.differenceFromClearing: 0`. Each account: `ledgerTotal` = `hepaidTotal`, `status: MATCH`. |
| 2 | Step 1 with `userId` ticked (`{{customerId}}`) | Only that customer; `provider.hepaidTotal` is `null` (the platform total needs every wallet). |
| 3 | Step 1 with a customer token | `403 forbidden`. |
| 4 | Swagger `/docs` | The front page explains auth, kobo amounts, the envelope, tiers, idempotency and the salary → split flow; endpoints are grouped by module in flow order. |

## Design screens: profile, rules summary, sessions, notifications and analytics

Use the *PaySplit Production* environment (or *Local*) and sign in as a verified customer who has had a salary (an admin test pay-in works).

**Profile and onboarding**
1. `GET /me`: `accountId` looks like `USER0000042`; `passwordUpdatedAt` is set (sign-up date until you change it).
2. `PATCH /me/salary-income` `{"employerName":"Acme Ltd","monthlySalaryAmount":85000000,"expectedSalaryDay":25}`, then `GET /me/onboarding`: steps 1–3 and the 4 checklist items with `done`, `percent`, `nextStep`.
3. `PATCH /me/name` `{"firstName":"Ada","lastName":"Obi"}`.

**Rules and dashboard**
4. `GET /split-rules/summary`: `baseline` is the declared salary (or the last salary), `totalAllocated` = wallets + beneficiaries + fees, `remainder` = baseline − totalAllocated, `percentLeft` = 100 − `percentAllocated`.
5. `GET /dashboard`: `salaryPartition` equals the summary; `walletSummary.total` equals `balances.wallets`; `nextExpectedSplitDate` is set when a rule is active and a payday is set.
6. `POST /split-rules` with `"activate": true` and no `confirm`: 400. With `"confirm": true`: 201 and `status: ACTIVE`. As an unverified user: 403 `kyc_required`.
7. `GET /dashboard/cash-flow` (last 30 days), `?granularity=month`, and a 2026-01-01..2026-12-31 day range (400 `invalid_date_range`).

**Wallets, history, beneficiaries**
8. `POST /wallets/{{walletId}}/move-to-salary` `{"amount":5000}`: the wallet balance drops and the salary balance rises by 5000; resending with the same Idempotency-Key returns the same `reference` (header `Idempotent-Replayed: true`); more than the balance: 422 `insufficient_funds` with `details.available`.
9. `GET /wallets/{{walletId}}/activity?flow=moneyIn` and `?flow=moneyOut` (the move appears under moneyOut); `?q=` searches.
10. `GET /transactions?group=wallets`, `?group=transfers`, with `q`.
11. `GET /beneficiaries/{{beneficiaryId}}/transfers?q=`; `GET /beneficiaries`: `nextSplitDate`.
12. `POST /wallets` with `"accentColor":"#1fa463"`: returned as `#1FA463`. Create a beneficiary without `name`: it takes the bank's account name.

**Security and notifications**
13. Sign in from Postman and once from curl. `GET /me/sessions`: two devices, `current` on Postman's; `lastSeenAt`, `userAgent`, `location: null`. `DELETE /me/sessions/{{sessionId}}` signs the other one out (its refresh answers 401).
14. `PATCH /me/password` `{"currentPassword":"…","newPassword":"…"}`: new tokens are saved automatically; the old refresh token answers 401; a wrong current password answers 400 `current_password_incorrect`.
15. `GET /notifications?status=unread`: "Password changed" is there. `PATCH /notifications/{{notificationId}}/read`, `GET /notifications/unread-count`, `POST /notifications/read-all`.
16. `POST /me/sessions/revoke-all`: every device signed out.

**Notification channels and beneficiary totals**
17. `GET /me/notification-preferences`: `channels` `{email, push, sms}` and `deliveredChannels: ["email"]`. `PATCH` `{"email": false}` stops every optional email (security emails still go out).
18. `GET /beneficiaries` and `GET /beneficiaries/{{beneficiaryId}}`: `totalAllocated` equals the successful transfers to it.

**Analytics and admin cards**
19. `GET /analytics/summary`: inflow equals the salary received in the range; `distributed.amount` = to wallets + to beneficiaries; `ruleExecution` counts; `targetAttainment` (active rules paid this month).
20. `GET /analytics/cash-flow` (6 months by default): `points`, `totals`, `previousTotals`, `change` (null when the previous period had nothing).
21. Admin: `GET /admin/overview` has `verificationRatePercent`, `recentUsers` and `recentSalaryPayments`; `GET /admin/users/{{customerId}}` has `summary` (header cards) and `nextSplitDate` on each beneficiary.
