/**
 * Runs one job-runner tick against a running API, as Cloud Scheduler does
 * every minute in production.
 *
 *   npm run jobs:tick                       uses APP_BASE_URL (default http://localhost:8080)
 *   npm run jobs:tick -- https://host       against another deployment
 */
import 'dotenv/config';

const base =
  process.argv[2] ?? process.env.APP_BASE_URL ?? 'http://localhost:8080';
const secret = process.env.CRON_SECRET;
if (!secret) {
  console.error('CRON_SECRET is not set');
  process.exit(1);
}

const res = await fetch(
  `${base.replace(/\/$/, '')}/api/v1/internal/cron/tick`,
  {
    method: 'POST',
    headers: { 'X-Cron-Secret': secret },
  },
);
console.log(res.status, JSON.stringify(await res.json(), null, 2));
process.exit(res.ok ? 0 : 1);
