// fusion-ronghe-analyze.ts — 融合版自动分析运行器（fusion-ronghe-watch 核查员专用）。
//
// 用法：bun run ~/hooks/scripts/fusion-ronghe-analyze.ts <参数JSON文件路径>
// 参数 JSON：{ symbol, margin, lev, maxLoss, feePct|null, holdC,
//              signal: { dir: "long"|"short", moveAtr, volRatio|null,
//                        levelDistAtr|null, posterior|null } | null }
// 输出：stdout 只打印一行 JSON：
//   成功 { ok:true, symbol, cur, atrPct, feePct, signalFactor, strength,
//          recommended: "long"|"short"|"tie",
//          long: {entry,stop,be,qty,needMargin,pStop,expLoss,basePStop,baseExpLoss}|null,
//          short: 同上|null }
//   失败 { ok:false, error: "notfound"|"no_price"|"few_candles"|"no_fee"|
//          "no_candidates"|"exception", detail }
//
// 与原版 fusion-analyze 的唯一区别（用户定版的融合口径）：触发信号本身
// 是这次分析的输入，不只是拿来比方向。贝叶斯 v1（2026-12-12 用户令）：
// 信号因子由触发后验导出——signalFactor = (1 − posterior)/(1 − π)，
// π=0.429 为候选段先验，即「非真拐点」概率相对先验的贝叶斯更新比，
// 钳到旧安全界 [0.70, 1.00]；strength = posterior 本身。posterior
// 缺失（旧 payload/参数文件回退旧规则触发）时退回旧三件合成公式
// （幅度/量比/距关键位，0.70..1.00），并在输出里标明口径。因子乘到
// 信号方向那一单的被止损概率上，亏损期望按同比例缩放（止损金额
// 不变）；引擎内 pStop 已含 δ 校准与拐点后验因子（full-engine）。推荐方向用修正后的两边数值按原口径比较（亏损期望差距
// <1 USDC 时比被止损概率，再并列记 tie）。base* 字段保留修正前原值，
// 供融合记录对照。其余计算口径与空间「投研终端｜开仓辅助」页面点
// 「分析」完全一致：同一个 engine.ts 的 analyzeCore、同一批现拉数据
// （实时价 / 最近 20 根 15m K 线 / Polymarket 双向 / 订单簿 / 实时
// 费率）。投入/杠杆/最多亏/观察窗口全部用参数里布防时存下的用户自设
// 值，不写死。本运行器只读原空间的 engine.ts，不改它任何东西。
//
// 拉取可靠性（用户定版）：engine 层每次取数本身带单次超时；本运行器再
// 包一层整轮重试——现价 / K 线 / 费率这类 transient 拉取失败（no_price /
// few_candles / no_fee / exception）不直接判失败，退避等待（20s、45s、
// 90s）后把整次自动分析从头重跑，最多 4 次；多次仍失败才输出失败，
// detail 里写清是哪一步拉不到、共试了几次。notfound（标的不存在）与
// no_candidates（两方向不可交易）不是拉取失败，不重试。
import {
  DEFAULT_TERM_EVENTS,
  analyzeCore,
  deriveLevels,
  fetchLivePrice,
  fetchOrderBook,
  fetchPolymarketFactor,
  fetchRecentCandles,
  fetchTakerFeePct,
  resolveSymbol,
  type AnalyzeOutput,
  type Dir,
} from "/home/hatch/workspace/ts-spaces/tou-yan-zhong-duan-kai-cang-fu-zhu-rong-he-ban/client/src/full-engine.ts";
import { readFileSync } from "node:fs";

/* 每周回测校准权重：setFactorWeights 写 app_state 的同时经特权契约同步写
   hidden_files/fusion-ronghe/factor_weights.json（完整 9 键）；本运行器每次
   分析前现读该文件进引擎。文件缺失/损坏时按全 1.0（引擎缺省），分析照常跑。
   注意：agent 经 invoke 调 setFactorWeights 时特权写文件不通（fileSynced=false，
   invoke 通道一律不执行特权契约——同轮 getState 的 fileConfirmed 全 false、
   eventsMarkdown=null 即此限制），那种情况下权重文件由调用方按返回的合并
   权重直接补写，app_state 仍是事实源。 */
