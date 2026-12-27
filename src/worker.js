const CDC_URL = "https://data.cdc.gov/resource/seuz-s2cv.json?$select=week_end,pathogen,percent_test_positivity&$order=week_end%20DESC&$limit=100";
const WHO_FLUNET_URL = "https://xmart-api-public.who.int/FLUMART/VIW_FNT?$format=csv&$filter=ISO_YEAR%20ge%202025";
const ECDC_URL = "https://raw.githubusercontent.com/EU-ECDC/Respiratory_viruses_weekly_data/main/data/sentinelTestsDetectionsPositivity.csv";
const WHO_DON_API_URL = "https://www.who.int/api/news/diseaseoutbreaknews?$orderby=PublicationDate%20desc&$top=50";
const WHO_AFRO_RSS = "https://www.afro.who.int/rss/emergencies.xml";
const ECDC_NEWS_RSS = "https://www.ecdc.europa.eu/en/taxonomy/term/1307/feed";
const ECDC_EPI_RSS = "https://www.ecdc.europa.eu/en/taxonomy/term/1310/feed";
const ECDC_CDTR_RSS = "https://www.ecdc.europa.eu/en/taxonomy/term/1505/feed";
const ECDC_RISK_RSS = "https://www.ecdc.europa.eu/en/taxonomy/term/1295/feed";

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
    // Check news frequently without re-downloading the large surveillance datasets.
    if (controller.cron === "*/15 * * * *") ctx.waitUntil(runNewsSync(env));
    else ctx.waitUntil(runScheduledSync(env));
  }
};

export async function runScheduledSync(env) {
  // Isolate sources so one upstream failure cannot stop the remaining feeds.
  await runSource(env, "CDC Socrata", () => updateCDC(env));
  await runSource(env, "WHO FluNet", () => updateWHOFluNet(env));
  await runSource(env, "ECDC ERVISS", () => updateECDC(env));
  await runNewsSync(env);
  try { await retryPendingTelegram(env); }
  catch (error) { console.error("Telegram retry failed", error); }
}

export async function runNewsSync(env) {
  await runSource(env, "WHO Disease Outbreak News", () => updateWHODiseaseOutbreakNews(env));
  await runSource(env, "WHO AFRO Emergencies", () => updateNewsFeed(env, WHO_AFRO_RSS, "WHO AFRO"));
  await runSource(env, "ECDC News", () => updateNewsFeed(env, ECDC_NEWS_RSS, "ECDC"));
  await runSource(env, "ECDC Epidemiological Updates", () => updateNewsFeed(env, ECDC_EPI_RSS, "ECDC Epidemiological Updates"));
  await runSource(env, "ECDC Communicable Disease Threats", () => updateNewsFeed(env, ECDC_CDTR_RSS, "ECDC CDTR"));
  await runSource(env, "ECDC Risk Assessments", () => updateNewsFeed(env, ECDC_RISK_RSS, "ECDC Risk Assessments"));
  return { ok: true };
}

