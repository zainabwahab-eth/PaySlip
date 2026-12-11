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
