# curl examples

The main flow from the command line. Every request and response is described in Swagger (`/docs`) and in [`openapi.json`](openapi.json). Amounts are **integers in kobo** (₦1 = 100 kobo).

```bash
BASE=https://paysplit-api-598920525559.europe-west1.run.app/api/v1
EMAIL=you@example.com          # a real inbox: codes are emailed
```

Responses use one envelope: `{"success": true, "data": …}` or `{"success": false, "error": {"code", "message", "details"}}`. The examples use `jq` to pick values out; without it, copy them by hand.

## 1. Account and session

```bash
# Sign up (always 202) and verify with the emailed 6-digit code; verification returns a session
curl -s -X POST $BASE/auth/signup -H 'Content-Type: application/json' -d '{
  "email": "'$EMAIL'", "password": "Sup3rSecret", "confirmPassword": "Sup3rSecret",
  "firstName": "Ada", "lastName": "Obi"}'

curl -s -X POST $BASE/auth/verify-email -H 'Content-Type: application/json' \
  -d '{"email": "'$EMAIL'", "code": "482913"}' | tee /tmp/session.json
TOKEN=$(jq -r .data.accessToken /tmp/session.json)
REFRESH=$(jq -r .data.refreshToken /tmp/session.json)

# Later: sign in, or swap the refresh token for a new pair (each refresh token works once)
curl -s -X POST $BASE/auth/signin -H 'Content-Type: application/json' \
  -d '{"email": "'$EMAIL'", "password": "Sup3rSecret"}'
curl -s -X POST $BASE/auth/refresh -H 'Content-Type: application/json' \
  -d '{"refreshToken": "'$REFRESH'"}'

AUTH="Authorization: Bearer $TOKEN"
curl -s $BASE/me -H "$AUTH"

# Profile: name, and salary income (employer, monthly salary in kobo, salary day)
curl -s -X PATCH $BASE/me/name -H "$AUTH" -H 'Content-Type: application/json' -d '{"firstName": "Ada", "lastName": "Obi"}'
curl -s -X PATCH $BASE/me/salary-income -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"employerName": "Acme Ltd", "monthlySalaryAmount": 85000000, "expectedSalaryDay": 25}'

# Signed-in devices; sign one out, or every device
curl -s $BASE/me/sessions -H "$AUTH"
curl -s -X DELETE $BASE/me/sessions/$SESSION_ID -H "$AUTH"
curl -s -X POST $BASE/me/sessions/revoke-all -H "$AUTH"

# Change the password: every device is signed out and the response is a new token pair for this one
curl -s -X PATCH $BASE/me/password -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"currentPassword": "Sup3rSecret", "newPassword": "N3wSecretPass"}'

# Onboarding progress (the three setup steps and the checklist)
curl -s $BASE/me/onboarding -H "$AUTH"
```

## 2. Identity (KYC) and the salary account

```bash
curl -s -X PATCH $BASE/me/profile -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"country": "NG", "phone": "08031234567"}'

# Sandbox NIN 70123456789 (or BVN 22222222222)
curl -s -X POST $BASE/kyc/identity -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"idType": "NIN", "idNumber": "70123456789"}'

# Selfie: a base64 JPEG/PNG. The repository has a small sandbox image ready to send.
curl -s -X POST $BASE/kyc/liveness -H "$AUTH" -H 'Content-Type: application/json' \
  -d "{\"selfieImage\": \"$(cat docs/postman/sandbox-selfie.jpg.b64)\"}"

curl -s $BASE/kyc/status -H "$AUTH"        # APPROVED, tier TIER_2, nextStep
curl -s $BASE/salary-account -H "$AUTH"    # bank name, account number, account name
```

A call that needs a higher tier answers `403` with `error.code = "kyc_required"` and the next step.

## 3. Wallets, beneficiaries and rules

```bash
WALLET=$(curl -s -X POST $BASE/wallets -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"name": "Savings", "category": "SAVINGS", "accentColor": "#1FA463"}' | jq -r .data.id)

# The bank confirms the account name first. In the HePaid sandbox only Sterling 232 / 0068687503 resolves.
curl -s -X POST $BASE/beneficiaries/resolve -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"bankCode": "232", "accountNumber": "0068687503"}'
MUM=$(curl -s -X POST $BASE/beneficiaries -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"bankCode": "232", "accountNumber": "0068687503", "name": "Mum", "category": "FAMILY"}' | jq -r .data.id)

# Rules start as DRAFT; activation needs TIER_2 and confirm: true
R1=$(curl -s -X POST $BASE/split-rules -H "$AUTH" -H 'Content-Type: application/json' -d '{
  "name": "Mum monthly", "destinationType": "BENEFICIARY", "destinationId": "'$MUM'",
  "method": "FIXED", "fixedAmount": 100000, "priority": 1}' | jq -r .data.id)
R2=$(curl -s -X POST $BASE/split-rules -H "$AUTH" -H 'Content-Type: application/json' -d '{
  "name": "Savings 20%", "destinationType": "WALLET", "destinationId": "'$WALLET'",
  "method": "PERCENTAGE", "percentageBps": 2000, "priority": 2}' | jq -r .data.id)
for R in $R1 $R2; do
  curl -s -X POST $BASE/split-rules/$R/activate -H "$AUTH" -H 'Content-Type: application/json' -d '{"confirm": true}'
done
# Or create one already active ("Activate Split Rule"): add "activate": true, "confirm": true to the create body

# The salary partition: baseline, allocated, remainder and one segment per rule
curl -s $BASE/split-rules/summary -H "$AUTH"
```

