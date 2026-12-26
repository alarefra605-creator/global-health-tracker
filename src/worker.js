const CDC_URL = "https://data.cdc.gov/resource/seuz-s2cv.json?$select=week_end,pathogen,percent_test_positivity&$order=week_end%20DESC&$limit=100";
const WHO_FLUNET_URL = "https://xmart-api-public.who.int/FLUMART/VIW_FNT?$format=csv&$filter=ISO_YEAR%20ge%202025";
const ECDC_URL = "https://raw.githubusercontent.com/EU-ECDC/Respiratory_viruses_weekly_data/main/data/sentinelTestsDetectionsPositivity.csv";
const WHO_DON_RSS = "https://www.who.int/feeds/entity/csr/don/en/rss.xml";
const ECDC_NEWS_RSS = "https://www.ecdc.europa.eu/en/taxonomy/term/1307/feed";
const ECDC_EPI_RSS = "https://www.ecdc.europa.eu/en/taxonomy/term/1310/feed";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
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
      if (url.pathname === "/api/surveillance") {
        const source = url.searchParams.get("source");
        const country = url.searchParams.get("country");
        const pathogen = url.searchParams.get("pathogen");
        const limit = Math.min(Math.max(Number(url.searchParams.get("limit") || 500), 1), 2000);
        let sql = "SELECT source,country,pathogen,indicator,period,value,unit,source_url,fetched_at FROM surveillance_records WHERE 1=1";
        const args = [];
        if (source) { sql += " AND source=?"; args.push(source); }
        if (country) { sql += " AND country=?"; args.push(country); }
        if (pathogen) { sql += " AND pathogen=?"; args.push(pathogen); }
        sql += " ORDER BY period DESC, country ASC LIMIT ?";
        args.push(limit);
        const rows = await env.DB.prepare(sql).bind(...args).all();
        const summary = await env.DB.prepare(
          "SELECT source,COUNT(*) AS records,MAX(fetched_at) AS last_fetched,MAX(period) AS latest_period FROM surveillance_records GROUP BY source"
        ).all();
        return json({ data: rows.results || [], sources: summary.results || [], note: "Country-level surveillance observations. Reporting coverage and definitions differ by source; records are not total case counts." });
      }
      if (url.pathname === "/api/news") {
        const limit = Math.min(Math.max(Number(url.searchParams.get("limit") || 30), 1), 100);
        const rows = await env.DB.prepare(
          "SELECT source,title,url,summary,published_at,verification_status,fetched_at FROM health_news ORDER BY COALESCE(published_at,fetched_at) DESC LIMIT ?"
        ).bind(limit).all();
        return json({ data: rows.results || [], note: "Items are published by official institutions. Publication by an official source does not by itself mean an outbreak is newly confirmed." });
      }
      if (url.pathname === "/api/sync-status") {
        const rows = await env.DB.prepare("SELECT source,fetched_at,records,status FROM sync_log ORDER BY id DESC LIMIT 30").all();
        return json({ data: rows.results || [] });
      }
      return env.ASSETS.fetch(request);
    } catch (error) {
      return json({ ok: false, error: "Request failed", detail: String(error?.message || error) }, 500);
    }
  },
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(runScheduledSync(env));
  }
};

async function runScheduledSync(env) {
  await runSource(env, "CDC Socrata", () => updateCDC(env));
  await runSource(env, "WHO FluNet", () => updateWHOFluNet(env));
  await runSource(env, "ECDC ERVISS", () => updateECDC(env));
  await runSource(env, "WHO Disease Outbreak News", () => updateNewsFeed(env, WHO_DON_RSS, "WHO"));
  await runSource(env, "ECDC News", () => updateNewsFeed(env, ECDC_NEWS_RSS, "ECDC"));
  await runSource(env, "ECDC Epidemiological Updates", () => updateNewsFeed(env, ECDC_EPI_RSS, "ECDC Epidemiological Updates"));
  await retryPendingTelegram(env);
}

