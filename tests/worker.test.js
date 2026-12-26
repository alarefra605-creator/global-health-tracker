import test from "node:test";
import assert from "node:assert/strict";
import { isoWeekStart, parseCSV } from "../src/worker.js";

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
