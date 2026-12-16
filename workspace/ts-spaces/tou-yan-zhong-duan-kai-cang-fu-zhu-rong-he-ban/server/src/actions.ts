// Actions for 投研终端｜开仓辅助融合版 (a NEW standalone space).
//
// The space arms fused monitors and shows state; it never trades.
// startMonitor ADDS one monitor (multiple coexist; arming a new one never
// ends another) and rewrites THIS space's own monitor file
// (hidden_files/fusion-ronghe/monitors.json) with ALL armed monitors.
// The fusion-ronghe-watch hook polls that file every minute and evaluates
// turning points with the signal monitor's exact caliber, but only while
// a monitor is "covered": inside the special Beijing-time windows
// (mode='window'), during the extra 1 hour after a 「按窗口监控」 click
// (manual_until = click time + 1h), or around the clock for
// mode='always'. Each monitor carries the analysis-parameter snapshot
// from the form at arm time (margin / lev / max_loss / fee_pct / hold_c)
// — on a verified trigger the checker agent runs the open-position
// analysis with exactly those values (never fixed amounts), with the
// triggered signal itself fed in as a probability factor, and records
// the single fused conclusion here via recordFusionCheck. Only when the
// analysis recommendation agrees with the signal direction
// (outcome='matched') does the checker notify the user, in this space's
// own side chat 「投研终端｜开仓辅助融合版」.
//
// This space is fully independent from 「投研终端｜开仓辅助」 and
// 「投研终端｜信号监控」: different tables, different monitor file,
// different hook. It never touches their state.
//
// Side-chat recovery: matched notifications go to this space's own
// side chat 「投研终端｜开仓辅助融合版」. Its chat_id is NOT hard-coded as the delivery
// target — the current id lives in app_state (key 'side_chat_id'); empty
// means "not stored yet" and the delivering agent resolves the chat by
// its exact name first. Any agent about to post there must first call
// getSideChat, confirm the chat still exists, and — if it was deleted
// (and the user did not say to delete this space) — recreate it under
// the exact same name (retry up to 3 times), store the new chat_id via
// saveSideChatId, and only then deliver.

import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { and, desc, eq, gte, lte, ne } from "drizzle-orm";
import { contracts } from "@space/privileged";
import * as schema from "./schema";
import {
  BAYES_TAU,
  ENGINE_VERSION,
  hmmStatePosterior,
  turnPosteriors,
  type BayesCandle,
} from "./bayes";

type FileMonitor = {
  id?: unknown;
  symbol?: unknown;
  mode?: unknown;
  manual_until?: unknown;
  always?: unknown;
  margin?: unknown;
  lev?: unknown;
  max_loss?: unknown;
  fee_pct?: unknown;
  hold_c?: unknown;
  notify_threshold_pct?: unknown;
  rr_tier?: unknown;
  started_at?: unknown;
};

function parseFileMonitors(json: string | null): FileMonitor[] {
  if (!json) return [];
  try {
    const v: unknown = JSON.parse(json);
    if (Array.isArray(v)) return v as FileMonitor[];
    if (v && typeof v === "object") {
      const monitors = (v as { monitors?: unknown }).monitors;
      if (Array.isArray(monitors)) return monitors as FileMonitor[];
    }
    return [];
  } catch {
    return [];
  }
}

type MonitorRow = typeof schema.fusionMonitors.$inferSelect;

function rowToFileMonitor(row: MonitorRow): FileMonitor {
  // manual_until / always 是 hook 脚本读取的覆盖字段：manual_until 为毫秒
  // 时间戳（window 模式点击后额外 1 小时的截止），always 为布尔。
  // margin/lev/max_loss/fee_pct/hold_c 是布防时表单快照，触发后自动分析
  // 原样使用，不许改数、不许用固定值。notify_threshold_pct 是这笔监控
  // 的通知阈值（百分数，21 = 21%）：核查员只在推荐方向被止损概率严格
  // 小于它时才通知，文件里存百分数、与核查员提示词的口径一致。
  return {
    id: row.id,
    symbol: row.symbol,
    mode: row.mode,
    manual_until: row.mode === "always" ? null : row.manualUntil,
    always: row.mode === "always",
    margin: row.margin,
    lev: row.lev,
    max_loss: row.maxLoss,
    fee_pct: row.feePct,
    hold_c: row.holdC,
    notify_threshold_pct: Math.round(row.notifyThreshold * 1000) / 10,
    // 盈亏比档位（strict / standard / loose，默认 strict）：核查员按
    // 它取 RR 下限，与 pStop 门各管各的，两道都过了才通知。
    rr_tier: row.rrTier,
    started_at: row.startedAt,
  };
}

const monitorShape = z.object({
  id: z.string(),
  symbol: z.string(),
  mode: z.enum(["window", "always"]),
  manualUntil: z.number().nullable(),
  margin: z.number(),
  lev: z.number(),
  maxLoss: z.number(),
  feePct: z.number().nullable(),
  holdC: z.number(),
  notifyThresholdPct: z.number(),
  // 本笔的盈亏比敏感度档位（第二道通知门）：strict 严格（比例写法
  // 0.79:0.21，判定 RR ≥ 3.76）、standard 标准（0.5:0.5，RR ≥ 1）、
  // loose 宽松（0.21:0.79，RR ≥ 0.27），默认严格。
  rrTier: z.enum(["strict", "standard", "loose"]),
  support: z.number().nullable(),
  resistance: z.number().nullable(),
  atrAbs: z.number().nullable(),
  startPrice: z.number().nullable(),
  startedAt: z.number(),
  fileConfirmed: z.boolean(),
});

const checkShape = z.object({
  id: z.string(),
  monitorId: z.string(),
  symbol: z.string(),
  kind: z.enum(["rebound", "resistance_reject"]),
  signalDir: z.enum(["long", "short"]),
  price: z.number(),
  level: z.number().nullable(),
  extreme: z.number().nullable(),
  swingFrom: z.number().nullable(),
  moveAtr: z.number().nullable(),
  volRatio: z.number().nullable(),
  atrAbs: z.number().nullable(),
  levelDistAtr: z.number().nullable(),
  windowLabel: z.string(),
  outcome: z.enum(["matched", "mismatch", "tie", "failed", "false_alarm", "filtered"]),
  signalFactor: z.number().nullable(),
  recDir: z.enum(["long", "short"]).nullable(),
  recEntry: z.number().nullable(),
  recStop: z.number().nullable(),
  recBreakeven: z.number().nullable(),
  recPStop: z.number().nullable(),
  recExpLoss: z.number().nullable(),
  basePStop: z.number().nullable(),
  baseExpLoss: z.number().nullable(),
  note: z.string(),
  message: z.string(),
  anaJson: z.string(),
  notifyThresholdPct: z.number().nullable(),
  notified: z.boolean().nullable(),
  // 盈亏比门算出的 RR 值与当时档位（matched / mismatch 才有；tie /
  // failed / false_alarm 为 null；2026-12-04 之前的旧记录为 null）。
  rrValue: z.number().nullable(),
  rrTier: z.enum(["strict", "standard", "loose"]).nullable(),
  // 引擎版本标注（贝叶斯 v1，2026-12-12 用户令）：新判定记
  // 「贝叶斯 v1」，历史记录为 null（升级前旧引擎），回测按版本分开统计。
  engineVersion: z.string().nullable(),
  createdAt: z.number(),
});

const startResponse = z.object({
  ok: z.literal(true),
  monitorId: z.string(),
  alreadyMonitoring: z.boolean(),
  fileSynced: z.boolean(),
  syncQueued: z.boolean(),
});

/* ===== 盯盘：fusion_watches ↔ fusion-ronghe/trades.json =====
   文件格式与原空间 trade-watch 完全同构（{ trades: [...] }），但文件是
   本空间自己的 fusion-ronghe/trades.json，hook 是 fusion-ronghe-trade-watch，
   与原空间的 active-trade.json / trade-watch 互不读写。 */

type FileTrade = {
  id?: unknown;
  symbol?: unknown;
  direction?: unknown;
  entry?: unknown;
  stop?: unknown;
  support?: unknown;
  resistance?: unknown;
  window?: unknown;
  atrAbs?: unknown;
  investment?: unknown;
  quantity?: unknown;
  leverage?: unknown;
  filled?: unknown;
  fill_ts?: unknown;
  ended?: unknown;
  armed_at?: unknown;
  started_at?: unknown;
  analysis_time?: unknown;
  source?: unknown;
};

function parseFileTrades(json: string | null): FileTrade[] {
  if (!json) return [];
  try {
    const v: unknown = JSON.parse(json);
    if (Array.isArray(v)) return v as FileTrade[];
    if (v && typeof v === "object") {
      const trades = (v as { trades?: unknown }).trades;
      if (Array.isArray(trades)) return trades as FileTrade[];
      if (typeof (v as FileTrade).symbol === "string") return [v as FileTrade];
    }
    return [];
  } catch {
    return [];
  }
}

function serializeFileTrades(trades: FileTrade[]): string {
  return JSON.stringify({ trades }, null, 2);
}

type WatchRow = typeof schema.fusionWatches.$inferSelect;

function rowToFileTrade(row: WatchRow): FileTrade {
  return {
    id: row.id,
    symbol: row.symbol,
    direction: row.direction,
    entry: row.entry,
    stop: row.stop,
    support: row.support,
    resistance: row.resistance,
    window: row.window,
    atrAbs: row.atrAbs,
    investment: row.investment,
    quantity: row.quantity,
    leverage: row.leverage,
    filled: row.filled === 1,
    armed_at: row.startedAt,
    started_at: row.startedAt,
    analysis_time: row.analysisTime,
    source: "fusion-space-watch-button",
  };
}

// 以数据库未结束盯盘单为准组装文件列表，同时保留文件里 hook 回写的
// filled / fill_ts（数据库可能还没合并到）。
function mergeFileTrades(openRows: WatchRow[], existing: FileTrade[]): FileTrade[] {
  const byId = new Map<string, FileTrade>();
  existing.forEach((t) => {
    if (typeof t.id === "string") byId.set(t.id, t);
  });
  return openRows.map((row) => {
    const base = rowToFileTrade(row);
    const prev = byId.get(row.id);
    if (prev) {
      if (prev.filled === true) base.filled = true;
      if (typeof prev.fill_ts === "number") base.fill_ts = prev.fill_ts;
      if (base.investment === null && typeof prev.investment === "number") base.investment = prev.investment;
      if (base.quantity === null && typeof prev.quantity === "number") base.quantity = prev.quantity;
      if (base.leverage === null && typeof prev.leverage === "number") base.leverage = prev.leverage;
    }
    return base;
  });
}

const watchShape = z.object({
  id: z.string(),
  symbol: z.string(),
  direction: z.enum(["long", "short"]),
  entry: z.number(),
  stop: z.number(),
  breakeven: z.number().nullable(),
  support: z.number().nullable(),
  resistance: z.number().nullable(),
  window: z.number(),
  atrAbs: z.number(),
  investment: z.number().nullable(),
  quantity: z.number().nullable(),
  leverage: z.number().nullable(),
  filled: z.boolean(),
  // 成交时刻（ms epoch）：以库里 filled_at 为准（核查员调
  // markWatchFilled 直写）；库里还没有时兜底取盯盘文件里 hook 回写的
  // fill_ts 并顺带合并回库；未成交时为 null。页面据此在 K 线图上标
  // 成交的那根 K 线。
  fillTs: z.number().nullable(),
  fileConfirmed: z.boolean(),
  source: z.enum(["manual", "fusion"]),
  checkId: z.string().nullable(),
  analysisTime: z.number(),
  startedAt: z.number(),
  endedAt: z.number().nullable(),
  endReason: z.string().nullable(),
  snapshotJson: z.string().nullable(),
});

const startWatchResponse = z.object({
  ok: z.literal(true),
  watchId: z.string(),
  alreadyWatching: z.boolean(),
  fileSynced: z.boolean(),
  syncQueued: z.boolean(),
});

const stopResponse = z.object({
  ok: z.literal(true),
  fileSynced: z.boolean(),
  // 直写文件失败时是否已排上后台代写兜底：fileSynced 与 syncQueued 都为
  // false 才表示「后台文件没同步上、离线任务可能还在跑」，客户端据此
  // 向用户报错，绝不静默（关闭类动作此前不回 syncQueued、客户端也不
  // 看 fileSynced，出现过页面删了、后台还在跑却无人知道的隐患）。
  syncQueued: z.boolean(),
});

const recordResponse = z.object({
  ok: z.literal(true),
  checkId: z.string(),
  // 补档防重复（2026-12-15）：带 createdAtMs 补档且库里已有同监控 /
  // 同标的 / 同 kind / 触发时刻 ±120 秒内的记录时为 true，checkId 是
  // 已存在那条的 id、本次没有新增；正常写入为 false。
  deduped: z.boolean(),
});

const markFilledResponse = z.object({
  ok: z.literal(true),
  watchId: z.string(),
  filledAt: z.number(),
});

const correctFusionCheckResponse = z.object({
  ok: z.literal(true),
  checkId: z.string(),
  beforeBreakeven: z.number().nullable(),
  afterBreakeven: z.number().nullable(),
  recDir: z.enum(["long", "short"]).nullable(),
  recEntry: z.number().nullable(),
  recStop: z.number().nullable(),
  recPStop: z.number().nullable(),
  recExpLoss: z.number().nullable(),
});

const markFusionCheckNotifiedResponse = z.object({
  ok: z.literal(true),
  checkId: z.string(),
  notified: z.boolean(),
});

// ---- 保本价 / 方向顺序校验（2026-12-04 保本价记录 bug 根治）----
// 背景：融合判定 fc-1796261787190-n0u9ty（BTC 做多，2026-12-03 09:30）
// 存的 recBreakeven 是 59334.97，等于止损价；正确保本价 59433.94 就在
// 该记录自身的 anaJson 里。根因：核查员 LLM 把分析运行器 stdout JSON
// 里的数字手抄进 recordFusionCheck 参数时抄错了，服务端只校验正数、
// 不校验方向顺序。根治：anaJson 是唯一的事实源——服务端从 anaJson 的
// recommended 方向那份自动推导 rec*，不再信任调用方手传的数字；
// anaJson 缺失时退回调用方传的值，但同样做方向顺序校验；顺序违反时
// 抛错拒绝写入，绝不悄悄存一个等于止损价的保本价。客户端已按 onError
// 把动作抛错显示出来（setWatchMsg / setFormError），抛错即明确报错。

type AnaSide = {
  entry?: unknown;
  stop?: unknown;
  be?: unknown;
  pStop?: unknown;
  expLoss?: unknown;
  basePStop?: unknown;
  baseExpLoss?: unknown;
};

export type DerivedRec = {
  dir: "long" | "short";
  entry: number;
  stop: number;
  breakeven: number;
  pStop: number;
  expLoss: number;
  basePStop: number | null;
  baseExpLoss: number | null;
};

