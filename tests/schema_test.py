import sqlite3
from pathlib import Path

root = Path(__file__).resolve().parents[1]
db = sqlite3.connect(":memory:")
db.execute("PRAGMA foreign_keys = ON")
db.executescript("""
CREATE TABLE indicators (
  pathogen TEXT NOT NULL,
  week_end TEXT NOT NULL,
  percent_test_positivity REAL,
  fetched_at TEXT NOT NULL,
  PRIMARY KEY (pathogen, week_end)
);
CREATE TABLE sync_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  records INTEGER NOT NULL,
  status TEXT NOT NULL
);
""")
migration = (root / "migrations" / "0002_surveillance_news.sql").read_text(encoding="utf-8")
db.executescript(migration)

tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
required = {"indicators", "sync_log", "surveillance_records", "health_news", "alert_delivery"}
assert required.issubset(tables), f"Missing tables: {required - tables}"

db.execute(
    "INSERT INTO surveillance_records (source,country,pathogen,indicator,period,value,unit,source_url,fetched_at) VALUES (?,?,?,?,?,?,?,?,?)",
    ("WHO FluNet", "Egypt", "Influenza", "detections", "2026-W50", 12, "specimens", "https://www.who.int/tools/flunet", "2026-12-26T00:00:00Z"),
)
try:
    db.execute(
        "INSERT INTO surveillance_records (source,country,pathogen,indicator,period,value,unit,source_url,fetched_at) VALUES (?,?,?,?,?,?,?,?,?)",
        ("WHO FluNet", "Egypt", "Influenza", "detections", "2026-W50", 13, "specimens", "https://www.who.int/tools/flunet", "2026-12-26T00:00:00Z"),
    )
    raise AssertionError("Duplicate surveillance key was accepted")
except sqlite3.IntegrityError:
    pass

news_id = db.execute(
    "INSERT INTO health_news (source,title,url,summary,published_at,verification_status,fetched_at) VALUES (?,?,?,?,?,?,?)",
    ("WHO", "Test bulletin", "https://www.who.int/test", "", None, "official_source", "2026-12-26T00:00:00Z"),
).lastrowid
for status in ("failed", "sent"):
    db.execute(
        """INSERT INTO alert_delivery (news_id,channel,delivered_at,status,detail) VALUES (?,?,?,?,?)
           ON CONFLICT(news_id,channel) DO UPDATE SET delivered_at=excluded.delivered_at,status=excluded.status,detail=excluded.detail""",
        (news_id, "telegram", "2026-12-26T00:00:00Z", status, "test"),
    )
assert db.execute("SELECT COUNT(*) FROM alert_delivery").fetchone()[0] == 1
assert db.execute("SELECT status FROM alert_delivery").fetchone()[0] == "sent"
print("PASS: migration creates all required tables, uniqueness constraints and Telegram delivery upsert.")
