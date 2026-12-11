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
