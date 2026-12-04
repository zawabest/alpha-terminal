// Actions for 投研终端｜言论监控.
//
// Data flow (single retrieval path, per DATA-PLAN.md):
// refreshMonitors — starts a background agent task that re-reads the two
// monitors' own state (hook log/state, gov state.json,
// versioned alert PNGs) and reports back via ingestSync.
// ingestSync — validates, dedupes and stores what the task found:
// alert PNG bytes go to ctx.blobs, rows to ctx.db.
// getOverview — the only read the client needs.

import { defineAction, z, type ActionsModule } from "@hatch/space-sdk";
import { and, desc, eq } from "drizzle-orm";
import * as schema from "./schema";

// ---------------------------------------------------------------------------
// Shared response shapes (hoisted so handler return types stay literal-true).
// ---------------------------------------------------------------------------

const monitorEnum = z.enum(["trump", "gov"]);

// Status rows are stored per monitored person: trump plus one row per
// governor. "gov" is the legacy group row — still accepted so older sync
// payloads validate, but no longer written by the sync task or displayed.
const statusKeyEnum = z.enum([
"trump",
"gov",
"gov-hinojosa",
"gov-bottoms",
"gov-acton",
"gov-benson",
"gov-haaland",
]);

const statusOut = z.object({
monitor: statusKeyEnum,
enabled: z.boolean(),
cadence: z.string(),
source: z.string(),
lastCheckedAt: z.string().nullable(),
lastAlertAt: z.string().nullable(),
metricLabel: z.string().nullable(),
metricValue: z.string().nullable(),
updatedAt: z.string(),
});

const alertEntry = z.object({
// The row's own time cell, verbatim (e.g. "11-09 04:46", "11-04").
timeText: z.string(),
// GOV rows only: the 州长 cell, verbatim (e.g. "得州 Hinojosa").
governor: z.string().nullable(),
// 核心意思 cell, verbatim.
coreMeaning: z.string(),
// 对标的的影响 (TRUMP) / 政策信号 (GOV) cell, verbatim.
impact: z.string(),
});

const alertOut = z.object({
id: z.number(),
monitor: monitorEnum,
version: z.number(),
occurredAt: z.string(),
entries: z.array(alertEntry),
});

const statementOut = z.object({
id: z.string(),
date: z.string(),
governor: z.string(),
governorName: z.string(),
source: z.string(),
summary: z.string(),
});

const overviewResponse = z.object({
statuses: z.array(statusOut),
latestAlerts: z.array(alertOut),
alertHistory: z.array(alertOut),
statements: z.array(statementOut),
lastSyncedAt: z.string().nullable(),
});

const ingestResponse = z.object({
ok: z.literal(true),
alertsAdded: z.number(),
statementsUpserted: z.number(),
statusesUpdated: z.number(),
});

const refreshResponse = z.object({
ok: z.literal(true),
started: z.boolean(),
message: z.string(),
});

const deleteAlertResponse = z.object({
ok: z.literal(true),
deleted: z.boolean(),
});

const dedupeResponse = z.object({
ok: z.literal(true),
deleted: z.number(),
});

// ---------------------------------------------------------------------------
// Sync task assignment. Slugs and file paths only — no private facts.
// ---------------------------------------------------------------------------

