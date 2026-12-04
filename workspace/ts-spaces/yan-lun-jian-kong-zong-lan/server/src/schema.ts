// Drizzle schema for the 投研终端｜言论监控 space.
//
// Three tables, all written by the ingestSync action from the monitors'
// own state files (see DATA-PLAN.md):
//   alerts          — one row per alert infographic produced by either
//                     monitor; the PNG bytes live in ctx.blobs.
//   monitor_status  — one row per monitored person (trump + one per
//                     governor: gov-hinojosa / gov-bottoms / gov-acton /
//                     gov-benson / gov-haaland) with its live status as
//                     last read from the monitor state. The legacy group
//                     row "gov" may still exist in older databases but is
//                     no longer written or displayed.
//   gov_statements  — the governor monitor's deduplicated `seen` list.

import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const alerts = sqliteTable("alerts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  monitor: text("monitor", { enum: ["trump", "gov"] }).notNull(),
  // Source filename, e.g. trump_monitor_asset_sentiment_v13.png — the
  // dedupe key; a file is imported at most once.
  alertKey: text("alert_key").notNull().unique(),
  version: integer("version").notNull(),
  // When the monitor produced the alert (ISO 8601, source timezone kept).
  occurredAt: text("occurred_at").notNull(),
  // The alert's table rows as text, extracted verbatim from the monitor's
  // .py source (rows list): a JSON array of
  // { timeText, governor, coreMeaning, impact } — governor is null for
  // TRUMP rows, impact holds 对标的的影响 (TRUMP) or 政策信号 (GOV).
  // The page renders these as large text cards; the PNG is kept only as
  // the monitors' own archive copy.
  entriesJson: text("entries_json"),
  imageBlobKey: text("image_blob_key"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const monitorStatus = sqliteTable("monitor_status", {
  monitor: text("monitor", {
    enum: [
      "trump",
      "gov",
      "gov-hinojosa",
      "gov-bottoms",
      "gov-acton",
      "gov-benson",
      "gov-haaland",
    ],
  }).primaryKey(),
  enabled: integer("enabled", { mode: "boolean" }).notNull(),
  cadence: text("cadence").notNull(),
  source: text("source").notNull(),
  lastCheckedAt: text("last_checked_at"),
  lastAlertAt: text("last_alert_at"),
  metricLabel: text("metric_label"),
  metricValue: text("metric_value"),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const govStatements = sqliteTable("gov_statements", {
  // The state file's own id, e.g. hinojosa-2026-11-05-cnn-presser-moratorium.
  id: text("id").primaryKey(),
  statementDate: text("statement_date").notNull(),
  governor: text("governor").notNull(),
  governorName: text("governor_name").notNull(),
  source: text("source").notNull(),
  summary: text("summary").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
