# Provider notes

What the payment and KYC sandboxes actually do, confirmed by calling them. Each entry says how it was confirmed:
**[tested]** means we called the sandbox and saw it; **[docs]** means it comes from the provider's documentation and has not been exercised yet.

Re-run the checks with `npm run spike:hepaid` (read-only), `npm run spike:hepaid -- --write` (creates a wallet, credit and transfer) and `npm run spike:dojah`.

---

## HePaid (payments)

Spike run: 11 Dec 2026, test mode, base URL `https://hepaid-be-dev-14573850302.europe-west1.run.app/v1`. Gateway behind it: **Monnify sandbox**.

### Summary

| Question | Answer |
|---|---|
| Does the key work? | Yes. `GET /product` → product **PaySpit**, organisation **TN Build**, mode `Test`, key kind `Secret`. [tested] |
| Bank list | `GET /banks` → 374 banks with `code`, `name`, `logoUrl` (may be null). Codes include `035` Wema, `058` GTBank, `232` Sterling. [tested] |
| Name enquiry | `GET /banks/resolve?bankCode&accountNumber&currency=NGN`. Only sandbox accounts resolve. **Sterling `232` / `0068687503` → `DAMILARE SAMUEL OGUNNAIKE`** (`bankName` comes back `null`). Common test numbers (GTBank `0123456789`, Access `0690000031`, and even the Wema/Sterling numbers HePaid reserves for our own wallets) answer `422 invalid_recipient`. [tested] |
| Wallet creation with test BVN/NIN | `POST /wallets` with BVN `22222222222` or NIN `70123456789` returns **`Active` immediately**, in the create response. [tested] |
| Funding account numbers | Two per wallet: **Wema `035`** and **Sterling `232`**, account name derived from the customer name (it came back truncated to `"Spi"` in sandbox). `fundingAccount.gateway` = `monnify`. [tested] |
| Do users sharing the test BVN clash? | **No.** The customer is matched by `customer.externalId`, not by BVN. Two wallets with the same BVN and different `externalId`s were both created and `Active`. The same `externalId` again → `409 customer_has_wallet`. [tested] |
| Crediting a wallet for testing | **`POST /wallets/{ref}/credits` from the organisation balance works**: settles inside the request, no fee, no gateway. [tested] |
| Does a credit show up for polling? | **Yes.** `GET /wallets/{ref}/transactions?page&pageSize` lists it at once as `type: Credit`, `fee: 0`, with `balanceAfter`, our `reference` and a stable entry `id`. [tested] |
| Transfer out of a wallet | `POST /transfers` with `sourceWallet` → `Pending`, `fee: 0`; `Succeeded` with `gateway: monnify` about **1–2 s** later on `GET /transfers/{ref}`. Appears in wallet movements as `type: Withdrawal`, `amount` negative (includes fee). [tested] |
| Transfer fee | **0 in test mode** (the organisation has no transfer fee rules). The fee is fixed and returned in the create response. [tested] |
| Can a transfer fail in sandbox? | **Not naturally.** Transfers to a mismatched account name and to an account that does not resolve were accepted and **succeeded** too. Only `insufficient_balance` is refused synchronously. Failure and reversal paths must be tested with a fake provider. [tested] |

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

Salary intake polls `GET /wallets/{ref}/transactions` per active salary account and treats **`TopUp` and `Credit` entries** as incoming salary. The idempotency key for intake is the **movement `id`** (unique per entry), stored as `SalaryPayment.providerTransactionId`. The webhook `wallet.credited` carries `transaction.id` and `wallet.reference`; when webhooks are enabled the handler must use the same identifier. **Open (check in Task 3):** confirm that a webhook's `transaction.id` equals the movement `id` for the same top-up (they may differ), otherwise dedupe on the provider reference instead.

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

Sandbox base URL `https://sandbox.dojah.io`. **Status: not run yet.** The sandbox App ID and secret key were not available during Task 0; they arrive before Task 2 (KYC), and `npm run spike:dojah` will be run then and this section updated.

What the docs say (to be confirmed):

| Item | Detail |
|---|---|
| Auth headers | `Authorization: <secret key>` (sent as-is, **not** `Bearer`) and `AppId: <app id>`. [docs] |
| Sandbox test values | NIN `70123456789`, BVN `22222222222`, phone `09011111111`, OTP `1234`. Deterministic mock responses; no wallet charges. [docs] |
| NIN lookup | `GET /api/v1/kyc/nin?nin=…` → `entity` with name, gender, date of birth, phone, base64 `photo`. [docs] |
| BVN lookup | `GET /api/v1/kyc/bvn/full?bvn=…` → `entity` with masked `bvn`, names, DOB, phones, base64 `image`. **Dojah no longer sells BVN Basic/Advance to new direct integrations**; the sandbox may still answer. If not, BVN identity is checked by the selfie-verify call below, which also returns the record. [docs] |
| Selfie verify (liveness stage) | `POST /api/v1/kyc/nin/verify` `{ nin, selfie_image, threshold? }` or `POST /api/v1/kyc/bvn/verify` `{ bvn, selfie_image, threshold? }`. `selfie_image` is base64 **without** the `data:image/jpeg;base64,` prefix. Response: `entity.selfie_verification = { confidence_value: number, match: boolean }`, plus the identity record. [docs] |
| Match rule | `match` is `true` when `confidence_value >= threshold`; threshold 50–100, default **90**. [docs] |
| Errors | `400` bad input / malformed image, `401` bad keys, `402` no wallet balance, `404` no record, `424` upstream unavailable (retry), `429` rate limited. [docs] |
| Photos | Returned images are biometric data: never log or store them. File URLs Dojah returns expire in about an hour. [docs] |

To confirm when keys arrive: real response shapes for both lookups, whether the sandbox selfie match depends on the image (or always matches), and what an unknown number returns.