const SYNC_TASK_MESSAGE = [
"任务：把 TRUMP 言论监控与州长言论监控的最新状态和最新提醒同步进「投研终端｜言论监控」空间，最后调用该空间的 ingestSync 动作写回。只读下面列出的文件，不要改动任何监控本身的配置、状态文件或定时任务。开始前先调用该空间的 getOverview 动作，看 alertHistory 里已有哪些版本（monitor + version）且 entries 非空——这些版本不用再带文本；只有缺失的版本、或 entries 为空的版本，才需要按下面规则提取文本。空间现在只展示文本、不展示信息图，图片内容不用再带（imageBase64 省略）。",
"",
"提醒文本提取规则（两个监控通用）：每条提醒的文本来自同名 .py 源文件里的 rows 列表（与 .png 同目录、同版本号）。TRUMP 的 rows 是三元组（时间，核心意思，对标的的影响），映射为 entries 元素 { timeText: 第一项, governor: null, coreMeaning: 第二项, impact: 第三项 }；GOV 的 rows 是四元组（时间，州长，核心意思，政策信号），映射为 { timeText: 第一项, governor: 第二项, coreMeaning: 第三项, impact: 第四项 }。rows 内容一字不改、不概括。注意 TRUMP v1 的源文件是 trump_monitor_sentiment.py（生成 trump_monitor_sentiment_v1.png），其余版本与 .png 同名同号。",
"",
"",
"1. 启用状态：读 ~/hooks/definitions 下 trump-monitor 的定义（或用 hooks 工具查看 id=trump-monitor），确认 enabled 与 poll_interval_secs（300 秒 = 每 5 分钟）。",
"2. 上次检查：读 ~/hooks/logs/trump-monitor.jsonl 的最后一行，started_at_ms 换算成 ISO 8601 时间，即为 lastCheckedAt。",
"3. 已见原帖数：读 ~/hooks/state/trump-monitor/seen.json，ids 数组长度即 metricValue，metricLabel 固定「已见原帖」。source 固定「Truth Social 原帖（trumpstruth.org 归档）」，cadence 写「每 5 分钟轮询」。",
"4. 提醒：在 ~/workspace/goals/goal/hidden_files/ 下找 trump_monitor_asset_sentiment_v<N>.png（N 为版本号；另有 v1: trump_monitor_sentiment_v1.png），取版本号最大的 3 个文件。每个文件：alertKey = 文件名，version = N，occurredAt = 文件修改时间（ISO 8601），entries = 按上面规则从对应 .py 的 rows 提取的文本。lastAlertAt = 最大版本号文件的修改时间。",
"",
"",
"1. 启用状态：用 cron 工具查看 id=gov-x-statement-scan，确认 enabled。州长状态按人头写：五位州长各一条状态行，monitor 键分别为 gov-hinojosa、gov-bottoms、gov-acton、gov-benson、gov-haaland（对应 Hinojosa、Bottoms、Acton、Benson、Haaland），不要再写整组的 gov 状态行。每条的 enabled 都取该 cron 的 enabled，cadence 都写「每 4 小时扫描」，source 都写「X 原帖优先 + 采访/官方声明」，metricLabel 都固定「已收录表态」。",
"2. 读 ~/workspace/goals/goal/hidden_files/gov_scan/state.json：每位州长状态行的 lastCheckedAt 都取 last_scan；metricValue 只数这个人自己的表态——seen 数组里 governor 字段等于该州长姓氏（Hinojosa / Bottoms / Acton / Benson / Haaland）的条目数（字符串）。",
"3. statements：把 seen 数组全部条目原样带上（id、date、governor、source、summary 不改字），governorName 按映射补全名：Hinojosa→Gina Hinojosa，Bottoms→Keisha Lance Bottoms，Acton→Amy Acton，Benson→Jocelyn Benson，Haaland→Deb Haaland。",
"4. 提醒：在同一 hidden_files 目录下找 gov_monitor_statement_v<N>.png，取版本号最大的 3 个文件，字段规则与 TRUMP 相同（entries 从对应 .py 的 rows 提取）。lastAlertAt = 最大版本号文件的修改时间。五位州长各自状态行的 lastAlertAt 同此。",
"",
"调用 ingestSync 一次：statuses 带 6 条（trump 1 条＋五位州长各 1 条，不要带整组的 gov 行），alerts 带上面找到的全部提醒（最多 6 条，每条带 entries 文本），statements 带全部 seen 条目。动作端按 alertKey / id 去重，已存在的不会重复入库，所以宁可多带不要漏带。同一 monitor 的同一 version 永远只算同一条提醒：即使同一 version 在目录里出现两个文件名，也只带其中一个，不要以两个 alertKey 重复带上同一条。occurredAt / lastCheckedAt / lastAlertAt 一律用带时区的 ISO 8601 字符串。",
].join("\n");

// ---------------------------------------------------------------------------

// Parses a stored entries_json cell back into validated alert entries.
function parseEntries(json: string | null): z.infer<typeof alertEntry>[] {
if (!json) return [];
try {
const parsed: unknown = JSON.parse(json);
if (!Array.isArray(parsed)) return [];
return parsed.flatMap((item) => {
const result = alertEntry.safeParse(item);
return result.success ? [result.data] : [];
});
} catch {
return [];
}
}

