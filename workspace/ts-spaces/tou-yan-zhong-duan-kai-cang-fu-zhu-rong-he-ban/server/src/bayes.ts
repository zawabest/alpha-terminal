/* ===== 贝叶斯 v1（2026-12-12 用户令：能用贝叶斯的都换成贝叶斯）=====
   参数来源：hidden_files/fusion-ronghe/bayes-v1-params.json，由
   backtest/bayes-v1-calibrate.py 离线回放估计——6 标的 45 天 15m K 线
   全回放（候选快照 29599 个，时间 60/40 切分，样本外选 τ），不是拍的
   分数。规格：hidden_files/fusion-ronghe/bayesian-redesign-spec.md。
   回退点：git tag pre-bayes-v1 + 线上脚本备份
   （fusion-ronghe-watch.sh.bak-2026-12-12-pre-bayes-v1）+ 空间版本恢复。
   监控触发本体在 fusion-ronghe-watch.sh（读同一份参数文件、后验 ≥ τ
   触发）；本文件为服务端副本（与 client/src/bayes.ts 同值同口径，改参数两处同步；服务端 rootDir 不许引客户端文件）：
   1. 分析的「信号监控拐点」因子：拐点概率 = 朴素贝叶斯后验
      （logit P(H|x) = logit(π) + Σ log LR_i(x_i)，再过 Platt 校准），
      取代旧的深度/企稳/确认/量能加权合成（30/25/30/15 拍分）。
   2. pStop 校准：pStop' = sigmoid(logit(pStop) + δ)，δ 后验众数
      0.848（先验 N(0,0.5²)、n=153 笔已分胜负、时间衰减半衰期
      14 天加权、后验 sd 0.190，2026-12-13 全候选回测选优：对半
      切样本外 Brier 现行 δ=0.475 为 0.202、新 δ 为 0.200，40/50/
      60/70% 四个切分均为最优；全样本预测均值 47.3% vs 实际止损
      率 50.2%，原 δ 预测均值仅 40.2%），修「预测约三成、实际约
      五成」的基础先验偏差。两道通知门不变，门①读校准后 pStop。
   3. 状态图标：HMM 状态后验递推（转移/发射由 EM 估计，对角
      0.80–0.91 = 状态黏性）+ 迟滞带宽 0.15 显示，取代无记忆分类；
      V/倒V 图标直接挂钩拐点后验 ≥ τ，与监控触发同一份信念。
   因子权重 Beta 后验：θ_i ~ Beta(α_i,β_i)，先验由现行权重换算
   （w = 1 + (θ − 0.5)，先验强度 = 等效样本数 20），生效权重仍为
   后验均值映射，拆解里显示可信区间；每周回测批量更新 α/β 并保留
   OOS 硬门（setFactorWeights 可传 factorBeta）。 */

export const ENGINE_VERSION = "贝叶斯 v1";

/* 拐点后验参数（与 bayes-v1-params.json 同值，6 位小数足够：
   与 hook 全精度参数的后验差 <1e-5，不影响 τ 判定量级）。 */
export const BAYES_PRIOR_PI = 0.42897;
export const BAYES_TAU = 0.62;
const BAYES_EDGES: number[][] = [
  [0.5, 0.65, 0.8, 1.0, 1.3, 1.8], // x1 段幅度/ATR
  [0, 1, 2, 3, 4, 6], // x2 极值后根数
  [-0.2, 0.0, 0.1, 0.25, 0.5], // x3 确认根反向收幅度/ATR
  [0.6, 0.85, 1.0, 1.3, 1.8], // x4 确认量/段均量
  [0.15, 0.35, 0.7, 1.2], // x5 极值距关键位/ATR
];
/* log LR 分箱表（Jeffreys 平滑估计）。分箱口径与离线校准逐字一致：
   bin = 特征 ≥ 的边数；缺失（null）落 len(edges) 箱。末箱为校准脚本
   预留的缺失箱（LR=1），线上 binof 永不落入，与 hook 的 jq 实现一致。 */
const BAYES_LOG_LR: number[][] = [
  [0.285988, -0.2881, -0.110679, -0.249597, 0.076204, -0.033106, 0.028443, 0],
  [0.285988, -0.293985, 0.187757, 0.300048, 0.292267, 0.404989, 0.305274, 0],
  [-0.332657, -0.01793, 0.135831, 0.272317, 0.421124, 0.650264, 0],
  [0.081755, -0.021778, -0.162551, -0.035271, -0.068336, -0.094737, 0],
  [0.241343, -0.056646, 0.016531, 0.071311, -0.012298, 0],
];
const BAYES_PLATT_A = 0.850071;
const BAYES_PLATT_B = -0.044025;