async function runSource(env, source, operation) {
  const started = new Date().toISOString();
  try {
    const records = await operation();
    await env.DB.prepare("INSERT INTO sync_log (source,fetched_at,records,status) VALUES (?,?,?,?)")
      .bind(source, new Date().toISOString(), Number(records || 0), "success").run();
  } catch (error) {
    await env.DB.prepare("INSERT INTO sync_log (source,fetched_at,records,status) VALUES (?,?,?,?)")
      .bind(source, new Date().toISOString(), 0, "error: " + String(error?.message || error).slice(0, 400)).run();
  }
}

async function updateCDC(env) {
  const response = await fetch(CDC_URL, { headers: { Accept: "application/json" } });
  if (!response.ok) throw new Error("CDC HTTP " + response.status);
  const rows = await response.json();
  const now = new Date().toISOString(), batch = [];
  for (const row of rows) {
    if (!row.week_end || !row.pathogen || row.percent_test_positivity == null) continue;
    const value = Number(row.percent_test_positivity);
    if (!Number.isFinite(value)) continue;
    batch.push(env.DB.prepare(
      `INSERT INTO indicators (pathogen,week_end,percent_test_positivity,fetched_at)
       VALUES (?,?,?,?) ON CONFLICT(pathogen,week_end) DO UPDATE SET
       percent_test_positivity=excluded.percent_test_positivity,fetched_at=excluded.fetched_at`
    ).bind(String(row.pathogen), String(row.week_end), value, now));
  }
  for (let i=0;i<batch.length;i+=100) await env.DB.batch(batch.slice(i,i+100));
  return batch.length;
}

async function updateWHOFluNet(env) {
  const response = await fetch(WHO_FLUNET_URL, { headers: { Accept: "text/csv" } });
  if (!response.ok) throw new Error("WHO FluNet HTTP " + response.status);
  const iterator = parseCSV(await response.text()), first = iterator.next();
  if (first.done) throw new Error("WHO FluNet returned no header");
  const headers = first.value.map(x => x.trim().toUpperCase()), col = name => headers.indexOf(name);
  for (const name of ["COUNTRY_AREA_TERRITORY","ISO_WEEKSTARTDATE","ISO_YEAR","ISO_WEEK","INF_ALL","SPEC_PROCESSED_NB"]) {
    if (col(name) < 0) throw new Error("WHO FluNet schema missing " + name);
  }
  const now = new Date().toISOString(); let batch = [], count = 0;
  for (const row of iterator) {
    const country = row[col("COUNTRY_AREA_TERRITORY")], start = row[col("ISO_WEEKSTARTDATE")];
    const positiveRaw = row[col("INF_ALL")], specimensRaw = row[col("SPEC_PROCESSED_NB")];
    const positive = Number(positiveRaw), specimens = Number(specimensRaw);
    if (!country || !start || String(positiveRaw ?? "").trim() === "" || String(specimensRaw ?? "").trim() === "" ||
        !Number.isFinite(positive) || !Number.isFinite(specimens)) continue;
    const week = String(start).slice(0,10);
    batch.push(surveillanceInsert(env,"WHO FluNet",country,"Influenza","detections",week,positive,"specimens","https://www.who.int/tools/flunet",now));
    if (specimens > 0) batch.push(surveillanceInsert(env,"WHO FluNet",country,"Influenza","specimens_processed",week,specimens,"specimens","https://www.who.int/tools/flunet",now));
    const negativeIndex = col("INF_NEGATIVE");
    if (negativeIndex >= 0) {
      const negativeRaw = row[negativeIndex], negative = Number(negativeRaw), denominator = positive + negative;
      if (String(negativeRaw ?? "").trim() !== "" && Number.isFinite(negative) && denominator > 0) batch.push(surveillanceInsert(env,"WHO FluNet",country,"Influenza","positivity",week,
        Number((positive / denominator * 100).toFixed(3)),"percent","https://www.who.int/tools/flunet",now));
    }
    if (batch.length >= 80) { count += batch.length; await env.DB.batch(batch); batch = []; }
  }
  if (batch.length) { count += batch.length; await env.DB.batch(batch); }
  return count;
}

