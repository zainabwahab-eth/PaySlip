# Provider notes

What the payment and KYC sandboxes actually do, confirmed by calling them. Each entry says how it was confirmed:
**[tested]** means we called the sandbox and saw it; **[docs]** means it comes from the provider's documentation and has not been exercised yet.

Re-run the checks with `npm run spike:hepaid` (read-only), `npm run spike:hepaid -- --write` (creates a wallet, credit and transfer) and `npm run spike:dojah`.

---

## HePaid (payments)

Spike run: 11 Dec 2026, test mode, base URL `https://hepaid-be-dev-14573850302.europe-west1.run.app/v1`. Gateway behind it: **Monnify sandbox**.

### Summary

| Question                             | Answer                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Does the key work?                   | Yes. `GET /product` → product **PaySpit**, organisation **TN Build**, mode `Test`, key kind `Secret`. [tested]                                                                                                                                                                                                                                                           |
| Bank list                            | `GET /banks` → 374 banks with `code`, `name`, `logoUrl` (may be null). Codes include `035` Wema, `058` GTBank, `232` Sterling. [tested]                                                                                                                                                                                                                                  |
| Name enquiry                         | `GET /banks/resolve?bankCode&accountNumber&currency=NGN`. Only sandbox accounts resolve. **Sterling `232` / `0068687503` → `DAMILARE SAMUEL OGUNNAIKE`** (`bankName` comes back `null`). Common test numbers (GTBank `0123456789`, Access `0690000031`, and even the Wema/Sterling numbers HePaid reserves for our own wallets) answer `422 invalid_recipient`, and so do malformed numbers and unknown bank codes (re-checked in Task 4). PaySplit takes the bank name from `GET /banks` (374 banks; some names have trailing spaces, which we trim). [tested] |
| Wallet creation with test BVN/NIN    | `POST /wallets` with BVN `22222222222` or NIN `70123456789` returns **`Active` immediately**, in the create response. [tested]                                                                                                                                                                                                                                           |
| Funding account numbers              | Two per wallet: **Wema `035`** and **Sterling `232`**, account name derived from the customer name (it came back truncated to `"Spi"` in sandbox). `fundingAccount.gateway` = `monnify`. [tested]                                                                                                                                                                        |
| Do users sharing the test BVN clash? | **No.** The customer is matched by `customer.externalId`, not by BVN. Two wallets with the same BVN and different `externalId`s were both created and `Active`. The same `externalId` again → `409 customer_has_wallet`. [tested]                                                                                                                                        |
| Crediting a wallet for testing       | **`POST /wallets/{ref}/credits` from the organisation balance works**: settles inside the request, no fee, no gateway. [tested]                                                                                                                                                                                                                                          |
| Does a credit show up for polling?   | **Yes.** `GET /wallets/{ref}/transactions?page&pageSize` lists it at once as `type: Credit`, `fee: 0`, with `balanceAfter`, our `reference` and a stable entry `id`. [tested]                                                                                                                                                                                            |
| Transfer out of a wallet             | `POST /transfers` with `sourceWallet` → `Pending`, `fee: 0`; then `Succeeded` with `gateway: monnify` on `GET /transfers/{ref}`. **The delay varies:** about 1–2 s in the Task 0 spike, 20 s to several minutes on 11 Dec (the sandbox is shared). While pending the amount shows as the wallet's `balance.inTransit`. Appears in wallet movements as `type: Withdrawal`, `amount` negative (includes fee), with our transfer reference. [tested]                                                                                                                          |
| Transfer fee                         | **0 in test mode** (the organisation has no transfer fee rules). The fee is fixed and returned in the create response. [tested]                                                                                                                                                                                                                                          |
| Can a transfer fail in sandbox?      | **Yes, in a few real ways** (re-tested in Task 5, 11 Dec). Refused at create: `insufficient_balance` (422) when the wallet holds less than amount + fee, `validation_failed` (400) for an amount under 100 kobo or a narration over 100 characters, `wallet_not_found` (422) for an unknown `sourceWallet`. **Failed after `Pending`:** the gateway fails a transfer that repeats an earlier one (same account and amount, within minutes) with `failureReason: "Duplicate request. Please try again later"`. `wallet_not_active` could not be produced: a closed wallet is empty and answers `insufficient_balance`. A reversal can't be produced. Mismatched names still succeed. [tested]                                                                                                    |

### Identifiers and references

- References: letters, digits and `. _ : -`, up to 100 characters; a wallet reference must not be a bare UUID. All ours start with `HEPAID_REF_PREFIX` (`zw_`). [docs]
- **Idempotency keys are scoped to the whole organisation and mode**, not to the product. Every candidate shares the TN Build organisation, so an unprefixed key could collide with someone else's. Prefix every key. [docs]
- A replay with the same key and body returns the stored response with header **`Idempotent-Replayed: true`** (confirmed for wallets and transfers). [tested]
- Same transfer `reference` with a new key → `409 duplicate_reference`. Same key with a different body → `422 idempotency_key_reused`. A `5xx` releases the key so the same key can be retried; a `4xx` is stored. [tested / docs]
- Lookups by our reference: `GET /wallets/{ref}`, `GET /wallets/{ref}/transactions`, `GET /wallet-credits/{ref}`, `GET /transfers/{ref}`. **Never use the list-all endpoints** (`GET /wallets`, `GET /transfers`, `GET /wallet-credits`): they return every candidate's records. [tested]