const FACTOR_WEIGHTS_FILE =
  "/home/hatch/workspace/goals/goal/hidden_files/fusion-ronghe/factor_weights.json";
const FACTOR_WEIGHT_KEYS = [
  "波动修正",
  "K 线形态（《日本蜡烛图技术》）",
  "信号监控拐点",
  "事件日历（🔴 事件）",
  "雷达后验",
  "雷达关键位",
  "言论监控",
  "Polymarket 赔率",
  "盘口流动性",
];
function loadFactorWeights(): Record<string, number> {
  try {
    const raw = JSON.parse(readFileSync(FACTOR_WEIGHTS_FILE, "utf8")) as Record<
      string,
      unknown
    >;
    const out: Record<string, number> = {};
    for (const k of FACTOR_WEIGHT_KEYS) {
      const v = raw?.[k];
      out[k] =
        typeof v === "number" && Number.isFinite(v)
          ? Math.min(2, Math.max(0.25, v))
          : 1;
    }
    return out;
  } catch {
    return {};
  }
}

function out(obj: unknown): void {
  process.stdout.write(JSON.stringify(obj) + "\n");
}

interface SignalArg {
  dir: "long" | "short";
  moveAtr: number;
  volRatio: number | null;
  levelDistAtr: number | null;
  posterior?: number | null;
}

