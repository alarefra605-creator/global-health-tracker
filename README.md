# Global Health Tracker — Cloud deployment starter

## What's included
- Responsive Arabic/English public dashboard.
- Cloudflare Worker API and static assets.
- D1 schema for stored weekly indicators and sync history.
- Cron trigger every 6 hours (UTC) to fetch CDC respiratory-virus test positivity data.
- API endpoints: `/api/health` and `/api/indicators`.

## Important data limitation
The initial automated feed is CDC surveillance data for the United States only. Test positivity is not a count of infections and must not be presented as global case totals. WHO FluNet/RespiMart and ECDC feeds need separate integration/normalization before global country-level coverage can be claimed.

## Deploy (requires your own accounts)
1. Create a GitHub repository and upload the contents of this folder.
2. Create a Cloudflare account and install Node.js on your computer.
3. In this folder run:
   - `npm install`
   - `npx wrangler login`
   - `npm run db:create`
4. Copy the `database_id` returned by D1 creation into `wrangler.jsonc`, replacing `REPLACE_WITH_D1_DATABASE_ID`.
5. Run `npm run db:migrate`.
6. Run `npm run deploy`.
7. In Cloudflare dashboard, verify the Worker deployment and Cron Trigger. Cron changes may take several minutes to propagate.
8. Open the deployed `workers.dev` URL and test `/api/health`, then the homepage.

## First data sync
After deployment, the scheduled job runs on the next matching six-hour boundary (UTC). For an initial sync, use Cloudflare dashboard's Worker test tooling or add a temporary authenticated admin sync route before going public. Do not expose an unauthenticated manual sync endpoint.

## Before public launch
- Confirm the CDC endpoint and returned field names remain valid.
- Add per-source freshness timestamps and source metadata.
- Add WHO/ECDC country feeds with their own coverage labels.
- Add monitoring/alerts for failed scheduled jobs.
- Add rate limiting and a privacy policy if user-submitted data is ever introduced.

## Security
No API keys or credentials are included in this package. Never commit Cloudflare tokens, passwords, or private keys.