/** 拐点后验 P(真拐点 | 五特征)。特征顺序同校准脚本与 hook payload。 */
export function inflectionPosterior(x: (number | null)[]): number {
  let lo = Math.log(BAYES_PRIOR_PI / (1 - BAYES_PRIOR_PI));
  for (let fi = 0; fi < 5; fi++) {
    const edges = BAYES_EDGES[fi] as number[];
    const v = x[fi] ?? null;
    let bin: number;
    if (v === null || !Number.isFinite(v)) {
      bin = edges.length;
    } else {
      bin = 0;
      for (const e of edges) if (v >= e) bin++;
    }
    lo += (BAYES_LOG_LR[fi] as number[])[bin] ?? 0;
  }
  const z = BAYES_PLATT_A * lo + BAYES_PLATT_B;
  return 1 / (1 + Math.exp(-z));
}

/* pStop 校准偏移 δ（贝叶斯 v1）：见文件头。 */
export const PSTOP_DELTA = 0.847996;
export const PSTOP_DELTA_SD = 0.190259;
export const PSTOP_DELTA_N = 153;

/** 校准后 pStop：sigmoid(logit(raw) + δ)，再钳到 [0.01, 0.85]（原上下限不变）。 */
export function calibratePStop(raw: number): number {
  const p = Math.min(0.85, Math.max(0.01, raw));
  const z = Math.log(p / (1 - p)) + PSTOP_DELTA;
  const q = 1 / (1 + Math.exp(-z));
  return Math.min(0.85, Math.max(0.01, q));
}

/** 因子权重 → Beta 后验（先验强度 20）与 θ 的近似 95% 可信区间。 */
export function factorBeta(weight: number): {
  theta: number;
  alpha: number;
  beta: number;
  lo: number;
  hi: number;
} {
  const theta = Math.min(0.95, Math.max(0.05, weight - 0.5));
  const alpha = theta * 20;
  const beta = (1 - theta) * 20;
  const sd = Math.sqrt((theta * (1 - theta)) / 21);
  return {
    theta,
    alpha,
    beta,
    lo: Math.max(0, theta - 1.96 * sd),
    hi: Math.min(1, theta + 1.96 * sd),
  };
}

/* ===== 状态图标 HMM（贝叶斯 v1）=====
   状态序：[涨, 跌, 横盘, 波动]。观测与离线校准同口径：
   r = (c_t − c_{t-4}) / ATR49，volr = 近 4 根平均波幅 / ATR49，
   观测向量 [r, log(volr)]；ATR49 = 截至 t 的 49 根已收盘 K 线平均
   波幅。转移矩阵对角 0.80–0.91（EM 估计）即状态黏性：后验递推
   P(s_t) ∝ P(x_t|s_t)·Σ P(s_t|s_{t-1})P(s_{t-1})，单根噪声翻不动
   图标。显示迟滞带宽 0.15：新状态后验须领先当前显示 ≥0.15 才切换
   （离线扫描：切换频率较旧无记忆代理 31.7 次/标的·天降到约
   15.6 次/标的·天）。 */
export const HMM_TRANSITION: number[][] = [
  [0.80931, 0.108471, 0.050434, 0.031784],
  [0.105364, 0.804545, 0.039224, 0.050867],
  [0.038827, 0.051192, 0.909378, 0.000602],
  [0.05218, 0.045612, 0.000292, 0.901916],
];
export const HMM_MU: number[][] = [
  [0.861434, -0.08936],
  [-0.903397, -0.096651],
  [-0.004003, -0.735415],
  [-0.016054, 0.600672],
];
export const HMM_VAR: number[][] = [
  [0.5632, 0.045855],
  [0.531958, 0.04397],
  [0.268193, 0.154964],
  [9.50678, 0.100299],
];
export const HMM_HYSTERESIS_BAND = 0.15;

export interface BayesCandle {
  o: number;
  h: number;
  l: number;
  c: number;
  v: number | null;
}