async function updateECDC(env) {
  const response = await fetch(ECDC_URL, { headers: { Accept: "text/csv" } });
  if (!response.ok) throw new Error("ECDC dataset HTTP " + response.status);
  const csvText = await response.text();
  const iterator = parseCSV(csvText), first = iterator.next();
  if (first.done) throw new Error("ECDC dataset returned no header");
  const headers = first.value.map(x => x.trim().toLowerCase()), col = name => headers.indexOf(name);
  for (const name of ["countryname","yearweek","pathogen","indicator","value"]) {
    if (col(name) < 0) throw new Error("ECDC dataset schema missing " + name);
  }

  let latestPeriod = "", skipHeader = true;
  for (const row of parseCSV(csvText)) {
    if (skipHeader) { skipHeader = false; continue; }
    const period = String(row[col("yearweek")] || "");
    if (period && period > latestPeriod) latestPeriod = period;
  }
  const latestWeek = isoWeekStart(latestPeriod);
  if (!latestWeek) throw new Error("ECDC dataset has an unsupported yearweek value: " + latestPeriod);
  const ageDays = (Date.now() - latestWeek.getTime()) / 86400000;
  if (ageDays > 42) {
    throw new Error("ECDC downloadable dataset is stale: latest observation " + latestPeriod +
      " is " + Math.floor(ageDays) + " days old; no new records imported");
  }

  const minYear = new Date().getUTCFullYear() - 2, now = new Date().toISOString();
  let batch = [], count = 0;
  for (const row of parseCSV(csvText)) {
    const period = row[col("yearweek")], country = row[col("countryname")];
    const year = Number(String(period || "").slice(0,4)), indicator = String(row[col("indicator")] || "").toLowerCase();
    const value = Number(row[col("value")]);
    if (!country || !period || !Number.isFinite(year) || year < minYear || !Number.isFinite(value)) continue;
    if (!["positivity","detections","tests"].includes(indicator)) continue;
    const pathogen = row[col("pathogen")] || "Unknown", unit = indicator === "positivity" ? "percent" : "tests_or_detections";
    batch.push(surveillanceInsert(env,"ECDC ERVISS",country,pathogen,indicator,period,value,unit,
      "https://github.com/EU-ECDC/Respiratory_viruses_weekly_data",now));
    if (batch.length >= 80) { count += batch.length; await env.DB.batch(batch); batch = []; }
  }
  if (batch.length) { count += batch.length; await env.DB.batch(batch); }
  return count;
}

export function isoWeekStart(value) {
  const match = String(value || "").match(/^(\\d{4})-?W?(\\d{2})$/i);
  if (!match) return null;
  const year = Number(match[1]), week = Number(match[2]);
  if (week < 1 || week > 53) return null;
  const jan4 = new Date(Date.UTC(year,0,4));
  const mondayOffset = (jan4.getUTCDay() + 6) % 7;
  return new Date(Date.UTC(year,0,4 - mondayOffset + (week - 1) * 7));
}
function surveillanceInsert(env,source,country,pathogen,indicator,period,value,unit,sourceUrl,fetchedAt) {
  return env.DB.prepare(
    `INSERT INTO surveillance_records (source,country,pathogen,indicator,period,value,unit,source_url,fetched_at)
     VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(source,country,pathogen,indicator,period)
     DO UPDATE SET value=excluded.value,unit=excluded.unit,source_url=excluded.source_url,fetched_at=excluded.fetched_at`
  ).bind(source,country,pathogen,indicator,period,value,unit,sourceUrl,fetchedAt);
}

async function runBatches(env, statements) {
  for (let i=0;i<statements.length;i+=80) await env.DB.batch(statements.slice(i,i+80));
}

