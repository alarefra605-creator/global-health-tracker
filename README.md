# Global Health Tracker

A public Arabic/English infectious-disease surveillance dashboard built on Cloudflare Workers, D1 and static assets.

## Current implementation

- Existing CDC respiratory-virus test-positivity feed for the United States, retained in the original `indicators` table.
- WHO FluNet CSV ingestion for country-level influenza detections and processed specimens. Test positivity is derived only when both positive and negative specimen counts are present in the published row.
- ECDC ERVISS country-level sentinel positivity, detections and tests from the ECDC public weekly-data repository.
- Official-publication news ingestion from WHO Disease Outbreak News and ECDC news RSS feeds. These are institutional publications, not automated proof that a newly reported outbreak is confirmed.
- Country-level ECDC positivity choropleth. Countries without an exact country-name match or without a current data record remain unshaded.
- API endpoints: `/api/health`, `/api/indicators`, `/api/surveillance`, `/api/news`, `/api/sync-status`.
- Six-hour scheduled synchronization. Each source is logged independently in `sync_log`; source failures do not stop other source jobs.

## Data interpretation and limitations

- CDC records cover the United States only.
- WHO FluNet covers country/area-level influenza virological surveillance reported by national laboratories. It is not a complete count of all influenza infections.
- ECDC ERVISS covers the European surveillance reporting scope, not the whole world. ECDC announced that publication resumed on 26 June 2026 after the transition from TESSy to EpiPulse Cases, but its repository README still states that downloadable GitHub data updates are paused while country-level inconsistencies are addressed. The CSV endpoint may therefore serve an older snapshot. The ingestion job now rejects files whose latest observation week is more than 42 days old, and does not import those stale rows. A recent fetch timestamp is not evidence that the underlying surveillance observations are current. Comparisons across the reporting-system transition also require caution.
- Test positivity, detections, tests and specimens are distinct indicators and must not be combined or described as total cases.
- The map is a country-level visualization of ECDC sentinel test positivity only. It is not a map of individual cases, outbreak coordinates, or global disease prevalence.
- WHO/ECDC RSS entries are marked as official-source publications. An official publication is not automatically a verified outbreak alert.
- No Telegram credentials are stored in the repository. Telegram delivery is inactive until both secrets are configured.

## Database migration

The new functionality uses an additive migration, `migrations/0002_surveillance_news.sql`. It creates `surveillance_records`, `health_news` and `alert_delivery`; it does not drop, rename or replace the existing `indicators` or `sync_log` tables.

Before deploying the updated Worker, check out this feature branch and apply the additive migration to the existing D1 database:

```bash
npx wrangler d1 migrations apply global-health-tracker-db --remote
```

Only after the migration succeeds should you merge/deploy the updated Worker (especially if Cloudflare auto-deploys on merge). Do not create a new D1 database or run `db:create` for this upgrade. Confirm the configured database name and ID in `wrangler.jsonc` before applying migrations.

## Telegram notifications (optional)

Create a Telegram bot with BotFather and obtain the destination chat ID. Configure both values as Cloudflare Worker secrets (never as source-code values):

```bash
npx wrangler secret put TELEGRAM_BOT_TOKEN
npx wrangler secret put TELEGRAM_CHAT_ID
```

The scheduled news ingestion sends newly inserted official-source news items to the configured chat. Delivery attempts are recorded in `alert_delivery`. Without both secrets, the website news feed continues to work but Telegram delivery remains disabled.

## Deploy and verify

1. Install dependencies: `npm install`.
2. Authenticate: `npx wrangler login`.
3. Apply the additive migration to the existing D1 database as shown above.
4. Deploy: `npm run deploy`.
5. Verify `/api/health`, `/api/indicators`, `/api/surveillance`, `/api/news` and `/api/sync-status`.
6. Verify the Cron Trigger in Cloudflare and inspect `/api/sync-status` after the next scheduled run.
7. Check that each source has successful sync rows and recent observation periods before treating it as live.

The repository changes alone do not apply D1 migrations, configure Telegram secrets, or deploy the Worker. Those steps require access to the Cloudflare account.

## Security

- Do not commit API tokens, bot tokens, passwords or private keys.
- No unauthenticated manual synchronization endpoint is exposed.
- Public API responses contain surveillance records and publication metadata only.
