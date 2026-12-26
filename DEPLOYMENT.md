# Production deployment runbook

This runbook deploys the surveillance/news dashboard to the existing production Worker and existing D1 database.

## Important safety checks

- Do not create a new D1 database. The existing database is `global-health-tracker-db`.
- The migration is additive: it creates `surveillance_records`, `health_news`, and `alert_delivery`; it does not drop or replace `indicators` or `sync_log`.
- Apply the D1 migration successfully before deploying the new Worker code.
- Do not paste Cloudflare API tokens, MCP tokens, or Telegram bot tokens into chat or GitHub.
- The existing MCP bridge is a separate Worker. These steps deploy the public website Worker, `global-health-tracker`.

## 1. Open the project locally

Open PowerShell in the folder containing this repository. Check that the working tree is clean:

```powershell
git status --short
git fetch origin
git checkout feature/official-surveillance-news
git pull --ff-only origin feature/official-surveillance-news
```

If `git status --short` shows personal changes, stop and save or stash them before switching branches.

## 2. Install and run the checks

```powershell
npm install
node --check src/worker.js
node --test tests/*.test.js
python tests/schema_test.py
```

All checks must pass before continuing.

## 3. Check the production database migration queue

Authenticate Wrangler if this computer is not already connected:

```powershell
npx wrangler login
```

List pending migrations against the remote database:

```powershell
npx wrangler d1 migrations list global-health-tracker-db --remote
```

Review the output. The expected new migration is:

`0002_surveillance_news.sql`

If the command shows an unexpected migration or a different database, stop. Do not create a database and do not apply an unfamiliar migration.

## 4. Apply the additive migration

Only after confirming the target is the existing production database and the pending migration is the expected file, run:

```powershell
npx wrangler d1 migrations apply global-health-tracker-db --remote
```

Read the confirmation prompt and confirm only if it lists the expected migration. Wrangler creates a D1 backup as part of applying migrations. Then verify the migration queue:

```powershell
npx wrangler d1 migrations list global-health-tracker-db --remote
```

The migration should no longer appear as pending.

## 5. Merge the code update

Open the pull request:

https://github.com/alarefra605-creator/global-health-tracker/pull/1

Confirm the latest validation workflow is green, then use GitHub's **Merge pull request** action. Do not merge if the checks are red or if the PR contains changes you do not recognize.

## 6. Deploy the public Worker

If Cloudflare's Git integration automatically deploys the `main` branch after the merge, wait for that deployment to finish and do not deploy a second time.

If it does not auto-deploy, return to PowerShell and run:

```powershell
git checkout main
git pull --ff-only origin main
npm install
npx wrangler deploy
```

This uses the repository's root `wrangler.jsonc`, which targets Worker `global-health-tracker` and the existing D1 database. Do not use the MCP Worker's separate config for this deployment.

## 7. Verify the live website and APIs

Run these commands in PowerShell:

```powershell
Invoke-RestMethod "https://global-health-tracker.alarefra605.workers.dev/api/health"
Invoke-RestMethod "https://global-health-tracker.alarefra605.workers.dev/api/indicators"
Invoke-RestMethod "https://global-health-tracker.alarefra605.workers.dev/api/surveillance?limit=10"
Invoke-RestMethod "https://global-health-tracker.alarefra605.workers.dev/api/news?limit=10"
Invoke-RestMethod "https://global-health-tracker.alarefra605.workers.dev/api/sync-status"
```

Open the website in a new browser tab and hard-refresh it (Ctrl+F5).

The scheduled sync runs every six hours. The first successful WHO/ECDC/news data may not appear until the next scheduled run. Check `/api/sync-status` for each source's actual status; do not treat a recent fetch time as proof that the observation data itself is current. WHO FluNet is influenza virological surveillance, not total infection counts. ECDC ingestion intentionally rejects downloadable snapshots whose latest observation is more than 42 days old.

## 8. Optional: enable Telegram alerts

Skip this section if Telegram notifications are not needed. After the new Worker code is deployed, run each command and enter the value only in Wrangler's hidden prompt:

```powershell
npx wrangler secret put TELEGRAM_BOT_TOKEN
npx wrangler secret put TELEGRAM_CHAT_ID
```

Never put either secret in a source file, commit, screenshot, or chat message.

## Rollback note

A Worker deployment can be rolled back from Cloudflare's Deployments page if the new Worker has a runtime problem. Rolling back Worker code does not reverse the D1 migration. The migration is additive and preserves the original tables, so do not attempt to drop the new tables as a rollback step.
