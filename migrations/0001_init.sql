CREATE TABLE IF NOT EXISTS indicators (
  pathogen TEXT NOT NULL,
  week_end TEXT NOT NULL,
  percent_test_positivity REAL,
  fetched_at TEXT NOT NULL,
  PRIMARY KEY (pathogen, week_end)
);
CREATE INDEX IF NOT EXISTS idx_indicators_week ON indicators(week_end DESC);
CREATE TABLE IF NOT EXISTS sync_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  records INTEGER NOT NULL,
  status TEXT NOT NULL
);
