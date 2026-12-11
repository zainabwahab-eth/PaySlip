#!/usr/bin/env bash
# Builds the image with Cloud Build and deploys it to Cloud Run.
#
# Usage: GCP_PROJECT_ID=my-project ./scripts/deploy.sh
#
# Secrets live in Secret Manager (created once, see README "Deploy"); only
# non-secret settings are passed as plain environment variables here.
# Every resource is prefixed with "paysplit-" because the project is shared.
set -euo pipefail

PROJECT="${GCP_PROJECT_ID:?set GCP_PROJECT_ID}"
REGION="${GCP_REGION:-europe-west1}"
SERVICE="paysplit-api"
SA="paysplit-run-sa@${PROJECT}.iam.gserviceaccount.com"
IMAGE="${REGION}-docker.pkg.dev/${PROJECT}/paysplit-images/${SERVICE}:$(git rev-parse --short HEAD 2>/dev/null || date +%s)"

# EMAIL_FROM and DOJAH_APP_ID are not secret but are account-specific: take
# them from the shell, else from the local .env.
from_env_file() { grep -E "^$1=" .env 2>/dev/null | cut -d= -f2- | tr -d '"'; }
EMAIL_FROM="${EMAIL_FROM:-$(from_env_file EMAIL_FROM)}"
DOJAH_APP_ID="${DOJAH_APP_ID:-$(from_env_file DOJAH_APP_ID)}"
: "${EMAIL_FROM:?set EMAIL_FROM}"
: "${DOJAH_APP_ID:?set DOJAH_APP_ID}"

ENV_VARS=(
  "NODE_ENV=production"
  "EMAIL_FROM=${EMAIL_FROM}"
  "HEPAID_BASE_URL=https://hepaid-be-dev-14573850302.europe-west1.run.app/v1"
  "HEPAID_REF_PREFIX=${HEPAID_REF_PREFIX:-zw_}"
  "DOJAH_BASE_URL=https://sandbox.dojah.io"
  "DOJAH_APP_ID=${DOJAH_APP_ID}"
)
# CORS origins contain commas and EMAIL_FROM contains @, so use | as the delimiter.
CORS="${CORS_ORIGINS:-}"

SECRETS=(
  "DATABASE_URL=paysplit-database-url:latest"
  "HEPAID_SECRET_KEY=paysplit-hepaid-secret-key:latest"
  "JWT_ACCESS_SECRET=paysplit-jwt-access-secret:latest"
  "RESEND_API_KEY=paysplit-resend-api-key:latest"
  "FIELD_ENCRYPTION_KEY=paysplit-field-encryption-key:latest"
  "DOJAH_SECRET_KEY=paysplit-dojah-secret-key:latest"
  "CRON_SECRET=paysplit-cron-secret:latest"
)

join() { local IFS=","; echo "$*"; }

# Apply pending migrations to the production database first. Migrations are
# additive, so the running revision keeps working against the new schema.
# The URL comes from the same secret Cloud Run uses (direct host, not the
# pooler) and is never printed. SKIP_MIGRATIONS=1 skips this step.
if [[ "${SKIP_MIGRATIONS:-}" != "1" ]]; then
  PROD_DATABASE_URL="$(gcloud secrets versions access latest --secret paysplit-database-url --project "$PROJECT")"
  DIRECT_URL="${PROD_DATABASE_URL/-pooler./.}" npx prisma migrate deploy
  unset PROD_DATABASE_URL
fi

# Build into our own Artifact Registry repo (deploying with --source would
# create an unprefixed shared repository).
gcloud builds submit --project "$PROJECT" --region "$REGION" --tag "$IMAGE" .

gcloud run deploy "$SERVICE" \
  --project "$PROJECT" \
  --region "$REGION" \
  --image "$IMAGE" \
  --service-account "$SA" \
  --allow-unauthenticated \
  --min-instances 0 \
  --max-instances 1 \
  --cpu 1 \
  --memory 512Mi \
  --timeout 60 \
  --set-env-vars "^|^$(IFS="|"; echo "${ENV_VARS[*]}")|CORS_ORIGINS=${CORS}" \
  --set-secrets "$(join "${SECRETS[@]}")"

URL="$(gcloud run services describe "$SERVICE" --project "$PROJECT" --region "$REGION" --format='value(status.url)')"
echo "Deployed: ${URL}"
curl -fsS "${URL}/api/v1/health" && echo