### Rate limit

**300 requests per minute per API key**, and the key is shared by every candidate. The poller must be frugal: one movements call per active salary account per tick, and back off on `429 rate_limited`. [docs]

### Do not send `customer.phone` when creating a wallet

If the phone number and BVN/NIN match a HePaid app account, the person can accept the wallet in their app. From then on **only they can withdraw**, and our transfers fail with `wallet_controlled_by_person`. Without a match HePaid sends that phone an **SMS invitation**. We never send `phone`. [docs]

### Money flow facts that shape the ledger

- **Wallet top-ups via bank transfer** arrive **net of HePaid's top-up fee** when `topUpFeePayer` is `Recipient` (the default here). The movement's `amount` is the net amount that reached the wallet; that is what we book as salary. [docs]
- **Credits from the organisation balance** (admin test pay-in) have **no webhook**; the API response is the only confirmation. They appear in wallet movements as `Credit`, so the same poller picks them up. [tested + docs]
- **Transfers:** amount + fee leave the wallet at once. `Failed` returns amount **and** fee. `Reversed` (bank sent it back later) returns the amount but **keeps the fee**. [docs]
- Wallet movement types to handle: `TopUp`, `Credit`, `Withdrawal`, `WithdrawalReturned` (amount + fee back), `WithdrawalReversed` (amount only), `WalletCredit`, `PersonCredit`, `MoveIn`/`MoveOut` (only for wallets linked in the HePaid app, which ours never are). [docs]
- A wallet balance has `available` and `inTransit`. [tested]

### Salary detection → design consequence

Salary intake polls `GET /wallets/{ref}/transactions` per active salary account and treats **`TopUp` and `Credit` entries** as incoming salary. The webhook `wallet.credited` carries `transaction.id`, `transaction.reference` and `wallet.reference`. **Resolved (Task 3):** the webhook's `transaction` is HePaid's payment record and the statement entry is a wallet movement, so their ids are different objects (docs). Both carry the same `reference` (the bank top-up reference, or our credit reference), so intake dedupes on **(salary account, provider reference)**. The movement id is stored too when the poller sees it. The webhook's amount is `amountPaid − fee` when `feePaidBy` is `Recipient`, which equals the movement's net `amount`. Not observable live: the shared sandbox can't deliver webhooks to us.

### Transfers → design consequence (Task 5)

- The transfer reference `${prefix}trf_${executionRef}_${ruleId}` is also the `Idempotency-Key`, so a retry can never send twice. A timeout or 5xx on create marks the transfer **uncertain**; the next attempt first `GET`s it by reference (404 means nothing was sent, so the same reference is safe to send again).
- A definite refusal at create (`insufficient_balance`, `validation_failed`, `wallet_not_found`, …) fails the transfer at once and releases the amount and the reserved fee to the salary balance.
- `Pending`/`Processing` transfers are re-read by the reconciler (every tick, at most every 20 s each). `Succeeded` settles; `Failed` releases amount + fee; `Reversed` returns the amount (the fee is kept).
- A transfer webhook is only a signal: the outcome applied is what `GET /transfers/{ref}` returns. The salary poller also watches for `WithdrawalReturned` / `WithdrawalReversed` movements and re-reads that transfer, so a late failure or a reversal is caught without webhooks.
- **Gateway duplicate check:** every candidate pays the same sandbox account, so a demo transfer can fail with "Duplicate request" when the same amount was sent to it minutes earlier. PaySplit handles it like any failure (funds released, email sent); use distinct amounts in demos.

### Webhooks

- We cannot register an endpoint (the console belongs to Talent Nation), so **polling is the source of truth**. [given]
- When registered: headers `HePaid-Signature: t=…,v1=…`, `HePaid-Event-Id`, `HePaid-Event-Type`. HMAC-SHA256 over `${t}.${rawBody}`, keyed with the **full** `whsec_…` secret, lowercase hex, constant-time compare, reject if `t` is older than 5 minutes. Answer `2xx` within 10 s. Up to 8 attempts over about 10 minutes; retries keep the same event id. Order is not guaranteed. [docs]
- Events we care about: `wallet.credited`, `transfer.succeeded`, `transfer.failed`, `transfer.reversed`. [docs]

### Test salary pay-in (for the demo and admin pay-ins)

1. **Admin pay-in (what we build):** `POST /wallets/{ref}/credits` from the shared organisation balance (about ₦119.9M test money at spike time). Instant, free, then picked up by the poller. [tested]
2. **Bank-transfer top-up (closer to a real salary):** pay the wallet's **Wema (`035`)** account number from Monnify's Bank Simulator, https://websim.sdk.monnify.com/?#/bankingapp. It needs a browser, so it was **not run** in the spike. It should produce a `TopUp` movement (net of any top-up fee). [docs; try manually]

### Spike records left in the shared sandbox