function finiteNum(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

// 价格两位小数口径（2026-12-10 用户定版）：价格一律到小数点后两位，
// 两位一样就算一样。背景：SPCX 挂单价算出四位小数 139.3346，但行情
// 只有两位小数、K 线最高只能到 139.33，盯盘按四位原值判定永远差
// 0.005 判未成交，而通知与页面显示的都是 139.33，用户按 139.33 已
// 实际成交——判定与通知两个口径打架。根治：判定记录（recordFusionCheck
// 的 rec*）与盯盘单（startWatch 写进库与 trades.json 的价格）在写入
// 时就四舍五入到两位小数，通知、显示、盯盘判定从此是同一个价。只对
// 新写入生效，历史记录不回写。
export function roundPrice2(v: number): number {
  return Math.round((v + Number.EPSILON) * 100) / 100;
}

function roundPrice2OrNull(v: number | null | undefined): number | null {
  return v === null || v === undefined ? null : roundPrice2(v);
}

// 方向顺序校验：做多必须 stop < entry < breakeven，做空必须
// breakeven < entry < stop。只要传进来的数违反顺序就抛错——保本价
// 等于止损价、止损价跑到盈利侧，都属于这一类。breakeven 为 null 时
// 只校验止损与挂单价的相对位置。
export function assertDirectionOrder(
  dir: "long" | "short",
  entry: number | null,
  stop: number | null,
  breakeven: number | null,
): void {
  const bad = (msg: string): never => {
    throw new Error(
      `方向顺序错误，拒绝写入：${msg}（做多要求 止损价 < 挂单价 < 保本价，做空要求 保本价 < 挂单价 < 止损价）`,
    );
  };
  if (entry !== null && stop !== null) {
    if (dir === "long" && !(stop < entry)) {
      bad(`做多止损价 ${stop} 不在挂单价 ${entry} 之下`);
    }
    if (dir === "short" && !(stop > entry)) {
      bad(`做空止损价 ${stop} 不在挂单价 ${entry} 之上`);
    }
  }
  if (entry !== null && breakeven !== null) {
    if (dir === "long" && !(entry < breakeven)) {
      bad(`做多保本价 ${breakeven} 不在挂单价 ${entry} 之上`);
    }
    if (dir === "short" && !(breakeven < entry)) {
      bad(`做空保本价 ${breakeven} 不在挂单价 ${entry} 之下`);
    }
  }
  if (stop !== null && breakeven !== null && stop === breakeven) {
    bad(`保本价 ${breakeven} 等于止损价 ${stop}`);
  }
}

// 从 anaJson 推导推荐方向的 rec*：anaJson 是分析运行器输出的整行 JSON
// 原文，recommended 方向那份的 entry / stop / be / pStop / expLoss /
// basePStop / baseExpLoss 即事实。返回 null 的两种情况：anaJson 为空
// （分析没跑成，failed / false_alarm，rec* 本来就全空），或 recommended
// 不是单一方向（tie / 缺失，rec* 全空）。anaJson 非空但解析失败、
// 推荐方向存在却没有候选价数据、数字缺失或顺序违反时抛错拒绝写入。
export function deriveRecFromAnaJson(anaJson: string | undefined): DerivedRec | null {
  if (!anaJson) return null;
  let ana: unknown;
  try {
    ana = JSON.parse(anaJson) as unknown;
  } catch {
    throw new Error("anaJson 解析失败，拒绝写入：分析运行器输出不是合法 JSON");
  }
  if (!ana || typeof ana !== "object") {
    throw new Error("anaJson 解析失败，拒绝写入：分析运行器输出不是对象");
  }
  const recommended = (ana as { recommended?: unknown }).recommended;
  if (recommended !== "long" && recommended !== "short") return null;
  const dir = recommended;
  const side = (ana as Record<string, unknown>)[dir] as AnaSide | null | undefined;
  if (!side || typeof side !== "object") {
    throw new Error(
      `anaJson 数据不完整，拒绝写入：推荐方向是${dir === "long" ? "做多" : "做空"}，但 anaJson 里没有该方向的候选价`,
    );
  }
  const entry = finiteNum(side.entry);
  const stop = finiteNum(side.stop);
  const breakeven = finiteNum(side.be);
  const pStop = finiteNum(side.pStop);
  const expLoss = finiteNum(side.expLoss);
  if (entry === null || stop === null || breakeven === null || pStop === null || expLoss === null) {
    throw new Error(
      "anaJson 数据不完整，拒绝写入：推荐方向那份缺 entry / stop / be / pStop / expLoss 中的数字",
    );
  }
  if (pStop < 0 || pStop > 1 || expLoss < 0) {
    throw new Error("anaJson 数据不合理，拒绝写入：被止损概率或亏损期望超出范围");
  }
  assertDirectionOrder(dir, entry, stop, breakeven);
  // 两位小数口径（2026-12-10 用户定版）：rec* 价格一律收敛到两位小数
  // 再存，通知与盯盘判定同口径；顺序校验在收敛前用原值做（原值顺序
  // 对、收敛后仍同序——收敛只抹掉两位以后的尾数）。
  return {
    dir,
    entry: roundPrice2(entry),
    stop: roundPrice2(stop),
    breakeven: roundPrice2(breakeven),
    pStop,
    expLoss,
    basePStop: finiteNum(side.basePStop),
    baseExpLoss: finiteNum(side.baseExpLoss),
  };
}

// 精简版 anaJson 的落库归一化（2026-12-15 补档防丢）：核查员传完整版
// anaJson（约 7k 字符）经 agent 工具调用间歇损坏、校验失败，出现过
// 通知已发旁聊但判定没落库、空间里查不到。精简版（去掉
// factorWeights、非推荐方向 factors=[]、推荐方向 factors 只留
// name / mult / value、数值保留原精度，约 1.5–2.5k 字符）rec* 推导
// 不受影响（deriveRecFromAnaJson 只读 recommended 那份的 entry /
// stop / be / pStop / expLoss / base*），但详情三部分的因子拆解
// （FactorItem）读 f.value.startsWith、f.counted、f.note：value 缺失
// 会崩，counted 缺失会把每个因子都误标「无数据 · 未计入」。落库前
// 只补缺失字段、不动已有数值：note 缺失补空串，value / name 缺失补
// 空串，mult 非数字补 null，counted 缺失按引擎口径推（未计入的因子
// value 恒为「无数据」、mult 为 null；基础概率 mult 为 null 但 value
// 是百分比、算计入），factors 不是数组补 []。完整版 anaJson 字段齐
// 全、一个字不改、原文落库；只有真的补了字段才重新序列化。
export function normalizeAnaJsonForStorage(anaJson: string | undefined): string {
  if (!anaJson) return "";
  let ana: unknown;
  try {
    ana = JSON.parse(anaJson) as unknown;
  } catch {
    // 解析失败原样返回：deriveRecFromAnaJson 已在写入前抛错拒绝，
    // 这里不吞错、不改写坏数据。
    return anaJson;
  }
  if (!ana || typeof ana !== "object") return anaJson;
  let changed = false;
  for (const dir of ["long", "short"] as const) {
    const side = (ana as Record<string, unknown>)[dir];
    if (!side || typeof side !== "object") continue;
    const sideRec = side as Record<string, unknown>;
    if (!Array.isArray(sideRec.factors)) {
      sideRec.factors = [];
      changed = true;
      continue;
    }
    for (const f of sideRec.factors) {
      if (!f || typeof f !== "object") continue;
      const fr = f as Record<string, unknown>;
      if (typeof fr.name !== "string") {
        fr.name = fr.name == null ? "" : String(fr.name);
        changed = true;
      }
      if (typeof fr.value !== "string") {
        fr.value = fr.value == null ? "" : String(fr.value);
        changed = true;
      }
      if (fr.mult !== null && typeof fr.mult !== "number") {
        fr.mult = null;
        changed = true;
      }
      if (typeof fr.note !== "string") {
        fr.note = "";
        changed = true;
      }
      if (typeof fr.counted !== "boolean") {
        fr.counted = fr.value !== "无数据";
        changed = true;
      }
    }
  }
  return changed ? JSON.stringify(ana) : anaJson;
}

// 通知投递旁聊：融合版自己的旁聊「投研终端｜开仓辅助融合版」（不是开仓
// 辅助的旁聊）。chat_id 只存 app_state（'side_chat_id'）；从未存过时返回
// 空串，投递方按名字解析。
const SIDE_CHAT_NAME = "投研终端｜开仓辅助融合版";
const SIDE_CHAT_ID_KEY = "side_chat_id";

const sideChatShape = z.object({
  name: z.string(),
  chatId: z.string(),
});

async function readSideChatId(ctx: Ctx): Promise<string> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.appState)
    .where(eq(schema.appState.key, SIDE_CHAT_ID_KEY))
    .limit(1);
  return rows[0]?.value?.trim() ?? "";
}

/* ===== 概率因子回测校准权重（2026-12-06 用户定版）=====
   被止损概率的 10 个因子全保留、公式与含义不动；每周回测按历史命中率
   给其中 9 个带倍数的因子各算一个校准权重（基础概率是先验本身，不设
   权重），引擎只多一层 mult' = 1 + w×(mult−1) 缩放修正幅度。权重存
   app_state 的 factor_weights（完整 9 键 JSON），每次写入向
   factor_weights_audit 追加一条审计（最多 52 条），并同步写一份到
   hidden_files/fusion-ronghe/factor_weights.json 供自动分析运行器读。
   因子名与 client/src/full-engine.ts 里 FactorItem 的 name 逐字一致。 */
const FACTOR_WEIGHT_KEY = "factor_weights";
const FACTOR_WEIGHT_AUDIT_KEY = "factor_weights_audit";
/* 贝叶斯 v1 因子 Beta 后验（2026-12-12 用户令）：每因子命中率
   θ_i ~ Beta(α_i, β_i)，生效权重 w = 1 + (θ − 0.5) 为后验均值映射；
   先验由现行权重换算（先验强度 = 等效样本数 20）。每周回测批量更新
   α/β（setFactorWeights 的 factorBeta 入参）并保留 OOS 硬门；没存过
   时按现权重现算先验。存 app_state 的 factor_beta（完整 9 键）。 */
const FACTOR_BETA_KEY = "factor_beta";
type FactorBetaMap = Record<string, { alpha: number; beta: number }>;

function betaFromWeights(weights: Record<string, number>): FactorBetaMap {
  const out: FactorBetaMap = {};
  for (const name of FACTOR_WEIGHT_NAMES) {
    const theta = Math.min(0.95, Math.max(0.05, (weights[name] ?? 1) - 0.5));
    out[name] = { alpha: theta * 20, beta: (1 - theta) * 20 };
  }
  return out;
}

async function readFactorBeta(
  ctx: Ctx,
  weights: Record<string, number>,
): Promise<FactorBetaMap> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.appState)
    .where(eq(schema.appState.key, FACTOR_BETA_KEY))
    .limit(1);
  const fallback = betaFromWeights(weights);
  const raw = rows[0]?.value;
  if (!raw) return fallback;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const out: FactorBetaMap = { ...fallback };
      for (const name of FACTOR_WEIGHT_NAMES) {
        const v = (parsed as Record<string, unknown>)[name] as
          | { alpha?: unknown; beta?: unknown }
          | undefined;
        if (
          v &&
          typeof v.alpha === "number" &&
          typeof v.beta === "number" &&
          v.alpha > 0 &&
          v.beta > 0
        ) {
          out[name] = { alpha: v.alpha, beta: v.beta };
        }
      }
      return out;
    }
  } catch {
    /* 存量损坏：按现权重先验读 */
  }
  return fallback;
}
const FACTOR_WEIGHT_NAMES = [
  "波动修正",
  "K 线形态（《日本蜡烛图技术》）",
  "信号监控拐点",
  "事件日历（🔴 事件）",
  "雷达后验",
  "雷达关键位",
  "言论监控",
  "Polymarket 赔率",
  "盘口流动性",
] as const;

function cleanFactorWeights(
  raw: Record<string, unknown>,
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const name of FACTOR_WEIGHT_NAMES) {
    const v = raw[name];
    out[name] =
      typeof v === "number" && Number.isFinite(v)
        ? Math.min(2.0, Math.max(0.25, v))
        : 1.0;
  }
  return out;
}

async function readFactorWeights(ctx: Ctx): Promise<Record<string, number>> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.appState)
    .where(eq(schema.appState.key, FACTOR_WEIGHT_KEY))
    .limit(1);
  const raw = rows[0]?.value;
  if (!raw) return cleanFactorWeights({});
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return cleanFactorWeights(parsed as Record<string, unknown>);
    }
  } catch {
    /* 存量值损坏：按全 1.0 读，不让权重读取拖垮状态查询 */
  }
  return cleanFactorWeights({});
}

/* ===== 事件日历后端文件（2026-12-10 用户令：控制台去拿日历的后端文件）=====
   事件窗口的数据源是事件日历的后端归档文件：每日事件日历任务（EVT）
   写到 ~/workspace/goals/goal/hidden_files/events/<YYYY-MM-DD>/events.md
   的最新一期，信息图与 hook 的事件窗口都读同一份。控制台原来只经特权
   契约 readFusionEventCalendar（fs:read:events-calendar）直读这份文件，
   但那条沙箱通道在生产里够不着归档目录、长期返回 null，页面因此整天
   显示「事件日历暂时读不到」、事件窗口一条都算不出来（2026-12-10
   实测：盘上 events.md 正常、信息图正常出图，只有控制台读不到）。
   用户定版改法：控制台自己去拿这份后端文件——refreshEventCalendar 派
   本空间自己的 agent 任务去读最新一期 events.md 原文、经
   saveEventCalendar 存进 app_state（'events_calendar_lines' 存按 hook
   grep 口径过滤后的 🔴 表格行、'events_calendar_meta' 存来源目录与
   保存时刻）；getState 先试特权直读、读不到就用这份已存快照，两条路
   都空才返回 null。每日事件日历 07:46 更新后由定时任务自动再拉一次
   （cron 调 refreshEventCalendar），页面上的提示条也有手动重读按钮。 */
const EVENTS_CALENDAR_LINES_KEY = "events_calendar_lines";
const EVENTS_CALENDAR_META_KEY = "events_calendar_meta";

/* 与 hook 的 grep 口径逐字一致：只留以「|」开头且带 🔴 的表格行。
   特权契约的 handler 里有一份同样的过滤（直读路径用），改口径两处
   必须同步。 */
function filterEventCalendarLines(markdown: string): string {
  return markdown
    .split("\n")
    .filter((l) => l.startsWith("|") && l.includes("🔴"))
    .join("\n");
}

async function readStoredEventCalendar(ctx: Ctx): Promise<string | null> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.appState)
    .where(eq(schema.appState.key, EVENTS_CALENDAR_LINES_KEY))
    .limit(1);
  const v = rows[0]?.value;
  return v && v.length > 0 ? v : null;
}

const saveEventCalendarResponse = z.object({
  ok: z.literal(true),
  stored: z.boolean(),
  redLineCount: z.number(),
});

const refreshEventCalendarResponse = z.object({
  ok: z.literal(true),
  started: z.boolean(),
  message: z.string(),
});

/* refreshEventCalendar 派出去的读取任务指令：只读日历后端文件、原样
   回存，不许改写、不许顺手做别的。任务在主人的 agent 通道里跑（与
   每日事件日历任务同一条路），文件系统直达，不经沙箱特权通道。 */
const EVENTS_CALENDAR_TASK_MESSAGE = [
  "空间「投研终端｜控制台」需要你代读事件日历的后端文件：控制台页面要据此计算事件窗口（每个带具体时刻的 🔴 事件、北京时间前后各 1 小时），但控制台自己的沙箱读取通道够不着日历归档目录。你只负责把文件读回来存进控制台，不要做任何其他事。",
  "1. 列出 ~/workspace/goals/goal/hidden_files/events/ 下名字形如 YYYY-MM-DD 的日期目录，取日期最大的一个（那就是最新一期）。",
  "2. 读该目录里的 events.md 全文（原文，不要摘录、不要改写、不要自己先过滤）。",
  "3. 调空间「投研终端｜控制台」（slug tou-yan-zhong-duan-kai-cang-fu-zhu-rong-he-ban）的 saveEventCalendar 动作：markdown 传 events.md 全文，sourceDir 传第 1 步选中的日期目录名。服务端会自己按口径过滤并存好。",
  "4. 确认返回 stored=true。若 stored=false（文件里没有 🔴 行）或调用失败，在执行摘要里写清原因与你读到的目录名，不要改传别的文件、不要把旧一期的文件顶上来。",
  "5. 只读：不要写、改、删 events 目录里的任何文件；不要碰手机日历同步队列；不需要给用户发任何消息，执行摘要里写明存回了哪一期、共多少条 🔴 行即可。",
].join("\n");

