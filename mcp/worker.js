const MCP_VERSION = "2025-03-26";
const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store"
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }
    if (url.pathname === "/health" && request.method === "GET") {
      return json({ ok: true, service: "global-health-tracker-mcp" }, 200);
    }
    if (url.pathname !== "/mcp" || request.method !== "POST") {
      return json({ error: "Not found" }, 404);
    }

    const supplied = request.headers.get("authorization") || "";
    if (!env.MCP_ACCESS_TOKEN || supplied !== `Bearer ${env.MCP_ACCESS_TOKEN}`) {
      return json({ error: "Unauthorized" }, 401);
    }

    let message;
    try {
      message = await request.json();
    } catch {
      return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
    }

    if (!message || message.jsonrpc !== "2.0" || typeof message.method !== "string") {
      return rpcError(message?.id ?? null, -32600, "Invalid Request");
    }

    if (message.method === "notifications/initialized" || message.method.startsWith("notifications/")) {
      return new Response(null, { status: 202, headers: corsHeaders() });
    }

    if (message.method === "initialize") {
      return rpcResult(message.id, {
        protocolVersion: MCP_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: "global-health-tracker-cloudflare", version: "0.1.0" }
      });
    }

    if (message.method === "ping") return rpcResult(message.id, {});

    if (message.method === "tools/list") {
      return rpcResult(message.id, {
        tools: [
          {
            name: "project_health",
            description: "Check the public Global Health Tracker API health endpoint.",
            inputSchema: { type: "object", properties: {}, additionalProperties: false }
          },
          {
            name: "list_workers",
            description: "List Cloudflare Workers in the configured account.",
            inputSchema: { type: "object", properties: {}, additionalProperties: false }
          },
          {
            name: "list_d1_databases",
            description: "List D1 databases in the configured Cloudflare account.",
            inputSchema: { type: "object", properties: {}, additionalProperties: false }
          },
          {
            name: "query_project_d1",
            description: "Run a read-only SELECT query against the configured Global Health Tracker D1 database. Only one SELECT statement is accepted.",
            inputSchema: {
              type: "object",
              properties: { sql: { type: "string", minLength: 1, maxLength: 4000 } },
              required: ["sql"],
              additionalProperties: false
            }
          }
        ]
      });
    }

    if (message.method === "tools/call") {
      const name = message.params?.name;
      const args = message.params?.arguments || {};
      try {
        const result = await callTool(name, args, env);
        return rpcResult(message.id, {
          content: [{ type: "text", text: JSON.stringify(result) }],
          isError: false
        });
      } catch (error) {
        return rpcResult(message.id, {
          content: [{ type: "text", text: error.message || "Tool execution failed" }],
          isError: true
        });
      }
    }

    return rpcError(message.id ?? null, -32601, "Method not found");
  }
};

async function callTool(name, args, env) {
  if (name === "project_health") {
    if (!env.PROJECT_URL) throw new Error("PROJECT_URL secret/variable is not configured");
    const response = await fetch(new URL("/api/health", env.PROJECT_URL));
    return { httpStatus: response.status, body: await safeJson(response) };
  }

  if (!env.CF_API_TOKEN || !env.CF_ACCOUNT_ID) {
    throw new Error("Cloudflare account credentials are not configured on this Worker");
  }

  if (name === "list_workers") {
    return cfGet(`/accounts/${encodeURIComponent(env.CF_ACCOUNT_ID)}/workers/scripts`, env);
  }

  if (name === "list_d1_databases") {
    return cfGet(`/accounts/${encodeURIComponent(env.CF_ACCOUNT_ID)}/d1/database`, env);
  }

  if (name === "query_project_d1") {
    if (!env.D1_DATABASE_ID) throw new Error("D1_DATABASE_ID is not configured");
    const sql = String(args.sql || "").trim();
    if (!/^SELECT\b/i.test(sql) || /;/.test(sql) || /\b(INSERT|UPDATE|DELETE|REPLACE|DROP|ALTER|CREATE|ATTACH|DETACH|PRAGMA)\b/i.test(sql)) {
      throw new Error("Only a single read-only SELECT statement is allowed");
    }
    const response = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(env.CF_ACCOUNT_ID)}/d1/database/${encodeURIComponent(env.D1_DATABASE_ID)}/query`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${env.CF_API_TOKEN}`,
          "content-type": "application/json"
        },
        body: JSON.stringify({ sql })
      }
    );
    const payload = await response.json();
    if (!response.ok || payload.success === false) {
      throw new Error(payload.errors?.map(e => e.message).join("; ") || `Cloudflare API error ${response.status}`);
    }
    return payload.result;
  }

  throw new Error("Unknown tool");
}

async function cfGet(path, env) {
  const response = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
    headers: { authorization: `Bearer ${env.CF_API_TOKEN}` }
  });
  const payload = await response.json();
  if (!response.ok || payload.success === false) {
    throw new Error(payload.errors?.map(e => e.message).join("; ") || `Cloudflare API error ${response.status}`);
  }
  return payload.result;
}

async function safeJson(response) {
  try { return await response.json(); } catch { return { message: "Non-JSON response" }; }
}
function rpcResult(id, result) {
  return json({ jsonrpc: "2.0", id, result }, 200);
}
function rpcError(id, code, message) {
  return json({ jsonrpc: "2.0", id, error: { code, message } }, 200);
}
function json(value, status) {
  return new Response(JSON.stringify(value), { status, headers: { ...JSON_HEADERS, ...corsHeaders() } });
}
function corsHeaders() {
  return {
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "POST, GET, OPTIONS",
    "access-control-allow-headers": "content-type, authorization, mcp-session-id, mcp-protocol-version"
  };
}
