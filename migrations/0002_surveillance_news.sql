-- Additive surveillance, news and alert tables. Existing indicators and sync_log are preserved.
CREATE TABLE IF NOT EXISTS surveillance_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL,
  country TEXT NOT NULL,
  pathogen TEXT NOT NULL,
  indicator TEXT NOT NULL,
  period TEXT NOT NULL,
  value REAL NOT NULL,
  unit TEXT,
  source_url TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  UNIQUE(source, country, pathogen, indicator, period)
);
CREATE INDEX IF NOT EXISTS idx_surveillance_period ON surveillance_records(period DESC);
CREATE INDEX IF NOT EXISTS idx_surveillance_country ON surveillance_records(country, period DESC);
CREATE INDEX IF NOT EXISTS idx_surveillance_source ON surveillance_records(source, fetched_at DESC);

CREATE TABLE IF NOT EXISTS health_news (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL,
  title TEXT NOT NULL,
  url TEXT NOT NULL UNIQUE,
  summary TEXT,
  published_at TEXT,
  verification_status TEXT NOT NULL DEFAULT 'official_source',
  fetched_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_health_news_published ON health_news(published_at DESC);

CREATE TABLE IF NOT EXISTS alert_delivery (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  news_id INTEGER NOT NULL,
  channel TEXT NOT NULL,
  delivered_at TEXT NOT NULL,
  status TEXT NOT NULL,
  detail TEXT,
  UNIQUE(news_id, channel),
  FOREIGN KEY(news_id) REFERENCES health_news(id)
);