// Rewrites THIS space's monitor file with every still-armed monitor.
// Direct write first; if the privileged channel fails, a background agent
// writes the same JSON on the host (same fallback the sibling spaces use).
// The direct write is VERIFIED by reading the file back: fileSynced is
// true only when the file's monitor id set exactly equals the database's
// still-armed set. A write call that resolves is not proof the file is
// right (this space has a production history of the privileged channel
// failing wholesale while the fallback masked it), and for a CLOSE the
// whole point is that the id is gone from the file — an unverified
// "success" is exactly how a monitor the user closed kept running in
// the background with nobody told. On mismatch the write is retried
// once; only then does the background-agent fallback take over.
async function syncMonitorFile(
  ctx: Ctx,
): Promise<{ fileSynced: boolean; syncQueued: boolean }> {
  const db = ctx.db<typeof schema>();
  const openRows = await db
    .select()
    .from(schema.fusionMonitors)
    .where(eq(schema.fusionMonitors.ended, 0))
    .orderBy(desc(schema.fusionMonitors.startedAt));
  const fileJson = JSON.stringify(
    { monitors: openRows.map(rowToFileMonitor) },
    null,
    2,
  );
  const wantIds = new Set(openRows.map((r) => r.id));
  let fileSynced = false;
  for (let attempt = 0; attempt < 2 && !fileSynced; attempt++) {
    try {
      await ctx.executePrivileged(contracts.writeFusionMonitors, { json: fileJson });
      const { json } = await ctx.executePrivileged(contracts.readFusionMonitors, {});
      const gotIds = new Set(
        parseFileMonitors(json)
          .map((m) => (typeof m.id === "string" ? m.id : ""))
          .filter((s) => s.length > 0),
      );
      fileSynced =
        gotIds.size === wantIds.size &&
        [...wantIds].every((id) => gotIds.has(id));
    } catch {
      fileSynced = false;
    }
  }
  let syncQueued = false;
  if (!fileSynced) {
    try {
      await ctx.agent.spawnTask(
        [
          "空间「投研终端｜开仓辅助融合版」刚变更了融合监控列表，但后端直写监控文件的通道失败，需要你代写监控文件。只写文件：不要调 stopMonitor / startMonitor / clearCheck 等任何会改数据库的动作，不要结束或删除任何监控——数据库已经是对的，你只负责把文件写成与数据库当前状态一致。",
          "1. 先调该空间的 getState 动作（slug tou-yan-zhong-duan-kai-cang-fu-zhu-rong-he-ban），以它返回的 monitors 数组为唯一准绳，按这个映射组装文件内容：{ monitors: 每笔 { id, symbol, mode, manual_until: mode 为 always 时写 null、否则写 manualUntil, always: mode 是否等于 always, margin, lev, max_loss: maxLoss, fee_pct: feePct, hold_c: holdC, notify_threshold_pct: notifyThresholdPct, rr_tier: rrTier, started_at: startedAt } }。getState 的结果永远优先于下面附的快照——两者不一致时只信 getState（快照是本动作发起那一刻的，可能已经过时：照快照写会把已结束的监控复活、把快照之后新布防的监控抹掉，这正是要防的 bug）。只有 getState 实在调不到时，才用下面这段快照 JSON 兜底：",
          fileJson,
          "2. 把组装出的 JSON 写入 ~/workspace/goals/goal/hidden_files/fusion-ronghe/monitors.json（目录不存在先建；整文件覆盖）。",
          "3. 写完回读该文件，确认 monitors 数组与第 1 步的准绳一致（每笔 id 对得上、不多不少）。",
          "4. 确认 hook `fusion-ronghe-watch` 处于启用状态（hooks 列表里查；若被禁用就启用它）。",
          "5. 不需要给用户发任何消息：fusion-ronghe-watch hook 会在一分钟内接手。执行摘要里只写明文件已写入确认即可。",
          "6. 只动 fusion-ronghe 自己的文件与 hook；不要碰 rebound-watch、trade-watch、fusion-watch 以及「投研终端｜开仓辅助」「投研终端｜信号监控」两个原空间的任何东西。",
        ].join("\n"),
        { dedupeKey: `fusion-ronghe-file-${Date.now()}` },
      );
      syncQueued = true;
    } catch {
      syncQueued = false;
    }
  }
  return { fileSynced, syncQueued };
}

// Rewrites THIS space's trades file with every still-open watch (merged
// with the hook's own filled/fill_ts write-backs). Same fallback pattern
// as syncMonitorFile: a background agent writes the file and makes sure
// the fusion-ronghe-trade-watch hook is enabled.
async function syncWatchFile(
  ctx: Ctx,
): Promise<{ fileSynced: boolean; syncQueued: boolean }> {
  const db = ctx.db<typeof schema>();
  const openRows = await db
    .select()
    .from(schema.fusionWatches)
    .where(eq(schema.fusionWatches.ended, 0))
    .orderBy(desc(schema.fusionWatches.startedAt));
  // 文件内容按「数据库未结束单 + 文件里 hook 的成交回写」现组装；每次
  // 尝试都重读现有文件再组装，让重试能带上这期间 hook 新回写的成交
  // 标记、也不把并发写回的旧快照当准绳。
  const buildJson = async (): Promise<string> => {
    let existing: FileTrade[] = [];
    try {
      const { json } = await ctx.executePrivileged(contracts.readFusionTrades, {});
      existing = parseFileTrades(json);
    } catch {
      existing = [];
    }
    return serializeFileTrades(mergeFileTrades(openRows, existing));
  };
  const fileJson = await buildJson();
  // 与 syncMonitorFile 同口径：直写后回读核验——文件里的盯盘 id 集合
  // 与数据库未结束集合完全一致才算同步成功；不一致重写一次再验，
  // 仍不一致才走后台代写兜底。关闭一笔盯盘时，这一步保证那笔真的
  // 从 trades.json 里没了，而不是只在数据库/页面里没了。
  const wantIds = new Set(openRows.map((r) => r.id));
  let fileSynced = false;
  for (let attempt = 0; attempt < 2 && !fileSynced; attempt++) {
    try {
      await ctx.executePrivileged(contracts.writeFusionTrades, {
        json: attempt === 0 ? fileJson : await buildJson(),
      });
      const { json } = await ctx.executePrivileged(contracts.readFusionTrades, {});
      const gotIds = new Set(
        parseFileTrades(json)
          .map((t) => (typeof t.id === "string" ? t.id : ""))
          .filter((s) => s.length > 0),
      );
      fileSynced =
        gotIds.size === wantIds.size &&
        [...wantIds].every((id) => gotIds.has(id));
    } catch {
      fileSynced = false;
    }
  }
  let syncQueued = false;
  if (!fileSynced) {
    try {
      await ctx.agent.spawnTask(
        [
          "空间「投研终端｜开仓辅助融合版」刚变更了盯盘列表，但后端直写盯盘文件的通道失败，需要你代写盯盘文件。只写文件：不要调 stopWatch / clearWatch / endWatch / startWatch 等任何会改数据库的动作，不要结束或删除任何盯盘单——数据库已经是对的，你只负责把文件写成与数据库当前状态一致。",
          "1. 先调该空间的 getState 动作（slug tou-yan-zhong-duan-kai-cang-fu-zhu-rong-he-ban），以它返回的 watches 数组（只含未结束的单）为唯一准绳，按这个映射组装文件内容：{ trades: 每笔 { id, symbol, direction, entry, stop, support, resistance, window, atrAbs, investment, quantity, leverage, filled, armed_at: startedAt, started_at: startedAt, analysis_time: analysisTime, source: \"fusion-space-watch-button\" } }。另外先读现有 trades.json：某笔在旧文件里带 fill_ts、或旧文件里 filled=true 而 getState 仍显示未成交时，把那笔的 fill_ts 与 filled=true 按 id 保留进新文件（那是 hook 的成交回写，别丢）。getState 的结果永远优先于下面附的快照——两者不一致时只信 getState（快照是本动作发起那一刻的，可能已经过时：照快照写会把已结束的单复活、把快照之后新建的单抹掉）。只有 getState 实在调不到时，才用下面这段快照 JSON 兜底：",
          fileJson,
          "2. 把组装出的 JSON 写入 ~/workspace/goals/goal/hidden_files/fusion-ronghe/trades.json（目录不存在先建；整文件覆盖）。",
          "3. 写完回读该文件，确认 trades 数组与第 1 步的准绳一致（每笔 id 对得上、不多不少）。",
          "4. 确认 hook `fusion-ronghe-trade-watch` 处于启用状态（hooks 列表里查；若被禁用就启用它）。",
          "5. 不需要给用户发任何消息：fusion-ronghe-trade-watch hook 会在一分钟内接手。执行摘要里只写明文件已写入确认即可。",
          "6. 只动 fusion-ronghe 自己的文件与 hook；不要碰 trade-watch、fusion-ronghe-watch、rebound-watch 以及原空间「投研终端｜开仓辅助」的任何东西。",
        ].join("\n"),
        { dedupeKey: `fusion-ronghe-trades-file-${Date.now()}` },
      );
      syncQueued = true;
    } catch {
      syncQueued = false;
    }
  }
  return { fileSynced, syncQueued };
}

// Ends one watch: DB row marked ended, and that trade's entry in the
// trades file is marked ended=true in place (other trades untouched —
// same approach as the original space's stopWatch). Used by both the
// user's stopWatch and the watch checker's endWatch.
async function endWatchInternal(
  ctx: Ctx,
  watchId: string,
  reason?: string | null,
): Promise<{ fileSynced: boolean; syncQueued: boolean }> {
  const db = ctx.db<typeof schema>();
  const now = Date.now();
  const rows = await db
    .select()
    .from(schema.fusionWatches)
    .where(eq(schema.fusionWatches.id, watchId))
    .limit(1);
  const current = rows[0];
  if (current && current.ended !== 1) {
    await db
      .update(schema.fusionWatches)
      .set({ ended: 1, endedAt: now, endReason: reason ?? current.endReason })
      .where(eq(schema.fusionWatches.id, current.id));
  }
  // 写完必须回读核验：这一笔在文件里已标 ended=true、或已不在文件里，
  // 才算后台真停了（hook 跳过 ended 的笔、文件里没有的笔更不会盯）。
  // 只写不验，曾出现过页面/数据库已结束、文件里那笔还活着、hook
  // 继续盯的情况。不达标重写一次，再不达标走后台代办兜底。
  let fileSynced = false;
  for (let attempt = 0; attempt < 2 && !fileSynced; attempt++) {
    try {
      const { json } = await ctx.executePrivileged(contracts.readFusionTrades, {});
      const trades = parseFileTrades(json);
      let touched = false;
      trades.forEach((t) => {
        if (t.id === watchId && t.ended !== true) {
          t.ended = true;
          touched = true;
        }
      });
      if (touched || trades.length) {
        await ctx.executePrivileged(contracts.writeFusionTrades, {
          json: serializeFileTrades(trades),
        });
      }
      const back = await ctx.executePrivileged(contracts.readFusionTrades, {});
      const entry = parseFileTrades(back.json).find((t) => t.id === watchId);
      fileSynced = !entry || entry.ended === true;
    } catch {
      fileSynced = false;
    }
  }
  let syncQueued = false;
  if (!fileSynced && current) {
    try {
      await ctx.agent.spawnTask(
        [
          "空间「投研终端｜开仓辅助融合版」刚结束了一笔盯盘单，但后端直写盯盘文件的通道失败，需要你代办。只改文件里这一笔：不要调 stopWatch / clearWatch / endWatch 等任何会改数据库的动作（数据库里这笔已经结束了），其他笔更不许动：",
          `1. 读 ~/workspace/goals/goal/hidden_files/fusion-ronghe/trades.json（格式 {trades:[...]}），只把 id 等于 ${current.id} 的那一笔标记 ended=true 后整文件写回；其他笔一个字段都不要动，文件不存在就不用管。`,
          "2. 回读确认那一笔已标 ended=true、其他笔还在。",
          "3. 不需要给用户发任何消息。执行摘要里只写明已处理即可。",
          "4. 只动 fusion-ronghe 自己的盯盘文件；不要碰原空间「投研终端｜开仓辅助」的 active-trade.json。",
        ].join("\n"),
        { dedupeKey: `fusion-ronghe-trades-end-${current.id}` },
      );
      syncQueued = true;
    } catch {
      /* fileSynced stays false; the row is ended in DB either way */
    }
  }
  return { fileSynced, syncQueued };
}

// Deletes one watch task outright (user pressed 「清除」 on a watch, in
// either the active or the ended list): the DB row is kept for audit but
// marked ended (if it was still running; reason 「手动清除」 unless it
// already ended with its own reason) AND cleared so it leaves every
// list, and the trades file is rewritten from the still-open rows only
// — syncWatchFile builds the file from ended=0 rows, so this watch's
// entry disappears from trades.json entirely instead of lingering with
// ended=true. The hook stops watching it; other watches (including
// other watches on the same symbol) are untouched.
async function deleteWatchInternal(
  ctx: Ctx,
  watchId: string,
): Promise<{ fileSynced: boolean; syncQueued: boolean }> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.fusionWatches)
    .where(eq(schema.fusionWatches.id, watchId))
    .limit(1);
  const current = rows[0];
  if (!current) return { fileSynced: true, syncQueued: false };
  const now = Date.now();
  const wasOpen = current.ended !== 1;
  await db
    .update(schema.fusionWatches)
    .set({
      ended: 1,
      endedAt: wasOpen ? now : current.endedAt,
      endReason: wasOpen ? "手动清除" : current.endReason,
      cleared: 1,
    })
    .where(eq(schema.fusionWatches.id, current.id));
  const sync = await syncWatchFile(ctx);
  return { fileSynced: sync.fileSynced, syncQueued: sync.syncQueued };
}

/* ============ 实时现价代拉（fetchLivePrices 专用） ============
   监控卡 / 盯盘卡的 30 秒刷价原来由手机浏览器直连 Hyperliquid info 接口
   拉 l2Book，中国大陆电信网络下直连不通，价格一次都拿不到、卡片全是
   「—」。改走服务端代拉：本机服务端拉 Hyperliquid 是通的（hook 一直
   这么拉）。口径与客户端 engine.ts 的 fetchLivePrice 逐字一致：
   - feedKind 分流同客户端：XYZ: 前缀 → HL xyz dex；<BASE>-USDC → HL
     主盘；STOCK 名单与 SPCX → HL xyz dex；其余 → 币安 fapi ticker。
   - HL 现价 = l2Book 最优买价与最优卖价的中间价；单边只有一侧时用
     那一侧；两侧都没有返回 null。
   - 单次尝试 4 秒超时；网络 / 超时 / 5xx 退避重试 3 次（约 0.7s、
     1.4s），4xx 不重试。
   - 拿不到就返回 null，客户端如实显示「—」，绝不回退布防价、绝不
     拿旧价冒充。
   - 例外一条：币安口径的标的（BTC 等）在本机服务端同样被 fapi 地域
     封锁（451），而它们本身是 HL 主盘币种，fapi 拿不到时用 HL 主盘
     同名币种的中间价兜底（见 serverFetchOnePrice）。 */
const SERVER_STOCK = [
  "NVDA", "AAPL", "TSLA", "META", "MSFT", "AMD", "MU", "COIN", "MSTR",
  "AMZN", "GOOGL", "NFLX",
];

function serverFeedKind(
  symbol: string,
): { type: "hl"; coin: string } | { type: "binance"; symbol: string } {
  const s = symbol.toUpperCase();
  if (s.indexOf("XYZ:") === 0) return { type: "hl", coin: "xyz:" + s.slice(4) };
  const um = s.match(/^([A-Z0-9]{2,15})-USDC$/);
  if (um && um[1]) return { type: "hl", coin: um[1] };
  const base = s.replace(/USDT$|USD$|PERP$/, "");
  if (SERVER_STOCK.indexOf(base) >= 0 || base === "SPCX")
    return { type: "hl", coin: "xyz:" + base };
  return { type: "binance", symbol: s.indexOf("USDT") > 0 ? s : base + "USDT" };
}

const serverSleep = (ms: number): Promise<void> =>
  new Promise((r) => setTimeout(r, ms));

async function serverWithRetry<T>(
  fn: () => Promise<T>,
  attempts = 3,
  baseMs = 700,
): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (e) {
      lastErr = e;
      const msg = e instanceof Error ? e.message : String(e);
      if (/http 4\d\d/.test(msg)) break;
      if (i < attempts - 1)
        await serverSleep(baseMs * (i + 1) + Math.floor(Math.random() * 250));
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

/* 带超时的单次 fetch：到时 abort 并抛 timeout（交给 withRetry 退避）。 */
async function serverFetchJson<T>(
  url: string,
  opts: RequestInit,
  ms: number,
): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const r = await fetch(url, { ...opts, signal: ctrl.signal });
    if (!r.ok) throw new Error("http " + r.status);
    return (await r.json()) as T;
  } catch (e) {
    if (e instanceof Error && e.name === "AbortError")
      throw new Error("timeout");
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/* HL 单标的现价：l2Book 最优买/卖中间价，单边用那一侧，两侧皆无为 null。 */
async function serverHlMidPrice(coin: string): Promise<number | null> {
  const j = await serverWithRetry(() =>
    serverFetchJson<{ levels?: unknown } | null>(
      "https://api.hyperliquid.xyz/info",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "l2Book", coin }),
      },
      4000,
    ),
  );
  const lv = j?.levels;
  if (!Array.isArray(lv) || !Array.isArray(lv[0]) || !Array.isArray(lv[1]))
    return null;
  const topPx = (side: unknown[]): number => {
    const first = side[0] as { px?: unknown } | undefined;
    const v = parseFloat(String(first?.px ?? ""));
    return v > 0 ? v : 0;
  };
  const bid = topPx(lv[0] as unknown[]);
  const ask = topPx(lv[1] as unknown[]);
  if (bid > 0 && ask > 0) return (bid + ask) / 2;
  return bid > 0 ? bid : ask > 0 ? ask : null;
}

async function serverFetchOnePrice(symbol: string): Promise<number | null> {
  const f = serverFeedKind(symbol);
  if (f.type === "hl") {
    try {
      return await serverHlMidPrice(f.coin);
    } catch {
      return null;
    }
  }
  try {
    const j = await serverWithRetry(() =>
      serverFetchJson<{ price?: string }>(
        "https://fapi.binance.com/fapi/v1/ticker/price?symbol=" +
          encodeURIComponent(f.symbol),
        {},
        4000,
      ),
    );
    const v = parseFloat(String(j.price ?? ""));
    if (v > 0) return v;
  } catch {
    /* 落到下面的 HL 兜底 */
  }
  /* 币安口径的标的（如 BTC）：fapi 在本机被地域封锁（HTTP 451，hook
     侧早已确认币安在本机走不通），而这些标的本身就是 Hyperliquid 主盘
     币种、系统其余部分（hook、订单簿）都按 HL 主盘取价——fapi 拿不到
     时改用 HL 主盘同名币种的 l2Book 中间价兜底，仍拿不到才返回 null。 */
  try {
    return await serverHlMidPrice(f.symbol.replace(/USDT$/, ""));
  } catch {
    return null;
  }
}

