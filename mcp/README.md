# Global Health Tracker — Cloudflare MCP Bridge

This is a separate Cloudflare Worker. It does not change or replace the public website Worker.

## Current tools

- `project_health`: checks the public site's `/api/health` endpoint.
- `list_workers`: lists Workers in the configured Cloudflare account.
- `list_d1_databases`: lists D1 databases in the configured account.
- `query_project_d1`: permits one read-only SQL `SELECT` against the configured D1 database.

No deploy, write, delete, migration, or secret-management tool is exposed.

## Configure locally

Install dependencies and authenticate Wrangler:

```sh
npm install --save-dev wrangler
npx wrangler login
```

Set non-secret account identifiers in `wrangler.jsonc` or as Worker variables:
- `CF_ACCOUNT_ID`
- `D1_DATABASE_ID`
- `PROJECT_URL` (for example, the public Worker URL)

Set secrets without putting their values in source control:

```sh
npx wrangler secret put CF_API_TOKEN
npx wrangler secret put MCP_ACCESS_TOKEN
```

Use a dedicated Cloudflare API token with only the required account-scoped read permissions for the first test. Do not reuse a broadly privileged token. Generate a separate long random value for `MCP_ACCESS_TOKEN`; it is the credential clients use to call this bridge.

Deploy this bridge separately:

```sh
npx wrangler deploy --config mcp/wrangler.jsonc
```

The MCP endpoint is `https://<deployed-worker-domain>/mcp`; the health endpoint is `/health`.

## Important compatibility note

This initial bridge uses bearer-token authentication and JSON-RPC over HTTP. Before connecting it to a ChatGPT custom connector, confirm that the connector configuration supports this authentication mode and transport. If the client requires OAuth or the full Streamable HTTP session flow, add that compatibility layer before exposing the endpoint.

Never commit API tokens, MCP access tokens, account secrets, or local `.dev.vars` files.

## Cloudflare build trigger

A documentation-only commit can be used to trigger the configured Cloudflare build for this branch. This section also confirms the deployment target is the separate MCP Worker, not the public website Worker.