Created with prefix `zw_spike_`: wallets `zw_spike_wallet_{a,b,c}_1796949643`, credit `zw_spike_credit_a1_1796949643` (₦5,000 from the organisation balance), transfers `zw_spike_trf_{a1,badname,badacct}_1796949643` (₦1,000 + 2 × ₦100 to the Sterling sandbox account). Wallet A holds ₦3,800. These are test-mode records only.

---

## Dojah (KYC)

Spike run: 11 Dec 2026, sandbox base URL `https://sandbox.dojah.io` (`npm run spike:dojah`, plus extra probes for error shapes and the liveness endpoint).

### Summary

| Question                                           | Answer                                                                                                                                                                                                                                                                                                                            |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Auth                                               | `Authorization: <secret key>` (as-is, **not** `Bearer`) and `AppId: <app id>`. Keys work. [tested]                                                                                                                                                                                                                                |
| NIN lookup                                         | `GET /api/v1/kyc/nin?nin=70123456789` → `200`, `entity` with names, gender, DOB, phone, base64 `photo` (~580 KB) and a Dojah `customer` id. [tested]                                                                                                                                                                              |
| BVN lookup                                         | `GET /api/v1/kyc/bvn/full?bvn=22222222222` → `200` with the same kind of record (base64 `image`). **BVN works in the sandbox, so BVN and NIN are both first-class options**; the NIN-only fallback was not needed. (In production Dojah no longer sells BVN lookups to new direct integrations; see "Production notes".) [tested] |
| Unknown numbers                                    | NIN lookup → `404 {"error":"Wrong NIN Inputted"}`. BVN lookup → `404 {"error":"Invalid BVN"}`. NIN selfie verify → `404`. BVN selfie verify → **`400 {"error":"BVN Not Found"}`** (a 400, not a 404). Errors are a bare `{ "error": string }`. [tested]                                                                           |
| Selfie match                                       | `POST /api/v1/kyc/nin/verify` `{ nin, selfie_image, threshold }` and `POST /api/v1/kyc/bvn/verify` `{ bvn, selfie_image, threshold }` → `200` with the identity record and `entity.selfie_verification = { confidence_value, match }`. [tested]                                                                                   |
| Does the sandbox selfie match look at the image?   | **No.** It answers `match: true` with confidence ~99.9 for a 1×1 JPEG, for invalid base64, and with no `selfie_image` at all, and it ignores `threshold` (still `match: true` at `threshold: 100`). [tested]                                                                                                                      |
| Liveness                                           | `POST /api/v1/ml/liveness` `{ image }` → `200`, `entity.liveness = { liveness_check, liveness_probability }` and `entity.face = { face_detected, multiface_detected, confidence, quality, … }`. [tested]                                                                                                                          |
| Does the sandbox liveness check look at the image? | **No.** A 1×1 JPEG, a blank grey 64×64 PNG, invalid base64 and a missing `image` all return the same canned pass: `liveness_check: true`, `liveness_probability: 98`, `face_detected: true`, `multiface_detected: false`. [tested]                                                                                                |
| Records are inconsistent                           | The same test NIN returns different names from lookup (`John Musa`) and selfie verify (`John Doe`); BVN lookup (`John Adamu`) and BVN verify (`JOSHUA ISAAC`). Sandbox data is canned per endpoint. [tested]                                                                                                                      |
| Latency                                            | 0.6–1.6 s per call. [tested]                                                                                                                                                                                                                                                                                                      |

### Design consequences

- **Liveness stage = liveness check + face match.** `POST /kyc/liveness` calls `ml/liveness` first, then the BVN/NIN selfie verify. It passes only when _both_ pass under PaySplit's own rules: the image is a real JPEG/PNG within size limits (checked by us, because the sandbox accepts anything); `liveness_check` is true with `liveness_probability ≥ KYC_LIVENESS_MIN_PROBABILITY`; exactly one face; and `match` is true with `confidence_value ≥ KYC_FACE_MATCH_MIN_CONFIDENCE`. We do not rely on Dojah's `threshold`.
- **Not exercised against the provider:** the sandbox never produces a failed liveness check or a face mismatch, so the rejection and retry paths are built to the rules above but cannot be triggered with real sandbox responses. An unknown ID number _can_ be tested live (any number other than the test values).
- **One test identity per type.** Every test user has to use NIN `70123456789` or BVN `22222222222`. The duplicate-identity rule (one ID number can be approved on only one account) therefore exempts exactly these published sandbox numbers, and only while `DOJAH_BASE_URL` points at the sandbox.
- **No name match in v1.** Sandbox names are canned and inconsistent, and the PRD does not require a match. PaySplit keeps none of the returned record (no name, DOB, phone or photo); it keeps only the masked, hashed and encrypted ID number and the check results.
- Photos and selfies are biometric data: never logged, never stored.

### Production notes

- BVN lookup and BVN selfie verify may not be available on a new production Dojah account (Dojah has stopped selling BVN Basic/Advance to new direct integrations). NIN works in both. If BVN is unavailable in production, offer NIN only.
- `402` means the Dojah wallet is out of funds; `424` is an upstream outage (retry later). Both surface to users as `provider_unavailable`.