export async function runSource(env, source, operation) {
  let logId = null;
  try {
    const row = await env.DB.prepare(
      "INSERT INTO sync_log (source,fetched_at,records,status) VALUES (?,?,0,'running') RETURNING id"
    ).bind(source, new Date().toISOString()).first();
    logId = row?.id ?? null;
  } catch (error) {
    console.error("sync_log insert failed", source, error);
  }

  let records = 0, status = "success";
  try {
    records = Number(await operation() || 0);
    if (!Number.isFinite(records)) records = 0;
  } catch (error) {
    status = "error: " + String(error?.message || error).slice(0, 400);
    console.error("Sync failed", source, error);
  }

  if (logId !== null) {
    try {
      await env.DB.prepare("UPDATE sync_log SET fetched_at=?,records=?,status=? WHERE id=?")
        .bind(new Date().toISOString(), records, status, logId).run();
    } catch (error) {
      console.error("sync_log update failed", source, error);
    }
  }
  return { source, records, status };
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

export function selectECDCRows(csvText) {
  const iterator = parseCSV(csvText), first = iterator.next();
  if (first.done) throw new Error("ECDC dataset returned no header");
  const headers = first.value.map(x => x.trim().toLowerCase()), col = {};
  for (const name of ["survtype","countryname","yearweek","pathogen","pathogentype","pathogensubtype","indicator","age","value"]) {
    col[name] = headers.indexOf(name);
    if (col[name] < 0) throw new Error("ECDC dataset schema missing " + name);
  }

  const minYear = new Date().getUTCFullYear() - 2;
  const byKey = new Map(), conflicts = new Set();
  let latestPeriod = "";
  for (const row of iterator) {
    const get = name => String(row[col[name]] ?? "").trim();
    const period = get("yearweek");
    if (period > latestPeriod) latestPeriod = period;
    const country = get("countryname"), pathogen = get("pathogen");
    const indicator = get("indicator").toLowerCase();

    // Import only the all-age pathogen total, excluding subtype observations.
    if (get("survtype").toLowerCase() !== "primary care sentinel" ||
        get("age").toLowerCase() !== "total" ||
        get("pathogentype") !== pathogen ||
        !["total", pathogen].includes(get("pathogensubtype"))) continue;

    const raw = get("value"), value = Number(raw), year = Number(period.slice(0, 4));
    if (!country || !pathogen || !Number.isFinite(year) || year < minYear ||
        raw === "" || !Number.isFinite(value)) continue;
    if (!["positivity","detections","tests"].includes(indicator)) continue;

    const key = JSON.stringify([country, pathogen, indicator, period]);
    const old = byKey.get(key);
    if (old && old[4] !== value) conflicts.add(key);
    byKey.set(key, [country, pathogen, indicator, period, value,
      indicator === "positivity" ? "percent" : "tests_or_detections"]);
  }
  for (const key of conflicts) byKey.delete(key);
  return { rows: [...byKey.values()], latestPeriod, conflicts: conflicts.size };
}

export async function saveSurveillance(env, source, sourceUrl, rows) {
  const now = new Date().toISOString();
  let changed = 0;
  for (let i = 0; i < rows.length; i += 500) {
    const chunk = rows.slice(i, i + 500);
    const result = await env.DB.prepare(
      `INSERT INTO surveillance_records
       (source,country,pathogen,indicator,period,value,unit,source_url,fetched_at)
       SELECT ?1,
         json_extract(j.value,'$[0]'), json_extract(j.value,'$[1]'),
         json_extract(j.value,'$[2]'), json_extract(j.value,'$[3]'),
         json_extract(j.value,'$[4]'), json_extract(j.value,'$[5]'),
         ?2, ?3
       FROM json_each(?4) AS j WHERE true
       ON CONFLICT(source,country,pathogen,indicator,period)
       DO UPDATE SET value=excluded.value,unit=excluded.unit,
         source_url=excluded.source_url,fetched_at=excluded.fetched_at
       WHERE surveillance_records.value IS NOT excluded.value
          OR surveillance_records.unit IS NOT excluded.unit
          OR surveillance_records.source_url IS NOT excluded.source_url`
    ).bind(source, sourceUrl, now, JSON.stringify(chunk)).run();
    changed += Number(result.meta?.changes || 0);
  }
  return changed;
}

async function updateECDC(env) {
  const response = await fetch(ECDC_URL, { headers: { Accept: "text/csv" } });
  if (!response.ok) throw new Error("ECDC dataset HTTP " + response.status);
  const { rows, latestPeriod, conflicts } = selectECDCRows(await response.text());
  if (conflicts) console.warn("ECDC: skipped " + conflicts + " observations with conflicting totals");

  const latestWeek = isoWeekStart(latestPeriod);
  if (!latestWeek) throw new Error("ECDC dataset has an unsupported yearweek value: " + latestPeriod);
  const ageDays = (Date.now() - latestWeek.getTime()) / 86400000;
  if (ageDays > 42) {
    throw new Error("ECDC downloadable dataset is stale: latest observation " + latestPeriod +
      " is " + Math.floor(ageDays) + " days old; no new records imported");
  }
  return saveSurveillance(env, "ECDC ERVISS",
    "https://github.com/EU-ECDC/Respiratory_viruses_weekly_data", rows);
}

export function isoWeekStart(value) {
  const match = String(value || "").match(/^(\d{4})-?W?(\d{2})$/i);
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

export function parseNewsFeed(xmlText) {
  const blocks = [...xmlText.matchAll(/<(?:item|entry)\b[^>]*>([\s\S]*?)<\/(?:item|entry)>/gi)].slice(0, 100);
  return blocks.map(match => {
    const item = match[1];
    const title = xmlTag(item, "title");
    const link = xmlTag(item, "link") || atomLink(item);
    const description = xmlTag(item, "description") || xmlTag(item, "summary") ||
      xmlTag(item, "content:encoded") || xmlTag(item, "content");
    const published = xmlTag(item, "pubDate") || xmlTag(item, "published") ||
      xmlTag(item, "updated") || xmlTag(item, "dc:date");
    const date = published ? new Date(published) : null;
    return {
      title: stripHTML(title).slice(0, 500),
      url: decodeXML(link).trim(),
      summary: stripHTML(description).slice(0, 1200),
      publishedAt: date && Number.isFinite(date.getTime()) ? date.toISOString() : null
    };
  }).filter(item => item.title && /^https:\/\//i.test(item.url));
}

function atomLink(xml) {
  const match = xml.match(/<(?:[\w.-]+:)?link\b[^>]*\bhref=["']([^"']+)["'][^>]*\/?\s*>/i);
  return match ? decodeXML(match[1].trim()) : "";
}

async function updateNewsFeed(env, feedUrl, source) {
  const response = await fetch(feedUrl, {
    headers: { Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml" }
  });
  if (!response.ok) throw new Error(source + " RSS HTTP " + response.status);

  return storeNewsItems(env, source, parseNewsFeed(await response.text()));
}

async function updateWHODiseaseOutbreakNews(env) {
  const response = await fetch(WHO_DON_API_URL, { headers: { Accept: "application/json" } });
  if (!response.ok) throw new Error("WHO Disease Outbreak News API HTTP " + response.status);
  const payload = await response.json();
  if (!Array.isArray(payload.value)) throw new Error("WHO Disease Outbreak News API returned an unexpected schema");
  const items = payload.value.map(item => {
    const rawUrl = String(item.ItemDefaultUrl || item.UrlName || "").trim();
    const url = /^https?:\\/\\//i.test(rawUrl) ? rawUrl :
      "https://www.who.int/" + rawUrl.replace(/^\\/+/, "");
    const published = item.PublicationDateAndTime || item.PublicationDate || item.DateCreated;
    const date = published ? new Date(published) : null;
    return {
      title: stripHTML(item.UseOverrideTitle && item.OverrideTitle ? item.OverrideTitle : item.Title || "").slice(0, 500),
      url,
      summary: stripHTML(item.Summary || item.Response || "").slice(0, 1200),
      publishedAt: date && Number.isFinite(date.getTime()) ? date.toISOString() : null
    };
  }).filter(item => item.title && /^https:\\/\\//i.test(item.url));
  return storeNewsItems(env, "WHO", items);
}

async function storeNewsItems(env, source, items) {
  let inserted = 0;
  for (const item of items) {
    // Keep valid official entries; source publication alone is not an outbreak confirmation.
    const result = await env.DB.prepare(
      `INSERT INTO health_news (source,title,url,summary,published_at,verification_status,fetched_at)
       VALUES (?,?,?,?,?,'official_source',?) ON CONFLICT(url) DO NOTHING`
    ).bind(source,item.title,item.url,item.summary,item.publishedAt,new Date().toISOString()).run();

    if (result.meta?.changes) {
      inserted += 1;
      try {
        await sendTelegramIfConfigured(env,source,item.title,item.url);
      } catch (error) {
        console.error("Telegram delivery failed for news item", item.url, error);
      }
    }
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
