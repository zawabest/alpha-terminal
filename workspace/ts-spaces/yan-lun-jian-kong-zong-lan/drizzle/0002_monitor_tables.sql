DROP TABLE entries;
--> statement-breakpoint
CREATE TABLE alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  monitor TEXT NOT NULL,
  alert_key TEXT NOT NULL UNIQUE,
  version INTEGER NOT NULL,
  occurred_at TEXT NOT NULL,
  image_blob_key TEXT,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE monitor_status (
  monitor TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL,
  cadence TEXT NOT NULL,
  source TEXT NOT NULL,
  last_checked_at TEXT,
  last_alert_at TEXT,
  metric_label TEXT,
  metric_value TEXT,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE gov_statements (
  id TEXT PRIMARY KEY,
  statement_date TEXT NOT NULL,
  governor TEXT NOT NULL,
  governor_name TEXT NOT NULL,
  source TEXT NOT NULL,
  summary TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