// Identity of one alert round. The same round was historically ingested
// twice under two different source filenames (alertKey), which defeated
// the filename-only dedupe and showed the same card twice with two
// different occurredAt values. monitor + version + the verbatim entries
// are what actually make two rows the same alert.
function alertSignature(
monitor: string,
version: number,
entries: z.infer<typeof alertEntry>[],
): string {
return [
monitor,
String(version),
JSON.stringify(
entries.map((e) => [e.timeText, e.governor, e.coreMeaning, e.impact]),
),
].join("|");
}

function base64ToBytes(b64: string): Uint8Array {
const clean = b64.replace(/\s+/g, "");
const binary = atob(clean);
const bytes = new Uint8Array(binary.length);
for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
return bytes;
}

export const Actions = {
getOverview: defineAction({
description:
"Returns both monitors' status, the latest alert per monitor, the alert history (each with its verbatim text entries), and the recorded governor statements.",
request: z.object({}),
response: overviewResponse,
async handler(ctx): Promise<z.infer<typeof overviewResponse>> {
const db = ctx.db<typeof schema>();

const statusRows = await db.select().from(schema.monitorStatus);
// Fetch per monitor, never one shared limit: version numbers are
// per-monitor sequences, so a single ORDER BY version DESC LIMIT 30
// across both monitors lets TRUMP's high versions (v40+) crowd out
// every GOV alert (v1, v2, …) and the governors vanish from the page.
const alertRows = (
await Promise.all(
(["trump", "gov"] as const).map((monitor) =>
db
.select()
.from(schema.alerts)
.where(eq(schema.alerts.monitor, monitor))
.orderBy(desc(schema.alerts.version))
.limit(30),
),
)
).flat();
const statementRows = await db
.select()
.from(schema.govStatements)
.orderBy(desc(schema.govStatements.statementDate));

const alertHistoryRaw: z.infer<typeof alertOut>[] = alertRows.map((row) => ({
id: row.id,
monitor: row.monitor,
version: row.version,
occurredAt: row.occurredAt,
entries: parseEntries(row.entriesJson),
}));

// Collapse duplicate rows of the same alert round (same monitor +
// version + identical entries, ingested under two filenames). Keep the
// earliest occurredAt — that is the round's own file time, aligned with
// the entries' post times; the later copy is a re-ingest timestamp.
const bySignature = new Map<string, z.infer<typeof alertOut>>();
for (const alert of alertHistoryRaw) {
const sig = alertSignature(alert.monitor, alert.version, alert.entries);
const prev = bySignature.get(sig);
if (!prev) {
bySignature.set(sig, alert);
continue;
}
const prevT = Date.parse(prev.occurredAt);
const curT = Date.parse(alert.occurredAt);
if (
(!Number.isNaN(curT) &&
(Number.isNaN(prevT) || curT < prevT)) ||
(curT === prevT && alert.id < prev.id)
) {
bySignature.set(sig, alert);
}
}
const alertHistory: z.infer<typeof alertOut>[] = [
...bySignature.values(),
].sort(
(a, b) =>
b.version - a.version ||
Date.parse(b.occurredAt) - Date.parse(a.occurredAt),
);

const latestAlerts: z.infer<typeof alertOut>[] = [];
for (const monitor of ["trump", "gov"] as const) {
const latest = alertHistory.find((a) => a.monitor === monitor);
if (latest) latestAlerts.push(latest);
}

const statuses: z.infer<typeof statusOut>[] = statusRows.map((row) => ({
monitor: row.monitor,
enabled: row.enabled,
cadence: row.cadence,
source: row.source,
lastCheckedAt: row.lastCheckedAt,
lastAlertAt: row.lastAlertAt,
metricLabel: row.metricLabel,
metricValue: row.metricValue,
updatedAt: row.updatedAt.toISOString(),
}));

const lastSyncedAt =
statuses.length > 0
? statuses
.map((s) => s.updatedAt)
.sort()
.at(-1)?? null
: null;

return {
statuses,
latestAlerts,
alertHistory,
statements: statementRows.map((row) => ({
id: row.id,
date: row.statementDate,
governor: row.governor,
governorName: row.governorName,
source: row.source,
summary: row.summary,
})),
lastSyncedAt,
};
},
}),

ingestSync: defineAction({
description:
"Stores one monitor sync result: upserts the per-person monitor statuses (trump plus one row per governor; a sync carrying per-governor rows retires the legacy group 'gov' row), adds any new alerts with their verbatim text entries extracted from the monitors' .py sources (deduped by source filename; PNG bytes accepted but optional), and upserts the governor statements list.",
request: z.object({
statuses: z
.array(
z.object({
monitor: statusKeyEnum,
enabled: z.boolean(),
cadence: z.string().min(1),
source: z.string().min(1),
lastCheckedAt: z.string().nullable().optional(),
lastAlertAt: z.string().nullable().optional(),
metricLabel: z.string().nullable().optional(),
metricValue: z.string().nullable().optional(),
}),
)
.default([]),
alerts: z
.array(
z.object({
monitor: monitorEnum,
alertKey: z.string().min(1),
version: z.number().int().nonnegative(),
occurredAt: z.string().min(1),
entries: z.array(alertEntry).optional(),
imageBase64: z.string().optional(),
}),
)
.default([]),
statements: z
.array(
z.object({
id: z.string().min(1),
date: z.string().min(1),
governor: z.string().min(1),
governorName: z.string().min(1),
source: z.string().min(1),
summary: z.string().min(1),
}),
)
.default([]),
}),
response: ingestResponse,
async handler(ctx, args): Promise<z.infer<typeof ingestResponse>> {
const db = ctx.db<typeof schema>();
const now = new Date();

let statusesUpdated = 0;
for (const s of args.statuses) {
await db
.insert(schema.monitorStatus)
.values({
monitor: s.monitor,
enabled: s.enabled,
cadence: s.cadence,
source: s.source,
lastCheckedAt: s.lastCheckedAt?? null,
lastAlertAt: s.lastAlertAt?? null,
metricLabel: s.metricLabel?? null,
metricValue: s.metricValue?? null,
updatedAt: now,
})
.onConflictDoUpdate({
target: schema.monitorStatus.monitor,
set: {
enabled: s.enabled,
cadence: s.cadence,
source: s.source,
lastCheckedAt: s.lastCheckedAt?? null,
lastAlertAt: s.lastAlertAt?? null,
metricLabel: s.metricLabel?? null,
metricValue: s.metricValue?? null,
updatedAt: now,
},
});
statusesUpdated++;
}

// Per-person monitoring replaces the old single "gov" group row: once a
// sync reports any per-governor status, drop the legacy group row so it
// can never resurface.
if (args.statuses.some((s) => s.monitor.startsWith("gov-"))) {
await db
.delete(schema.monitorStatus)
.where(eq(schema.monitorStatus.monitor, "gov"));
}

let alertsAdded = 0;
for (const a of args.alerts) {
const existing = await db
.select({
id: schema.alerts.id,
imageBlobKey: schema.alerts.imageBlobKey,
entriesJson: schema.alerts.entriesJson,
})
.from(schema.alerts)
.where(eq(schema.alerts.alertKey, a.alertKey))
.limit(1);
let existingRow = existing[0];
if (!existingRow) {
// Same alert round arriving under a different source filename: the
// version identifies the round, so treat it as already recorded
// instead of inserting a second, duplicate card.
const sameVersion = await db
.select({
id: schema.alerts.id,
imageBlobKey: schema.alerts.imageBlobKey,
entriesJson: schema.alerts.entriesJson,
})
.from(schema.alerts)
.where(
and(
eq(schema.alerts.monitor, a.monitor),
eq(schema.alerts.version, a.version),
),
)
.limit(1);
existingRow = sameVersion[0];
}
if (existingRow) {
// Already recorded: backfill whatever the first writer did not carry —
// the text entries (the page's actual content now) and, for archive
// completeness, the image bytes.
const patch: { imageBlobKey?: string; entriesJson?: string } = {};
if (!existingRow.imageBlobKey && a.imageBase64) {
const backfillKey = `alerts/${a.alertKey}`;
await ctx.blobs.put(backfillKey, base64ToBytes(a.imageBase64), {
contentType: "image/png",
});
patch.imageBlobKey = backfillKey;
}
if (!existingRow.entriesJson && a.entries && a.entries.length > 0) {
patch.entriesJson = JSON.stringify(a.entries);
}
if (Object.keys(patch).length > 0) {
await db
.update(schema.alerts)
.set(patch)
.where(eq(schema.alerts.id, existingRow.id));
}
continue;
}

let imageBlobKey: string | null = null;
if (a.imageBase64) {
imageBlobKey = `alerts/${a.alertKey}`;
await ctx.blobs.put(imageBlobKey, base64ToBytes(a.imageBase64), {
contentType: "image/png",
});
}
await db.insert(schema.alerts).values({
monitor: a.monitor,
alertKey: a.alertKey,
version: a.version,
occurredAt: a.occurredAt,
entriesJson: a.entries ? JSON.stringify(a.entries) : null,
imageBlobKey,
createdAt: now,
});
alertsAdded++;
}

let statementsUpserted = 0;
for (const st of args.statements) {
await db
.insert(schema.govStatements)
.values({
id: st.id,
statementDate: st.date,
governor: st.governor,
governorName: st.governorName,
source: st.source,
summary: st.summary,
createdAt: now,
})
.onConflictDoUpdate({
target: schema.govStatements.id,
set: {
statementDate: st.date,
governor: st.governor,
governorName: st.governorName,
source: st.source,
summary: st.summary,
},
});
statementsUpserted++;
}

if (statusesUpdated > 0 || alertsAdded > 0 || statementsUpserted > 0) {
ctx.invalidateQueries();
}
return {
ok: true,
alertsAdded,
statementsUpserted,
statusesUpdated,
};
},
}),

deleteAlert: defineAction({
description:
"Deletes one alert record by its alertKey (the source filename) together with its stored infographic image, so a wrongly ingested alert can be removed and the correct image re-ingested.",
request: z.object({
alertKey: z.string().min(1),
}),
response: deleteAlertResponse,
async handler(ctx, args): Promise<z.infer<typeof deleteAlertResponse>> {
const db = ctx.db<typeof schema>();

const existing = await db
.select({
id: schema.alerts.id,
imageBlobKey: schema.alerts.imageBlobKey,
})
.from(schema.alerts)
.where(eq(schema.alerts.alertKey, args.alertKey))
.limit(1);
const row = existing[0];
if (!row) {
return { ok: true, deleted: false };
}

if (row.imageBlobKey) {
await ctx.blobs.delete(row.imageBlobKey);
}
await db.delete(schema.alerts).where(eq(schema.alerts.id, row.id));
ctx.invalidateQueries();
return { ok: true, deleted: true };
},
}),

dedupeAlerts: defineAction({
description:
"One-time cleanup: deletes duplicate alert rows — the same alert round (same monitor, version and identical text entries) that was ingested twice under different source filenames — keeping the row with the earliest occurredAt and removing the later copies together with their stored images.",
request: z.object({}),
response: dedupeResponse,
async handler(ctx): Promise<z.infer<typeof dedupeResponse>> {
const db = ctx.db<typeof schema>();
const rows = await db.select().from(schema.alerts);

const sorted = [...rows].sort((a, b) => {
const diff = Date.parse(a.occurredAt) - Date.parse(b.occurredAt);
return Number.isNaN(diff) || diff === 0 ? a.id - b.id : diff;
});
const seen = new Set<string>();
const doomed: typeof rows = [];
for (const row of sorted) {
const sig = alertSignature(
row.monitor,
row.version,
parseEntries(row.entriesJson),
);
if (seen.has(sig)) {
doomed.push(row);
} else {
seen.add(sig);
}
}

for (const row of doomed) {
if (row.imageBlobKey) {
await ctx.blobs.delete(row.imageBlobKey);
}
await db.delete(schema.alerts).where(eq(schema.alerts.id, row.id));
}
if (doomed.length > 0) {
ctx.invalidateQueries();
}
return { ok: true, deleted: doomed.length };
},
}),

refreshMonitors: defineAction({
description:
"Starts a background sync that re-reads both statement monitors' state files and extracts the latest alerts' text from their .py sources, then saves them into this overview via ingestSync.",
request: z.object({}),
response: refreshResponse,
async handler(ctx): Promise<z.infer<typeof refreshResponse>> {
const result = await ctx.agent.spawnTask(SYNC_TASK_MESSAGE, {
expectsAction: "ingestSync",
dedupeKey: "monitor-sync",
});
if (!result.ok) {
return {
ok: true,
started: false,
message: `同步任务未能启动：${result.error}`,
};
}
return {
ok: true,
started: true,
message: "同步已启动，读完两个监控的状态后自动更新本页。",
};
},
}),
} satisfies ActionsModule;
