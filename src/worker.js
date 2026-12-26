const CDC_URL = "https://data.cdc.gov/resource/seuz-s2cv.json?$select=week_end,pathogen,percent_test_positivity&$order=week_end%20DESC&$limit=100";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/health") {
      return json({ ok: true, service: "Global Health Tracker API", time: new Date().toISOString() });
    }
    if (url.pathname === "/api/indicators") {
      const rows = await env.DB.prepare(
        "SELECT pathogen, week_end, percent_test_positivity, fetched_at FROM indicators ORDER BY week_end DESC LIMIT 100"
      ).all();
      const latest = await env.DB.prepare("SELECT MAX(fetched_at) AS last_updated FROM indicators").first();
      return json({ data: rows.results || [], lastUpdated: latest?.last_updated || null, coverage: "United States CDC surveillance data" });
    }
    return env.ASSETS.fetch(request);
  },
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(updateCDC(env));
  }
};

async function updateCDC(env) {
  const response = await fetch(CDC_URL, { headers: { "Accept": "application/json" } });
  if (!response.ok) throw new Error(`CDC request failed: ${response.status}`);
  const rows = await response.json();
  const now = new Date().toISOString();
  const batch = [];
  for (const row of rows) {
    if (!row.week_end || !row.pathogen || row.percent_test_positivity == null) continue;
    batch.push(env.DB.prepare(
      `INSERT INTO indicators (pathogen, week_end, percent_test_positivity, fetched_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(pathogen, week_end) DO UPDATE SET
       percent_test_positivity=excluded.percent_test_positivity, fetched_at=excluded.fetched_at`
    ).bind(String(row.pathogen), String(row.week_end), Number(row.percent_test_positivity), now));
  }
  if (batch.length) await env.DB.batch(batch);
  await env.DB.prepare("INSERT INTO sync_log (source, fetched_at, records, status) VALUES (?, ?, ?, ?)")
    .bind("CDC Socrata", now, batch.length, "success").run();
}
function json(data) {
  return new Response(JSON.stringify(data), {
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
      "access-control-allow-origin": "*" }
  });
}