async function updateNewsFeed(env, feedUrl, source) {
  const response = await fetch(feedUrl, { headers: { Accept: "application/rss+xml, application/xml, text/xml" } });
  if (!response.ok) throw new Error(source + " RSS HTTP " + response.status);
  const xml = await response.text();
  const items = [...xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)].slice(0,50);
  let inserted = 0;
  for (const match of items) {
    const item = match[1];
    const title = xmlTag(item,"title"), link = xmlTag(item,"link"), description = xmlTag(item,"description");
    const published = xmlTag(item,"pubDate");
    if (!title || !link || !/^https:\/\//i.test(link)) continue;
    const haystack = (title+" "+description).toLowerCase();
    if (!/(outbreak|epidemic|pandemic|influenza|avian flu|virus|mpox|cholera|ebola|dengue|measles|covid|respiratory|infectious)/i.test(haystack)) continue;
    const date = published ? new Date(published) : null;
    const publishedAt = date && Number.isFinite(date.getTime()) ? date.toISOString() : null;
    const result = await env.DB.prepare(
      `INSERT INTO health_news (source,title,url,summary,published_at,verification_status,fetched_at)
       VALUES (?,?,?,?,?,'official_source',?) ON CONFLICT(url) DO NOTHING`
    ).bind(source,title.slice(0,500),link,stripHTML(description).slice(0,1200),publishedAt,new Date().toISOString()).run();
    if (result.meta?.changes) inserted += 1;
  }
  return inserted;
}

async function sendTelegramIfConfigured(env, source, title, link) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) return;
  const message = "Official health update ("+source+")\n"+title+"\n"+link;
  let response, result = {};
  try {
    response = await fetch("https://api.telegram.org/bot"+env.TELEGRAM_BOT_TOKEN+"/sendMessage", {
      method:"POST", headers:{"content-type":"application/json"},
      body:JSON.stringify({chat_id:env.TELEGRAM_CHAT_ID,text:message,disable_web_page_preview:true})
    });
    result = await response.json().catch(()=>({}));
  } catch (error) {
    response = { ok: false, status: 0 };
  }
  const news = await env.DB.prepare("SELECT id FROM health_news WHERE url=?").bind(link).first();
  if (news?.id) {
    await env.DB.prepare(
      `INSERT INTO alert_delivery (news_id,channel,delivered_at,status,detail) VALUES (?,?,?,?,?)
       ON CONFLICT(news_id,channel) DO UPDATE SET
       delivered_at=excluded.delivered_at,status=excluded.status,detail=excluded.detail`
    ).bind(news.id,"telegram",new Date().toISOString(),response.ok && result.ok ? "sent" : "failed",
      response.ok ? "Telegram API response" : "HTTP "+response.status).run();
  }
}

async function retryPendingTelegram(env) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) return;
  const pending = await env.DB.prepare(
    `SELECT n.source,n.title,n.url
     FROM health_news n
     LEFT JOIN alert_delivery a ON a.news_id=n.id AND a.channel='telegram'
     WHERE a.id IS NULL OR (a.status!='sent' AND julianday(a.delivered_at)<=julianday('now','-6 hours'))
     ORDER BY COALESCE(n.published_at,n.fetched_at) DESC
     LIMIT 10`
  ).all();
  for (const item of pending.results || []) {
    await sendTelegramIfConfigured(env,item.source,item.title,item.url);
  }
}

function xmlTag(xml, tag) {
  const match = xml.match(new RegExp("<"+tag+"(?:\\s[^>]*)?>([\\s\\S]*?)<\\/"+tag+">","i"));
  if (!match) return "";
  return decodeXML(match[1].replace(/^<!\[CDATA\[|\]\]>$/g,"").trim());
}
function decodeXML(value) {
  return value.replace(/&amp;/g,"&").replace(/&lt;/g,"<").replace(/&gt;/g,">")
    .replace(/&quot;/g,'"').replace(/&#39;|&apos;/g,"'");
}
function stripHTML(value) { return decodeXML(String(value||"").replace(/<[^>]*>/g," ").replace(/\s+/g," ").trim()); }

export function* parseCSV(text) {
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
  let row = [], field = "", quoted = false;
  for (let i=0;i<text.length;i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i+1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n") { row.push(field.replace(/\r$/,"")); yield row; row = []; field = ""; }
    else field += c;
  }
  if (field.length || row.length) { row.push(field.replace(/\r$/,"")); yield row; }
}

function json(data,status=200) {
  return new Response(JSON.stringify(data), {
    status, headers: { "content-type":"application/json; charset=utf-8","cache-control":"no-store","access-control-allow-origin":"*" }
  });
}
