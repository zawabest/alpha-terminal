import {
  DEFAULT_TERM_EVENTS,
  analyzeCore,
  type AnalyzeOutput as FullAnalyzeOutput,
  type Candle as FullCandle,
  type Dir as FullDir,
  type OrderBook as FullOrderBook,
  type PolyResult,
} from "./full-engine";

/* ===== 分析运行器输出（anaJson）的结构：当时输入 + 双向两档 + 因子拆解 ===== */
export interface AnaFactor {
  name: string;
  mult: number | null;
  value: string;
  note: string;
  counted: boolean;
}
export interface AnaSide {
  entry: number;
  stop: number;
  be: number;
  stopDistPct: number;
  stopAmount: number;
  qty: number;
  needMargin: number;
  feeAmt: number;
  pStop: number;
  expLoss: number;
  basePStop: number;
  baseExpLoss: number;
  factors: AnaFactor[];
}
export interface AnaData {
  ok: boolean;
  symbol: string;
  cur: number;
  atrPct: number;
  feePct: number;
  signalFactor: number;
  strength: number;
  recommended: string;
  input: {
    cur: number;
    atrPct: number;
    sup: number | null;
    res: number | null;
    margin: number;
    lev: number;
    maxLoss: number;
    feePct: number;
    holdC: number;
  };
  long: AnaSide | null;
  short: AnaSide | null;
}

/* 解析结果按原文缓存：同一份快照只解析一次。快照最大可达数百 KB，
   每 30 秒轮询重渲染时若反复 JSON.parse 是纯浪费；缓存命中直接返回
   上次结果，数据内容与时效不受影响。缓存满了整表清空重来（快照会
   随轮询自然再解析），不让旧快照无限堆积。 */
const anaParseCache = new Map<string, AnaData | null>();
export function parseAna(json: string): AnaData | null {
  if (!json) return null;
  const hit = anaParseCache.get(json);
  if (hit !== undefined) return hit;
  let v: AnaData | null = null;
  try {
    const p = JSON.parse(json) as AnaData;
    v = p && p.ok ? p : null;
  } catch {
    v = null;
  }
  if (anaParseCache.size >= 32) anaParseCache.clear();
  anaParseCache.set(json, v);
  return v;
}

/* ===== 手动分析（布防区「分析」按钮）：与自动分析同一引擎同一口径 =====
   取数与组装和 fusion-ronghe-analyze.ts 逐项对齐（现拉实时价 / 最近 20 根
   15m K 线 / Polymarket 双向 / 订单簿 / 实时费率，费率表单优先），唯一
   区别：不计信号因子（signal 传 null 的等价物——浏览器里直接双向跑
   analyzeCore，不做 signalFactor 修正）。ctx 存下取数快照，改挂单价时
   用同一份 ctx 本地重算（manualEntry），不重新拉行情。 */
export interface ManualAnaCtx {
  symbol: string;
  cur: number;
  atrPct: number;
  atrAbs: number;
  feePct: number;
  feeLabel: string;
  sup: number | null;
  res: number | null;
  /* 关键支撑/阻力是不是用户在表单里手改的（true 时引擎按手动关键位
     口径用，优先级高于自动推导）；值本身在 sup/res 里。 */
  manualSup: boolean;
  manualRes: boolean;
  margin: number;
  lev: number;
  maxLoss: number;
  holdC: number;
  candles: FullCandle[];
  book: FullOrderBook | null;
  polyLong: PolyResult;
  polyShort: PolyResult;
  time: number;
  /* 每周回测校准权重（getState 的 factorWeights）：透传给引擎按因子名
     缩放各因子倍数的修正幅度；未传时全按 1、结果与未校准时一致。改挂
     单价本地重算复用同一份 ctx，权重随之带过去、不另取。 */
  factorWeights?: Record<string, number>;
}

export interface ManualAna {
  ctx: ManualAnaCtx;
  long: FullAnalyzeOutput | null;
  short: FullAnalyzeOutput | null;
  longErr: string | null;
  shortErr: string | null;
  recommended: "long" | "short" | "tie";
}

export function runAnalyzeSide(
  ctx: ManualAnaCtx,
  dir: FullDir,
  manualEntry: number | null,
): { out: FullAnalyzeOutput | null; err: string | null } {
  const poly = dir === "long" ? ctx.polyLong : ctx.polyShort;
  try {
    const r = analyzeCore({
      symbol: ctx.symbol,
      dir,
      cur: ctx.cur,
      margin: ctx.margin,
      maxLoss: ctx.maxLoss,
      lev: ctx.lev,
      sup: ctx.sup,
      res: ctx.res,
      atrPct: ctx.atrPct,
      feePct: ctx.feePct,
      feeLabel: ctx.feeLabel,
      holdC: ctx.holdC,
      userNote: "",
      supFromNote: false,
      resFromNote: false,
      noteSup: null,
      noteRes: null,
      manualSupport: ctx.manualSup,
      manualResist: ctx.manualRes,
      noteSourceLabel: "",
      termEvents: DEFAULT_TERM_EVENTS,
      polyFactor: poly.factor > 0 ? poly.factor : 1,
      polyOk: poly.ok,
      polyUsed: poly.used,
      polySignal: poly.signal,
      book: ctx.book,
      candles: ctx.candles,
      time: ctx.time,
      manualEntry,
      factorWeights: ctx.factorWeights,
    });
    if ("error" in r) return { out: null, err: r.error };
    return { out: r, err: null };
  } catch (e) {
    return { out: null, err: e instanceof Error ? e.message : String(e) };
  }
}

/* 把手动分析结果压成 AnaData 形状的快照（盯盘单存档用，还原时走 AnaParts
   同一份渲染）：盯盘方向那一侧用最终生效价（eff，含手动改价），另一侧用
   推荐价（best）；signalFactor=1、strength=0（手动分析不计信号因子）。 */
export function manualSnapshotAna(m: ManualAna, watchDir: FullDir): AnaData {
  const sideOf = (o: FullAnalyzeOutput | null, useEff: boolean): AnaSide | null => {
    if (!o) return null;
    const cand = useEff ? o.eff : o.best;
    return {
      entry: cand.entry,
      stop: cand.r.stop,
      be: o.analysis.bePrice,
      stopDistPct: cand.r.stopDistPct,
      stopAmount: cand.r.stopAmount,
      qty: cand.r.qty,
      needMargin: cand.r.needMargin,
      feeAmt: cand.r.feeAmt,
      pStop: cand.r.pStop,
      expLoss: Math.abs(cand.r.expLoss),
      basePStop: cand.r.pStop,
      baseExpLoss: Math.abs(cand.r.expLoss),
      factors: cand.r.factors,
    };
  };
  return {
    ok: true,
    symbol: m.ctx.symbol,
    cur: m.ctx.cur,
    atrPct: m.ctx.atrPct,
    feePct: m.ctx.feePct,
    signalFactor: 1,
    strength: 0,
    recommended: m.recommended,
    input: {
      cur: m.ctx.cur,
      atrPct: m.ctx.atrPct,
      sup: m.ctx.sup,
      res: m.ctx.res,
      margin: m.ctx.margin,
      lev: m.ctx.lev,
      maxLoss: m.ctx.maxLoss,
      feePct: m.ctx.feePct,
      holdC: m.ctx.holdC,
    },
    long: sideOf(m.long, watchDir === "long"),
    short: sideOf(m.short, watchDir === "short"),
  };
}