## 4. Salary in, split out

An employer pays into the salary account; in the sandbox an admin sends a test salary (section 6). The poller picks it up within a minute and the active rules run.

```bash
# What the rules would do with the money that is unallocated now (moves nothing)
curl -s -X POST $BASE/split/preview -H "$AUTH" -H 'Content-Type: application/json' -d '{"basis": "UNALLOCATED"}'
# The declared monthly salary, including draft rules (a plan before anything is active)
curl -s -X POST $BASE/split/preview -H "$AUTH" -H 'Content-Type: application/json' -d '{"basis": "DECLARED_SALARY", "includeDrafts": true}'

# Run Now: split what is unallocated. Needs an Idempotency-Key; repeating it returns the first result.
KEY=$(uuidgen)
curl -s -X POST $BASE/split/run -H "$AUTH" -H "Idempotency-Key: $KEY"
curl -si -X POST $BASE/split/run -H "$AUTH" -H "Idempotency-Key: $KEY" | grep -i idempotent-replayed

curl -s "$BASE/split/executions" -H "$AUTH"
```

## 5. Reading money back

```bash
curl -s $BASE/dashboard -H "$AUTH"
curl -s "$BASE/dashboard/cash-flow?from=2026-12-01&to=2026-12-31&granularity=day" -H "$AUTH"
curl -s "$BASE/notifications?status=unread" -H "$AUTH"
curl -s "$BASE/analytics/summary" -H "$AUTH"
curl -s "$BASE/analytics/cash-flow?from=2026-07-01&to=2026-12-31" -H "$AUTH"
curl -s $BASE/notifications/unread-count -H "$AUTH"
curl -s -X POST $BASE/notifications/read-all -H "$AUTH"
curl -s "$BASE/transactions?group=transfers&q=Mum&page=1&limit=20" -H "$AUTH"
curl -s "$BASE/wallets/$WALLET/activity?flow=moneyIn" -H "$AUTH"
curl -s "$BASE/beneficiaries/$MUM/transfers?q=PS2026" -H "$AUTH"

# Move money from a wallet back to the salary balance (needs an Idempotency-Key)
curl -s -X POST $BASE/wallets/$WALLET/move-to-salary -H "$AUTH" -H "Idempotency-Key: $(uuidgen)" \
  -H 'Content-Type: application/json' -d '{"amount": 500000, "note": "School fees"}'
REF=$(curl -s "$BASE/transactions?status=SUCCESSFUL" -H "$AUTH" | jq -r '.data[0].reference')
curl -s $BASE/transactions/$REF -H "$AUTH"
curl -s $BASE/transactions/$REF/receipt -H "$AUTH"
curl -s "$BASE/transactions/$REF/receipt?format=pdf" -H "$AUTH" -o receipt.pdf
curl -s "$BASE/statements?from=2026-12-01&to=2026-12-31" -H "$AUTH"
curl -s "$BASE/statements?from=2026-12-01&to=2026-12-31&walletId=$WALLET&format=csv" -H "$AUTH" -o statement.csv
```

## 6. Admin

```bash
ADMIN=$(curl -s -X POST $BASE/admin/auth/signin -H 'Content-Type: application/json' \
  -d '{"email": "admin@example.com", "password": "…"}' | jq -r .data.accessToken)
A="Authorization: Bearer $ADMIN"

curl -s $BASE/admin/overview -H "$A"
CUSTOMER=$(curl -s "$BASE/admin/users?q=$EMAIL" -H "$A" | jq -r '.data[0].id')

# Preview, then send a test salary from the HePaid sandbox organisation balance (₦50,000.37)
curl -s "$BASE/admin/payins/preview?userId=$CUSTOMER&amount=5000037" -H "$A"
PAYIN=$(curl -s -X POST $BASE/admin/payins -H "$A" -H "Idempotency-Key: $(uuidgen)" \
  -H 'Content-Type: application/json' -d '{"userId": "'$CUSTOMER'", "amount": 5000037}' | jq -r .data.id)

# About a minute later: CONFIRMED, the salary reference and the split (or why it was not split)
curl -s $BASE/admin/payins/$PAYIN -H "$A"
curl -s "$BASE/admin/salary-transactions?source=ADMIN" -H "$A"

# The ledger against the real HePaid wallet balances
curl -s "$BASE/admin/reconciliation?userId=$CUSTOMER" -H "$A"
```