/* ============ 趋势图标代拉（fetchLivePrices 的 trends 部分） ============
   监控卡 / 盯盘卡价格旁的趋势小图标原来由手机浏览器逐标的直连
   Hyperliquid 拉 15 分钟 K 线：大陆电信网络下直连时通时不通，各标的
   的请求各自重试、各自返回，图标就一个一个错开时间冒出来（SP500
   先出、其他标的慢半天，用户实测）。改与现价同路：服务端在同一次
   fetchLivePrices 里把趋势判定一并算好、跟价格装进同一个响应返回，
   客户端在同一轮渲染里同时写价与图标——价格出来图标就出来，价格
   拿不到（null）图标也不出，所有标的严格同一逻辑、同一时刻，不再
   有哪个标的比别人快。
   判定口径为贝叶斯 v1 HMM 状态后验（只吃已收盘 15 分钟 K 线，
   观测/参数见 client/src/bayes.ts）；迟滞显示（带宽 0.15）仍在
   客户端按 lastCt 做，服务端回 kind、四态后验 probs、当前拐点
   后验过 τ 的方向 turn 与最新已收盘 K 线的收盘时刻 lastCt。
   取数分流同 serverFeedKind：HL 品种走 candleSnapshot；币安口径标的
   先走 fapi klines、本机被 451 封锁时改用 HL 主盘同名币种的
   candleSnapshot 兜底（与现价的兜底口径一致）。拉不到 / 已收盘 K
   线不足 3 根时 kind 与 lastCt 都为 null，客户端保留上次图标、下轮
   重试，绝不编造。 */
type ServerTrendKind = "up" | "down" | "flat" | "volatile";

interface ServerCandle {
  ct: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number | null;
}

async function serverFetchCandles(
  symbol: string,
  count = 140,
): Promise<ServerCandle[]> {
  const f = serverFeedKind(symbol);
  const hlCandles = async (coin: string): Promise<ServerCandle[]> => {
    const now = Date.now();
    const rows = await serverWithRetry(() =>
      serverFetchJson<
        Array<{
          T?: unknown;
          o?: unknown;
          h?: unknown;
          l?: unknown;
          c?: unknown;
          v?: unknown;
        }> | null
      >(
        "https://api.hyperliquid.xyz/info",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            type: "candleSnapshot",
            req: {
              coin,
              interval: "15m",
              startTime: now - count * 15 * 60000,
              endTime: now,
            },
          }),
        },
        4000,
      ),
    );
    if (!Array.isArray(rows)) return [];
    return rows.map((r) => ({
      ct: Number(r.T),
      o: parseFloat(String(r.o ?? "")),
      h: parseFloat(String(r.h ?? "")),
      l: parseFloat(String(r.l ?? "")),
      c: parseFloat(String(r.c ?? "")),
      v: Number.isFinite(parseFloat(String(r.v ?? "")))
        ? parseFloat(String(r.v ?? ""))
        : null,
    }));
  };
  if (f.type === "hl") return await hlCandles(f.coin);
  try {
    const rows = await serverWithRetry(() =>
      serverFetchJson<unknown[][]>(
        "https://fapi.binance.com/fapi/v1/klines?symbol=" +
          encodeURIComponent(f.symbol) +
          "&interval=15m&limit=" +
          count,
        {},
        4000,
      ),
    );
    return rows.map((r) => ({
      ct: Number(r[6]),
      o: Number(r[1]),
      h: Number(r[2]),
      l: Number(r[3]),
      c: Number(r[4]),
      v: Number.isFinite(Number(r[5])) ? Number(r[5]) : null,
    }));
  } catch {
    /* fapi 在本机被地域封锁（451）：与现价同一兜底——这些标的本身
       是 HL 主盘币种，改用 HL 主盘同名币种的 K 线。 */
    return await hlCandles(f.symbol.replace(/USDT$/, ""));
  }
}

/* 贝叶斯 v1 状态判定（2026-12-12 用户令）：HMM 状态后验递推取代旧的
   无记忆分类（最近 6 根净变化 + 反转计数，图标变得太频繁）。观测、
   转移/发射参数与离线校准同口径（见 client/src/bayes.ts）：状态序
   [涨, 跌, 横盘, 波动]，服务端回四态后验 probs 与 MAP kind，客户端
   按迟滞带宽 0.15 决定是否切换显示（新状态须领先当前显示 ≥0.15）。
   同时按与监控触发同口径构造双向拐点后验：任一方向后验 ≥ τ=0.62
   时 turn 给出该方向，客户端价格旁显示 V/倒V 图标（与监控同一份
   信念，不再拿最近一条历史判定冒充当前状态）；两边都过线取后验
   高者。已收盘 K 线不足 52 根（HMM 观测需 49 根 ATR 窗口）时
   kind/probs/turn 全 null，客户端保留上次图标、下轮重试。 */
const TREND_KINDS: ServerTrendKind[] = ["up", "down", "flat", "volatile"];

function serverClassifyTrend(candles: ServerCandle[]): {
  kind: ServerTrendKind | null;
  lastCt: number | null;
  probs: number[] | null;
  turn: "rebound" | "resistance_reject" | null;
  turnPosterior: number | null;
} {
  const now = Date.now();
  const closed = candles.filter(
    (r) => r.ct < now && r.c > 0 && r.o > 0 && r.h >= r.l && r.l > 0,
  );
  const lastClosed = closed[closed.length - 1];
  const lastCt = lastClosed ? lastClosed.ct : null;
  const empty = { kind: null, lastCt, probs: null, turn: null, turnPosterior: null };
  if (closed.length < 52 || !lastClosed) return empty;
  const bc: BayesCandle[] = closed.map((r) => ({
    o: r.o,
    h: r.h,
    l: r.l,
    c: r.c,
    v: r.v,
  }));
  const probs = hmmStatePosterior(bc);
  if (!probs) return empty;
  let top = 0;
  for (let k = 1; k < 4; k++) if ((probs[k] as number) > (probs[top] as number)) top = k;
  const tp = turnPosteriors(bc, lastClosed.c);
  let turn: "rebound" | "resistance_reject" | null = null;
  let turnPosterior: number | null = null;
  const reb = tp.rebound ?? -1;
  const rej = tp.reject ?? -1;
  if (reb >= BAYES_TAU && reb >= rej) {
    turn = "rebound";
    turnPosterior = tp.rebound;
  } else if (rej >= BAYES_TAU) {
    turn = "resistance_reject";
    turnPosterior = tp.reject;
  }
  return { kind: TREND_KINDS[top] as ServerTrendKind, lastCt, probs, turn, turnPosterior };
}

async function serverFetchOneTrend(symbol: string): Promise<{
  kind: ServerTrendKind | null;
  lastCt: number | null;
  probs: number[] | null;
  turn: "rebound" | "resistance_reject" | null;
  turnPosterior: number | null;
}> {
  try {
    return serverClassifyTrend(await serverFetchCandles(symbol));
  } catch {
    return { kind: null, lastCt: null, probs: null, turn: null, turnPosterior: null };
  }
}

/* 监控卡支撑/阻力（2026-12-15 用户令）：此前卡片详情显示布防时存入
   fusion_monitors 的快照值，价格涨过阻力后旧值还停在原地（XYZ:SPCX
   现价 146.64、阻力仍写 139.06）。改为随现价刷新同源推导：与自动
   分析同一口径（full-engine deriveLevels + 最近约 20 根已收盘
   15 分钟 K 线），用本次响应同一个现价，现价下方最低点 = 支撑、
   现价上方最高点 = 阻力。现价取不到、K 线拉不到或某一侧无关键位
   时该侧为 null，客户端显示「—」，绝不回退布防快照旧值。只有
   levelSymbols（客户端只传正在监控、即在窗口内的标的）才推导；
   等待窗口的监控不进这个集合、不拉数据。 */
function serverDeriveLevels(
  candles: ServerCandle[],
  cur: number | null,
): { support: number | null; resistance: number | null } {
  if (cur === null || !(cur > 0)) return { support: null, resistance: null };
  const now = Date.now();
  const closed = candles
    .filter((r) => r.ct < now && r.c > 0 && r.o > 0 && r.h >= r.l && r.l > 0)
    .slice(-20);
  let support: number | null = null;
  let resistance: number | null = null;
  for (const r of closed) {
    if (r.l > 0 && r.l < cur && (support === null || r.l < support))
      support = r.l;
    if (r.h > 0 && r.h > cur && (resistance === null || r.h > resistance))
      resistance = r.h;
  }
  return { support, resistance };
}

async function serverFetchOneLevels(
  symbol: string,
  cur: number | null,
): Promise<{ support: number | null; resistance: number | null }> {
  if (cur === null || !(cur > 0)) return { support: null, resistance: null };
  try {
    /* 多拉几根：过滤掉未收盘的那根后仍够最近 20 根已收盘。 */
    return serverDeriveLevels(await serverFetchCandles(symbol, 30), cur);
  } catch {
    return { support: null, resistance: null };
  }
}

const livePricesResponse = z.object({
  prices: z.record(z.string(), z.number().nullable()),
  // 正在监控卡的支撑/阻力：按本次现价 + 最近约 20 根已收盘 15 分钟
  // K 线现推导（见 serverDeriveLevels），取不到为 null，绝不回退快照。
  levels: z.record(
    z.string(),
    z.object({
      support: z.number().nullable(),
      resistance: z.number().nullable(),
    }),
  ),
  trends: z.record(
    z.string(),
    z.object({
      kind: z.enum(["up", "down", "flat", "volatile"]).nullable(),
      lastCt: z.number().nullable(),
      // 贝叶斯 v1：HMM 四态后验 [涨, 跌, 横盘, 波动]，客户端迟滞显示；
      // turn = 当前拐点后验过 τ 的方向（V/倒V 图标），turnPosterior 为其后验。
      probs: z.array(z.number()).nullable(),
      turn: z.enum(["rebound", "resistance_reject"]).nullable(),
      turnPosterior: z.number().nullable(),
    }),
  ),
});