interface Args {
  symbol: string;
  margin: number;
  lev: number;
  maxLoss: number;
  feePct: number | null;
  holdC: number;
  signal: SignalArg | null;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

/* 信号 → 概率修正倍数（贝叶斯 v1）。无信号（手动直跑）时 factor=1。
   有后验：factor = (1 − posterior)/(1 − π)，π=0.429，钳 [0.70, 1]。
   无后验（回退旧规则触发）：旧三件合成，输出口径标 legacy。 */
const BAYES_PRIOR_PI = 0.42897;
function signalFactorOf(sig: SignalArg | null): {
  factor: number;
  strength: number;
  posterior: number | null;
  basis: "bayes_v1" | "legacy" | "none";
} {
  if (!sig) return { factor: 1, strength: 0, posterior: null, basis: "none" };
  if (typeof sig.posterior === "number" && sig.posterior >= 0 && sig.posterior <= 1) {
    const factor = clamp((1 - sig.posterior) / (1 - BAYES_PRIOR_PI), 0.7, 1);
    return { factor, strength: sig.posterior, posterior: sig.posterior, basis: "bayes_v1" };
  }
  const amp = clamp((sig.moveAtr - 0.8) / 1.2, 0, 1);
  const vol = sig.volRatio === null ? 0.5 : clamp((sig.volRatio - 1) / 1, 0, 1);
  const prox =
    sig.levelDistAtr === null ? 0.5 : clamp(1 - sig.levelDistAtr / 0.35, 0, 1);
  const strength = 0.45 * amp + 0.35 * vol + 0.2 * prox;
  return { factor: 1 - 0.3 * strength, strength, posterior: null, basis: "legacy" };
}

type RunResult = Record<string, unknown>;

/* 跑一次完整自动分析，返回结果对象（不直接打印，由 main 决定是否重试）。 */
async function runOnce(args: Args): Promise<RunResult> {
  const symInput = (args.symbol || "").trim();
  if (!symInput || !(args.margin > 0) || !(args.maxLoss > 0) || !(args.lev >= 1)) {
    return { ok: false, error: "bad_args", detail: "bad args: symbol/margin/lev/maxLoss" };
  }
  const resolution = await resolveSymbol(symInput).catch(() => null);
  if (resolution && resolution.status === "notfound") {
    return { ok: false, error: "notfound", detail: symInput };
  }
  const symbol =
    resolution && resolution.status === "found" ? resolution.info.canonical : symInput.toUpperCase();
  // 取数用的标的名：engine 的 feedKind 对纯币名走币安路由，而币安在本机
  // 返回 451 走不通。Hyperliquid 主盘币种改用 XXX-USDC 形式取数
  // （feedKind 映射回主盘 coin），analyzeCore 的标的标签仍用规范名。
  let fetchSym = symbol;
  if (resolution && resolution.status === "found" && resolution.info.dex === "main") {
    fetchSym = symbol + "-USDC";
  } else if (!resolution && /^[A-Z0-9]{2,15}$/.test(fetchSym)) {
    fetchSym = fetchSym + "-USDC";
  }

  const polyFallback = { factor: 1, used: 0, signal: 0, ok: false };
  const [polyLong, polyShort, candles, livePrice, book, liveFee] = await Promise.all([
    fetchPolymarketFactor(symbol, "long").catch(() => polyFallback),
    fetchPolymarketFactor(symbol, "short").catch(() => polyFallback),
    fetchRecentCandles(fetchSym),
    fetchLivePrice(fetchSym).catch(() => null),
    fetchOrderBook(fetchSym).catch(() => null),
    fetchTakerFeePct().catch(() => null),
  ]);

  const lastCandle = candles && candles.length ? candles[candles.length - 1] : null;
  const cur = livePrice && livePrice > 0 ? livePrice : lastCandle && lastCandle.c > 0 ? lastCandle.c : 0;
  if (!(cur > 0)) {
    return { ok: false, error: "no_price", detail: symbol + " 现价没拉到" };
  }
  if (!candles || candles.length < 5) {
    return { ok: false, error: "few_candles", detail: symbol + " 15m K线只拉到 " + (candles ? candles.length : 0) + " 根" };
  }
  let atrSum = 0;
  candles.forEach((r) => {
    atrSum += ((r.h - r.l) / r.c) * 100;
  });
  const atrPct = atrSum / candles.length;

  // 费率：布防时存下的表单费率优先；没存时现拉真实 taker 费率；
  // 两边都没有就不编造、报 no_fee。
  let feePct = args.feePct && args.feePct > 0 ? args.feePct : null;
  let feeLabel = feePct !== null ? "布防时表单里的单边手续费" : "";
  if (feePct === null && liveFee !== null && liveFee > 0) {
    feePct = liveFee;
    feeLabel = "触发时现拉的 Hyperliquid 基础等级 taker 费率";
  }
  if (feePct === null) {
    return { ok: false, error: "no_fee", detail: symbol + " 费率没拉到、布防快照里也没存" };
  }

  const derived = deriveLevels(candles, cur);
  const factorWeights = loadFactorWeights();
  const baseInput = {
    symbol,
    cur,
    margin: args.margin,
    maxLoss: args.maxLoss,
    lev: args.lev,
    sup: derived.sup,
    res: derived.res,
    atrPct,
    feePct,
    feeLabel,
    holdC: args.holdC >= 1 ? args.holdC : 3,
    userNote: "",
    supFromNote: false,
    resFromNote: false,
    noteSup: null,
    noteRes: null,
    manualSupport: false,
    manualResist: false,
    noteSourceLabel: "",
    termEvents: DEFAULT_TERM_EVENTS,
    factorWeights,
    candles,
    book,
    time: Date.now(),
    manualEntry: null,
  };
  const run = (dir: Dir, poly: typeof polyFallback): AnalyzeOutput | { error: string } =>
    analyzeCore({
      ...baseInput,
      dir,
      polyFactor: poly.factor > 0 ? poly.factor : 1,
      polyOk: poly.ok,
      polyUsed: poly.used,
      polySignal: poly.signal,
    });
  const longRes = run("long", polyLong);
  const shortRes = run("short", polyShort);
  const longOut = "error" in longRes ? null : longRes;
  const shortOut = "error" in shortRes ? null : shortRes;
  if (!longOut && !shortOut) {
    return {
      ok: false,
      error: "no_candidates",
      detail:
        "long=" + ("error" in longRes ? longRes.error : "?") + "; short=" + ("error" in shortRes ? shortRes.error : "?"),
    };
  }

  const {
    factor: signalFactor,
    strength,
    posterior: signalPosterior,
    basis: signalFactorBasis,
  } = signalFactorOf(args.signal ?? null);
  const sigDir = args.signal?.dir ?? null;

  // 每边最优档：信号方向那一边把 signalFactor 乘进 pStop、expLoss 按同
  // 比例缩放；另一边保持原值。base* 永远是修正前原值。factors 是引擎对
  // 这档算出的概率因子拆解（原样带出，供通知与页面详情呈现推荐候选价
  // 卡片）；stopDistPct/stopAmount/feeAmt 供双向探测汇总呈现。
  const bestOf = (o: AnalyzeOutput | null, dir: "long" | "short") => {
    if (!o) return null;
    const basePStop = o.best.r.pStop;
    const baseExpLoss = o.best.r.expLoss;
    const f = sigDir === dir ? signalFactor : 1;
    return {
      entry: o.best.entry,
      stop: o.best.r.stop,
      be: o.analysis.bePrice,
      stopDistPct: o.best.r.stopDistPct,
      stopAmount: o.best.r.stopAmount,
      qty: o.best.r.qty,
      needMargin: o.best.r.needMargin,
      feeAmt: o.best.r.feeAmt,
      pStop: clamp(basePStop * f, 0.01, 0.85),
      expLoss: Math.abs(baseExpLoss) * f,
      basePStop,
      baseExpLoss: Math.abs(baseExpLoss),
      factors: o.best.r.factors,
    };
  };
  const longBest = bestOf(longOut, "long");
  const shortBest = bestOf(shortOut, "short");
  // 推荐方向：用修正后的数值按原口径比较——亏损期望绝对值差距
  // <1 USDC（基本并列）时比被止损概率（差 >0.05 个百分点才算数），
  // 概率也并列则记 tie（无明确推荐方向）。
  let recommended: "long" | "short" | "tie";
  if (longBest && shortBest) {
    const la = Math.abs(longBest.expLoss);
    const sa = Math.abs(shortBest.expLoss);
    if (Math.abs(la - sa) < 1) {
      if (Math.abs(longBest.pStop - shortBest.pStop) > 0.0005) {
        recommended = longBest.pStop < shortBest.pStop ? "long" : "short";
      } else {
        recommended = "tie";
      }
    } else {
      recommended = la < sa ? "long" : "short";
    }
  } else {
    recommended = longBest ? "long" : "short";
  }
  return {
    ok: true,
    symbol,
    cur,
    atrPct,
    feePct,
    factorWeights,
    signalFactor,
    strength,
    engineVersion: "贝叶斯 v1",
    posterior: signalPosterior,
    signalFactorBasis,
    recommended,
    // 当时输入快照（通知与页面详情的「输入表单」部分原样呈现）：方向即
    // 本次触发的信号方向；支撑/阻力为分析那一刻按同一口径推导的值。
    input: {
      cur,
      atrPct,
      sup: derived.sup,
      res: derived.res,
      margin: args.margin,
      lev: args.lev,
      maxLoss: args.maxLoss,
      feePct,
      holdC: args.holdC >= 1 ? args.holdC : 3,
    },
    long: longBest,
    short: shortBest,
  };
}

/* transient 拉取失败才值得整轮重跑的错误码；notfound / no_candidates /
   bad args 是确定性结果，重跑多少次都一样，直接输出。 */
const RETRYABLE = new Set(["no_price", "few_candles", "no_fee", "exception"]);
const BACKOFF_MS = [20_000, 45_000, 90_000];

const sleepMs = (ms: number): Promise<void> =>
  new Promise((r) => setTimeout(r, ms));

async function main(): Promise<void> {
  const path = process.argv[2];
  if (!path) {
    out({ ok: false, error: "exception", detail: "missing args file path", attempts: 1 });
    return;
  }
  const args = JSON.parse(readFileSync(path, "utf8")) as Args;
  let last: RunResult = { ok: false, error: "exception", detail: "not run" };
  let attemptsMade = 0;
  for (let attempt = 1; attempt <= BACKOFF_MS.length + 1; attempt++) {
    attemptsMade = attempt;
    try {
      last = await runOnce(args);
    } catch (e: unknown) {
      last = {
        ok: false,
        error: "exception",
        detail: e instanceof Error ? e.message : String(e),
      };
    }
    if (last.ok === true) {
      out(attempt > 1 ? { ...last, attempts: attempt } : last);
      return;
    }
    const code = typeof last.error === "string" ? last.error : "";
    if (!RETRYABLE.has(code) || attempt > BACKOFF_MS.length) break;
    await sleepMs(BACKOFF_MS[attempt - 1] ?? 90_000);
  }
  out({
    ...last,
    attempts: attemptsMade,
    detail:
      String(last.detail ?? "") +
      (attemptsMade > 1 ? `（整轮自动分析共试 ${attemptsMade} 次仍失败）` : ""),
  });
}

main().catch((e: unknown) => {
  out({ ok: false, error: "exception", detail: e instanceof Error ? e.message : String(e), attempts: 1 });
});
