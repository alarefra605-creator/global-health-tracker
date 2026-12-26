import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import {
  isoWeekStart, parseCSV, parseNewsFeed, selectECDCRows,
  saveSurveillance, runSource
} from "../src/worker.js";

function fakeD1() {
  const db = new DatabaseSync(":memory:");
  for (const file of ["0001_init.sql", "0002_surveillance_news.sql"]) {
    db.exec(readFileSync(new URL("../migrations/" + file, import.meta.url), "utf8"));
  }
  const prepare = sql => ({
    bind: (...args) => ({
      first: async () => db.prepare(sql).get(...args),
      run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...args).changes) } })
    })
  });
  return { db, env: { DB: { prepare } } };
}

const year = new Date().getUTCFullYear();
const ecdcCsv = [
  "survtype,countryname,yearweek,pathogen,pathogentype,pathogensubtype,indicator,age,value",
  `primary care sentinel,Austria,${year}-W10,Influenza,Influenza,total,detections,total,52`,
  `primary care sentinel,Austria,${year}-W10,Influenza,Influenza A,A(H3),detections,total,0`,
  `primary care sentinel,Austria,${year}-W10,Influenza,Influenza,total,tests,total,`
].join("\n");

test("ISO week start handles year boundaries and invalid weeks", () => {
  assert.equal(isoWeekStart("2026-W01").toISOString().slice(0,10), "2025-12-29");
  assert.equal(isoWeekStart("2026W53").toISOString().slice(0,10), "2026-12-28");
  assert.equal(isoWeekStart("2026-W54"), null);
  assert.equal(isoWeekStart("yearweek"), null);
});

test("CSV parser preserves quoted commas and escaped quotes", () => {
  const rows = [...parseCSV('country,title\nEgypt,"Health, update"\nFrance,"A ""quoted"" title"')];
  assert.deepEqual(rows, [
    ["country","title"],
    ["Egypt","Health, update"],
    ["France",'A "quoted" title']
  ]);
});

test("ECDC keeps all-age totals and skips subtypes and empty values", () => {
  assert.deepEqual(selectECDCRows(ecdcCsv).rows, [
    ["Austria","Influenza","detections",`${year}-W10`,52,"tests_or_detections"]
  ]);
});

test("unchanged surveillance rows are not rewritten; changed values are corrected", async () => {
  const { db, env } = fakeD1();
  const rows = selectECDCRows(ecdcCsv).rows;
  assert.equal(await saveSurveillance(env, "ECDC ERVISS", "u", rows), 1);
  assert.equal(await saveSurveillance(env, "ECDC ERVISS", "u", rows), 0);
  db.exec("UPDATE surveillance_records SET value=0");
  assert.equal(await saveSurveillance(env, "ECDC ERVISS", "u", rows), 1);
  assert.equal(db.prepare("SELECT value FROM surveillance_records").get().value, 52);
  db.close();
});

test("sync log records running, success and error states", async () => {
  const { db, env } = fakeD1();
  await runSource(env, "successful source", async () => {
    assert.equal(db.prepare("SELECT status FROM sync_log").get().status, "running");
    return 3;
  });
  await runSource(env, "failed source", async () => { throw new Error("boom"); });
  assert.deepEqual(
    db.prepare("SELECT status FROM sync_log ORDER BY id").all().map(row => row.status),
    ["success", "error: boom"]
  );
  db.close();
});

test("ECDC retains RSV totals, merges identical rows and skips conflicting totals", () => {
  const header = ecdcCsv.split("\n")[0];
  const line = (week, value) =>
    `primary care sentinel,Austria,${year}-W${week},RSV,RSV,RSV,detections,total,${value}`;
  const result = selectECDCRows([
    header, line("10",4), line("10",4), line("11",1), line("11",2)
  ].join("\n"));
  assert.deepEqual(result.rows.map(row => [row[3],row[4]]), [[`${year}-W10`,4]]);
  assert.equal(result.conflicts, 1);
});

test("news parser accepts RSS items and Atom entries without keyword filtering", () => {
  const rss = `<rss><channel><item><title>Official health bulletin</title><link>https://example.org/news/1</link><description><![CDATA[Routine public-health update]]></description><pubDate>Sat, 26 Dec 2026 10:00:00 GMT</pubDate></item></channel></rss>`;
  const atom = `<feed><entry><title>Respiratory update</title><link rel="alternate" href="https://example.org/news/2"/><summary>Weekly report</summary><updated>2026-12-26T10:00:00Z</updated></entry></feed>`;
  assert.equal(parseNewsFeed(rss)[0].url, "https://example.org/news/1");
  assert.equal(parseNewsFeed(rss)[0].summary, "Routine public-health update");
  assert.equal(parseNewsFeed(atom)[0].url, "https://example.org/news/2");
});
