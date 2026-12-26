import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { isoWeekStart, parseCSV, selectECDCRows, saveSurveillance, runSource } from "../src/worker.js";

function fakeD1() {
  const db = new DatabaseSync(":memory:");
  for (const f of ["0001_init.sql", "0002_surveillance_news.sql"]) {
    db.exec(readFileSync(new URL("../migrations/" + f, import.meta.url), "utf8"));
  }
  const prepare = sql => ({
    first: async () => db.prepare(sql).get(),
    bind: (...a) => ({
      first: async () => db.prepare(sql).get(...a),
      run: async () => {
        const result = db.prepare(sql).run(...a);
        return { meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid) } };
      }
    })
  });
  return { db, env: { DB: { prepare } } };
}

const year = new Date().getUTCFullYear();
const csv = [
  "survtype,countryname,yearweek,pathogen,pathogentype,pathogensubtype,indicator,age,value",
  `primary care sentinel,Austria,${year}-W10,Influenza,Influenza, total,detections,total,52`,
  `primary care sentinel,Austria,${year}-W10,Influenza,Influenza A,A(H3),detections,total,0`,
  `primary care sentinel,Austria,${year}-W10,Influenza,Influenza,total,tests,total,`
].join("\n");

test("ISO week start handles year boundaries", () => {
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

test("ECDC keeps totals and skips subtypes and empty values", () => {
  assert.deepEqual(selectECDCRows(csv).rows, [
    ["Austria","Influenza","detections",`${year}-W10`,52,"tests_or_detections"]
  ]);
});

test("unchanged rows are not rewritten; wrong values are corrected", async () => {
  const { db, env } = fakeD1(), rows = selectECDCRows(csv).rows;
  assert.equal(await saveSurveillance(env, "ECDC ERVISS", "u", rows), 1);
  assert.equal(await saveSurveillance(env, "ECDC ERVISS", "u", rows), 0);
  db.exec("UPDATE surveillance_records SET value=0");
  assert.equal(await saveSurveillance(env, "ECDC ERVISS", "u", rows), 1);
  assert.equal(db.prepare("SELECT value FROM surveillance_records").get().value, 52);
});

test("sync log records running, success and error", async () => {
  const { db, env } = fakeD1();
  await runSource(env, "a", async () => {
    assert.equal(db.prepare("SELECT status FROM sync_log").get().status, "running");
    return 3;
  });
  await runSource(env, "b", async () => { throw new Error("boom"); });
  assert.deepEqual(
    db.prepare("SELECT status FROM sync_log ORDER BY id").all().map(r => r.status),
    ["success", "error: boom"]
  );
});

test("ECDC keeps RSV totals, merges identical rows and skips conflicting ones", () => {
  const head = csv.split("\n")[0];
  const line = (week, value) =>
    `primary care sentinel,Austria,${year}-W${week},RSV,RSV,RSV,detections,total,${value}`;
  const result = selectECDCRows([head, line(10, 4), line(10, 4), line(11, 1), line(11, 2), line(11, 1)].join("\n"));
  assert.deepEqual(result.rows.map(r => [r[3], r[4]]), [[`${year}-W10`, 4]]);
  assert.equal(result.conflicts, 1);
});
