# Demo script (3–5 minutes)

A recording order that shows every key flow end to end against the live API, using the Postman collection (`docs/postman/`, **PaySplit Production** environment). Folder and request names below are as they appear in Postman. Amounts are kobo.

## Before recording

- Import the collection and the production environment. Open Swagger at `/docs` in a browser tab.
- Have an admin account ready (`npm run seed:admin`; see `docs/TESTING_GUIDE.md`, "Admin sign-in").
- Have an inbox open for the customer email (codes arrive by email).
- **Pick an odd salary amount** (for example `5_123_700`, ₦51,237). Every candidate pays the same sandbox bank account, and the sandbox gateway refuses a transfer that repeats a recent one.
- Customer and admin requests share `{{accessToken}}`: signing in as one replaces the other. Sign in again when switching (steps 6 and 8).

## Script

| # | Time | Show | Say |
|---|---|---|---|
| 1 | 0:00 | Swagger `/docs` front page | "One documented API: amounts in kobo, one envelope, idempotency on money calls, tiers enforced on the server. Payments on the HePaid sandbox, identity on Dojah, nothing mocked." |
| 2 | 0:20 | **Auth → Create an account** (your email), then **Verify email with the 6-digit code** with the emailed code | Sign-up always answers `202`; verification returns a session, saved by Postman. |
| 3 | 0:45 | **Me → Set country and phone** (`NG`), **KYC → Verify NIN or BVN** (`70123456789`), **KYC → Selfie liveness and face match** (prefilled image) | KYC moves to `APPROVED` and the tier to `TIER_2`. Show `GET /kyc/status` with `nextStep`. |
| 4 | 1:15 | **Salary account → My salary account** | A real HePaid wallet with a bank account number: this is where the employer pays the salary. |
| 5 | 1:30 | **Wallets → Create a wallet** (Savings), **Beneficiaries → Look up an account name** then **Add a beneficiary** (Sterling `232` / `0068687503`), **Split rules → Create a split rule** ×2 then **Activate** each (e.g. Mum `FIXED` 100000 priority 1; Savings `PERCENTAGE` 2000 = 20% priority 2) | The bank confirms the account name before the beneficiary is saved. Rules start as drafts; activation needs `TIER_2` and `confirm: true`. Saving a rule never moves money. |
| 6 | 2:15 | **Admin: auth → Sign in (administrators)**, **Admin → Customers** (tick `q` = your email), **Admin: test pay-ins → Preview a test pay-in** (tick `amount` = your odd amount), then **Send a test salary to a customer** with the same amount | The preview shows each rule's amount. The pay-in credits the customer's real HePaid wallet; its status says `AWAITING_CONFIRMATION`/`SPLITTING`, never success before confirmation. |
| 7 | 2:45 | Wait about a minute (the poller runs every minute), then **One test pay-in** | `CONFIRMED`, the salary reference, and the split: Savings allocated at once, Mum's transfer `PENDING` then `SUCCEEDED` when the bank confirms. The customer has a "salary received" email. |
| 8 | 3:15 | Sign in as the customer again. **Dashboard → Home screen**, **Transactions → Transaction history**, **One transaction**, **Receipt for a successful transaction** (and `format=pdf`), **Account statement** (`format=csv`) | Every figure comes from the double-entry ledger: unallocated salary, wallets, money in transit, this month. The statement's closing balance equals the dashboard's salary balance. |
| 9 | 4:00 | **Duplicate proof:** in the admin pay-in request, copy the `Idempotency-Key` from the last send and send again with that key (sign in as admin first) | The same pay-in comes back (`Idempotent-Replayed: true`): no second credit. Run Now with a reused key also returns the first result, and the same salary is never split twice (database unique constraints). |
| 10 | 4:20 | **Admin → Reconcile the ledger with HePaid** (tick `userId` = `{{customerId}}`) | The customer's ledger total equals their real HePaid wallet balance to the kobo (`MATCH`), or `IN_FLIGHT` while a transfer is still with the bank. |
| 11 | 4:40 | Close on the README "Known limitations" | Sandbox limits are documented, not hidden. |

## If something is slow

- **Transfer still `PENDING`:** sandbox transfers take from seconds to several minutes. Say so, show the `PENDING` state (money held in `inTransit`, not counted as sent), and come back to it at the end.
- **Pay-in not confirmed after a minute:** the scheduler ticks every minute; send **One test pay-in** again.