/** HMM 前向滤波：返回最新一根的状态后验 [涨, 跌, 横盘, 波动]，数据不足返回 null。 */
export function hmmStatePosterior(candles: BayesCandle[]): number[] | null {
  const K = 4;
  let prev: number[] | null = null;
  let last: number[] | null = null;
  for (let i = 48; i < candles.length; i++) {
    let atrSum = 0;
    for (let j = i - 48; j <= i; j++) {
      const c = candles[j] as BayesCandle;
      atrSum += c.h - c.l;
    }
    const atr = atrSum / 49;
    if (!(atr > 0)) continue;
    const ci = candles[i] as BayesCandle;
    const c4 = candles[i - 4] as BayesCandle;
    const r = (ci.c - c4.c) / atr;
    let volSum = 0;
    for (let j = i - 3; j <= i; j++) {
      const c = candles[j] as BayesCandle;
      volSum += c.h - c.l;
    }
    const volr = volSum / 4 / atr;
    const x = [r, Math.log(Math.max(volr, 1e-6))];
    const logB: number[] = [];
    for (let k = 0; k < K; k++) {
      const mu = HMM_MU[k] as number[];
      const va = HMM_VAR[k] as number[];
      let s = 0;
      for (let d = 0; d < 2; d++) {
        const diff = (x[d] as number) - (mu[d] as number);
        s += Math.log(2 * Math.PI * (va[d] as number)) + (diff * diff) / (va[d] as number);
      }
      logB.push(-0.5 * s);
    }
    const maxLogB = Math.max(...logB);
    const B = logB.map((v) => Math.exp(v - maxLogB));
    const cur: number[] = [];
    for (let k = 0; k < K; k++) {
      let pred: number;
      if (prev === null) {
        pred = 0.25;
      } else {
        pred = 0;
        for (let j = 0; j < K; j++)
          pred += (prev[j] as number) * ((HMM_TRANSITION[j] as number[])[k] as number);
      }
      cur.push(pred * (B[k] as number));
    }
    const tot = cur.reduce((a, b) => a + b, 0);
    if (!(tot > 0)) continue;
    last = cur.map((v) => v / tot);
    prev = last;
  }
  return last;
}

/**
 * 当前候选段的双向拐点后验（与 hook DECISION 同口径构造五特征）：
 * 最近 20 根已收盘 K 线，底部段 = 波段高点→其后最低点，顶部镜像；
 * 候选门：段幅度 ≥0.5 ATR、极值后 ≤10 根、价格未跑远
 * （反弹方向 price > trough+1.2ATR 或 < trough−0.5ATR 视为跑远）。
 * 不满足候选门的方向后验记 null（不显示 V 图标）。
 */
export function turnPosteriors(
  candles: BayesCandle[],
  price: number,
): { rebound: number | null; reject: number | null } {
  const none = { rebound: null, reject: null };
  if (candles.length < 20) return none;
  const closed = candles;
  const atr =
    closed.reduce((a, c) => a + (c.h - c.l), 0) / closed.length;
  if (!(atr > 0)) return none;
  const seg = closed.slice(-20);
  const prior = closed.slice(0, closed.length - seg.length);
  const lc = seg[seg.length - 1] as BayesCandle;

  const side = (isBottom: boolean): number | null => {
    let startI = 0;
    let startV = isBottom ? (seg[0] as BayesCandle).h : (seg[0] as BayesCandle).l;
    for (let i = 1; i < seg.length; i++) {
      const r = seg[i] as BayesCandle;
      const v = isBottom ? r.h : r.l;
      if (isBottom ? v > startV : v < startV) {
        startV = v;
        startI = i;
      }
    }
    let extI = startI;
    let extV = isBottom ? (seg[startI] as BayesCandle).l : (seg[startI] as BayesCandle).h;
    for (let i = startI + 1; i < seg.length; i++) {
      const r = seg[i] as BayesCandle;
      const v = isBottom ? r.l : r.h;
      if (isBottom ? v < extV : v > extV) {
        extV = v;
        extI = i;
      }
    }
    const moveAtr = Math.abs(startV - extV) / atr;
    const barsAfter = seg.length - 1 - extI;
    const runaway = isBottom
      ? price > extV + 1.2 * atr || price < extV - 0.5 * atr
      : price < extV - 1.2 * atr || price > extV + 0.5 * atr;
    if (moveAtr < 0.5 || barsAfter > 10 || runaway) return null;
    const segVols: number[] = [];
    for (let i = startI; i <= extI; i++) {
      const v = (seg[i] as BayesCandle).v;
      if (v !== null && v > 0) segVols.push(v);
    }
    const volAvg = segVols.length
      ? segVols.reduce((a, b) => a + b, 0) / segVols.length
      : null;
    const volRatio =
      volAvg !== null && volAvg > 0 && lc.v !== null ? lc.v / volAvg : null;
    let level: number | null = null;
    const pool: number[] = [];
    prior.forEach((r) => pool.push(isBottom ? r.l : r.h));
    for (let i = 0; i < startI; i++)
      pool.push(isBottom ? (seg[i] as BayesCandle).l : (seg[i] as BayesCandle).h);
    pool.forEach((v) => {
      if (v > 0 && (level === null || (isBottom ? v < level : v > level))) level = v;
    });
    const x3 = isBottom ? (lc.c - lc.o) / atr : (lc.o - lc.c) / atr;
    const x5 = level === null ? null : Math.abs(extV - level) / atr;
    return inflectionPosterior([moveAtr, barsAfter, x3, volRatio, x5]);
  };

  return { rebound: side(true), reject: side(false) };
}