export const Actions = {
  startMonitor: defineAction({
    description:
      "新增一笔融合监控（每次调用都新建一笔、绝不去重：同一标的可以同时布防多笔，每笔有自己的 id、开始时间、模式、窗口与自动分析参数快照，互不覆盖；在监控的其他标的、其他同标的笔都不受影响。不分方向，支撑反弹与阻力回落都盯），把布防时表单里的投入 margin、杠杆 lev、最多亏 maxLoss、单边费率 feePct（可空，空=触发时现拉）、观察窗口 holdC、通知阈值 notifyThresholdPct（百分数，如 21 表示 21%；不传按 21）与盈亏比档位 rrTier（strict / standard / loose，不传按 strict）一起存成这笔的快照，并把全部在监控的笔同步给 fusion-ronghe-watch 监控文件（hook 按 monitor id 逐笔跟踪，文件里阈值写 notify_threshold_pct 百分数、盈亏比档位写 rr_tier）。mode 只有两种：window=按窗口监控——只在固定敏感时间窗口内盯，且从点击时刻起额外监控 1 小时（manualUntil=点击时刻+1 小时），1 小时后回到只按窗口；always=一直监控，全天候盯直到手动停止。停掉或清除其中一笔只影响那一笔。触发并复核通过后，核查员会用这笔的快照自动跑开仓分析（信号本身作为概率因子计入），只有推荐方向与信号方向一致、且推荐方向被止损概率严格小于这笔自己的通知阈值、且盈亏比过这笔自己的档位下限时才通知用户（阈值之后可在监控卡片上用 updateMonitorThreshold 改，档位用 updateMonitorRrTier 改）。方向隔离（硬规矩）：本动作的参数、fusion_monitors 表与监控文件都刻意不含任何方向字段——用户在页面上手动选的分析方向只活在浏览器里、从不下发到这里；自动分析的方向永远由分析运行器按推荐口径独立算出（只受布防快照与本次触发信号影响），与手动选择互不影响，任何调用方都不许给监控附加方向。",
    request: z.object({
      symbol: z.string().min(1).max(40),
      mode: z.enum(["window", "always"]),
      margin: z.number().positive().max(10_000_000),
      lev: z.number().min(1).max(200),
      maxLoss: z.number().positive().max(10_000_000),
      feePct: z.number().min(0).max(5).nullable().optional(),
      holdC: z.number().int().min(1).max(12).optional(),
      notifyThresholdPct: z.number().min(1).max(99).optional(),
      rrTier: z.enum(["strict", "standard", "loose"]).optional(),
      support: z.number().positive().nullable().optional(),
      resistance: z.number().positive().nullable().optional(),
      atrAbs: z.number().min(0).nullable().optional(),
      startPrice: z.number().positive().nullable().optional(),
    }),
    response: startResponse,
    privileged: [contracts.writeFusionMonitors, contracts.readFusionMonitors],
    handler: async (ctx, args): Promise<z.infer<typeof startResponse>> => {
      const db = ctx.db<typeof schema>();
      const now = Date.now();
      const symbol = args.symbol.trim().toUpperCase();
      const mode = args.mode;
      const manualUntil = mode === "window" ? now + 60 * 60 * 1000 : null;
      // 不做任何去重：同一标的重复布防也每次新建一笔（与盯盘建单同一
      // 口径），多笔并存、互不覆盖，各自独立触发、独立停止/清除。
      const monitorId = `fr-${now}-${Math.random().toString(36).slice(2, 8)}`;
      await db.insert(schema.fusionMonitors).values({
        id: monitorId,
        symbol,
        mode,
        manualUntil,
        margin: args.margin,
        lev: args.lev,
        maxLoss: args.maxLoss,
        feePct: args.feePct ?? null,
        holdC: args.holdC ?? 3,
        notifyThreshold: (args.notifyThresholdPct ?? 21) / 100,
        rrTier: args.rrTier ?? "strict",
        support: args.support ?? null,
        resistance: args.resistance ?? null,
        atrAbs: args.atrAbs ?? null,
        startPrice: args.startPrice ?? null,
        ended: 0,
        startedAt: now,
        endedAt: null,
      });
      const sync = await syncMonitorFile(ctx);
      ctx.invalidateQueries();
      return { ok: true, monitorId, alreadyMonitoring: false, ...sync };
    },
  }),

  stopMonitor: defineAction({
    description:
      "按 monitorId 只关闭指定的那一个融合监控（页面监控卡片上只有「关闭」一个按钮，点关闭即调本动作；其他标的、其他同标的笔都不受影响）：关闭即删——把这一笔监控的数据库行物理删除（不留 ended 标记行、不留审计残行），并把本空间的监控文件重写为其余仍在监控的笔，那笔从监控列表消失、不再监控。文件同步是写后回读核验过的：返回 fileSynced=true 表示已回读确认文件里确实没有这一笔；直写失败会改派后台代写任务（syncQueued=true）；两者都为 false 表示后台文件没同步上、这笔可能还在后台运行，页面会向用户报错，绝不静默。这笔监控名下的融合判定记录（fusion_checks）不动，仍留在最近提醒与未通知记录的口径里。",
    request: z.object({ monitorId: z.string().min(1).max(80) }),
    response: stopResponse,
    privileged: [contracts.writeFusionMonitors, contracts.readFusionMonitors],
    handler: async (ctx, args): Promise<z.infer<typeof stopResponse>> => {
      const db = ctx.db<typeof schema>();
      // 关闭即删（2026-12-04 用户定版）：物理删掉这一行，不再只打
      // ended 标记把死记录留在库里累积。只按 id 删这一笔。
      await db
        .delete(schema.fusionMonitors)
        .where(eq(schema.fusionMonitors.id, args.monitorId));
      const sync = await syncMonitorFile(ctx);
      ctx.invalidateQueries();
      return { ok: true, fileSynced: sync.fileSynced, syncQueued: sync.syncQueued };
    },
  }),

  updateMonitorThreshold: defineAction({
    description:
      "按 monitorId 只修改指定的那一笔监控的通知阈值（百分数 notifyThresholdPct，如 15 表示 15%：核查员只在推荐方向被止损概率严格小于它时才通知，≥ 它只留档不通知）。页面上不让用户填数字，而是以「止损敏感度」三档呈现（严格=21、标准=50、宽松=79），用户点档即调本动作传对应百分数；底层存的仍是百分数、判定口径不变。数据库更新这一笔的 notify_threshold，并把全部在监控的笔重写同步到监控文件（文件里写 notify_threshold_pct 百分数），下一轮触发即按新阈值判定。只影响这一笔：其他监控、盯盘单、判定记录都不动；已结束的监控调本动作不做任何事。",
    request: z.object({
      monitorId: z.string().min(1).max(80),
      notifyThresholdPct: z.number().min(1).max(99),
    }),
    response: stopResponse,
    privileged: [contracts.writeFusionMonitors, contracts.readFusionMonitors],
    handler: async (ctx, args): Promise<z.infer<typeof stopResponse>> => {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.fusionMonitors)
        .where(eq(schema.fusionMonitors.id, args.monitorId))
        .limit(1);
      const current = rows[0];
      if (!current || current.ended === 1) {
        return { ok: true, fileSynced: true, syncQueued: false };
      }
      await db
        .update(schema.fusionMonitors)
        .set({ notifyThreshold: args.notifyThresholdPct / 100 })
        .where(eq(schema.fusionMonitors.id, current.id));
      const sync = await syncMonitorFile(ctx);
      ctx.invalidateQueries();
      return { ok: true, fileSynced: sync.fileSynced, syncQueued: sync.syncQueued };
    },
  }),

  updateMonitorRrTier: defineAction({
    description:
      "按 monitorId 只修改指定的那一笔监控的盈亏比敏感度档位（rrTier：strict = 严格，比例写法 0.79:0.21、判定 RR ≥ 3.76；standard = 标准，0.5:0.5、RR ≥ 1；loose = 宽松，0.21:0.79、RR ≥ 0.27）。页面上以「盈亏比敏感度」三档呈现（与「止损敏感度」并排、同款式），用户点档即调本动作传对应档位；底层存档位 key、判定口径不变。数据库更新这一笔的 rr_tier，并把全部在监控的笔重写同步到监控文件（文件里写 rr_tier），下一轮触发即按新档位判定。只影响这一笔：其他监控、盯盘单、判定记录都不动；已结束的监控调本动作不做任何事。",
    request: z.object({
      monitorId: z.string().min(1).max(80),
      rrTier: z.enum(["strict", "standard", "loose"]),
    }),
    response: stopResponse,
    privileged: [contracts.writeFusionMonitors, contracts.readFusionMonitors],
    handler: async (ctx, args): Promise<z.infer<typeof stopResponse>> => {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.fusionMonitors)
        .where(eq(schema.fusionMonitors.id, args.monitorId))
        .limit(1);
      const current = rows[0];
      if (!current || current.ended === 1) {
        return { ok: true, fileSynced: true, syncQueued: false };
      }
      await db
        .update(schema.fusionMonitors)
        .set({ rrTier: args.rrTier })
        .where(eq(schema.fusionMonitors.id, current.id));
      const sync = await syncMonitorFile(ctx);
      ctx.invalidateQueries();
      return { ok: true, fileSynced: sync.fileSynced, syncQueued: sync.syncQueued };
    },
  }),

  startWatch: defineAction({
    description:
      "新增一笔盯盘单：每次调用都新建一笔，绝不去重——不按标的去重、也不按融合结论去重（与信号监控按标的更新参数是两回事）。同一标的可以在不同挂单价各盯一笔、多笔并存互不覆盖：例如先从手动分析建一笔，之后再从方向一致的融合结论（source='fusion'，带 checkId）建另一笔，两笔各自有自己的挂单价、止损、保本、方向与分析快照，各自独立触发、独立停止。来源是手动分析结果（source='manual'）或融合结论（source='fusion'）。把这单的标的、方向、挂单价、止损、保本、投入、数量、杠杆、支撑/阻力、观察窗口与完整分析快照存进融合版自己的 fusion_watches 表，并把全部未结束盯盘单同步到本空间自己的盯盘文件 fusion-ronghe/trades.json，fusion-ronghe-trade-watch hook 按原开仓辅助同一套触发口径逐笔盯（成交/保本/提前止损/观察窗到期/硬止损），提醒发融合旁聊。绝不写原空间的盯盘表与文件。价格按 2026-12-10 用户定版的两位小数口径存储：挂单价 / 止损 / 保本价 / 支撑 / 阻力写入时一律四舍五入到小数点后两位，盯盘判定与通知里写的价是同一个价，两位一样就算触及。",
    request: z.object({
      symbol: z.string().min(1).max(40),
      direction: z.enum(["long", "short"]),
      entry: z.number().positive(),
      stop: z.number().positive(),
      breakeven: z.number().positive().nullable().optional(),
      support: z.number().positive().nullable().optional(),
      resistance: z.number().positive().nullable().optional(),
      window: z.number().int().min(1).max(32),
      atrAbs: z.number().min(0),
      investment: z.number().positive().max(10_000_000),
      quantity: z.number().positive(),
      leverage: z.number().min(1).max(500),
      analysisTime: z.number().int().positive(),
      snapshotJson: z.string().max(400000).optional(),
      source: z.enum(["manual", "fusion"]).optional(),
      checkId: z.string().max(80).nullable().optional(),
    }),
    response: startWatchResponse,
    privileged: [contracts.writeFusionTrades, contracts.readFusionTrades],
    handler: async (ctx, args): Promise<z.infer<typeof startWatchResponse>> => {
      const db = ctx.db<typeof schema>();
      const now = Date.now();
      const source = args.source ?? "manual";
      // 两位小数口径（2026-12-10 用户定版）：这笔盯盘单的全部价格先
      // 四舍五入到小数点后两位再校验与存储——写进库与 trades.json 的
      // 就是通知里那个两位小数的价，hook 按它判成交/止损/关键位，
      // 两位一样就算触及，不再差 0.005 判未成交。
      const entry = roundPrice2(args.entry);
      const stop = roundPrice2(args.stop);
      const breakeven = roundPrice2OrNull(args.breakeven ?? null);
      const support = roundPrice2OrNull(args.support ?? null);
      const resistance = roundPrice2OrNull(args.resistance ?? null);
      // 方向顺序校验（2026-12-04 保本价记录 bug 根治）：保本价错了就不建
      // 单，绝不把错保本价带进盯盘单。保本价为空时只校验止损与挂单价。
      // 校验用收敛后的价：两位收敛把顺序抹平（止损与挂单收成同价）时
      // 同样拒绝建单、明确报错，不许悄悄存一笔判不了的单。
      assertDirectionOrder(args.direction, entry, stop, breakeven);
      // 不做任何去重：每次调用都新建一笔（同标的、同融合结论重复点也各建
      // 一笔），多笔并存、互不覆盖，各自独立触发与停止。
      const watchId = `fw-${now}-${Math.random().toString(36).slice(2, 8)}`;
      await db.insert(schema.fusionWatches).values({
        id: watchId,
        symbol: args.symbol.trim().toUpperCase(),
        direction: args.direction,
        entry,
        stop,
        breakeven,
        support,
        resistance,
        window: args.window,
        atrAbs: args.atrAbs,
        investment: args.investment,
        quantity: args.quantity,
        leverage: args.leverage,
        filled: 0,
        ended: 0,
        source,
        checkId: args.checkId ?? null,
        analysisTime: args.analysisTime,
        startedAt: now,
        endedAt: null,
        analysisJson: args.snapshotJson ?? null,
      });
      const sync = await syncWatchFile(ctx);
      ctx.invalidateQueries();
      return { ok: true, watchId, alreadyWatching: false, ...sync };
    },
  }),

  stopWatch: defineAction({
    description:
      "按 watchId 只停止指定的那一笔盯盘单（用户在页面点「停止」时调用；其他盯盘单与信号监控不受影响）：数据库标记结束（原因记「手动停止」）、转入已结束记录保留展示，盯盘文件里那一笔原地标记 ended=true。记录不会被删，用户在已结束区点「清除」才不再展示。",
    request: z.object({ watchId: z.string().min(1).max(80) }),
    response: stopResponse,
    privileged: [contracts.writeFusionTrades, contracts.readFusionTrades],
    handler: async (ctx, args): Promise<z.infer<typeof stopResponse>> => {
      const sync = await endWatchInternal(ctx, args.watchId, "手动停止");
      ctx.invalidateQueries();
      return { ok: true, fileSynced: sync.fileSynced, syncQueued: sync.syncQueued };
    },
  }),

  endWatch: defineAction({
    description:
      "把一笔盯盘单标记为已结束（fusion-ronghe-trade-watch 的核查员在终态触发——止损命中 stop_hit 或观察窗到期 window_expired——核实并通知用户后调用，reason 写触发名）：数据库标记结束并存下原因、转入已结束记录保留展示（不悄悄消失，等用户手动清除），盯盘文件里那一笔原地标记 ended=true，其他笔不动。非终态触发（成交/保本/提前止损/盈利里程碑）不要调这个：成交走 markWatchFilled 直写库。",
    request: z.object({
      watchId: z.string().min(1).max(80),
      reason: z.string().max(120).optional(),
    }),
    response: stopResponse,
    privileged: [contracts.writeFusionTrades, contracts.readFusionTrades],
    handler: async (ctx, args): Promise<z.infer<typeof stopResponse>> => {
      const sync = await endWatchInternal(ctx, args.watchId, args.reason ?? null);
      ctx.invalidateQueries();
      return { ok: true, fileSynced: sync.fileSynced, syncQueued: sync.syncQueued };
    },
  }),

  markWatchFilled: defineAction({
    description:
      "把一笔盯盘单标记为已成交并写入成交时间（fusion-ronghe-trade-watch 的核查员复核确认挂单成交后调用，filledAt 传成交时刻 ms epoch；不传则记调用时刻）。只写数据库这一笔的 filled 与 filled_at 两列：不改其他字段、不动盯盘文件、不发通知、不结束盯盘（这笔继续盯）。成交状态以库里这笔为准——此前成交回库只有页面 30 秒轮询合并盯盘文件这一条路，空间在后台被挂起时合并就不发生、界面一直显示未成交；本动作照 endWatch 的直写模式补上。watchId 不存在时抛错、什么都不改。已标记成交的重复调用只刷新成交时间，不报错。",
    request: z.object({
      watchId: z.string().min(1).max(80),
      filledAt: z.number().int().positive().optional(),
    }),
    response: markFilledResponse,
    handler: async (ctx, args): Promise<z.infer<typeof markFilledResponse>> => {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select({ id: schema.fusionWatches.id })
        .from(schema.fusionWatches)
        .where(eq(schema.fusionWatches.id, args.watchId))
        .limit(1);
      if (!rows[0]) {
        throw new Error(`盯盘单不存在：${args.watchId}`);
      }
      const filledAt = args.filledAt ?? Date.now();
      await db
        .update(schema.fusionWatches)
        .set({ filled: 1, filledAt })
        .where(eq(schema.fusionWatches.id, args.watchId));
      ctx.invalidateQueries();
      return { ok: true, watchId: args.watchId, filledAt };
    },
  }),

  clearWatch: defineAction({
    description:
      "删除一笔盯盘任务（用户在「正在盯盘」卡片对某笔点唯一的「关闭」按钮时调用——关闭就是停止这笔并把这笔从列表移除）：不只是隐藏、也不转入已结束区——把这笔盯盘任务本身删掉：数据库标记结束（原因记「手动清除」）并置 cleared 不再展示（行保留在库里作审计、不物理删），盯盘文件按其余未结束盯盘单整表重写、这笔从 trades.json 里彻底移除，hook 不再盯它。文件同步是写后回读核验过的：fileSynced=true 表示已回读确认文件里确实没有这一笔；直写失败改派后台代写任务时 syncQueued=true；两者都为 false 时页面向用户报错、不静默。只按 watchId 影响这一笔，同标的的其他盯盘单继续跑。已结束的盯盘记录清除走 clearEndedWatch，同一套删除口径。",
    request: z.object({ watchId: z.string().min(1).max(80) }),
    response: stopResponse,
    privileged: [contracts.writeFusionTrades, contracts.readFusionTrades],
    handler: async (ctx, args): Promise<z.infer<typeof stopResponse>> => {
      const sync = await deleteWatchInternal(ctx, args.watchId);
      ctx.invalidateQueries();
      return { ok: true, fileSynced: sync.fileSynced, syncQueued: sync.syncQueued };
    },
  }),

  clearEndedWatch: defineAction({
    description:
      "删除一条已结束的盯盘记录（用户在已结束区点「清除」时调用）：不只是隐藏——数据库置 cleared 不再展示（行保留在库里作审计、不物理删；结束时间与原因原样保留），盯盘文件按其余未结束盯盘单整表重写、这笔在 trades.json 里的残留条目一并彻底移除。只影响这一笔，其他盯盘单不受影响。",
    request: z.object({ watchId: z.string().min(1).max(80) }),
    response: stopResponse,
    privileged: [contracts.writeFusionTrades, contracts.readFusionTrades],
    handler: async (ctx, args): Promise<z.infer<typeof stopResponse>> => {
      const sync = await deleteWatchInternal(ctx, args.watchId);
      ctx.invalidateQueries();
      return { ok: true, fileSynced: sync.fileSynced, syncQueued: sync.syncQueued };
    },
  }),

  clearCheck: defineAction({
    description:
      "清除一条融合判定提醒（用户在最近提醒里点「清除」时调用）：只对已通知过旁聊的判定生效（matched 的完整通知；mismatch / tie / failed 从来不通知、不进时间线）。清除只删这一条提醒本身：判定行置 cleared 不再展示（行保留在库里作审计、不物理删）。对应的监控一笔都不动、继续跑——绝不按判定行的 monitorId 去结束监控、绝不重写监控文件、绝不按标的（symbol）匹配、绝不批量；同一笔监控的其他判定记录、其他标的的监控、盯盘单和其他提醒也不受影响。false_alarm 从未通知过旁聊，调本动作不做任何事。监控的关闭只走 stopMonitor（监控卡片「关闭」），与提醒清除互不联动。",
    request: z.object({ checkId: z.string().min(1).max(80) }),
    response: stopResponse,
    handler: async (ctx, args): Promise<z.infer<typeof stopResponse>> => {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.fusionChecks)
        .where(eq(schema.fusionChecks.id, args.checkId))
        .limit(1);
      const current = rows[0];
      if (
        !current ||
        current.outcome === "false_alarm" ||
        current.cleared === 1
      ) {
        return { ok: true, fileSynced: true, syncQueued: false };
      }
      // 只清这一条判定行本身：不碰 fusionMonitors、不重写 monitors.json，
      // 对应的监控继续跑。清除与监控关闭互不联动（2026-12-03 用户定版）。
      await db
        .update(schema.fusionChecks)
        .set({ cleared: 1 })
        .where(eq(schema.fusionChecks.id, current.id));
      ctx.invalidateQueries();
      return { ok: true, fileSynced: true, syncQueued: false };
    },
  }),

  getState: defineAction({
    description:
      "读取融合版的完整状态：正在监控的标的列表（多标的并存，按开始时间倒序，含布防参数快照——含每笔自己的通知阈值 notifyThresholdPct 百分数与盈亏比档位 rrTier——与监控文件确认状态）、最近的融合判定记录（每条含信号侧证据、分析侧结果与唯一融合结论，最新在前；用户已点「清除」的判定不返回，行仍留在库里）、正在盯盘的单（watches，多笔并存，最新在前，含每笔的分析快照 snapshotJson；成交/结束标记合并盯盘文件里 hook 的回写并同步回库）、已结束的盯盘记录（endedWatches，含结束时间与原因 endReason，最新在前；终态单不自动消失，只有用户调 clearEndedWatch 清除后才不返回）、事件日历最新一期 events.md 里带 🔴 的表格行（eventsMarkdown：先经特权契约 readFusionEventCalendar 以 fs:read:events-calendar 权限直读日历后端文件、按 hook 的 grep 口径过滤后返回；沙箱通道读不到时改用 refreshEventCalendar 派 agent 从同一份后端文件读回、saveEventCalendar 存进 app_state 的快照；两条路都空时为 null；页面据此与 fusion-ronghe-watch.sh 同口径现算事件窗口——每个带具体时刻的 🔴 事件北京时间前后各 1 小时——让卡片上显示的当前生效窗口与 hook 判定一致）、建过盯盘的融合判定 id 列表（movedCheckIds：按全部融合来源盯盘单算——含正在盯、已结束、已被用户关闭清除的——页面据此把这些判定永久排除出最近提醒时间线：点盯盘即从最近提醒删除、关掉盯盘也不回来；这只是显示口径，判定行本身一律不动）。已关闭的监控不返回（关闭时行已被物理删除）。读状态时还顺带做文件一致性自愈：监控文件/盯盘文件里若有数据库已关闭却仍活着的任务（关闭时同步漏掉的残留），按数据库整表重写文件当场清掉，后台 hook 随即停盯；盯盘文件只清多余、不补缺失（缺失可能是 hook 刚终态触发清掉、核查员还没收尾的中间态）。任何列表都不自动删、不自动覆盖：新增一笔不会顶掉旧的。盯盘单的问题在旁聊里回答时先读这里对应那一笔的 snapshotJson 存档，不要凭印象。factorWeights 是概率因子回测校准权重（完整 9 键、键为因子名、值钳制在 [0.25, 2.0]，从未写过时全为 1.0；由 setFactorWeights 写入，页面手动分析与自动分析运行器都按它缩放各因子的修正幅度）。",
    request: z.object({}),
    response: z.object({
      monitors: z.array(monitorShape),
      checks: z.array(checkShape),
      watches: z.array(watchShape),
      endedWatches: z.array(watchShape),
      movedCheckIds: z.array(z.string()),
      eventsMarkdown: z.string().nullable(),
      // 概率因子回测校准权重（完整 9 键，键为因子名、值为 [0.25, 2.0]
      // 的权重；从未写过时全为 1.0）：页面手动分析据此给引擎传权重，
      // 权重全 1.0 时分析结果与未校准时逐值一致。
      factorWeights: z.record(z.string(), z.number()),
      // 贝叶斯 v1：引擎版本标注 + 因子 Beta 后验（完整 9 键 α/β）。
      engineVersion: z.string(),
      factorBeta: z.record(
        z.string(),
        z.object({ alpha: z.number(), beta: z.number() }),
      ),
    }),
    privileged: [
      contracts.readFusionMonitors,
      contracts.readFusionTrades,
      contracts.readFusionEventCalendar,
      // 自愈修复用：发现文件与数据库不一致时按数据库整表重写文件
      // （见 handler 内的 divergence 修复段）。
      contracts.writeFusionMonitors,
      contracts.writeFusionTrades,
    ],
    handler: async (
      ctx,
    ): Promise<{
      monitors: z.infer<typeof monitorShape>[];
      checks: z.infer<typeof checkShape>[];
      watches: z.infer<typeof watchShape>[];
      endedWatches: z.infer<typeof watchShape>[];
      movedCheckIds: string[];
      eventsMarkdown: string | null;
      factorWeights: Record<string, number>;
      engineVersion: string;
      factorBeta: FactorBetaMap;
    }> => {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.fusionMonitors)
        .where(eq(schema.fusionMonitors.ended, 0))
        .orderBy(desc(schema.fusionMonitors.startedAt))
        .limit(500);
      let fileIds = new Set<string>();
      try {
        const { json } = await ctx.executePrivileged(
          contracts.readFusionMonitors,
          {},
        );
        fileIds = new Set(
          parseFileMonitors(json)
            .map((m) => (typeof m.id === "string" ? m.id : ""))
            .filter((s) => s.length > 0),
        );
      } catch {
        fileIds = new Set();
      }
      // 已被用户清除的判定不返回（行保留在库里作审计）；上限在过滤后取，
      // 清除一条不会让更旧的判定被顶掉展示额度之外的行为变化。
      const checkRows = await db
        .select()
        .from(schema.fusionChecks)
        .where(ne(schema.fusionChecks.cleared, 1))
        .orderBy(desc(schema.fusionChecks.createdAt))
        .limit(30);
      // 事件日历最新一期 events.md 里带 🔴 的表格行：页面据此现算当前
      // 生效的事件窗口，与 hook 读同一份后端文件、同一套口径（客户端
      // activeEventWindows 本来也只解析这些行）。两条读取路径：先走
      // 特权契约直读（fs:read:events-calendar）；这条沙箱通道在生产里
      // 够不着归档目录、长期返回 null（2026-12-10 实测），所以直读为
      // 空时改用 refreshEventCalendar 派 agent 从同一份后端文件读回、
      // saveEventCalendar 存进 app_state 的快照（见上方「事件日历后端
      // 文件」一节）。两条路都空时才为 null：页面没有事件窗口，但会
      // 明确提示「事件日历暂时读不到」（2026-12-10 用户定版，不许静默
      // 降级）；其余状态照常返回。
      let eventsMarkdown: string | null = null;
      try {
        const res = await ctx.executePrivileged(
          contracts.readFusionEventCalendar,
          {},
        );
        eventsMarkdown = res.lines;
      } catch {
        eventsMarkdown = null;
      }
      if (!eventsMarkdown) {
        eventsMarkdown = await readStoredEventCalendar(ctx);
      }
      // 盯盘单：合并盯盘文件里 hook 回写的成交/结束标记（脚本还会把终态笔
      // 从文件里清掉，那种靠核查员调 endWatch 收尾；文件里标了 ended 的
      // 这里直接同步回库）。未结束的进 watches；已结束且未被用户清除的进
      // endedWatches 留作记录展示——终态单不自动消失、不被新单顶掉。
      const watchRows = await db
        .select()
        .from(schema.fusionWatches)
        .orderBy(desc(schema.fusionWatches.startedAt))
        .limit(500);
      let fileTrades: FileTrade[] = [];
      try {
        const { json } = await ctx.executePrivileged(contracts.readFusionTrades, {});
        fileTrades = parseFileTrades(json);
      } catch {
        fileTrades = [];
      }
      const ftById = new Map<string, FileTrade>();
      fileTrades.forEach((t) => {
        if (typeof t.id === "string") ftById.set(t.id, t);
      });
      const watchOut: z.infer<typeof watchShape>[] = [];
      const endedOut: z.infer<typeof watchShape>[] = [];
      for (const row of watchRows) {
        // 成交状态以库里这笔为准（核查员复核成交后调 markWatchFilled
        // 直写库）；盯盘文件里 hook 的回写只作兜底合并——文件标了成交
        // 而库里还没有时才补进库（含成交时间），库里已有的不被文件覆盖。
        let filled = row.filled === 1;
        let ended = row.ended === 1;
        const ft = ftById.get(row.id);
        const fileFillTs =
          ft && typeof ft.fill_ts === "number" && ft.fill_ts > 0
            ? ft.fill_ts
            : null;
        if (ft) {
          if (ft.filled === true) filled = true;
          if (ft.ended === true) ended = true;
        }
        const filledAt = row.filledAt ?? (filled ? fileFillTs : null);
        let endedAt = row.endedAt;
        if (
          (filled && row.filled !== 1) ||
          (ended && row.ended !== 1) ||
          (filled && row.filledAt == null && filledAt != null)
        ) {
          endedAt = ended && row.ended !== 1 ? Date.now() : row.endedAt;
          await db
            .update(schema.fusionWatches)
            .set({
              filled: filled ? 1 : row.filled,
              filledAt: filledAt ?? row.filledAt,
              ended: ended ? 1 : row.ended,
              endedAt,
            })
            .where(eq(schema.fusionWatches.id, row.id));
        }
        const item: z.infer<typeof watchShape> = {
          id: row.id,
          symbol: row.symbol,
          direction: row.direction,
          entry: row.entry,
          stop: row.stop,
          breakeven: row.breakeven,
          support: row.support,
          resistance: row.resistance,
          window: row.window,
          atrAbs: row.atrAbs,
          investment: row.investment,
          quantity: row.quantity,
          leverage: row.leverage,
          filled,
          fillTs: filledAt,
          fileConfirmed: !!ft,
          source: row.source,
          checkId: row.checkId,
          analysisTime: row.analysisTime,
          startedAt: row.startedAt,
          endedAt: ended ? endedAt : null,
          endReason: ended ? row.endReason : null,
          snapshotJson: row.analysisJson ?? null,
        };
        if (ended) {
          if (row.cleared !== 1) endedOut.push(item);
          continue;
        }
        watchOut.push(item);
      }
      // ===== 文件 ↔ 数据库一致性自愈（2026-12-04 关闭同步隐患根治）=====
      // hook 只认 monitors.json / trades.json 两个文件：文件里多出一笔
      // 数据库里已经关闭的任务，后台就会一直盯下去，而页面上它早已
      // 消失、无人察觉。关闭动作本身已改成写后回读核验＋失败兜底，
      // 这里再兜一层：每次读状态时比对文件与数据库，发现文件里有
      // 数据库已关闭/不存在的活任务（或数据库在监控的笔文件里缺失），
      // 立刻按数据库整表重写文件，让任何一次漏同步在下一次读状态
      // （页面 30 秒轮询、核查员读状态）时自动收敛。只做直写、不派
      // 后台任务（读状态频率高，派任务会刷屏）；直写失败就留到下一
      // 次读状态再试。盯盘文件只修「多余」方向：数据库未结束的单在
      // 文件里缺失不补写——那可能是 hook 刚把它终态触发后自行从
      // 文件里清掉、核查员还没来得及调 endWatch 的中间态，补写会把
      // 已触发终态的单复活；缺失方向由 startWatch 自己的同步负责。
      const dbMonitorIds = new Set(rows.map((r) => r.id));
      const monitorDiverged =
        fileIds.size !== dbMonitorIds.size ||
        [...dbMonitorIds].some((id) => !fileIds.has(id));
      if (monitorDiverged) {
        try {
          await ctx.executePrivileged(contracts.writeFusionMonitors, {
            json: JSON.stringify(
              { monitors: rows.map(rowToFileMonitor) },
              null,
              2,
            ),
          });
          rows.forEach((r) => fileIds.add(r.id));
          [...fileIds].forEach((id) => {
            if (!dbMonitorIds.has(id)) fileIds.delete(id);
          });
        } catch {
          /* 直写失败：保持原 fileConfirmed 口径，下次读状态再试 */
        }
      }
      const openWatchRows = watchRows.filter((r) => r.ended !== 1);
      const openWatchIds = new Set(openWatchRows.map((r) => r.id));
      const hasStaleTrade = fileTrades.some(
        (t) =>
          t.ended !== true &&
          typeof t.id === "string" &&
          !openWatchIds.has(t.id),
      );
      if (hasStaleTrade) {
        try {
          await ctx.executePrivileged(contracts.writeFusionTrades, {
            json: serializeFileTrades(
              mergeFileTrades(openWatchRows, fileTrades),
            ),
          });
        } catch {
          /* 同上：失败留到下次读状态再试 */
        }
      }
      return {
        monitors: rows.map((row) => ({
          id: row.id,
          symbol: row.symbol,
          mode: row.mode,
          manualUntil: row.manualUntil,
          margin: row.margin,
          lev: row.lev,
          maxLoss: row.maxLoss,
          feePct: row.feePct,
          holdC: row.holdC,
          notifyThresholdPct: Math.round(row.notifyThreshold * 1000) / 10,
          rrTier: row.rrTier,
          support: row.support,
          resistance: row.resistance,
          atrAbs: row.atrAbs,
          startPrice: row.startPrice,
          startedAt: row.startedAt,
          fileConfirmed: fileIds.has(row.id),
        })),
        checks: checkRows.map((c) => ({
          id: c.id,
          monitorId: c.monitorId,
          symbol: c.symbol,
          kind: c.kind,
          signalDir: c.signalDir,
          price: c.price,
          level: c.level,
          extreme: c.extreme,
          swingFrom: c.swingFrom,
          moveAtr: c.moveAtr,
          volRatio: c.volRatio,
          atrAbs: c.atrAbs,
          levelDistAtr: c.levelDistAtr,
          windowLabel: c.windowLabel,
          outcome: c.outcome,
          signalFactor: c.signalFactor,
          recDir: c.recDir,
          recEntry: c.recEntry,
          recStop: c.recStop,
          recBreakeven: c.recBreakeven,
          recPStop: c.recPStop,
          recExpLoss: c.recExpLoss,
          basePStop: c.basePStop,
          baseExpLoss: c.baseExpLoss,
          note: c.note,
          message: c.message,
          anaJson: c.anaJson,
          notifyThresholdPct: c.notifyThresholdPct,
          notified: c.notified === null ? null : c.notified === 1,
          rrValue: c.rrValue,
          rrTier: c.rrTier,
          engineVersion: c.engineVersion,
          createdAt: c.createdAt,
        })),
        watches: watchOut,
        endedWatches: endedOut,
        // 建过盯盘的融合判定 id：按全部盯盘单行算（含已结束、已被
        // 用户关闭清除的行，watchRows 本来就全量取）——判定一旦建过
        // 盯盘就永久离开最近提醒，关掉盯盘也不回来（2026-12-04 用户
        // 定版：关掉盯盘即直接删除、不是临时隐藏）。判定行本身不动。
        movedCheckIds: Array.from(
          new Set(
            watchRows
              .filter((r) => r.source === "fusion" && r.checkId !== null)
              .map((r) => r.checkId as string),
          ),
        ),
        eventsMarkdown,
        factorWeights: await readFactorWeights(ctx),
        engineVersion: ENGINE_VERSION,
        factorBeta: await readFactorBeta(ctx, await readFactorWeights(ctx)),
      };
    },
  }),

  saveEventCalendar: defineAction({
    description:
      "把事件日历后端文件最新一期 events.md 的原文存进控制台（refreshEventCalendar 派出的读取任务读完文件后调用）：服务端按 hook 的 grep 口径只留以「|」开头且带 🔴 的表格行，存进 app_state 的 events_calendar_lines（getState 的 eventsMarkdown 在特权直读为空时就读这份），并把来源日期目录与保存时刻记进 events_calendar_meta。过滤后一条 🔴 行都没有时不覆盖已有快照、返回 stored=false（多半是读错了文件，宁可留旧的也不清空）；存成功返回 stored=true 与 🔴 行数。本动作只写 app_state 这两键，不碰日历归档文件、不碰任何监控/判定/盯盘数据。",
    request: z.object({
      markdown: z.string().min(1).max(262144),
      sourceDir: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional(),
    }),
    response: saveEventCalendarResponse,
    handler: async (
      ctx,
      args,
    ): Promise<z.infer<typeof saveEventCalendarResponse>> => {
      const lines = filterEventCalendarLines(args.markdown);
      const redLineCount = lines.length > 0 ? lines.split("\n").length : 0;
      if (redLineCount === 0) {
        return { ok: true, stored: false, redLineCount: 0 };
      }
      const db = ctx.db<typeof schema>();
      await db
        .insert(schema.appState)
        .values({ key: EVENTS_CALENDAR_LINES_KEY, value: lines })
        .onConflictDoUpdate({
          target: schema.appState.key,
          set: { value: lines },
        });
      const meta = JSON.stringify({
        sourceDir: args.sourceDir ?? null,
        savedAt: Date.now(),
        redLineCount,
      });
      await db
        .insert(schema.appState)
        .values({ key: EVENTS_CALENDAR_META_KEY, value: meta })
        .onConflictDoUpdate({
          target: schema.appState.key,
          set: { value: meta },
        });
      ctx.invalidateQueries();
      return { ok: true, stored: true, redLineCount };
    },
  }),

  refreshEventCalendar: defineAction({
    description:
      "让控制台去拿事件日历的后端文件：派一个后台 agent 任务读 ~/workspace/goals/goal/hidden_files/events/ 下最新一期（日期最大目录）的 events.md 原文，再调 saveEventCalendar 存回本空间（控制台自己的沙箱特权通道够不着那个归档目录，所以改由 agent 通道去读同一份文件，与信息图、hook 同源）。每日事件日历更新后由定时任务自动调一次，页面提示「事件日历暂时读不到」时也可手动调。任务已在跑时按 dedupeKey 合并、不重复派。返回 started 是否成功启动；读取是异步的，存回后 getState 的 eventsMarkdown 自动带上新内容。",
    request: z.object({}),
    response: refreshEventCalendarResponse,
    handler: async (
      ctx,
    ): Promise<z.infer<typeof refreshEventCalendarResponse>> => {
      const result = await ctx.agent.spawnTask(EVENTS_CALENDAR_TASK_MESSAGE, {
        expectsAction: "saveEventCalendar",
        dedupeKey: "fusion-events-calendar-sync",
      });
      if (!result.ok) {
        return {
          ok: true,
          started: false,
          message: `读取任务未能启动：${result.error}`,
        };
      }
      return {
        ok: true,
        started: true,
        message:
          "已开始去读事件日历后端文件，读完存回后事件窗口会自动补上。",
      };
    },
  }),

  getSideChat: defineAction({
    description:
      "返回融合机会通知的投递旁聊「投研终端｜开仓辅助融合版」的名称与当前 chat_id（app_state 里存的值；从未存过时 chatId 为空串，投递方先按 name 在聊天列表里找同名旁聊，找到后调 saveSideChatId 存回）。任何投递方在向该旁聊发消息之前必须先调本动作拿到当前 chat_id 并确认旁聊还存在：若按此 id 查不到、或 id 为空且按名字也找不到（被误删），先按返回的 name 原样同名重建（创建失败最多重试 3 次），再调 saveSideChatId 把新 chat_id 存回，然后才向新旁聊投递——不要因为旁聊没了就丢消息，也不要让用户手动重建，更不要改发主聊天。",
    request: z.object({}),
    response: sideChatShape,
    handler: async (ctx): Promise<z.infer<typeof sideChatShape>> => {
      const chatId = await readSideChatId(ctx);
      return { name: SIDE_CHAT_NAME, chatId };
    },
  }),

  saveSideChatId: defineAction({
    description:
      "把旁聊「投研终端｜开仓辅助融合版」的 chat_id 存回后端（upsert 到 app_state 的 side_chat_id）。在按名字找到现有旁聊、或旁聊被删后按同名重建成功时调用；存回后所有后续投递一律以新 id 为准（getSideChat 返回新值）。",
    request: z.object({ chatId: z.string().min(1).max(80) }),
    response: sideChatShape,
    handler: async (ctx, args): Promise<z.infer<typeof sideChatShape>> => {
      const db = ctx.db<typeof schema>();
      const chatId = args.chatId.trim();
      await db
        .insert(schema.appState)
        .values({ key: SIDE_CHAT_ID_KEY, value: chatId })
        .onConflictDoUpdate({
          target: schema.appState.key,
          set: { value: chatId },
        });
      ctx.invalidateQueries();
      return { name: SIDE_CHAT_NAME, chatId };
    },
  }),

  setFactorWeights: defineAction({
    description:
      "写入概率因子的回测校准权重（每周回测任务在算出新权重后调用）：入参 weights 是 { 因子名: 权重 } 的部分映射——只认 9 个有权重的因子名（波动修正、K 线形态（《日本蜡烛图技术》）、信号监控拐点、事件日历（🔴 事件）、雷达后验、雷达关键位、言论监控、Polymarket 赔率、盘口流动性；基础概率不设权重），未知键与非有限数丢弃，数值钳制到 [0.25, 2.0]；没给的键沿用现权重，合并成完整 9 键后 upsert 到 app_state 的 factor_weights，并向 factor_weights_audit 追加一条审计记录（{ ts, runId, reason, old, new }，最多保留最近 52 条）。同一份完整权重 JSON 再经特权契约写到 hidden_files/fusion-ronghe/factor_weights.json 供自动分析运行器读；文件写失败不回滚数据库写入，但返回 fileSynced=false 让调用方知道运行器暂时还读不到新权重（页面手动分析走 getState 的 factorWeights、不受影响）。返回合并后的完整权重与 fileSynced。",
    request: z.object({
      weights: z.record(z.string(), z.number()),
      // 贝叶斯 v1：因子 Beta 后验更新（每周回测批量后验 + OOS 硬门后
      // 调用）。给了某因子的 α/β 时，该因子权重按后验均值映射
      // w = 0.5 + α/(α+β) 生效（覆盖 weights 里同名值），α/β 存进
      // app_state 的 factor_beta；没给的因子沿用现有后验。
      factorBeta: z
        .record(
          z.string(),
          z.object({
            alpha: z.number().positive().max(100000),
            beta: z.number().positive().max(100000),
          }),
        )
        .optional(),
      reason: z.string().max(500).optional(),
      runId: z.string().max(80).optional(),
    }),
    response: z.object({
      weights: z.record(z.string(), z.number()),
      factorBeta: z.record(
        z.string(),
        z.object({ alpha: z.number(), beta: z.number() }),
      ),
      fileSynced: z.boolean(),
    }),
    privileged: [contracts.writeFusionFactorWeights],
    handler: async (
      ctx,
      args,
    ): Promise<{
      weights: Record<string, number>;
      factorBeta: FactorBetaMap;
      fileSynced: boolean;
    }> => {
      const db = ctx.db<typeof schema>();
      const old = await readFactorWeights(ctx);
      const merged: Record<string, number> = { ...old };
      for (const name of FACTOR_WEIGHT_NAMES) {
        const v = args.weights[name];
        if (typeof v === "number" && Number.isFinite(v)) {
          merged[name] = Math.min(2.0, Math.max(0.25, v));
        }
      }
      // 贝叶斯 v1 Beta 后验：合并 α/β，给了后验的因子权重由后验均值
      // 映射；只给了权重的因子，后验按先验强度 20 与新权重对齐重算，
      // 保证 factor_beta 与 factor_weights 永远同源不打架。
      const oldBeta = await readFactorBeta(ctx, old);
      const mergedBeta: FactorBetaMap = { ...oldBeta };
      for (const name of FACTOR_WEIGHT_NAMES) {
        const b = args.factorBeta?.[name];
        if (b && b.alpha > 0 && b.beta > 0) {
          mergedBeta[name] = { alpha: b.alpha, beta: b.beta };
          merged[name] = Math.min(
            2.0,
            Math.max(0.25, 0.5 + b.alpha / (b.alpha + b.beta)),
          );
        } else if (args.weights[name] !== undefined) {
          mergedBeta[name] = betaFromWeights(merged)[name] as {
            alpha: number;
            beta: number;
          };
        }
      }
      const betaJson = JSON.stringify(mergedBeta);
      await db
        .insert(schema.appState)
        .values({ key: FACTOR_BETA_KEY, value: betaJson })
        .onConflictDoUpdate({
          target: schema.appState.key,
          set: { value: betaJson },
        });
      const json = JSON.stringify(merged);
      await db
        .insert(schema.appState)
        .values({ key: FACTOR_WEIGHT_KEY, value: json })
        .onConflictDoUpdate({
          target: schema.appState.key,
          set: { value: json },
        });
      // 审计：追加一条 { ts, runId, reason, old, new }，最多保留 52 条。
      const auditRows = await db
        .select()
        .from(schema.appState)
        .where(eq(schema.appState.key, FACTOR_WEIGHT_AUDIT_KEY))
        .limit(1);
      let audit: unknown[] = [];
      const auditRaw = auditRows[0]?.value;
      if (auditRaw) {
        try {
          const parsed: unknown = JSON.parse(auditRaw);
          if (Array.isArray(parsed)) audit = parsed;
        } catch {
          audit = [];
        }
      }
      audit.push({
        ts: Date.now(),
        runId: args.runId ?? null,
        reason: args.reason ?? null,
        old,
        new: merged,
      });
      if (audit.length > 52) audit = audit.slice(audit.length - 52);
      const auditJson = JSON.stringify(audit);
      await db
        .insert(schema.appState)
        .values({ key: FACTOR_WEIGHT_AUDIT_KEY, value: auditJson })
        .onConflictDoUpdate({
          target: schema.appState.key,
          set: { value: auditJson },
        });
      let fileSynced = false;
      try {
        await ctx.executePrivileged(contracts.writeFusionFactorWeights, {
          json,
        });
        fileSynced = true;
      } catch {
        fileSynced = false;
      }
      ctx.invalidateQueries();
      return { weights: merged, factorBeta: mergedBeta, fileSynced };
    },
  }),

  exportChecks: defineAction({
    description:
      "导出融合判定全量历史（供每周回测用）：返回 fusion_checks 全表（含用户已点「清除」的行——回测要全量历史，不做 cleared 过滤），按 createdAt 倒序、上限 500 条；字段形状与 getState 的 checks 完全相同（含 anaJson、basePStop、recPStop、signalFactor、outcome、createdAt）。只读，不改任何数据。",
    request: z.object({}),
    response: z.object({ checks: z.array(checkShape) }),
    handler: async (
      ctx,
    ): Promise<{ checks: z.infer<typeof checkShape>[] }> => {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.fusionChecks)
        .orderBy(desc(schema.fusionChecks.createdAt))
        .limit(500);
      return {
        checks: rows.map((c) => ({
          id: c.id,
          monitorId: c.monitorId,
          symbol: c.symbol,
          kind: c.kind,
          signalDir: c.signalDir,
          price: c.price,
          level: c.level,
          extreme: c.extreme,
          swingFrom: c.swingFrom,
          moveAtr: c.moveAtr,
          volRatio: c.volRatio,
          atrAbs: c.atrAbs,
          levelDistAtr: c.levelDistAtr,
          windowLabel: c.windowLabel,
          outcome: c.outcome,
          signalFactor: c.signalFactor,
          recDir: c.recDir,
          recEntry: c.recEntry,
          recStop: c.recStop,
          recBreakeven: c.recBreakeven,
          recPStop: c.recPStop,
          recExpLoss: c.recExpLoss,
          basePStop: c.basePStop,
          baseExpLoss: c.baseExpLoss,
          note: c.note,
          message: c.message,
          anaJson: c.anaJson,
          notifyThresholdPct: c.notifyThresholdPct,
          notified: c.notified === null ? null : c.notified === 1,
          rrValue: c.rrValue,
          rrTier: c.rrTier,
          engineVersion: c.engineVersion,
          createdAt: c.createdAt,
        })),
      };
    },
  }),

  recordFusionCheck: defineAction({
    description:
      "记录一次融合判定（由 fusion-ronghe-watch 的核查员在复核触发、跑完自动分析后调用，一次触发只调一次），供空间以信号监控的提醒时间线形式展示，点开每条提醒按开仓辅助的三部分呈现详情（当时输入表单快照、推荐候选价卡片含概率因子拆解、双向探测汇总）。一条记录同时存信号侧（kind、signalDir、price、level 支撑/阻力、extreme 极值、swingFrom 这一波起点、moveAtr 幅度 ATR 倍数、volRatio 确认根量比、levelDistAtr 极值离关键位距离）与分析侧（recDir 推荐方向、recEntry 挂单价、recStop 止损、recBreakeven 保本价、recPStop/recExpLoss 为计入信号因子 signalFactor 后的被止损概率与亏损期望，basePStop/baseExpLoss 为计入前原值；anaJson 存分析运行器的完整输出 JSON 原文，含当时输入快照、推荐档的止损距离/数量/保证金/止损金额/因子拆解与双向两边汇总，分析没跑成时传空串）。outcome 六种：matched=方向一致、已按融合结论通知旁聊（message 存通知原文，rec* 即唯一融合结论）；mismatch=方向不一致（rec* 存分析推荐方向那份，不通知、不出结论）；tie=两方向基本并列（rec* 全空，不通知）；failed=自动分析失败（rec* 全空，note 写失败原因，不通知）；false_alarm=复核判定误报（rec* 全空，note 写原因，不通知）；filtered=方向一致但被成交上冲过滤规则拦下（rec* 存推荐方向那份，note 写清上一单挂单价与本次这一波穿过它的事实，不通知、不出结论，2026-12-04 用户定版；2026-12-10 用户追加：filtered 只在真有上一单时才成立——上一单 = 同一监控同一标的最新一条 outcome=matched 且 notified=true、未被清除、且未被移入盯盘的结论；服务端写入前会查库核对，查不到真实上一单时直接拒绝写入并抛错，这种情况绝不能记 filtered、不能按碰撞过滤，必须把这次触发按正常信号重新判定后另行记录）。每笔留档必须同时带 notifyThresholdPct（这笔监控当时的通知阈值百分数，取触发 payload 的 notify_threshold_pct，缺失按 21）与 notified（这笔最终有没有把 matched 完整版通知发进融合旁聊：发出去了=true，只留档没发=false；mismatch / tie / failed / filtered / false_alarm 恒为 false——2026-12-04 用户定版：未通过从来不需要通知）——页面每笔监控详情里的「未通知记录」靠这两项加 outcome 分辨没通知的原因（mismatch=方向不一致，tie=两方向并列，failed=分析失败，matched=被门槛卡掉（pStop 或盈亏比），filtered=上一单还没成交，这一波只是价格走到上一单的挂单价、去成交那一单，不算新机会），漏传就分不清。matched 与 mismatch 另外带 rrValue（盈亏比门算出的 RR 值：|目标位 − 挂单价| ÷ |挂单价 − 止损价|，目标位做多取压力位、做空取支撑位；tie / failed / false_alarm 传 null）与 rrTier（当时档位，取触发 payload 的 rr_tier，缺失按 strict）：matched 被盈亏比卡掉时 outcome 仍为 matched、notified=false、message 为空，note 写清盈亏比与档位、一律用加起来等于 1 的比例写法（盈亏比数值按 盈亏占比 = RR ÷ (RR+1)、亏损占比 = 1 ÷ (RR+1) 各取两位小数换算，档位写 严格 0.79:0.21 / 标准 0.5:0.5 / 宽松 0.21:0.79；如「盈亏比 0.65:0.35，未过严格档 0.79:0.21」；不再写 1.85、1.85:1、7.9:2.1 这类老写法），页面靠 rrValue 低于 rrTier 下限认出是被盈亏比卡掉。通知投递只在 matched 时发生，且投递前先按 getSideChat 的旁聊恢复流程办。（2026-12-04 保本价根治：rec* 一律由服务端从 anaJson 自动推导，不再信任调用方手传的数字——此前核查员手抄数字把止损价抄进保本价，存下过一条保本价等于止损价的错误记录；anaJson 缺失时退回调用方传的值但做方向顺序校验，违反时拒绝写入。）（2026-12-10 用户定版·两位小数口径：rec* 的挂单价 / 止损 / 保本价在写入时一律四舍五入到小数点后两位——价格到两位就行、两位一样就算一样，通知里写的价与盯盘判定用的价从此是同一个价，不再出现挂单价 139.3346 而 K 线最高只有 139.33、差 0.005 判未成交的事；anaJson 原文不改、仍存分析运行器的完整输出。）（2026-12-15 补档与防丢：anaJson 可传精简版——去掉 factorWeights、非推荐方向 factors=[]、推荐方向 factors 只留 name / mult / value、数值保留原精度，约 1.5–2.5k 字符即可，服务端照常推导 rec*，缺失的因子 note / counted 落库时自动补齐、详情三部分照常呈现；完整版传了也照常收。补档（通知已发但当时没落库、事后补写）另传 createdAtMs = 原触发时刻毫秒 epoch，记录的 createdAt 与 id 都按它生成；服务端校验它必须在过去且不早于 2025-01-01。带 createdAtMs 时服务端防重复：库里已有同 monitorId + 同 symbol + 同 kind + createdAt 在 ±120 秒内的记录就不再新增，返回那条的 checkId 并标 deduped=true，补档可安全重试；不传 createdAtMs 的正常实时调用行为不变、deduped=false。）",
    request: z.object({
      monitorId: z.string().min(1).max(80),
      symbol: z.string().min(1).max(40),
      kind: z.enum(["rebound", "resistance_reject"]),
      price: z.number().positive(),
      level: z.number().positive().nullable().optional(),
      extreme: z.number().positive().nullable().optional(),
      swingFrom: z.number().positive().nullable().optional(),
      moveAtr: z.number().min(0).nullable().optional(),
      volRatio: z.number().min(0).nullable().optional(),
      atrAbs: z.number().min(0).nullable().optional(),
      levelDistAtr: z.number().min(0).nullable().optional(),
      windowLabel: z.string().max(120).optional(),
      outcome: z.enum(["matched", "mismatch", "tie", "failed", "false_alarm", "filtered"]),
      signalFactor: z.number().min(0).max(2).nullable().optional(),
      recDir: z.enum(["long", "short"]).nullable().optional(),
      recEntry: z.number().positive().nullable().optional(),
      recStop: z.number().positive().nullable().optional(),
      recBreakeven: z.number().positive().nullable().optional(),
      recPStop: z.number().min(0).max(1).nullable().optional(),
      recExpLoss: z.number().min(0).nullable().optional(),
      basePStop: z.number().min(0).max(1).nullable().optional(),
      baseExpLoss: z.number().min(0).nullable().optional(),
      note: z.string().max(2000).optional(),
      message: z.string().max(6000).optional(),
      anaJson: z.string().max(40000).optional(),
      notifyThresholdPct: z.number().min(1).max(99).nullable().optional(),
      notified: z.boolean().optional(),
      rrValue: z.number().min(0).nullable().optional(),
      rrTier: z.enum(["strict", "standard", "loose"]).nullable().optional(),
      // 引擎版本（贝叶斯 v1）：取触发 payload 的 engine_version；
      // 不传时服务端按当前引擎「贝叶斯 v1」记（历史记录为 null）。
      engineVersion: z.string().min(1).max(40).nullable().optional(),
      // 触发时拐点后验（贝叶斯 v1，payload 的 posterior）：只作留档
      // 证据拼进 note 由核查员负责，此处不单独存列。
      posterior: z.number().min(0).max(1).nullable().optional(),
      // 补档专用（2026-12-15）：原触发时刻毫秒 epoch。仅供通知已发
      // 但当时落库失败、事后补写时传，记录 createdAt 与 id 按它生成；
      // 服务端校验必须在过去且不早于 2025-01-01，并按同监控 / 同
      // 标的 / 同 kind / ±120 秒防重复。不传 = 正常实时调用，用当前
      // 时刻、行为与此前完全一致。
      createdAtMs: z.number().int().positive().optional(),
    }),
    response: recordResponse,
    handler: async (ctx, args): Promise<z.infer<typeof recordResponse>> => {
      const db = ctx.db<typeof schema>();
      const now = Date.now();
      // 补档时刻（2026-12-15）：createdAtMs 只供事后补写已发通知的
      // 判定，校验必须在过去、且不早于 2025-01-01（UTC 零点 epoch）；
      // 不传时 createdAt 用当前时刻、行为与此前完全一致。id 保持
      // fc-{createdAtMs}-xxxx 形状，基于记录时刻生成。
      const createdAt = args.createdAtMs ?? now;
      if (args.createdAtMs !== undefined) {
        if (args.createdAtMs >= now) {
          throw new Error(
            "createdAtMs 必须在过去：补档只能传原触发时刻，不能传当前或未来时刻，拒绝写入。",
          );
        }
        if (args.createdAtMs < Date.UTC(2025, 0, 1)) {
          throw new Error(
            "createdAtMs 不能早于 2025-01-01：补档时刻超出可接受范围，拒绝写入。",
          );
        }
        // 防重复：同监控 + 同标的 + 同 kind + 触发时刻 ±120 秒内已
        // 有记录，说明这条已经落过库（或上一轮补档已成功），不再
        // 新增，返回已存在那条的 id 并标 deduped=true，补档可安全
        // 重试。放在 filtered 前置校验与 anaJson 推导之前：已落库的
        // 记录不因重试参数的其它问题被误报失败。正常实时调用不传
        // createdAtMs、不走这里，不受影响。
        const dupRows = await db
          .select({ id: schema.fusionChecks.id, createdAt: schema.fusionChecks.createdAt })
          .from(schema.fusionChecks)
          .where(
            and(
              eq(schema.fusionChecks.monitorId, args.monitorId),
              eq(schema.fusionChecks.symbol, args.symbol.trim().toUpperCase()),
              eq(schema.fusionChecks.kind, args.kind),
              gte(schema.fusionChecks.createdAt, args.createdAtMs - 120_000),
              lte(schema.fusionChecks.createdAt, args.createdAtMs + 120_000),
            ),
          )
          .limit(20);
        if (dupRows.length > 0) {
          const nearest = dupRows.reduce((best, r) =>
            Math.abs(r.createdAt - createdAt) < Math.abs(best.createdAt - createdAt) ? r : best,
          );
          return { ok: true, checkId: nearest.id, deduped: true };
        }
      }
      const checkId = `fc-${createdAt}-${Math.random().toString(36).slice(2, 8)}`;
      // 成交上冲过滤的前置校验（2026-12-10 用户令）：outcome=filtered
      // 只在真有「上一单」时才成立——上一单 = 同一监控、同一标的最新
      // 一条 outcome=matched 且 notified=1、未被清除（cleared=0）、且
      // 没有被移入盯盘（fusion_watches 里没有 check_id 指向它的行；
      // 移入盯盘的结论已由盯盘单接管、不再算挂着的上一单，其盯盘单
      // 无论成交与否都不回算）。查不到这样的上一单（已被用户清除、
      // 从未写进库、或已移入盯盘）时拒绝写入 filtered：不许记这条
      // 原因、不留档，核查员必须把这次触发按正常信号重新判定（方向
      // 一致且两道门都过就 matched 正常通知，被门卡住就 matched +
      // notified=false，方向不一致就 mismatch）。真有上一单时的碰撞
      // 去重规则本身不变，仍由核查员按原口径判定穿过/碰到挂单价。
      if (args.outcome === "filtered") {
        const symbolNorm = args.symbol.trim().toUpperCase();
        const prevRows = await db
          .select({ id: schema.fusionChecks.id })
          .from(schema.fusionChecks)
          .where(
            and(
              eq(schema.fusionChecks.monitorId, args.monitorId),
              eq(schema.fusionChecks.symbol, symbolNorm),
              eq(schema.fusionChecks.outcome, "matched"),
              eq(schema.fusionChecks.notified, 1),
              eq(schema.fusionChecks.cleared, 0),
            ),
          )
          .orderBy(desc(schema.fusionChecks.createdAt))
          .limit(1);
        const prev = prevRows[0];
        let hasPrevOrder = false;
        if (prev) {
          const watchRows = await db
            .select({ id: schema.fusionWatches.id })
            .from(schema.fusionWatches)
            .where(eq(schema.fusionWatches.checkId, prev.id))
            .limit(1);
          hasPrevOrder = watchRows.length === 0;
        }
        if (!hasPrevOrder) {
          throw new Error(
            "没有真实上一单（最新一条已通知的 matched 结论不存在、已被清除或已移入盯盘），不能按成交上冲过滤记 filtered：这次触发必须按正常信号重新判定后另行记录，不要用 filtered 留档。",
          );
        }
      }
      // 保本价记录 bug 根治（2026-12-04）：anaJson 是唯一的事实源。
      // anaJson 非空时 rec* 一律从 anaJson 推导，调用方手传的 rec* 数字
      // 直接忽略（核查员不再手抄，见 fusion-ronghe-watch 提示词）；
      // anaJson 非空但没有单一推荐方向（tie）时 rec* 全空；anaJson
      // 为空（分析没跑成）时退回调用方传的值，但同样做方向顺序校验。
      // 顺序违反或 anaJson 数据不完整时抛错、拒绝写入。
      const derived = deriveRecFromAnaJson(args.anaJson);
      let recDir: "long" | "short" | null;
      let recEntry: number | null;
      let recStop: number | null;
      let recBreakeven: number | null;
      let recPStop: number | null;
      let recExpLoss: number | null;
      let basePStop: number | null;
      let baseExpLoss: number | null;
      if (derived) {
        recDir = derived.dir;
        recEntry = derived.entry;
        recStop = derived.stop;
        recBreakeven = derived.breakeven;
        recPStop = derived.pStop;
        recExpLoss = derived.expLoss;
        basePStop = derived.basePStop;
        baseExpLoss = derived.baseExpLoss;
      } else if (args.anaJson) {
        // anaJson 非空但没有单一推荐方向（tie / 推荐缺失）：rec* 全空，
        // 调用方手传的数字一律不认——anaJson 说没有唯一结论。
        recDir = null;
        recEntry = null;
        recStop = null;
        recBreakeven = null;
        recPStop = null;
        recExpLoss = null;
        basePStop = null;
        baseExpLoss = null;
      } else {
        recDir = args.recDir ?? null;
        // 两位小数口径（2026-12-10 用户定版）：手传价格同样先收敛到
        // 两位小数再校验与存储，与 anaJson 推导路径同口径。
        recEntry = roundPrice2OrNull(args.recEntry ?? null);
        recStop = roundPrice2OrNull(args.recStop ?? null);
        recBreakeven = roundPrice2OrNull(args.recBreakeven ?? null);
        recPStop = args.recPStop ?? null;
        recExpLoss = args.recExpLoss ?? null;
        basePStop = args.basePStop ?? null;
        baseExpLoss = args.baseExpLoss ?? null;
        if (recDir) {
          assertDirectionOrder(recDir, recEntry, recStop, recBreakeven);
        }
      }
      await db.insert(schema.fusionChecks).values({
        id: checkId,
        monitorId: args.monitorId,
        symbol: args.symbol.trim().toUpperCase(),
        kind: args.kind,
        signalDir: args.kind === "rebound" ? "long" : "short",
        price: args.price,
        level: args.level ?? null,
        extreme: args.extreme ?? null,
        swingFrom: args.swingFrom ?? null,
        moveAtr: args.moveAtr ?? null,
        volRatio: args.volRatio ?? null,
        atrAbs: args.atrAbs ?? null,
        levelDistAtr: args.levelDistAtr ?? null,
        windowLabel: args.windowLabel ?? "",
        outcome: args.outcome,
        signalFactor: args.signalFactor ?? null,
        recDir,
        recEntry,
        recStop,
        recBreakeven,
        recPStop,
        recExpLoss,
        basePStop,
        baseExpLoss,
        note: args.note ?? "",
        message: args.message ?? "",
        // 精简版 anaJson 落库前补齐缺失的因子字段（note / counted
        // 等），完整版原文不动，见 normalizeAnaJsonForStorage。
        anaJson: normalizeAnaJsonForStorage(args.anaJson),
        notifyThresholdPct: args.notifyThresholdPct ?? null,
        notified: args.notified === undefined ? null : args.notified ? 1 : 0,
        rrValue: args.rrValue ?? null,
        rrTier: args.rrTier ?? null,
        engineVersion: args.engineVersion ?? ENGINE_VERSION,
        createdAt,
      });
      ctx.invalidateQueries();
      return { ok: true, checkId, deduped: false };
    },
  }),

  correctFusionCheck: defineAction({
    description:
      "修正一条融合判定记录的 rec*（2026-12-04 保本价记录 bug 的修正工具）：只从该记录自身的 anaJson 重新推导推荐方向的挂单价 / 止损 / 保本价 / 被止损概率 / 亏损期望并写回去，不接受任何手传价格，保本价绝不写死。只改这一条记录的 rec* 八个字段，其他字段、其他记录、监控与盯盘单一律不动。anaJson 缺失、解析失败、没有单一推荐方向（tie）或推导出的数字方向顺序违反（做多必须 止损 < 挂单 < 保本，做空反过来）时抛错、什么都不改。绝不用 clearCheck 修记录——clearCheck 只是隐藏提醒，不是修正工具。",
    request: z.object({
      checkId: z.string().min(1).max(80),
    }),
    response: correctFusionCheckResponse,
    handler: async (ctx, args): Promise<z.infer<typeof correctFusionCheckResponse>> => {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.fusionChecks)
        .where(eq(schema.fusionChecks.id, args.checkId))
        .limit(1);
      const row = rows[0];
      if (!row) {
        throw new Error(`找不到融合判定记录 ${args.checkId}，无法修正`);
      }
      const derived = deriveRecFromAnaJson(row.anaJson || undefined);
      if (!derived) {
        throw new Error(
          `记录 ${args.checkId} 的 anaJson 里没有单一推荐方向，无法推导正确的 rec*，什么都没改`,
        );
      }
      const beforeBreakeven = row.recBreakeven;
      await db
        .update(schema.fusionChecks)
        .set({
          recDir: derived.dir,
          recEntry: derived.entry,
          recStop: derived.stop,
          recBreakeven: derived.breakeven,
          recPStop: derived.pStop,
          recExpLoss: derived.expLoss,
          basePStop: derived.basePStop,
          baseExpLoss: derived.baseExpLoss,
        })
        .where(eq(schema.fusionChecks.id, row.id));
      ctx.invalidateQueries();
      return {
        ok: true,
        checkId: row.id,
        beforeBreakeven,
        afterBreakeven: derived.breakeven,
        recDir: derived.dir,
        recEntry: derived.entry,
        recStop: derived.stop,
        recPStop: derived.pStop,
        recExpLoss: derived.expLoss,
      };
    },
  }),
  markFusionCheckNotified: defineAction({
    description:
      "把一条融合判定记录标记为已通知：只把该记录的 notified 改为 true（1），其他所有字段（rec*、anaJson、note、outcome、message 等）一律不动，不新增、不删除、不修改任何其他记录。供投递流程在确认通知已发出后回写真实投递状态——此前核查员 recordFusionCheck 一律传 notified=false，导致库里已通知的判定也标成未通知，成交上冲过滤找不到「上一单」。checkId 不存在时抛错、什么都不改。成功返回该记录的 id 与改后的 notified（true）。",
    request: z.object({
      checkId: z.string().min(1).max(80),
    }),
    response: markFusionCheckNotifiedResponse,
    handler: async (
      ctx,
      args,
    ): Promise<z.infer<typeof markFusionCheckNotifiedResponse>> => {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select({ id: schema.fusionChecks.id })
        .from(schema.fusionChecks)
        .where(eq(schema.fusionChecks.id, args.checkId))
        .limit(1);
      const row = rows[0];
      if (!row) {
        throw new Error(`找不到融合判定记录 ${args.checkId}，无法标记已通知`);
      }
      await db
        .update(schema.fusionChecks)
        .set({ notified: 1 })
        .where(eq(schema.fusionChecks.id, row.id));
      ctx.invalidateQueries();
      return { ok: true, checkId: row.id, notified: true };
    },
  }),
  fetchLivePrices: defineAction({
    description:
      "服务端代拉一批标的的实时现价、趋势判定与支撑/阻力（供监控卡 / 盯盘卡每 30 秒刷新：手机浏览器直连 Hyperliquid 在大陆电信网络下不通，改走服务端）。入参 symbols 为要现价的标的数组、trendSymbols 为要趋势判定的标的数组、levelSymbols 为要支撑/阻力的标的数组（规范名，如 xyz:SPCX、BTC；客户端只传正在监控、即在窗口内的标的，等待窗口的监控不传、不拉数据），逐标的按客户端 feedKind 同口径分流并行取数：现价 HL 品种调 Hyperliquid info l2Book 取最优买/卖中间价（单边只有一侧用那一侧），币安品种调 fapi ticker（本机被封锁时 HL 主盘同名币种兜底）；趋势按贝叶斯 v1 HMM 状态后验判定（已收盘 15 分钟 K 线），回 kind、四态后验 probs、拐点后验过 τ 的方向 turn/turnPosterior 与最新已收盘 K 线收盘时刻 lastCt；支撑/阻力按自动分析同一口径、用本次响应同一个现价与最近约 20 根已收盘 15 分钟 K 线现推导（现价下方最低点为支撑、现价上方最高点为阻力），随现价同一次响应带回。单次 4 秒超时、失败退避重试 3 次（4xx 不重试）。价格、趋势与支撑/阻力装进同一个响应返回，客户端同一轮同时落地——拿不到的标的价格为 null（调用方如实显示「—」、图标也不显示），趋势拉不到时 kind 为 null（调用方保留上次图标、下轮重试），现价或 K 线取不到、或某一侧无关键位时该侧支撑/阻力为 null（调用方显示「—」），绝不回退布防快照旧值或编造。",
    request: z.object({
      symbols: z.array(z.string().min(1).max(40)).max(50),
      trendSymbols: z.array(z.string().min(1).max(40)).max(50).optional(),
      levelSymbols: z.array(z.string().min(1).max(40)).max(50).optional(),
    }),
    response: livePricesResponse,
    handler: async (_ctx, args): Promise<z.infer<typeof livePricesResponse>> => {
      const levelUnique = [
        ...new Set(
          (args.levelSymbols ?? []).map((s) => s.trim()).filter((s) => s.length > 0),
        ),
      ];
      /* 要支撑/阻力的标的必须有本次现价才能推导：并入现价集合一起拉，
         推导用的就是响应里同一个现价，不另拉一份。 */
      const unique = [
        ...new Set(
          [...args.symbols, ...levelUnique]
            .map((s) => s.trim())
            .filter((s) => s.length > 0),
        ),
      ];
      const trendUnique = [
        ...new Set(
          (args.trendSymbols ?? []).map((s) => s.trim()).filter((s) => s.length > 0),
        ),
      ];
      const [entries, trendEntries] = await Promise.all([
        Promise.all(
          unique.map(
            async (sym) => [sym, await serverFetchOnePrice(sym)] as const,
          ),
        ),
        Promise.all(
          trendUnique.map(
            async (sym) => [sym, await serverFetchOneTrend(sym)] as const,
          ),
        ),
      ]);
      const prices: Record<string, number | null> = {};
      for (const [sym, p] of entries) prices[sym] = p;
      const trends: Record<
        string,
        {
          kind: ServerTrendKind | null;
          lastCt: number | null;
          probs: number[] | null;
          turn: "rebound" | "resistance_reject" | null;
          turnPosterior: number | null;
        }
      > = {};
      for (const [sym, t] of trendEntries) trends[sym] = t;
      const levelEntries = await Promise.all(
        levelUnique.map(
          async (sym) =>
            [sym, await serverFetchOneLevels(sym, prices[sym] ?? null)] as const,
        ),
      );
      const levels: Record<
        string,
        { support: number | null; resistance: number | null }
      > = {};
      for (const [sym, l] of levelEntries) levels[sym] = l;
      return { prices, trends, levels };
    },
  }),
  fetchMonitorCandles: defineAction({
    description:
      "服务端代拉单个标的最近约 30 根 15 分钟 K 线（供正在监控卡展开详情里的 K 线图：详情打开时拉一次、开着每 30 秒重拉，关闭详情即停止；手机浏览器直连 Hyperliquid 在大陆电信网络下不通，与现价/支撑阻力同走服务端代拉、同一数据源）。入参 symbol 为规范名（如 XYZ:SPCX），分流口径与 fetchLivePrices 一致（HL candleSnapshot / 币安 fapi klines 本机封锁时 HL 主盘兜底）。返回按收盘时刻升序的 candles（ct 为收盘时刻 ms，含当前未收盘那根，客户端画最后 24 根约 6 小时、成交量同范围）；拉不到返回空数组，客户端如实显示拉不到，绝不编造。",
    request: z.object({
      symbol: z.string().min(1).max(40),
    }),
    response: z.object({
      candles: z.array(
        z.object({
          ct: z.number(),
          o: z.number(),
          h: z.number(),
          l: z.number(),
          c: z.number(),
          v: z.number().nullable(),
        }),
      ),
    }),
    handler: async (_ctx, args) => {
      try {
        const rows = await serverFetchCandles(args.symbol.trim(), 30);
        return {
          candles: rows
            .filter((r) => r.c > 0 && r.o > 0 && r.h >= r.l && r.l > 0)
            .sort((a, b) => a.ct - b.ct),
        };
      } catch {
        return { candles: [] };
      }
    },
  }),
} satisfies ActionsModule;
