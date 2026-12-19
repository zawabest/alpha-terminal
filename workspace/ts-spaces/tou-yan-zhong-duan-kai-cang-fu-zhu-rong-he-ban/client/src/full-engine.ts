/* 【融合版复制说明】本文件最初逐字复制自原空间「投研终端｜开仓辅助」
   (tou-yan-zhong-duan-chao-duan-xian-jiao-yi-fu-zhu) 的 client/src/engine.ts。
   2026-12-10 用户令改防插针口径后，本文件与原文件自此分叉：挂单价与
   止损的推导（关键位针尖挂单、止损放关键位外侧、最终止损取资金止损与
   图表止损更远者）以本文件为准；手动「分析」走本文件。信号触发的自动
   分析若仍引原空间文件，须由维护侧同步同一口径，否则两边结论会不一致。
   亏损硬上限（2026-12-10 13:42 用户定版）：最多亏绝不超过，只能调价格
   ——仓位数量与保证金按投入全额开满、不缩量，只调挂单价和止损价两个
   价；图表止损比资金止损更远时，先把止损向挂单价方向收到资金止损位
   （不越关键位外侧 0.6 倍波幅的针尖区外沿），挂单价钉在针尖位不动、
   能接针；仍不够时止损停在外沿、再把挂单价在针尖区内向止损方向移，
   使止损金额（含双边手续费）正好等于最多亏。
   挂单距离（2026-12-19 用户报修「挂单价离当前价格太远」）：推荐价
   不再只比亏损期望——只在距现价 2.0 倍波幅内的可交易候选里，按
   score = |expLoss| × (1 + 0.3 × distAtr) 最小选；超距候选只在
   候选列表里展示、不参与推荐；手动挂单价不受上限与惩罚影响。
   expLoss 计算、方向比较（比两边 best 的 expLoss）、防插针两阶段、
   pStop 与两道通知门均未动。
   下方原注释保留原样。 */

// 开单分析引擎：从静态版 v29（chao-duan-xian-jiao-yi-fu-zhu/index.html）逐行移植，
// 计算口径、常数、文案一字不改；只有两处入参方式变化：
//  1. 事件快照（termEvents）改为参数传入（后端每日刷新，拉不到时用内嵌 v29 快照）；
//  2. 「你的说明」文本改为参数传入（来源：旁聊补充，经后端 saveSideInfo/getSideInfo 同步），
//     优先级与 v25 一致：手动字段 > 旁聊补充价位 > 自动推导。

import {
  BAYES_PRIOR_PI,
  BAYES_TAU,
  ENGINE_VERSION,
  PSTOP_DELTA,
  PSTOP_DELTA_N,
  PSTOP_DELTA_SD,
  calibratePStop,
  factorBeta,
  inflectionPosterior,
} from "./bayes";

export { ENGINE_VERSION };
export type Dir = "long" | "short";

export interface TermEvent {
  ts: number;
  when?: string;
  name: string;
  imp: "red";
  ongoing?: boolean;
  factor?: number;
}

export interface Candle {
  t?: number;
  ct: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v?: number;
}

/* ================= 格式化 ================= */
export const fmtP = (x: number): string => (Math.round(x * 100) / 100).toFixed(2);
export const fmtQty = (x: number): string => {
  if (x >= 100) return (Math.round(x * 100) / 100).toString();
  if (x >= 1) return (Math.round(x * 1000) / 1000).toString();
  return (Math.round(x * 100000) / 100000).toString();
};
export const fmtInt = (x: number): string => Math.round(x).toLocaleString("en-US");
export const fmt2 = (x: number): string =>
  x.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const clamp = (x: number, a: number, b: number): number => Math.min(b, Math.max(a, x));
export const nowT = (ts?: number): string =>
  new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(ts || Date.now());
export const fmtDT = (ts: number): string =>
  new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(ts);
export const fmtFeePct = (x: number): string => Math.round(x * 10000) / 10000 + "%";

/* ================= 证据层（参与被止损概率计算，逐因子在结果里拆开展示） =================
   构建时快照：事件日历 2026-11-11 07:46（🔴）；盘前/盘后雷达 2026-11-10 05:30 后验与关键位；
   言论监控 2026-11-10 08:48 同步（TRUMP 已见 185 条 / GOV 9 条州长表态）。
   事件快照可被后端每日刷新的版本覆盖；雷达/言论两层保持构建时快照（拆解里标明
   快照时间与出处，不冒充现拉）；K 线形态与 Polymarket 是每次分析现拉的。
   每个因子在每档候选价的 factors 里带数值/倍数/来源展示，无数据的明确标未计入。 */
export const RADAR = {
  bull: 7.0,
  sideways: 41.4,
  bear: 51.6,
  snapshot: "雷达 2026-11-10 05:30",
  ts: Date.parse("2026-11-10T05:30:00+08:00"), // 快照时间：证据层按龄降权、拆解里标明日期用
};
export const EVT_SNAPSHOT_LABEL = "事件日历 2026-11-11 07:46";
export const DEFAULT_TERM_EVENTS: TermEvent[] = [
  { ts: Date.parse("2026-11-10T00:00:00+08:00"), when: "11-10 至 11-11 全天", name: "美俄乌三方停火谈判（阿布扎比）", imp: "red", ongoing: true, factor: 1.08 },
  { ts: Date.parse("2026-11-10T00:00:00+08:00"), when: "持续", name: "美-伊战争与霍尔木兹海峡通行（持续事件）", imp: "red", ongoing: true, factor: 0 },
  { ts: Date.parse("2026-11-10T21:30:00+08:00"), name: "美国 10 月 CPI（12 月议息前最后一份；只看环比，核心 ≤0.2% 偏鸽 / ≥0.3% 偏鹰）", imp: "red" },
  { ts: Date.parse("2026-11-11T02:00:00+08:00"), name: "美国 10 年期国债新发拍卖（$420 亿）", imp: "red" },
  { ts: Date.parse("2026-11-11T06:00:00+08:00"), name: "CoreWeave Q3 财报（neocloud 第一次检验，看订单可撤性与指引）", imp: "red" },
  { ts: Date.parse("2026-11-12T21:00:00+08:00"), name: "Nebius Q3 财报（看全年资本开支指引 $200–250 亿）", imp: "red" },
  { ts: Date.parse("2026-11-13T02:00:00+08:00"), name: "美国 30 年期国债新发拍卖（$250 亿）", imp: "red" },
  { ts: Date.parse("2026-11-13T05:30:00+08:00"), name: "思科 Cisco(CSCO) Q1 FY2027 财报", imp: "red" },
  { ts: Date.parse("2026-11-13T05:30:00+08:00"), name: "应用材料 Applied Materials(AMAT) Q4 FY2026 财报", imp: "red" },
  { ts: Date.parse("2026-11-13T21:30:00+08:00"), name: "美国 10 月 PPI（共识同比约 +6.6%、环比约 +0.4%）", imp: "red" },
  { ts: Date.parse("2026-11-17T21:30:00+08:00"), name: "美国 10 月零售销售", imp: "red" },
  { ts: Date.parse("2026-11-18T06:00:00+08:00"), name: "NVIDIA(NVDA) Q3 财报（指引营收 $1080 亿 ±2%，隐含波动约 ±9.3%）", imp: "red" },
  { ts: Date.parse("2026-11-19T03:00:00+08:00"), name: "FOMC 10 月会议纪要", imp: "red" },
  { ts: Date.parse("2026-11-20T09:30:00+08:00"), when: "11-20 全天", name: "美股月度期权到期日 OpEx（负 gamma 区间约标普 7000–7550）", imp: "red" },
];
interface RadarLevel {
  label: string;
  test: (s: string) => boolean;
  sup: number[];
  res: number[];
  falsify: number;
}
export const RADAR_LEVELS: RadarLevel[] = [
  { label: "BTC（雷达）", test: (s) => s.indexOf("BTC") === 0, sup: [73510, 73176], res: [74888, 75490], falsify: 74888 },
  { label: "NVDA（雷达）", test: (s) => s.indexOf("NVDA") >= 0, sup: [170.24], res: [179.92, 186.64], falsify: 170.24 },
  { label: "标普（雷达）", test: (s) => /SPX|SP500|ES|标普/.test(s), sup: [7541.4, 7353.73], res: [7676.77], falsify: 7353.73 },
];
export function nextTimedRedEvent(termEvents: TermEvent[]): TermEvent | null {
  const now = Date.now();
  const list = termEvents
    .filter((e) => e.imp === "red" && !e.ongoing && e.ts >= now - 20 * 60000)
    .sort((a, b) => a.ts - b.ts);
  return list.length ? (list[0] as TermEvent) : null;
}
/* 言论面静默修正：最新言论面对风险资产多头偏逆风（封锁/暂停类表态占上风、缓和表述只部分对冲），
   AI/数据中心相关标的多头再叠一层州长暂停表态的逆风。幅度小于事件层。 */
export const STATEMENT = {
  longFactor: 1.06,
  shortFactor: 0.97,
  aiLongFactor: 1.03,
  snapshot: "言论监控 2026-11-10 08:48 同步",
  ts: Date.parse("2026-11-10T08:48:00+08:00"), // 快照时间：证据层按龄降权、拆解里标明日期用
};
export const AI_NAMES = ["NVDA", "AMD", "MU", "MSFT", "META", "GOOGL", "AMZN", "AAPL", "TSLA", "COIN", "MSTR", "CRWV", "NBIS"];
export function isAiSymbol(s: string): boolean {
  return AI_NAMES.some((n) => s.indexOf(n) >= 0);
}

/* ---- Polymarket 证据层：分析那一刻现拉 Gamma API 快照，不缓存 ----
   拉不到 / 找不到相关市场 / 超时 -> factor 1 且 ok=false（不修正），因子拆解里
   明确标注「无数据、未计入」，绝不阻塞或报错打断分析、绝不拿 1 冒充算过。
   修正封顶 [0.93, 1.07]，小于事件日历层（x1.30 / x1.18）的权重，不主导结果。 */
export function fetchWithTimeout<T>(url: string, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let done = false;
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        reject(new Error("timeout"));
      }
    }, ms);
    fetch(url)
      .then((r) => {
        if (!r.ok) throw new Error("http " + r.status);
        return r.json() as Promise<T>;
      })
      .then((j) => {
        if (!done) {
          done = true;
          clearTimeout(timer);
          resolve(j);
        }
      })
      .catch((e: unknown) => {
        if (!done) {
          done = true;
          clearTimeout(timer);
          reject(e instanceof Error ? e : new Error(String(e)));
        }
      });
  });
}
interface GammaMarket {
  question?: unknown;
  outcomePrices?: unknown;
  outcomes?: unknown;
}
interface GammaSearchResult {
  events?: { markets?: GammaMarket[] }[];
  markets?: GammaMarket[];
}
function gammaSearch(q: string): Promise<GammaMarket[]> {
  const url =
    "https://gamma-api.polymarket.com/public-search?q=" +
    encodeURIComponent(q) +
    "&limit_per_type=5&events_status=active";
  return withRetry(() => fetchWithTimeout<GammaSearchResult>(url, 3500), 2, 600)
    .then((j) => {
      const out: GammaMarket[] = [];
      ((j && j.events) || []).forEach((ev) => {
        (ev.markets || []).forEach((m) => {
          out.push(m);
        });
      });
      if (!out.length && j && j.markets) return j.markets;
      return out;
    })
    .catch(() => [] as GammaMarket[]);
}
function marketYesProb(m: GammaMarket): number | null {
  try {
    const prices = (
      typeof m.outcomePrices === "string" ? JSON.parse(m.outcomePrices) : m.outcomePrices
    ) as unknown[] | undefined;
    const outs = (
      typeof m.outcomes === "string" ? JSON.parse(m.outcomes) : m.outcomes
    ) as unknown[] | undefined;
    if (!prices || !prices.length) return null;
    let idx = 0;
    if (outs) {
      const hasYes = outs.some((o) => /^yes$/i.test(String(o).trim()));
      if (!hasYes) return null;
      for (let i = 0; i < outs.length; i++) {
        if (/yes/i.test(String(outs[i]))) idx = i;
      }
    }
    const pr = parseFloat(String(prices[idx]));
    return pr >= 0 && pr <= 1 ? pr : null;
  } catch {
    return null;
  }
}
export interface PolyResult {
  factor: number; // 概率修正倍数（无数据/信号太弱时为 1）
  used: number; // 实际用上的相关市场数
  signal: number; // 合成信号（>0 偏多头方向，<0 偏空头方向）
  ok: boolean; // 是否真的拉到了相关市场数据（false = 无数据，界面要明示未计入）
}
export function fetchPolymarketFactor(symbol: string, direction: Dir): Promise<PolyResult> {
  const qs = ["Federal Reserve interest rate hike", "CPI inflation rate"];
  const s = (symbol || "").toUpperCase();
  if (s.indexOf("BTC") >= 0) qs.push("Bitcoin price");
  else if (s.indexOf("ETH") >= 0) qs.push("Ethereum price");
  else if (s.indexOf("SOL") >= 0) qs.push("Solana price");
  else if (s.indexOf("NVDA") >= 0) qs.push("Nvidia stock price");
  else qs.push("Iran ceasefire deal");
  return Promise.all(qs.map(gammaSearch))
    .then((groups) => {
      let signal = 0,
        used = 0; // signal > 0 = 市场定价偏多头方向, < 0 = 偏空头方向
      groups.forEach((markets) => {
        markets.forEach((m) => {
          if (used >= 6) return;
          const q = String(m.question || "");
          const pr = marketYesProb(m);
          if (pr === null) return;
          let contrib: number | null = null;
          if (/fed|federal reserve/i.test(q) && /hike|increase|raise|higher/i.test(q)) contrib = 0.5 - pr;
          else if (/cpi|inflation/i.test(q) && /above|higher|exceed|over/i.test(q)) contrib = 0.5 - pr;
          else if (/bitcoin|ethereum|solana|nvidia/i.test(q) && /below|dip|fall|under|drop/i.test(q)) contrib = 0.5 - pr;
          else if (/bitcoin|ethereum|solana|nvidia/i.test(q) && /above|reach|hit|over|exceed/i.test(q)) contrib = pr - 0.5;
          else if (/iran/i.test(q) && /ceasefire|deal|peace|end/i.test(q)) contrib = pr - 0.5;
          if (contrib !== null) {
            signal += contrib;
            used++;
          }
        });
      });
      if (!used) return { factor: 1, used: 0, signal: 0, ok: false };
      if (Math.abs(signal) < 0.08) return { factor: 1, used, signal, ok: true };
      const f = direction === "long" ? 1 - signal * 0.1 : 1 + signal * 0.1;
      return { factor: clamp(f, 0.93, 1.07), used, signal, ok: true };
    })
    .catch(() => ({ factor: 1, used: 0, signal: 0, ok: false }));
}

/* ================= 标的规范化 ================= */
export const STOCK = ["NVDA", "AAPL", "TSLA", "META", "MSFT", "AMD", "MU", "COIN", "MSTR", "AMZN", "GOOGL", "NFLX"];
export function canonSym(x: string): string {
  const s = String(x || "")
    .toUpperCase()
    .replace(/\s+/g, "");
  if (s.indexOf("XYZ:") === 0) {
    let c = s.slice(4);
    if (c.length > 3 && /USD$/.test(c)) c = c.slice(0, -3);
    return "XYZ:" + c;
  }
  const b = s
    .replace(/[-/]?USDT$/, "")
    .replace(/[-/]?USDC$/, "")
    .replace(/[-/]?PERP$/, "")
    .replace(/[-/]USD$/, "");
  return STOCK.concat(["SPCX"]).indexOf(b) >= 0 ? "XYZ:" + b : b;
}

/* ---------- 文字补充 → 关键位（只做关键词附近数字提取，不做自由语义理解） ----------
   支撑/下沿/跌破 附近的数字 → sup；阻力/上沿/突破 附近的数字 → res。
   数字可在关键词后或前出现。没有数字就不产生关键位。 */
export function parseUserNote(note: string): { sup: number | null; res: number | null } {
  const out: { sup: number | null; res: number | null } = { sup: null, res: null };
  if (!note) return out;
  function numNear(idx: number, kwLen: number): number | null {
    const after = note.slice(idx + kwLen, idx + kwLen + 16);
    const m = after.match(/\d[\d,]*(?:\.\d+)?/);
    if (m) {
      const v = parseFloat(m[0].replace(/,/g, ""));
      if (v > 0) return v;
    }
    const before = note.slice(Math.max(0, idx - 12), idx);
    const ms = before.match(/\d[\d,]*(?:\.\d+)?/g);
    if (ms && ms.length) {
      const last = ms[ms.length - 1] as string;
      const v2 = parseFloat(last.replace(/,/g, ""));
      if (v2 > 0) return v2;
    }
    return null;
  }
  function scan(words: string[], key: "sup" | "res"): void {
    for (let i = 0; i < words.length; i++) {
      const w = words[i] as string;
      const idx = note.indexOf(w);
      if (idx >= 0) {
        const v = numNear(idx, w.length);
        if (v !== null) {
          out[key] = v;
          return;
        }
      }
    }
  }
  scan(["支撑", "下沿", "跌破"], "sup");
  scan(["阻力", "上沿", "突破"], "res");
  return out;
}

/* ================= 行情接口 ================= */
function feedKind(symbol: string): { type: "hl"; coin: string } | { type: "binance"; symbol: string } {
  const s = symbol.toUpperCase();
  if (s.indexOf("XYZ:") === 0) return { type: "hl", coin: "xyz:" + s.slice(4) };
  const um = s.match(/^([A-Z0-9]{2,15})-USDC$/);
  if (um && um[1]) return { type: "hl", coin: um[1] };
  const base = s.replace(/USDT$|USD$|PERP$/, "");
  if (STOCK.indexOf(base) >= 0 || base === "SPCX") return { type: "hl", coin: "xyz:" + base };
  return { type: "binance", symbol: s.indexOf("USDT") > 0 ? s : base + "USDT" };
}
const sleep = (ms: number): Promise<void> =>
  new Promise((r) => setTimeout(r, ms));

/* 带退避的重试：网络错误 / 超时 / 5xx 这类 transient 失败多试几次，间隔
   递增（约 0.7s、1.4s…）；4xx 是确定性失败（标的不存在等），不重试、
   直接抛，让上层区分「找不到」与「接口暂时无响应」。 */
export async function withRetry<T>(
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
        await sleep(baseMs * (i + 1) + Math.floor(Math.random() * 250));
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

function fetchJSON<T>(url: string, opts?: RequestInit): Promise<T> {
  return withRetry(() =>
    fetch(url, opts).then((r) => {
      if (!r.ok) throw new Error("http " + r.status);
      return r.json() as Promise<T>;
    }),
  );
}
interface HlCandle {
  t: string | number;
  T: string | number;
  o: string;
  h: string;
  l: string;
  c: string;
  v?: string;
}
export function fetchAtrCandles(symbol: string): Promise<Candle[]> {
  const f = feedKind(symbol);
  if (f.type === "hl") {
    const now = Date.now();
    return fetchJSON<HlCandle[]>("https://api.hyperliquid.xyz/info", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "candleSnapshot",
        req: { coin: f.coin, interval: "15m", startTime: now - 22 * 15 * 60000, endTime: now },
      }),
    }).then((rows) =>
      rows.map((r) => ({
        ct: +r.T,
        o: +r.o,
        h: +r.h,
        l: +r.l,
        c: +r.c,
        // 成交量：信号监控拐点因子的量能分量要用；接口没给量时留 undefined，
        // 因子里按「无量数据」处理，不拿 0 冒充。
        v: r.v !== undefined && r.v !== null && r.v !== "" && +r.v > 0 ? +r.v : undefined,
      })),
    );
  }
  const url = "https://fapi.binance.com/fapi/v1/klines?symbol=" + encodeURIComponent(f.symbol) + "&interval=15m&limit=22";
  return fetchJSON<unknown[][]>(url)
    .catch(() =>
      fetchJSON<unknown[][]>(
        "https://api.binance.com/api/v3/klines?symbol=" + encodeURIComponent(f.symbol) + "&interval=15m&limit=22",
      ),
    )
    .then((rows) =>
      rows.map((r) => {
        const vv = Number(r[5]);
        return { ct: Number(r[6]), o: Number(r[1]), h: Number(r[2]), l: Number(r[3]), c: Number(r[4]), v: vv > 0 ? vv : undefined };
      }),
    );
}
/* 拉最近约 20 根已收盘 15 分钟 K 线；内部 fetchAtrCandles 已带退避重试，
   整体上限放宽到 15 秒让重试跑完；全部重试仍拉不到 / 超时就返回空数组，
   静默降级，绝不挡分析（手动分析侧根数不足会明确报错）。 */
export function fetchRecentCandles(symbol: string): Promise<Candle[]> {
  return new Promise<Candle[]>((resolve) => {
    let done = false;
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        resolve([]);
      }
    }, 15000);
    fetchAtrCandles(symbol)
      .then((rows) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        const now = Date.now();
        const closed = rows.filter((r) => r.ct < now && r.c > 0 && r.h >= r.l && r.l > 0).slice(-20);
        resolve(closed);
      })
      .catch(() => {
        if (!done) {
          done = true;
          clearTimeout(timer);
          resolve([]);
        }
      });
  });
}

/* 拉实时现价：只拉这一个标的，不拉全市场。
   旧写法用 allMids 把整个板块成千上万个标的的价格表整张下载、只取其中
   一个——盯几个标的就整张拉几遍。现在改用单标的 l2Book（只带 coin 参数、
   只回这一个标的的订单簿）：现价取最优买价与最优卖价的中间价——allMids
   给的本来就是中间价，口径不变、数值定义不变，只是拉取范围从全市场缩
   到这一个标的；不活跃标的盘口是实时挂单、不会拿几分钟前的成交价冒充
   现价。单边盘口只有一侧时用那一侧的价；两侧都没有才返回 null。单次
   尝试带 4 秒超时、网络/超时/5xx 交给 withRetry 退避重试（postInfo
   内置）；未知标的接口直接报错、重试后仍失败才返回 null，绝不编造
   价格、绝不拿旧价冒充现价。币安兜底的标的本来就是单标的 ticker 接口，
   口径不变。 */
export function fetchLivePrice(symbol: string): Promise<number | null> {
  const f = feedKind(symbol);
  if (f.type === "hl") {
    return postInfo<{ levels?: unknown } | null>({ type: "l2Book", coin: f.coin }, 4000)
      .then((j) => {
        const lv = j?.levels;
        if (!Array.isArray(lv) || !Array.isArray(lv[0]) || !Array.isArray(lv[1])) return null;
        const topPx = (side: unknown[]): number => {
          const first = side[0] as { px?: unknown } | undefined;
          const v = parseFloat(String(first?.px ?? ""));
          return v > 0 ? v : 0;
        };
        const bid = topPx(lv[0] as unknown[]);
        const ask = topPx(lv[1] as unknown[]);
        if (bid > 0 && ask > 0) return (bid + ask) / 2;
        return bid > 0 ? bid : ask > 0 ? ask : null;
      })
      .catch(() => null);
  }
  const attemptOnce = (): Promise<number | null> =>
    new Promise<number | null>((resolve, reject) => {
      let done = false;
      const timer = setTimeout(() => {
        if (!done) {
          done = true;
          reject(new Error("timeout"));
        }
      }, 4000);
      const finish = (v: number | null) => {
        if (!done) {
          done = true;
          clearTimeout(timer);
          resolve(v);
        }
      };
      const fail = (e: unknown) => {
        if (!done) {
          done = true;
          clearTimeout(timer);
          reject(e instanceof Error ? e : new Error(String(e)));
        }
      };
      fetch("https://fapi.binance.com/fapi/v1/ticker/price?symbol=" + encodeURIComponent(f.symbol))
        .then((r) => {
          if (!r.ok) throw new Error("http " + r.status);
          return r.json() as Promise<{ price?: string }>;
        })
        .then((j) => {
          const v = parseFloat(String(j.price ?? ""));
          finish(v > 0 ? v : null);
        })
        .catch(fail);
    });
  return withRetry(attemptOnce).catch(() => null);
}

/* ================= 标的规范名 / 最大杠杆 / 真实费率 / 支撑阻力推导 =================
   全部来自 Hyperliquid 公开接口（api.hyperliquid.xyz/info），拉不到就如实返回 null，
   不编造、不写死。 */
function postInfo<T>(body: unknown, ms: number): Promise<T> {
  return withRetry(() => postInfoOnce<T>(body, ms));
}

function postInfoOnce<T>(body: unknown, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let done = false;
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        reject(new Error("timeout"));
      }
    }, ms);
    fetch("https://api.hyperliquid.xyz/info", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
      .then((r) => {
        if (!r.ok) throw new Error("http " + r.status);
        return r.json() as Promise<T>;
      })
      .then((j) => {
        if (!done) {
          done = true;
          clearTimeout(timer);
          resolve(j);
        }
      })
      .catch((e: unknown) => {
        if (!done) {
          done = true;
          clearTimeout(timer);
          reject(e instanceof Error ? e : new Error(String(e)));
        }
      });
  });
}

interface HlMetaAsset {
  name?: unknown;
  maxLeverage?: unknown;
}
const metaCache = new Map<string, Promise<HlMetaAsset[] | null>>();
function metaUniverseCached(dex: string): Promise<HlMetaAsset[] | null> {
  const hit = metaCache.get(dex);
  if (hit) return hit;
  const body = dex ? { type: "meta", dex } : { type: "meta" };
  const p = postInfo<{ universe?: HlMetaAsset[] }>(body, 5000)
    .then((j) => (j && Array.isArray(j.universe) ? j.universe : null))
    .catch(() => null)
    .then((u) => {
      if (!u) metaCache.delete(dex); // 失败不缓存，下次再试
      return u;
    });
  metaCache.set(dex, p);
  return p;
}

/* 名字→资产索引表：meta 列表到手后按大写名建一次表，之后按名字一次
   查到，不再逐个比对。索引用 WeakMap 挂在列表数组本身上：列表是缓存
   里同一份数组就复用同一张表，列表换了新数组旧表自动失效重建，查到
   的仍是刚拉回的最新列表内容。同名多条时保留第一条（与逐个比对时
   命中第一条的口径一致）。 */
const metaIndexCache = new WeakMap<HlMetaAsset[], Map<string, HlMetaAsset>>();
function metaIndex(u: HlMetaAsset[]): Map<string, HlMetaAsset> {
  let idx = metaIndexCache.get(u);
  if (!idx) {
    idx = new Map();
    for (const a of u) {
      const k = String(a.name ?? "").toUpperCase();
      if (k && !idx.has(k)) idx.set(k, a);
    }
    metaIndexCache.set(u, idx);
  }
  return idx;
}

export interface SymbolResolution {
  canonical: string; // 交易所返回的官方标识，如 xyz:GOOGL / BTC
  maxLeverage: number | null;
  dex: "main" | "xyz" | "binance";
}
export type ResolveResult =
  | { status: "found"; info: SymbolResolution }
  | { status: "notfound" }
  | { status: "unknown" };

/* 把手填的标的名解析成交易所规范名 + 最大杠杆：
   先查 Hyperliquid 主板块 meta，再查 xyz 板块 meta（股票永续），两边都查过且都没有、
   币安也拉不到价 → notfound；接口本身没响应 → unknown（不冒充找不到）。 */
export async function resolveSymbol(symbolRaw: string): Promise<ResolveResult> {
  const raw = (symbolRaw || "").trim().toUpperCase();
  if (!raw) return { status: "unknown" };
  let base = raw;
  let hintXyz = false;
  if (base.indexOf("XYZ:") === 0) {
    base = base.slice(4);
    hintXyz = true;
  }
  base = base
    .replace(/[-/]?USDT$/, "")
    .replace(/[-/]?USDC$/, "")
    .replace(/[-/]?PERP$/, "")
    .replace(/[-/]USD$/, "");
  if (!base) return { status: "unknown" };
  if (STOCK.indexOf(base) >= 0 || base === "SPCX") hintXyz = true;
  const [mainU, xyzU] = await Promise.all([metaUniverseCached(""), metaUniverseCached("xyz")]);
  const findIn = (u: HlMetaAsset[] | null, name: string): HlMetaAsset | null => {
    if (!u) return null;
    return metaIndex(u).get(name) ?? null;
  };
  const tryDex = (dex: "main" | "xyz"): SymbolResolution | null => {
    const a = findIn(dex === "main" ? mainU : xyzU, dex === "main" ? base : "XYZ:" + base);
    if (!a) return null;
    const ml = typeof a.maxLeverage === "number" ? a.maxLeverage : parseFloat(String(a.maxLeverage ?? ""));
    return { canonical: String(a.name), maxLeverage: ml > 0 ? ml : null, dex };
  };
  const first = hintXyz ? tryDex("xyz") : tryDex("main");
  if (first) return { status: "found", info: first };
  const second = hintXyz ? tryDex("main") : tryDex("xyz");
  if (second) return { status: "found", info: second };
  if (mainU && xyzU) {
    const p = await fetchLivePrice(raw).catch(() => null);
    if (p && p > 0) return { status: "found", info: { canonical: base + "USDT", maxLeverage: null, dex: "binance" } };
    return { status: "notfound" };
  }
  return { status: "unknown" };
}

/* 拉当前真实 taker 费率（%）：Hyperliquid userFees 接口对零地址返回基础等级费率表，
   cross 字段即 taker 费率（小数），随交易所费率表变动而变动；不写死任何数字。
   拉不到返回 null，界面提示手填。 */
export function fetchTakerFeePct(): Promise<number | null> {
  return postInfo<{ feeSchedule?: { cross?: unknown }; activeReferralDiscount?: unknown }>(
    { type: "userFees", user: "0x0000000000000000000000000000000000000000" },
    4000,
  )
    .then((j) => {
      const t = parseFloat(String(j?.feeSchedule?.cross ?? ""));
      if (!(t > 0)) return null;
      const disc = parseFloat(String(j?.activeReferralDiscount ?? "0")) || 0;
      return t * (1 - clamp(disc, 0, 0.9)) * 100;
    })
    .catch(() => null);
}

export interface MarketStats {
  fundingPct: number; // 当前资金费率 %（Hyperliquid 每小时结算一次；可为负）
  dayVolumeUsd: number; // 24 小时名义成交量（USDC）
  openInterestUsd: number; // 合约持仓量（USDC 名义值 = 持仓数量 × 标记价）
}

/* 拉合约资费数据：资金费率 / 24 小时成交量 / 合约持仓量。
   Hyperliquid metaAndAssetCtxs 一次返回全板块的 assetCtx：funding（每小时费率，
   小数）、dayNtlVlm（24h 名义成交量，本身就是 USDC）、openInterest（基础币数量，
   乘标记价 markPx 才是截图里那种 USDC 名义持仓量）。拉不到 / 标的不在该板块 /
   字段不全 → 返回 null，界面明确提示、不编造。币安标的没有这组 Hyperliquid
   数据，同样返回 null。 */
export function fetchMarketStats(symbol: string): Promise<MarketStats | null> {
  const f = feedKind(symbol);
  if (f.type !== "hl") return Promise.resolve(null);
  const isXyz = f.coin.indexOf("xyz:") === 0;
  const body: { type: string; dex?: string } = { type: "metaAndAssetCtxs" };
  if (isXyz) body.dex = "xyz";
  return postInfo<[{ universe?: HlMetaAsset[] }, Record<string, unknown>[]]>(body, 5000)
    .then((j) => {
      if (!Array.isArray(j) || !j[0] || !Array.isArray(j[0].universe) || !Array.isArray(j[1])) return null;
      const universe = j[0].universe;
      const ctxs = j[1];
      let idx = -1;
      for (let i = 0; i < universe.length; i++) {
        if (String(universe[i]?.name ?? "") === f.coin) {
          idx = i;
          break;
        }
      }
      if (idx < 0) return null;
      const c = ctxs[idx];
      if (!c) return null;
      const funding = parseFloat(String(c.funding ?? ""));
      const dayNtlVlm = parseFloat(String(c.dayNtlVlm ?? ""));
      const oi = parseFloat(String(c.openInterest ?? ""));
      const markPx = parseFloat(String(c.markPx ?? ""));
      if (!isFinite(funding) || !(dayNtlVlm >= 0) || !(oi >= 0) || !(markPx > 0)) return null;
      return {
        fundingPct: funding * 100,
        dayVolumeUsd: dayNtlVlm,
        openInterestUsd: oi * markPx,
      };
    })
    .catch(() => null);
}

export interface OrderBookLevel {
  px: number;
  sz: number; // 该档挂单量（基础币数量）
}
export interface OrderBook {
  bids: OrderBookLevel[]; // 买盘（接口返回的可见档位，近价在前）
  asks: OrderBookLevel[]; // 卖盘（接口返回的可见档位，近价在前）
}

/* 拉 Hyperliquid 订单簿快照（l2Book）：「盘口流动性」概率因子用，分析那一刻
   现拉、不缓存。返回 levels[0]=买盘、levels[1]=卖盘（每档 px/sz 都是字符串）。
   币种名按 Hyperliquid 口径推导（xyz: 股票永续带前缀、XXX-USDC 取基础名、
   其余用基础名查主盘）——不走 feedKind 的币安兜底路由：BTC/ETH 这类主盘
   币种在 feedKind 里归币安，但订单簿只认 Hyperliquid 的。拉不到 / 标的不在
   Hyperliquid（接口对未知币种直接报错）/ 档位为空 → 返回 null，因子里按
   「无数据、未计入」处理，绝不阻塞或报错打断分析。 */
export function fetchOrderBook(symbol: string): Promise<OrderBook | null> {
  const s = (symbol || "").toUpperCase();
  let coin: string;
  if (s.indexOf("XYZ:") === 0) {
    coin = "xyz:" + s.slice(4);
  } else {
    const um = s.match(/^([A-Z0-9]{2,15})-USDC$/);
    const base = um && um[1] ? um[1] : s.replace(/USDT$|USD$|PERP$/, "");
    coin = STOCK.indexOf(base) >= 0 || base === "SPCX" ? "xyz:" + base : base;
  }
  if (!coin) return Promise.resolve(null);
  return postInfo<{ levels?: unknown }>(
    { type: "l2Book", coin },
    4000,
  )
    .then((j) => {
      const lv = j?.levels;
      if (!Array.isArray(lv) || !Array.isArray(lv[0]) || !Array.isArray(lv[1])) return null;
      const parseSide = (side: unknown[]): OrderBookLevel[] => {
        const out: OrderBookLevel[] = [];
        side.forEach((raw) => {
          const o = raw as { px?: unknown; sz?: unknown };
          const px = parseFloat(String(o?.px ?? ""));
          const sz = parseFloat(String(o?.sz ?? ""));
          if (px > 0 && sz > 0) out.push({ px, sz });
        });
        return out;
      };
      const bids = parseSide(lv[0] as unknown[]);
      const asks = parseSide(lv[1] as unknown[]);
      if (!bids.length && !asks.length) return null;
      return { bids, asks };
    })
    .catch(() => null);
}

/* 支撑/阻力推导（与 analyzeCore 内部 derivedSup/derivedRes 同一口径）：
   最近约 20 根已收盘 15 分钟 K 线里，现价下方的最低点 = 支撑，现价上方的最高点 = 阻力。 */
export function deriveLevels(
  candles: Candle[],
  cur: number,
): { sup: number | null; res: number | null } {
  let sup: number | null = null,
    res: number | null = null;
  (candles || []).forEach((r) => {
    if (r.l > 0 && r.l < cur && (sup === null || r.l < sup)) sup = r.l;
    if (r.h > 0 && r.h > cur && (res === null || r.h > res)) res = r.h;
  });
  return { sup, res };
}

/* ================= 开单分析（doAnalyze 移植） ================= */
export interface AnalyzeInput {
  symbol: string;
  dir: Dir;
  cur: number;
  margin: number;
  maxLoss: number;
  lev: number;
  sup: number | null;
  res: number | null;
  atrPct: number;
  feePct: number;
  feeLabel: string;
  holdC: number;
  userNote: string;
  supFromNote: boolean;
  resFromNote: boolean;
  noteSup: number | null;
  noteRes: number | null;
  manualSupport: boolean;
  manualResist: boolean;
  noteSourceLabel: string; // 「来自旁聊补充」
  termEvents: TermEvent[];
  polyFactor: number;
  // Polymarket 这次到底有没有拉到数据：ok=false 时 polyFactor 恒为 1 且因子拆解里
  // 明确标注「无数据、未计入」，不许静默拿 1 冒充算过。
  polyOk?: boolean;
  polyUsed?: number;
  polySignal?: number;
  // 订单簿快照（分析那一刻现拉的 Hyperliquid l2Book）：「盘口流动性」因子用；
  // null = 没拉到，这一项不计入、不报错。
  book?: OrderBook | null;
  candles: Candle[];
  time: number;
  // 用户自己定的挂单价（手动挂单价框）：给了且可交易时，最终生效价用它，
  // 推荐价（距现价 2 倍波幅内、距离惩罚后评分最小那档）仍照常算出、
  // 放在输出的 best 里供对比；手动价不受距离上限与惩罚影响。
  manualEntry?: number | null;
  // 每周回测校准权重（按因子名取，如 { "信号监控拐点": 0.9 }）：只缩放
  // 各因子倍数的修正幅度（mult' = 1 + w×(mult−1)），不改因子公式与
  // 含义；缺失/未传时全部按 1 处理，结果与未校准时逐值一致。基础概率
  // 是先验本身，不设权重；概率上下限 1%/85% 不变。
  factorWeights?: Record<string, number>;
}
/* 概率因子拆解的一项：被止损概率不是写死的数，而是
   基础概率（带漂移首达模型）依次乘上各因子的倍数算出来的。
   counted=false 表示这个因子这次没有数据、没有计入（倍数恒按 1 处理，
   但界面必须明示「无数据、未计入」，不许静默用默认值充数）。 */
export interface FactorItem {
  name: string;
  mult: number | null; // 修正倍数（基础概率项为 null，看 value）
  value: string; // 展示值（如基础概率的百分比、后验分布）
  note: string; // 数值来源/口径说明（含快照时间等出处）
  counted: boolean;
}
export interface CandEval {
  factors: FactorItem[];
  stop: number;
  stopNote: string;
  stopDistPct: number;
  stopAmount: number;
  qty: number;
  needMargin: number;
  feeAmt: number;
  pBase: number;
  kDrift: number; // 首达模型总漂移（关键位漂移 + K 线动量），因子拆解展示用
  momK: number; // 其中 K 线动量部分
  factor: number;
  factorNote: string;
  valid: boolean;
  chartStop: number;
  chartStopDist: number;
  chartStopNote: string;
  origEntry: number; // 硬上限调整前的原始候选价（未调整时与最终挂单价相同）
  entryAdjusted: boolean; // 挂单价是否因最多亏硬上限向止损方向移过（只在针尖区内移、仍能接针）
  stopPulledIn: boolean; // 止损是否因最多亏硬上限从图表止损向挂单价方向收过（不越针尖区外沿）
  pStop: number;
  expLoss: number;
  /* 距现价的距离（倍波幅，|entry − cur| / atrAbs，entry 为硬上限调整后
     的最终挂单价）与距离惩罚后评分（2026-12-19 用户报修「挂单价离当前
     价格太远」后新增）：score = |expLoss| × (1 + 0.3 × distAtr)，即每远
     1 倍波幅评分 ×1.3。只参与推荐价比选与候选列表排序/展示，expLoss
     本身的计算与展示数值不变。 */
  distAtr: number;
  score: number;
  silent: number;
}
export interface Candidate {
  entry: number;
  label: string;
  r: CandEval;
}
export interface Analysis {
  symbol: string;
  dir: Dir;
  entry: number;
  stop: number;
  margin: number;
  lev: number;
  notional: number;
  stopAmount: number;
  pStop: number;
  sup: number | null;
  res: number | null;
  atrAbs: number;
  atrPct: number;
  bePrice: number;
  cur: number;
  termFactor: number;
  holdC: number;
  feePct: number;
  feeLabel: string;
  qty: number;
  needMargin: number;
  maxLoss: number;
  time: number;
  userNote: string;
  supFromNote: boolean;
  resFromNote: boolean;
}
export interface AnalyzeOutput {
  analysis: Analysis;
  candidates: Candidate[]; // 按距离惩罚后评分从低到高（无效档排最后）
  best: Candidate; // 推荐价（距现价 2 倍波幅内、距离惩罚后评分最小那档）
  eff: Candidate; // 最终生效价：有可交易的手动价时是手动价那档，否则就是 best
  manual: Candidate | null; // 手动价那档（命中候选档时就是候选档本身，否则是按同口径现算的一档）
  curCand: Candidate;
  resultText: string;
}

export function analyzeCore(inp: AnalyzeInput): AnalyzeOutput | { error: string } {
  const symbol = inp.symbol;
  const dir = inp.dir;
  const cur = inp.cur;
  const margin = inp.margin;
  const maxLoss = inp.maxLoss;
  const lev = inp.lev;
  /* 投入 / 最多亏 / 杠杆只认调用方传入的用户实际填写值（手动分析＝
     分析那一刻表单里的值、自动分析＝布防时存下的表单快照），全引擎
     的数量、保证金、止损金额都由这三个数推导：缺失或非法时直接
     报错，绝不拿示例数、默认值或任何固定数顶替计算（2026-12-10
     用户定版：「最多亏五百」只是举例，逻辑必须按每次实际填的最多
     亏算，保证金同理）。 */
  if (!(margin > 0) || !(maxLoss > 0) || !(lev >= 1)) {
    return {
      error:
        "投入金额、最多亏或杠杆没有有效值：这三个数只按你实际填的算、没有默认值可顶替，请填好再分析。",
    };
  }
  let sup = inp.sup;
  let res = inp.res;
  const atrPct = inp.atrPct;
  const feePct = inp.feePct;
  const holdC = inp.holdC;
  const candles = inp.candles;
  const termEvents = inp.termEvents;
  const polyFactor = inp.polyFactor;
  const userNote = inp.userNote;
  const noteLevels = { sup: inp.noteSup, res: inp.noteRes };
  let supFromNote = inp.supFromNote;
  let resFromNote = inp.resFromNote;
  const noteSrc = inp.noteSourceLabel;

  /* 回测校准权重（2026-12-06 用户定版）：每周回测按历史命中率调整各
     因子权重，引擎只多一层缩放——mult' = 1 + w×(mult−1)，只缩放修正
     幅度，不改任何因子的公式与含义；基础概率是先验本身、不设权重；
     概率上下限 1%/85% 不变。权重在每个原始倍数的定义点就地应用，pStop
     计算与因子拆解显示天然一致。权重缺失/非法一律按 1，全部为 1 时
     结果与未校准时逐值一致。 */
  const calibW = (name: string): number => {
    const w = inp.factorWeights?.[name];
    return typeof w === "number" && Number.isFinite(w) ? clamp(w, 0.25, 2.0) : 1;
  };
  const calib = (mult: number, name: string): number => 1 + calibW(name) * (mult - 1);
  // 因子拆解注脚：该因子这次计入且权重不为 1 时，在 note 末尾标明。
  const wNote = (name: string, counted: boolean): string => {
    if (!counted) return "";
    // 贝叶斯 v1：权重是 Beta 后验均值映射（w = 1 + (θ − 0.5)，先验
    // 强度 20），注脚带 θ 的 95% 可信区间，样本越少区间越宽、不装精确。
    const fb = factorBeta(calibW(name));
    return (
      "；贝叶斯 v1 因子权重 ×" +
      calibW(name).toFixed(3) +
      "（命中率后验 θ=" +
      fb.theta.toFixed(2) +
      "，95% 可信区间 " +
      fb.lo.toFixed(2) +
      "–" +
      fb.hi.toFixed(2) +
      "）"
    );
  };

  // 优先级：手动填的字段 > 旁聊补充价位 > 自动值。补充只补手动没填的关键位；手动已填则以手动为准。
  if (noteLevels.sup !== null && !inp.manualSupport) {
    sup = noteLevels.sup;
    supFromNote = true;
  }
  if (noteLevels.res !== null && !inp.manualResist) {
    res = noteLevels.res;
    resFromNote = true;
  }
  // 近期高低点自动推导：最近约 20 根已收盘 15 分钟 K 线里、现价下方的最低点当支撑，现价上方的最高点当阻力
  const derivedLevels = deriveLevels(candles, cur);
  const derivedSup = derivedLevels.sup;
  const derivedRes = derivedLevels.res;

  const s = dir === "long" ? 1 : -1;
  const atrAbs = (cur * atrPct) / 100;

  /* ----- 图形结构位（全部由最近约 20 根 15 分钟 K 线自动算，不用手填）----- */
  const rowsC = (candles || []).filter((r) => r.c > 0 && r.h >= r.l && r.l > 0);
  const pivHis: { v: number; i: number }[] = [],
    pivLos: { v: number; i: number }[] = [];
  for (let pi = 1; pi < rowsC.length - 1; pi++) {
    const row = rowsC[pi] as Candle;
    const prev = rowsC[pi - 1] as Candle;
    const next = rowsC[pi + 1] as Candle;
    if (row.h >= prev.h && row.h >= next.h) pivHis.push({ v: row.h, i: pi });
    if (row.l <= prev.l && row.l <= next.l) pivLos.push({ v: row.l, i: pi });
  }
  if (rowsC.length >= 3) {
    let gHi: number | null = null,
      gLo: number | null = null,
      gHiI = -1,
      gLoI = -1;
    rowsC.forEach((r, ix) => {
      if (gHi === null || r.h > gHi) {
        gHi = r.h;
        gHiI = ix;
      }
      if (gLo === null || r.l < gLo) {
        gLo = r.l;
        gLoI = ix;
      }
    });
    if (gHi !== null && !pivHis.some((p) => p.i === gHiI)) pivHis.push({ v: gHi, i: gHiI });
    if (gLo !== null && !pivLos.some((p) => p.i === gLoI)) pivLos.push({ v: gLo, i: gLoI });
  }
  let boxHi: number | null = null,
    boxLo: number | null = null,
    boxMid: number | null = null;
  if (rowsC.length >= 6) {
    const bx = rowsC.slice(-13);
    bx.forEach((r) => {
      if (boxHi === null || r.h > boxHi) boxHi = r.h;
      if (boxLo === null || r.l < boxLo) boxLo = r.l;
    });
    if (boxHi !== null && boxLo !== null && boxHi > boxLo) boxMid = (boxHi + boxLo) / 2;
    else {
      boxHi = boxLo = null;
    }
  }
  function maOf(k: number): number | null {
    if (rowsC.length < k) return null;
    let sm = 0;
    for (let mi = rowsC.length - k; mi < rowsC.length; mi++) sm += (rowsC[mi] as Candle).c;
    return sm / k;
  }
  const ma10 = maOf(10),
    ma20 = maOf(20);
  let typAvg: number | null = null;
  if (rowsC.length >= 5) {
    let tSm = 0;
    rowsC.slice(-20).forEach((r) => {
      tSm += (r.h + r.l + r.c) / 3;
    });
    typAvg = tSm / Math.min(20, rowsC.length);
  }
  const fibLeg: { lo: number; hi: number; range: number } | null = (function (): {
    lo: number;
    hi: number;
    range: number;
  } | null {
    if (rowsC.length < 4 || !(atrAbs > 0)) return null;
    let best: { lo: number; hi: number; range: number } | null = null;
    if (dir === "long") {
      pivLos.forEach((L) => {
        pivHis.forEach((H) => {
          if (H.i > L.i) {
            const rg = H.v - L.v;
            if (!best || rg > best.range) best = { lo: L.v, hi: H.v, range: rg };
          }
        });
      });
    } else {
      pivHis.forEach((H) => {
        pivLos.forEach((L) => {
          if (L.i > H.i) {
            const rg2 = H.v - L.v;
            if (!best || rg2 > best.range) best = { lo: L.v, hi: H.v, range: rg2 };
          }
        });
      });
    }
    if (best && (best as { range: number }).range >= 1.5 * atrAbs) return best;
    return null;
  })();
  /* 关键位集合（止损取位与概率漂移用） */
  const supLevels: number[] = [],
    resLevels: number[] = [];
  if (sup) supLevels.push(sup);
  if (derivedSup) supLevels.push(derivedSup);
  pivLos.forEach((p) => {
    supLevels.push(p.v);
  });
  if (boxLo) supLevels.push(boxLo);
  if (boxMid) {
    supLevels.push(boxMid);
    resLevels.push(boxMid);
  }
  if (fibLeg) supLevels.push(fibLeg.lo);
  if (res) resLevels.push(res);
  if (derivedRes) resLevels.push(derivedRes);
  pivHis.forEach((p) => {
    resLevels.push(p.v);
  });
  if (boxHi) resLevels.push(boxHi);
  if (fibLeg) resLevels.push(fibLeg.hi);
  if (ma10) {
    supLevels.push(ma10);
    resLevels.push(ma10);
  }
  if (ma20) {
    supLevels.push(ma20);
    resLevels.push(ma20);
  }
  if (typAvg) {
    supLevels.push(typAvg);
    resLevels.push(typAvg);
  }

  /* ----- K 线形态证据（《日本蜡烛图技术》口径）----- */
  let patFactor = 1,
    momK = 0;
  let patOk = false; // 这次有没有足够的 K 线数据算形态（没有就在拆解里明示未计入）
  const patNotes: string[] = []; // 识别到的形态名，逐项写进因子拆解
  (function () {
    const rows = (candles || []).filter((r) => r.c > 0 && r.h >= r.l && r.l > 0);
    if (rows.length < 3 || !(atrAbs > 0)) return;
    patOk = true;
    const w = rows.slice(-6);
    if (w.length >= 3) {
      const first = w[0] as Candle;
      const lastW = w[w.length - 1] as Candle;
      const driftPerBar = (lastW.c - first.c) / ((w.length - 1) * atrAbs);
      momK = clamp(s * driftPerBar, -0.12, 0.12);
    }
    const n = rows.length;
    const last = rows[n - 1] as Candle,
      prev = rows[n - 2] as Candle,
      prev2 = rows[n - 3] as Candle;
    function body(r: Candle): number {
      return r.o > 0 ? r.c - r.o : 0;
    }
    const nearSup = derivedSup !== null && Math.abs(last.c - derivedSup) <= 1.2 * atrAbs;
    const nearRes = derivedRes !== null && Math.abs(last.c - derivedRes) <= 1.2 * atrAbs;
    let lr = 1;
    if (last.o > 0 && prev.o > 0) {
      const bL = body(last),
        bP = body(prev);
      if (bP > 0 && bL < 0 && last.c < prev.o && last.o > prev.c) {
        lr *= dir === "long" ? 1.45 : 0.72; // 看跌吞没
        patNotes.push("看跌吞没");
      }
      if (bP < 0 && bL > 0 && last.c > prev.o && last.o < prev.c) {
        lr *= dir === "long" ? 0.72 : 1.45; // 看涨吞没
        patNotes.push("看涨吞没");
      }
      const rg = Math.max(last.h - last.l, 1e-12),
        ab = Math.abs(bL);
      const upW = last.h - Math.max(last.o, last.c),
        dnW = Math.min(last.o, last.c) - last.l;
      if (ab <= 0.35 * rg && dnW >= 2 * ab && dnW >= 0.6 * rg && nearSup) {
        lr *= dir === "long" ? 0.78 : 1.28; // 支撑附近长下影
        patNotes.push("支撑附近长下影线（锤子倾向）");
      }
      if (ab <= 0.35 * rg && upW >= 2 * ab && upW >= 0.6 * rg && nearRes) {
        lr *= dir === "long" ? 1.28 : 0.78; // 阻力附近长上影
        patNotes.push("阻力附近长上影线（射击之星倾向）");
      }
      if (prev2.o > 0) {
        const bs = [body(prev2), bP, bL];
        if (bs.every((x) => x > 0.25 * atrAbs)) {
          lr *= dir === "long" ? 0.85 : 1.18; // 三连阳实体
          patNotes.push("三连阳实体");
        }
        if (bs.every((x) => x < -0.25 * atrAbs)) {
          lr *= dir === "long" ? 1.18 : 0.85; // 三连阴实体
          patNotes.push("三连阴实体");
        }
      }
    }
    patFactor = calib(clamp(lr, 0.78, 1.3), "K 线形态（《日本蜡烛图技术》）");
  })();

  /* ----- 信号监控拐点后验（贝叶斯 v1，2026-12-12 用户令）-----
     旧口径把深度/企稳/确认/量能按 30/25/30/15 加权合成概率——权重是
     拍的，用户明确否掉。现口径与监控触发同一份信念：最近 20 根已收盘
     15 分钟 K 线构造候选段，五特征（段幅度/ATR、极值后根数、确认根
     反向收幅度/ATR、确认量比、极值距关键位/ATR）经朴素贝叶斯分箱
     似然比 + Platt 校准算后验 P(真拐点|特征)，参数由 45 天全回放
     离线估计（见 bayes.ts）。监控在后验 ≥ τ=0.62 时触发；本因子在
     点「分析」时按当前 K 线现算双向后验、不等窗口。候选门同监控：
     段幅度 <0.5 ATR 或极值后 >10 根或价格已跑远时，该方向不算候选
     段、后验按先验 π 计（无证据更新，不硬凑）。净信号 ＝ 反方向后验
     − 本方向后验，倍数 ＝ 1 ＋ 净信号×0.12，封顶 [0.90, 1.10]（因子
     尺度不变、仍受 Beta 后验权重缩放，不主导结果、不单独定方向）。
     K 线不足 14 根时无数据、不计入。 */
  interface TpSide {
    prob: number; // 0..1 贝叶斯后验 P(真拐点|五特征)；非候选段 = 先验 π
    candidate: boolean; // 是否满足候选门（段幅度/极值后根数/未跑远）
    features: (number | null)[]; // 五特征原值，拆解展示用
    moveAtr: number; // 段幅度（倍波幅）
    barsAfter: number; // 极值之后已收盘 K 线根数
    extreme: number; // 谷底 / 峰顶价
    volRatio: number | null;
    nearLevel: boolean; // 极值贴着信号监控口径的支撑/阻力（辅助证据）
    triggered: boolean; // 后验 ≥ τ（监控触发线，不含时间窗口门控）
    confirmKind: string;
  }
  let tpOk = false;
  let tpLong: TpSide | null = null; // 底部拐点（对做多有利）
  let tpShort: TpSide | null = null; // 顶部拐点（对做空有利）
  (function () {
    const rows = rowsC;
    if (rows.length < 14 || !(atrAbs > 0)) return;
    const seg = rows.slice(-20);
    const prior = rows.slice(0, rows.length - seg.length);
    const last = seg[seg.length - 1] as Candle;
    const prev = seg[seg.length - 2] as Candle;
    const volOf = (r: Candle): number | null => (typeof r.v === "number" && r.v > 0 ? r.v : null);
    const lastVol = volOf(last);
    const mkSide = (isBottom: boolean): TpSide => {
      // 波段起点：底部看全段最高点（其后最低点为谷底），顶部镜像
      let startI = 0;
      let startV = isBottom ? (seg[0] as Candle).h : (seg[0] as Candle).l;
      for (let i = 1; i < seg.length; i++) {
        const r = seg[i] as Candle;
        const v = isBottom ? r.h : r.l;
        if (isBottom ? v > startV : v < startV) {
          startV = v;
          startI = i;
        }
      }
      let extI = startI;
      let extV = isBottom ? (seg[startI] as Candle).l : (seg[startI] as Candle).h;
      for (let i = startI + 1; i < seg.length; i++) {
        const r = seg[i] as Candle;
        const v = isBottom ? r.l : r.h;
        if (isBottom ? v < extV : v > extV) {
          extV = v;
          extI = i;
        }
      }
      const moveAtr = Math.abs(startV - extV) / atrAbs;
      const barsAfter = seg.length - 1 - extI;
      const strong = isBottom ? last.c > prev.h : last.c < prev.l;
      const priceConf = isBottom
        ? cur >= extV + 0.4 * atrAbs && last.c > last.o
        : cur <= extV - 0.4 * atrAbs && last.c < last.o;
      let confirmKind = isBottom ? "现价仍压在谷底一带，尚无反弹确认" : "现价仍顶在峰顶一带，尚无回落确认";
      if (strong) {
        confirmKind = isBottom ? "最近一根收盘高于前一根高点（强确认）" : "最近一根收盘低于前一根低点（强确认）";
      } else if (priceConf) {
        confirmKind = isBottom
          ? "现价已站上谷底 +0.4 倍波幅且最近一根收阳"
          : "现价已跌离峰顶 −0.4 倍波幅且最近一根收阴";
      }
      // 量能：确认根（最近已收盘 K 线）的量 ÷ 这一段（波段起点→极值，含两端）的平均量
      const segVols: number[] = [];
      for (let i = startI; i <= extI; i++) {
        const v = volOf(seg[i] as Candle);
        if (v !== null) segVols.push(v);
      }
      const segAvg = segVols.length ? segVols.reduce((a, b) => a + b, 0) / segVols.length : null;
      const volRatio = segAvg !== null && segAvg > 0 && lastVol !== null ? lastVol / segAvg : null;
      // 关键位距离（x5）：极值距此前摆动低点/高点极值的距离
      let level: number | null = null;
      const pool: number[] = [];
      prior.forEach((r) => pool.push(isBottom ? r.l : r.h));
      for (let i = 0; i < startI; i++) pool.push(isBottom ? (seg[i] as Candle).l : (seg[i] as Candle).h);
      pool.forEach((v) => {
        if (v > 0 && (level === null || (isBottom ? v < level : v > level))) level = v;
      });
      const nearLevel =
        level === null ? true : isBottom ? extV <= level + 0.35 * atrAbs : extV >= level - 0.35 * atrAbs;
      const x3 = isBottom ? (last.c - last.o) / atrAbs : (last.o - last.c) / atrAbs;
      const x5 = level === null ? null : Math.abs(extV - level) / atrAbs;
      const features: (number | null)[] = [moveAtr, barsAfter, x3, volRatio, x5];
      const runaway = isBottom
        ? cur > extV + 1.2 * atrAbs || cur < extV - 0.5 * atrAbs
        : cur < extV - 1.2 * atrAbs || cur > extV + 0.5 * atrAbs;
      const candidate = moveAtr >= 0.5 && barsAfter <= 10 && !runaway;
      const prob = candidate ? inflectionPosterior(features) : BAYES_PRIOR_PI;
      const triggered = candidate && prob >= BAYES_TAU;
      return { prob, candidate, features, moveAtr, barsAfter, extreme: extV, volRatio, nearLevel, triggered, confirmKind };
    };
    tpLong = mkSide(true);
    tpShort = mkSide(false);
    tpOk = true;
  })();

  /* ----- 挂单价比选 ----- */
  const feeTotalPct = feePct * 2;
  const dBe = feeTotalPct; // 价格覆盖双边手续费所需的最小有利波动 %
  const candList: Candidate[] = [];
  const minSep = Math.max(0.2 * atrAbs, cur * 0.0006);
  const maxDistStruct = Math.max(6 * atrAbs, cur * 0.025);
  function addCand(price: number, label: string, maxDist?: number): Candidate | null {
    if (!(price > 0)) return null;
    if (s * (cur - price) < -0.02 * atrAbs) return null; // 只收现价、或比现价更有利的价
    if (Math.abs(cur - price) > (maxDist || 3 * atrAbs)) return null;
    for (let ci = 0; ci < candList.length; ci++) {
      const existing = candList[ci] as Candidate;
      if (Math.abs(existing.entry - price) < minSep) {
        if (existing.label.indexOf(label) < 0) existing.label += " · " + label;
        return existing;
      }
    }
    const c = { entry: price, label } as Candidate;
    candList.push(c);
    return c;
  }
  const curCand = addCand(cur, "现价") as Candidate;
  /* 防插针挂单（2026-12-10 用户定版）：本方向关键位一带的挂单价不再贴在
     关键位内侧（旧口径支撑上方/阻力下方 0.08 倍波幅），改放到关键位外侧
     0.35 倍平均波幅的针尖位置——做多挂在支撑下方、做空挂在阻力上方，
     插针尖端扫到才成交；代价是更难成交，用户已确认接受。对侧关键位
     （做多时的阻力、做空时的支撑）不是本方向的针尖位，维持原贴内侧口径。 */
  if (dir === "long" && sup && sup < cur) addCand(sup - 0.35 * atrAbs, "针尖挂单（支撑 " + fmtP(sup) + " 下方 0.35 倍波幅，插针尖端成交）" + (supFromNote ? "（" + noteSrc + "）" : ""), maxDistStruct);
  if (dir === "short" && res && res > cur) addCand(res + 0.35 * atrAbs, "针尖挂单（阻力 " + fmtP(res) + " 上方 0.35 倍波幅，插针尖端成交）" + (resFromNote ? "（" + noteSrc + "）" : ""), maxDistStruct);
  if (dir === "short" && sup && sup < cur) addCand(sup + 0.08 * atrAbs, "贴支撑 " + fmtP(sup) + " 上方" + (supFromNote ? "（" + noteSrc + "）" : ""));
  if (dir === "long" && res && res > cur) addCand(res - 0.08 * atrAbs, "贴阻力 " + fmtP(res) + " 下方" + (resFromNote ? "（" + noteSrc + "）" : ""));
  if (dir === "long" && derivedSup && derivedSup < cur) addCand(derivedSup - 0.35 * atrAbs, "针尖挂单（自动推导支撑/近期低点 " + fmtP(derivedSup) + " 下方 0.35 倍波幅）", maxDistStruct);
  if (dir === "short" && derivedRes && derivedRes > cur) addCand(derivedRes + 0.35 * atrAbs, "针尖挂单（自动推导阻力/近期高点 " + fmtP(derivedRes) + " 上方 0.35 倍波幅）", maxDistStruct);
  /* 斐波那契回撤 */
  (function () {
    const ratios = [0.236, 0.382, 0.5, 0.618, 0.786];
    const ok: { p: number; r: number }[] = [];
    if (fibLeg) {
      const leg = fibLeg as { lo: number; hi: number; range: number };
      ratios.forEach((r) => {
        const p = dir === "long" ? leg.hi - r * leg.range : leg.lo + r * leg.range;
        if (s * (cur - p) >= -0.02 * atrAbs && Math.abs(cur - p) <= maxDistStruct) ok.push({ p, r });
      });
    }
    if (fibLeg && ok.length >= 2) {
      const leg = fibLeg as { lo: number; hi: number; range: number };
      ok.forEach((o) => {
        addCand(o.p, "斐波那契回撤 " + o.r + "（" + (dir === "long" ? "上涨波段 " : "下跌波段 ") + fmtP(leg.lo) + " → " + fmtP(leg.hi) + "）", maxDistStruct);
      });
    } else {
      [0.382, 0.5, 0.618, 0.786].forEach((r) => {
        const p = dir === "long" ? cur + atrAbs - r * 5 * atrAbs : cur - atrAbs + r * 5 * atrAbs;
        addCand(p, "斐波那契回撤 " + r + "（波段按平均波幅推算）", maxDistStruct);
      });
    }
  })();
  /* 整数关口与半位 */
  (function () {
    const step = cur >= 10000 ? 500 : cur >= 1000 ? 100 : cur >= 100 ? 10 : cur >= 10 ? 1 : cur >= 1 ? 0.1 : 0.01;
    const half = step / 2;
    const i0 = Math.floor((cur - maxDistStruct) / half),
      i1 = Math.ceil((cur + maxDistStruct) / half);
    for (let gi = i0; gi <= i1; gi++) {
      const gv = Math.round(gi * half * 10000) / 10000;
      if (!(gv > 0)) continue;
      const isFull = gi % 2 === 0;
      addCand(gv, isFull ? "整数关口 " + fmtP(gv) : "整数半位 " + fmtP(gv), maxDistStruct);
    }
  })();
  /* 图形位 */
  if (dir === "long") {
    pivHis.forEach((p) => {
      if (p.v < cur) addCand(p.v - 0.35 * atrAbs, "针尖挂单（前高 " + fmtP(p.v) + " 转支撑、下方 0.35 倍波幅）", maxDistStruct);
    });
    pivLos.forEach((p) => {
      if (p.v < cur) addCand(p.v - 0.35 * atrAbs, "针尖挂单（波段低点 " + fmtP(p.v) + " 下方 0.35 倍波幅）", maxDistStruct);
    });
    if (boxLo && boxLo < cur) addCand(boxLo - 0.35 * atrAbs, "针尖挂单（箱体下沿 " + fmtP(boxLo) + " 下方 0.35 倍波幅）", maxDistStruct);
    if (boxMid && boxMid < cur) addCand(boxMid, "箱体中轨 " + fmtP(boxMid), maxDistStruct);
  } else {
    pivLos.forEach((p) => {
      if (p.v > cur) addCand(p.v + 0.35 * atrAbs, "针尖挂单（前低 " + fmtP(p.v) + " 转阻力、上方 0.35 倍波幅）", maxDistStruct);
    });
    pivHis.forEach((p) => {
      if (p.v > cur) addCand(p.v + 0.35 * atrAbs, "针尖挂单（波段高点 " + fmtP(p.v) + " 上方 0.35 倍波幅）", maxDistStruct);
    });
    if (boxHi && boxHi > cur) addCand(boxHi + 0.35 * atrAbs, "针尖挂单（箱体上沿 " + fmtP(boxHi) + " 上方 0.35 倍波幅）", maxDistStruct);
    if (boxMid && boxMid > cur) addCand(boxMid, "箱体中轨 " + fmtP(boxMid), maxDistStruct);
  }
  if (ma10) addCand(ma10, "均线位（10 根收盘均价 " + fmtP(ma10) + "）", maxDistStruct);
  if (ma20) addCand(ma20, "均线位（20 根收盘均价 " + fmtP(ma20) + "）", maxDistStruct);
  if (typAvg) addCand(typAvg, "平均成本位（近 20 根典型价均值 " + fmtP(typAvg) + "）", maxDistStruct);
  /* 波幅档同步放远（2026-12-10 防插针口径）：去掉最近的 0.3 档、补上
     1.8 / 2.5 两档远档，让针尖一带的价在比选里有档可选。 */
  [0.5, 0.8, 1.2, 1.8, 2.5].forEach((k) => {
    addCand(cur - s * k * atrAbs, k + " 倍平均波幅" + (dir === "long" ? "回踩" : "反弹") + "档");
  });

  function evalCand(cand: Candidate, allowEntryAdjust = true): CandEval {
    let entry = cand.entry;
    const origEntry = cand.entry;
    /* 防插针止损（2026-12-10 用户定版，取代旧口径）：图表止损取「开单价
       −1.1 倍平均波幅」与「关键位外侧 0.6 倍平均波幅」两者中更远的一个
       （旧口径外侧只留 0.22 倍波幅，且远出 0.3 倍波幅以上就以「太远、不算
       失效位」否决——止损贴在关键位内侧一带正是被插针打掉的原因）；
       资金止损比图表止损更远时仍取更远的资金止损，这条不变。
       亏损硬上限（2026-12-10 13:42 用户定版，取代 13:17 的只移挂单价版、
       13:12 的缩量版与 13:11「仓位不变、接受超亏」的说法）：最多亏绝
       不能超过，只能调价格——仓位数量与保证金按投入全额开满、不缩量
       （缩量是错版，已废），只调挂单价和止损价两个价。图表止损比资金
       止损更远时，先移止损：止损向挂单价方向收、收到资金止损位为止，
       但不许越过针尖区外沿（有关键位时是关键位外侧 0.6 倍平均波幅那
       条线、无关键位时是挂单价外侧 0.6 倍平均波幅）——挂单价一动不动、
       还钉在针尖位上，插针照样接得住。止损收到外沿仍不够时，才移挂
       单价：止损停在外沿，挂单价向止损方向移、缩短入场到止损的距离，
       使全额仓位的止损金额（价格亏损＋双边手续费）正好等于最多亏：
       名义仓位 N＝投入×杠杆、双边费率 f，做多挂单价＝外沿止损
       ÷(1＋f－最多亏÷N)，做空镜像＝外沿止损÷(1－f＋最多亏÷N)；挂单价
       再移也只在针尖区（关键位外侧 0.6 倍平均波幅以内）里动，不出区、
       仍能接针。手动挂单价是用户自己定的价、系统不移动
       （allowEntryAdjust=false）：只移止损，止损收到针尖区外沿仍超
       最多亏时，这一档不可交易、回退推荐价，绝不靠缩量硬凑。 */
    const atrStop = entry - s * 1.1 * atrAbs;
    let chartStop = atrStop;
    let chartStopNote = "1.1 倍平均波幅（15 分钟）";
    const sideLv = (dir === "long" ? supLevels : resLevels).filter((L) => (dir === "long" ? L < entry : L > entry));
    const stopLv = sideLv.length ? (dir === "long" ? Math.max.apply(null, sideLv) : Math.min.apply(null, sideLv)) : null;
    if (stopLv !== null) {
      const lvStop = stopLv - s * 0.6 * atrAbs;
      if (dir === "long" ? lvStop < atrStop : lvStop > atrStop) {
        chartStop = lvStop;
        chartStopNote = "关键位 " + fmtP(stopLv) + " 外侧 0.6 倍平均波幅（防插针：止损放在关键位外侧、针尖之外，比这个价自己的 1.1 倍平均波幅止损更远，取更远的）";
      } else {
        chartStopNote = "1.1 倍平均波幅（已比关键位 " + fmtP(stopLv) + " 外侧 0.6 倍平均波幅的止损更远，取更远的这个）";
      }
    }
    const chartStopDist = Math.abs(entry - chartStop);
    // 仓位按投入全额开满、不缩量：数量 = 投入金额 × 杠杆 ÷ 挂单价；资金止损由最多亏按全额数量倒逼，只作下限参与比远
    const feeRate = feeTotalPct / 100;
    let fullQty = (margin * lev) / entry;
    let feePerUnit = entry * feeRate;
    const stopDistRaw = maxLoss / fullQty - feePerUnit;
    let valid = stopDistRaw > 0;
    let stop = chartStop;
    let stopDist = chartStopDist;
    let stopNote = chartStopNote;
    let qty = fullQty;
    let entryAdjusted = false;
    let stopPulledIn = false;
    if (valid) {
      const moneyStop = entry - s * stopDistRaw;
      if (dir === "long" ? moneyStop < chartStop : moneyStop > chartStop) {
        stop = moneyStop;
        stopDist = stopDistRaw;
        stopNote = "按投入金额全额开满、最多亏倒逼（比图表止损更远，取更远的）";
      } else if (chartStopDist > stopDistRaw) {
        /* 图表止损更远、硬上限顶住：只调挂单价和止损价两个价，仓位不
           缩量。先移止损——向挂单价方向收到资金止损位，但不越针尖区
           外沿，挂单价钉在针尖位不动、能接针；止损收到外沿仍不够，
           才移挂单价（止损停在外沿、挂单价只在针尖区内向止损移）。
           （2026-12-10 13:42 用户定版） */
        /* 针尖区外沿：止损这一侧的关键位里、位于图表止损之外的最近一
           个，它外侧 0.6 倍波幅就是插针尖端能扫到的边界——针尖挂单的
           支撑在挂单价上方（挂单正挂在它下方）时同样是它，不只看挂单
           价下方的位。没有这种关键位时按挂单价外侧 0.6 倍波幅。外沿
           必须落在图表止损与挂单价之间才起约束作用，否则止损不许动、
           只移挂单价（与旧口径一致）。 */
        const zoneLevels = (dir === "long" ? supLevels : resLevels).filter((L) =>
          dir === "long" ? L > chartStop : L < chartStop,
        );
        const zoneLv = zoneLevels.length
          ? dir === "long"
            ? Math.min.apply(null, zoneLevels)
            : Math.max.apply(null, zoneLevels)
          : null;
        const floorRaw =
          zoneLv !== null ? zoneLv - s * 0.6 * atrAbs : origEntry - s * 0.6 * atrAbs;
        const floorInRange =
          dir === "long"
            ? floorRaw > chartStop && floorRaw < entry
            : floorRaw < chartStop && floorRaw > entry;
        const floorStop = floorInRange ? floorRaw : chartStop;
        const floorNote = !floorInRange
          ? "图表止损位（已在针尖区外沿之外）"
          : zoneLv !== null
            ? "关键位 " + fmtP(zoneLv) + " 外侧 0.6 倍平均波幅（针尖区外沿）"
            : "挂单价外侧 0.6 倍平均波幅（针尖区外沿）";
        const moneyStopOutsideZone =
          dir === "long" ? moneyStop <= floorStop : moneyStop >= floorStop;
        if (moneyStopOutsideZone) {
          /* 止损收到资金止损位仍在针尖区之外：只移止损，挂单价不动。 */
          stop = moneyStop;
          stopDist = stopDistRaw;
          stopPulledIn = true;
          stopNote =
            chartStopNote +
            "；图表止损比最多亏倒逼的资金止损更远，按最多亏硬上限只移止损：止损从 " +
            fmtP(chartStop) +
            " 向挂单价方向收到资金止损 " +
            fmtP(stop) +
            "，仍在" +
            floorNote +
            "之外、没进针尖区；挂单价 " +
            fmtP(entry) +
            " 一动不动、仍钉在针尖位上能接针，仓位数量与保证金仍按投入全额开满，止损金额正好等于最多亏、绝不超过";
        } else if (allowEntryAdjust) {
          /* 止损收到针尖区外沿仍不够：止损停在外沿，再移挂单价。 */
          const notionalFull = margin * lev;
          const adjEntry =
            dir === "long"
              ? floorStop / (1 + feeRate - maxLoss / notionalFull)
              : floorStop / (1 - feeRate + maxLoss / notionalFull);
          const adjOk =
            adjEntry > 0 &&
            (dir === "long"
              ? adjEntry > floorStop && adjEntry < entry
              : adjEntry < floorStop && adjEntry > entry);
          if (adjOk) {
            entry = adjEntry;
            cand.entry = adjEntry;
            entryAdjusted = true;
            stopPulledIn = floorStop !== chartStop;
            stop = floorStop;
            stopDist = Math.abs(entry - floorStop);
            fullQty = (margin * lev) / entry;
            feePerUnit = entry * feeRate;
            qty = fullQty;
            stopNote =
              chartStopNote +
              "；图表止损比最多亏倒逼的资金止损更远，按最多亏硬上限" +
              (stopPulledIn
                ? "先移止损、再移挂单价：止损从 " +
                  fmtP(chartStop) +
                  " 向挂单价方向收到" +
                  floorNote +
                  " " +
                  fmtP(stop) +
                  " 就停住（再收就进针尖区、插针能扫到），还不够的部分移挂单价：从 "
                : "只移挂单价：止损就放在图表止损 " +
                  fmtP(stop) +
                  " 不动（已在针尖区外沿之外），挂单价从 ") +
              fmtP(origEntry) +
              " 向止损方向移到 " +
              fmtP(entry) +
              "、缩短入场到止损的距离，移完仍在针尖区内、插针尖端照样接得住；仓位数量与保证金仍按投入全额开满，止损金额正好等于最多亏、绝不超过";
          } else {
            valid = false;
            stopNote =
              chartStopNote +
              "；按全额仓位算止损金额会超过最多亏：止损已收到" +
              floorNote +
              "、挂单价向止损方向也移不出可交易价，这一档不可交易";
          }
        } else {
          valid = false;
          stopNote =
            chartStopNote +
            "；手动挂单价按全额仓位算止损金额会超过最多亏：止损最多只能收到" +
            floorNote +
            "，再收就进针尖区、插针能扫到；手动价由你定版系统不移动，这一档不可交易、回退推荐价";
        }
      }
    } else {
      stop = entry;
      stopDist = 0;
      stopNote = "不可交易：双边手续费已超过最多亏";
    }
    const stopDistPct = (stopDist / entry) * 100;
    const feeAmt = qty * feePerUnit;
    const stopAmount = valid ? qty * stopDist + feeAmt : maxLoss;
    const needMargin = (qty * entry) / lev;
    // 被止损概率：带漂移的首达模型
    let proxLv: number | null = null,
      proxD = 1e18;
    const allSide: number[] = [];
    if (dir === "long") {
      if (sup) allSide.push(sup);
      if (derivedSup) allSide.push(derivedSup);
      if (boxLo) allSide.push(boxLo);
      if (fibLeg) allSide.push(fibLeg.lo);
    } else {
      if (res) allSide.push(res);
      if (derivedRes) allSide.push(derivedRes);
      if (boxHi) allSide.push(boxHi);
      if (fibLeg) allSide.push(fibLeg.hi);
    }
    allSide.forEach((L) => {
      const d = Math.abs(entry - L);
      if (d < proxD) {
        proxD = d;
        proxLv = L;
      }
    });
    const A = stopDist / atrAbs,
      B = (entry * feeTotalPct) / 100 / atrAbs;
    let kDrift = 0,
      factor = 1.0,
      factorNote = "附近没有关键位，漂移按中性";
    if (proxLv !== null) {
      const gapAtr = (dir === "long" ? entry - proxLv : proxLv - entry) / atrAbs;
      if (gapAtr >= 0) {
        kDrift = 0.3 * Math.exp(-gapAtr / 0.8);
        factorNote =
          "开单价距" +
          (dir === "long" ? "支撑" : "阻力") +
          " " +
          fmtP(proxLv) +
          " 约 " +
          gapAtr.toFixed(2) +
          " 倍平均波幅，" +
          (gapAtr <= 0.3
            ? "贴得很近，关键位一侧的" + (dir === "long" ? "承接" : "压制") + "漂移强，被扫概率明显低"
            : gapAtr <= 1
              ? "还算贴近，关键位一侧的" + (dir === "long" ? "承接" : "压制") + "漂移中等"
              : "离得较远，关键位漂移已经很弱");
      } else if (gapAtr >= -0.6) {
        /* 针尖区（2026-12-10 用户定版）：挂单价在关键位外侧 0.6 倍波幅
           以内是防插针的针尖挂单——针尖成交不等于关键位被有效跌破/升破，
           漂移按贴关键位的同口径算（距离取绝对值），不按「已破」反向上调。 */
        kDrift = 0.3 * Math.exp(-Math.abs(gapAtr) / 0.8);
        factorNote =
          "开单价在关键位 " +
          fmtP(proxLv) +
          " 外侧针尖区（外侧 " +
          Math.abs(gapAtr).toFixed(2) +
          " 倍平均波幅，在 0.6 倍以内），按针尖成交口径：关键位一侧的" +
          (dir === "long" ? "承接" : "压制") +
          "漂移仍在，被扫概率按贴关键位算";
      } else {
        kDrift = Math.max(-0.35, -0.2 + (gapAtr + 0.6) * 0.06);
        factorNote = "开单价已深入穿过关键位 " + fmtP(proxLv) + "（外侧 " + Math.abs(gapAtr).toFixed(2) + " 倍平均波幅、超出针尖区，" + (dir === "long" ? "支撑被跌破" : "阻力被升破") + "），漂移反向，被扫概率上调";
      }
    }
    let pBase: number;
    kDrift += momK;
    if (Math.abs(kDrift) < 1e-9) {
      pBase = B / (A + B);
    } else {
      const e1 = Math.exp(-2 * kDrift * A),
        e2 = Math.exp(-2 * kDrift * (A + B));
      pBase = 1 - (1 - e1) / (1 - e2);
    }
    if (atrPct >= 1.2) {
      factor *= 1.1;
      factorNote += "；高波动再 ×1.10";
    }
    factor = calib(factor, "波动修正");
    return {
      factors: [],
      stop,
      stopNote,
      stopDistPct,
      stopAmount,
      qty,
      needMargin,
      feeAmt,
      pBase,
      kDrift,
      momK,
      factor,
      factorNote,
      valid,
      chartStop,
      chartStopDist,
      chartStopNote,
      origEntry,
      entryAdjusted,
      stopPulledIn,
      pStop: 0,
      expLoss: 0,
      // distAtr 按调整后的最终挂单价算；score 要等 expLoss 算完后在
      // 候选比选前统一填（见下方 candList.forEach），先给占位值。
      distAtr: atrAbs > 0 ? Math.abs(entry - cur) / atrAbs : 0,
      score: Number.POSITIVE_INFINITY,
      silent: 1,
    };
  }
  candList.forEach((c) => {
    c.r = evalCand(c);
  });

  /* ----- 证据层修正（原「静默证据层」，现逐因子留名留值进拆解，不再静默） -----
     总倍数＝事件 × 雷达后验 × 言论 × Polymarket × 雷达关键位 × K 线形态
     × 信号监控拐点（2026-12-01 新增：与信号监控同一套形态＋量能口径合成的
     拐点概率）× 盘口流动性（2026-12-01 新增：分析时现拉订单簿，挂单价到
     止损价一段里顺向挂单量占同侧总量的比重，逐档不同），依次乘到基础
     概率上；拆成独立变量只是为了能逐项展示。
     雷达后验与言论监控是归档快照、不是现拉数据，按快照年龄降权（见
     staleDecay），免得旧快照长期系统性地把概率往一个方向推。 */
  /* 归档快照时效降权：快照距今 ≤3 天全额；4–7 天修正幅度 ×0.75；8–14 天
     ×0.5；14 天以上 ×0.25（倍数按 1＋(原始倍数−1)×权重 向中性收缩）。
     返回权重与距今天数，因子拆解里如实标明。 */
  const staleDecay = (ts: number): { w: number; days: number } => {
    const days = Math.max(0, Math.floor((Date.now() - ts) / 86400000));
    return { w: days <= 3 ? 1 : days <= 7 ? 0.75 : days <= 14 ? 0.5 : 0.25, days };
  };
  let termFactor = 1;
  const nowMs = Date.now();
  const winMs = holdC * 15 * 60000;
  // 事件日历因子：观察窗内有 🔴 事件逐个 ×1.30；窗内没有但 2 小时内有下一个 ×1.12；
  // 持续事件里带放大系数的（如停火谈判）再乘它自己的 factor。
  let eventFactor = 1;
  const inWin = termEvents.filter((e) => e.imp === "red" && !e.ongoing && e.ts >= nowMs - 60000 && e.ts <= nowMs + winMs);
  let nextEvNote: { name: string; hours: number } | null = null;
  if (inWin.length) {
    eventFactor *= Math.pow(1.3, inWin.length);
  } else {
    const nxEv = nextTimedRedEvent(termEvents);
    if (nxEv) {
      nextEvNote = { name: nxEv.name, hours: (nxEv.ts - nowMs) / 3600000 };
      if (nxEv.ts - nowMs <= 2 * 3600000 && nxEv.ts > nowMs) eventFactor *= 1.12;
    }
  }
  const ongoingAmp = termEvents.filter((e) => e.ongoing && (e.factor ?? 0) > 1);
  ongoingAmp.forEach((e) => {
    eventFactor *= e.factor as number;
  });
  eventFactor = calib(eventFactor, "事件日历（🔴 事件）");
  termFactor *= eventFactor;
  // 雷达后验因子：后验占优的一方决定方向修正（数据是雷达归档快照，拆解里
  // 标明日期；快照过期按 staleDecay 降权，不让旧后验全额长期偏置概率）
  let radarRawFactor = 1;
  if (RADAR.bear >= RADAR.bull && RADAR.bear >= RADAR.sideways) {
    radarRawFactor = dir === "long" ? 1.18 : 0.9;
  } else if (RADAR.bull >= RADAR.bear && RADAR.bull >= RADAR.sideways) {
    radarRawFactor = dir === "long" ? 0.9 : 1.18;
  } else {
    radarRawFactor = 1.05;
  }
  const radarStale = staleDecay(RADAR.ts);
  const radarDirFactor = calib(1 + (radarRawFactor - 1) * radarStale.w, "雷达后验");
  termFactor *= radarDirFactor;
  let lvlSet: RadarLevel | null = null;
  for (let li = 0; li < RADAR_LEVELS.length; li++) {
    const cand = RADAR_LEVELS[li] as RadarLevel;
    if (cand.test(symbol)) {
      lvlSet = cand;
      break;
    }
  }
  /* 雷达关键位表里没有这个标的时，不再直接跳过：单独给这个标的临时加一条——
     用本次分析已经拉到的最近约 20 根 15 分钟 K 线的波段高低点（摆动低点作支撑、
     摆动高点作阻力，与图形结构位同一套 pivLos/pivHis；一个摆动点都没有时退回
     deriveLevels 的现价下方最低点/上方最高点）当场算出关键位，临时拼成与雷达表
     条目同结构的一条，只供本次因子计算用。计算与参与规则完全沿用雷达表条目的
     规则（radarProx 的 0.75 倍波幅贴近判定、×0.94 倍数，一字不动），只是数据
     源从雷达表换成当场现算；不写回 RADAR_LEVELS、不进雷达常规覆盖范围，下次
     分析重新现算。K 线不足、连一个波段位都算不出来时才保持无数据、未计入。 */
  let lvlTemp = false;
  if (!lvlSet) {
    const tSup: number[] = [];
    pivLos.forEach((p) => {
      if (p.v > 0 && !tSup.includes(p.v)) tSup.push(p.v);
    });
    if (!tSup.length && derivedSup) tSup.push(derivedSup);
    const tRes: number[] = [];
    pivHis.forEach((p) => {
      if (p.v > 0 && !tRes.includes(p.v)) tRes.push(p.v);
    });
    if (!tRes.length && derivedRes) tRes.push(derivedRes);
    if (tSup.length || tRes.length) {
      lvlSet = {
        label: symbol + "（临时现算）",
        test: () => false,
        sup: tSup,
        res: tRes,
        falsify: tSup.length ? (tSup[0] as number) : 0,
      };
      lvlTemp = true;
    }
  }
  function radarProx(ent: number): number {
    if (!lvlSet) return 1;
    const set = lvlSet as RadarLevel;
    const allLv = set.sup.map((v) => ({ v, sup: true })).concat(set.res.map((v) => ({ v, sup: false })));
    let nLv: { v: number; sup: boolean } | null = null,
      nD = 1e18;
    allLv.forEach((o) => {
      const d = Math.abs(ent - o.v) / atrAbs;
      if (d < nD) {
        nD = d;
        nLv = o;
      }
    });
    const near = nLv as { v: number; sup: boolean } | null;
    if (near && nD <= 0.75 && ((dir === "long" && near.sup && near.v <= ent) || (dir === "short" && !near.sup && near.v >= ent))) return calib(0.94, "雷达关键位");
    return calib(1, "雷达关键位");
  }
  // 言论监控因子：最新言论面对方向的固定修正（快照口径，拆解里标明同步时间）；
  // AI/数据中心相关标的做多再叠州长暂停表态那一层。
  const aiExtra = dir === "long" && isAiSymbol(symbol);
  const statementRawFactor =
    (dir === "long" ? STATEMENT.longFactor : STATEMENT.shortFactor) * (aiExtra ? STATEMENT.aiLongFactor : 1);
  const statementStale = staleDecay(STATEMENT.ts);
  const statementFactor = calib(1 + (statementRawFactor - 1) * statementStale.w, "言论监控");
  termFactor *= statementFactor;
  // Polymarket 因子：分析这一刻现拉；没拉到数据（polyOk=false）时按 1 处理
  // 但拆解里明确标注未计入，绝不冒充算过。
  const polyCounted = inp.polyOk === true && typeof polyFactor === "number" && polyFactor > 0;
  // 校准后的 Polymarket 倍数：termFactor 合成与因子拆解显示共用同一个值。
  const polyCal = typeof polyFactor === "number" && polyFactor > 0 ? calib(polyFactor, "Polymarket 赔率") : polyFactor;
  if (typeof polyFactor === "number" && polyFactor > 0) termFactor *= polyCal;
  const fmtMult = (x: number): string => "×" + x.toFixed(2);
  const eventNote = ((): string => {
    if (!termEvents.length) return "事件快照为空，无数据";
    const parts: string[] = [];
    if (inWin.length) {
      parts.push("观察窗（" + holdC + " 根 K 线）内有 🔴 事件：" + inWin.map((e) => e.name).join("；") + "，每个 ×1.30");
    } else if (nextEvNote) {
      parts.push(
        "观察窗内无 🔴 事件；下一个是「" +
          nextEvNote.name +
          "」（约 " +
          Math.max(0, nextEvNote.hours).toFixed(1) +
          " 小时后）" +
          (nextEvNote.hours <= 2 && nextEvNote.hours > 0 ? "，在 2 小时内 ×1.12" : ""),
      );
    } else {
      parts.push("近期无已排期的 🔴 事件");
    }
    if (ongoingAmp.length) {
      parts.push("持续事件放大：" + ongoingAmp.map((e) => e.name + " ×" + String(e.factor)).join("；"));
    }
    return parts.join("；");
  })();
  // 信号监控拐点因子：本方向与反方向的拐点概率都已按信号监控口径算好
  // （见上方 tpLong/tpShort），净信号决定倍数——本方向拐点越强、反方向越弱，
  // 被止损概率越低；反之越高。与其他因子按权重一起乘进总倍数，不单独定
  // 方向、不做平局裁决。
  const tpFav = tpOk ? (dir === "long" ? tpLong : tpShort) : null;
  const tpAdv = tpOk ? (dir === "long" ? tpShort : tpLong) : null;
  const tpNet = tpFav && tpAdv ? tpAdv.prob - tpFav.prob : 0;
  const tpFactor = tpOk ? calib(clamp(1 + tpNet * 0.12, 0.9, 1.1), "信号监控拐点") : 1;
  const tpPct = (x: number): string => (x * 100).toFixed(0) + "%";
  const tpSideDesc = (t: TpSide, isBottom: boolean): string =>
    (isBottom ? "底部拐点（跌不动反弹，做多方向）" : "顶部拐点（涨不动回落，做空方向）") +
    "后验 " +
    tpPct(t.prob) +
    (t.candidate
      ? "（五特征：段幅度 " +
        t.moveAtr.toFixed(2) +
        " ATR、极值后 " +
        t.barsAfter +
        " 根、确认根反向收 " +
        ((t.features[2] as number) >= 0 ? "+" : "") +
        (t.features[2] as number).toFixed(2) +
        " ATR、量比 " +
        (t.volRatio !== null ? t.volRatio.toFixed(2) : "无数据") +
        "、距关键位 " +
        (t.features[4] !== null ? (t.features[4] as number).toFixed(2) + " ATR" : "无关键位") +
        "）"
      : "（当前不构成候选段，后验按先验 " + tpPct(BAYES_PRIOR_PI) + " 计、无证据更新）") +
    "；明细：" +
    (isBottom ? "自波段高点回落 " : "自波段低点上涨 ") +
    t.moveAtr.toFixed(2) +
    " 倍波幅至" +
    (isBottom ? "谷底 " : "峰顶 ") +
    fmtP(t.extreme) +
    "，其后 " +
    t.barsAfter +
    " 根已收盘 K 线未再" +
    (isBottom ? "创新低" : "创新高") +
    "；确认：" +
    t.confirmKind +
    (t.nearLevel ? (isBottom ? "；谷底贴着信号监控口径的支撑（辅助证据）" : "；峰顶贴着信号监控口径的阻力（辅助证据）") : "");
  const tpNoteText =
    tpOk && tpLong && tpShort && tpFav
      ? "贝叶斯 v1：与监控触发同一份信念——五特征朴素贝叶斯后验（先验 " +
        tpPct(BAYES_PRIOR_PI) +
        "，似然比由 45 天全回放分箱估计、Platt 校准；监控在后验 ≥ " +
        BAYES_TAU +
        " 时触发，本因子分析时现算、不等窗口）。" +
        tpSideDesc(tpLong, true) +
        "。" +
        tpSideDesc(tpShort, false) +
        "。净信号＝反方向后验 − 本方向后验＝" +
        (tpNet >= 0 ? "+" : "") +
        tpNet.toFixed(2) +
        "，倍数＝1＋净信号×0.12，封顶 [0.90, 1.10]（不主导结果）" +
        (tpFav.triggered ? "；本方向后验已过监控触发线 τ=" + BAYES_TAU : "")
      : "";
  /* ----- 盘口流动性（分析那一刻现拉的 Hyperliquid 订单簿 l2Book）-----
     看这一档的挂单价到止损价这一段里、顺方向的挂单有多厚：做多看这段里
     的买盘、做空看卖盘。厚薄用比重衡量：段内顺向挂单量 ÷ 盘口同侧全部
     可见档位的总挂单量——比重是相对这个标的自己盘口规模的量，天然按标的
     自适应（大标的盘口总量大、小标的盘口总量小，比的都是自己盘里的占比）。
     盘厚＝价格往止损方向走时这一段有承接（做多）/压制（做空），被止损
     概率下调；盘薄＝这一段接近真空，被止损概率上调。倍数＝clamp(1.06 −
     比重×0.24, 0.94, 1.06)：比重 25% 时中性 ×1.00，段内占到同侧一半
     以上封顶 ×0.94，段内一无所有 ×1.06。权重压在事件日历（×1.30）与
     雷达后验之下、与 Polymarket 同级，只做修正、不做裁决；只经被止损
     概率影响亏损期望与候选价排序，不改推荐方向、不改仓位公式与止损
     规则。订单簿没拉到（接口无响应 / 标的不在 Hyperliquid / 同侧无
     挂单）→ counted=false、倍数按 1、不计入、不报错。 */
  interface LiqInfo {
    counted: boolean;
    mult: number; // 未计入时为 1
    share: number; // 段内顺向挂单量占同侧总量的比重 0..1
    segQty: number; // 段内顺向挂单量
    totQty: number; // 同侧总挂单量
    levels: number; // 段内命中的档位数
  }
  const liqFor = (entry: number, stop: number): LiqInfo => {
    const empty: LiqInfo = { counted: false, mult: 1, share: 0, segQty: 0, totQty: 0, levels: 0 };
    const book = inp.book ?? null;
    if (!book) return empty;
    const side = dir === "long" ? book.bids : book.asks;
    if (!side.length) return empty;
    let totQty = 0;
    side.forEach((lv) => {
      totQty += lv.sz;
    });
    if (!(totQty > 0)) return empty;
    const lo = Math.min(entry, stop);
    const hi = Math.max(entry, stop);
    let segQty = 0;
    let levels = 0;
    side.forEach((lv) => {
      if (lv.px >= lo && lv.px <= hi) {
        segQty += lv.sz;
        levels++;
      }
    });
    const share = segQty / totQty;
    return { counted: true, mult: calib(clamp(1.06 - share * 0.24, 0.94, 1.06), "盘口流动性"), share, segQty, totQty, levels };
  };
  // 因子拆解：每一档都带全套因子与各自数值，概率怎么来的全摊开。
  const buildFactors = (c: Candidate): FactorItem[] => {
    const prox = radarProx(c.entry);
    const liq = liqFor(c.entry, c.r.stop);
    return [
      {
        name: "基础概率（带漂移首达模型）",
        mult: null,
        value: (c.r.pBase * 100).toFixed(2) + "%",
        note:
          "止损距离 " +
          (c.r.stopDistPct / Math.max(atrPct, 1e-9)).toFixed(2) +
          " 倍波幅、保本距离按双边手续费折算；总漂移 " +
          (c.r.kDrift >= 0 ? "+" : "") +
          c.r.kDrift.toFixed(3) +
          "（含 K 线动量 " +
          (c.r.momK >= 0 ? "+" : "") +
          c.r.momK.toFixed(3) +
          "）；" +
          c.r.factorNote,
        counted: true,
      },
      {
        name: "波动修正",
        mult: c.r.factor,
        value: fmtMult(c.r.factor),
        note: (atrPct >= 1.2 ? "平均波幅 " + atrPct.toFixed(2) + "% 属高波动，再 ×1.10" : "平均波幅 " + atrPct.toFixed(2) + "%，不额外放大") + wNote("波动修正", true),
        counted: true,
      },
      {
        name: "K 线形态（《日本蜡烛图技术》）",
        mult: patOk ? patFactor : null,
        value: patOk ? fmtMult(patFactor) : "无数据",
        note:
          (patOk
            ? patNotes.length
              ? "本次分析现拉的 15 分钟 K 线识别到：" + patNotes.join("、")
              : "本次分析现拉的 15 分钟 K 线未识别到明确形态，按中性"
            : "这次没拉到足够的 15 分钟 K 线，形态层无数据") + wNote("K 线形态（《日本蜡烛图技术》）", patOk),
        counted: patOk,
      },
      {
        name: "信号监控拐点",
        mult: tpOk ? tpFactor : null,
        value: tpOk && tpFav ? fmtMult(tpFactor) + "（本方向拐点后验 " + tpPct(tpFav.prob) + "）" : "无数据",
        note: (tpOk ? tpNoteText : "这次没拉到足够的 15 分钟 K 线（需至少 14 根），拐点层无数据") + wNote("信号监控拐点", tpOk),
        counted: tpOk,
      },
      {
        name: "事件日历（🔴 事件）",
        mult: termEvents.length ? eventFactor : null,
        value: termEvents.length ? fmtMult(eventFactor) : "无数据",
        note: eventNote + wNote("事件日历（🔴 事件）", termEvents.length > 0),
        counted: termEvents.length > 0,
      },
      {
        name: "雷达后验",
        mult: radarDirFactor,
        value:
          fmtMult(radarDirFactor) +
          "（牛 " + RADAR.bull.toFixed(1) + "% / 横盘 " + RADAR.sideways.toFixed(1) + "% / 熊 " + RADAR.bear.toFixed(1) + "%）",
        note:
          RADAR.snapshot +
          " 的归档后验（市场级，非本标的现拉；占优状态决定方向修正，原始倍数 " +
          fmtMult(radarRawFactor) +
          "）；快照距今 " +
          radarStale.days +
          " 天" +
          (radarStale.w < 1
            ? "，已过期：修正幅度按 ×" + radarStale.w + " 降权向中性收缩（≤3 天全额、4–7 天 ×0.75、8–14 天 ×0.5、更久 ×0.25），上面显示的是降权后的倍数"
            : "，在 3 天新鲜期内，修正全额计入") +
          wNote("雷达后验", true),
        counted: true,
      },
      {
        name: "雷达关键位",
        mult: lvlSet ? prox : null,
        value: lvlSet ? fmtMult(prox) : "无数据",
        note: (lvlSet
          ? lvlTemp
            ? "雷达关键位表里没有这个标的，这一项是临时加的：按本次分析现拉的最近约 20 根 15 分钟 K 线波段高低点当场算出关键位（" +
              [
                (lvlSet as RadarLevel).sup.length ? "支撑 " + (lvlSet as RadarLevel).sup.map((v) => fmtP(v)).join(" / ") : "",
                (lvlSet as RadarLevel).res.length ? "阻力 " + (lvlSet as RadarLevel).res.map((v) => fmtP(v)).join(" / ") : "",
              ]
                .filter(Boolean)
                .join("；") +
              "），只供本次计算、不进雷达常规覆盖；计算规则与雷达表条目完全相同——关键位与这个挂单价的距离决定（贴着己方关键位 ×0.94，否则 ×1.00）"
            : (lvlSet as RadarLevel).label + "关键位与这个挂单价的距离决定（贴着己方关键位 ×0.94，否则 ×1.00）"
          : "雷达关键位表里没有这个标的，且这次没拉到足够的 K 线现算关键位，无数据") +
          wNote("雷达关键位", !!lvlSet),
        counted: !!lvlSet,
      },
      {
        name: "言论监控",
        mult: statementFactor,
        value: fmtMult(statementFactor),
        note:
          STATEMENT.snapshot +
          " 的归档快照（川普 Truth Social 原帖＋五位州长数据中心表态）对" +
          (dir === "long" ? "多头" : "空头") +
          "的修正，原始倍数 " +
          fmtMult(statementRawFactor) +
          (aiExtra ? "（含 AI/数据中心相关标的做多再叠州长暂停表态 ×" + STATEMENT.aiLongFactor.toFixed(2) + "）" : "") +
          "；快照距今 " +
          statementStale.days +
          " 天" +
          (statementStale.w < 1
            ? "，已过期：修正幅度按 ×" + statementStale.w + " 降权向中性收缩（与雷达后验同一套时效规则），上面显示的是降权后的倍数"
            : "，在 3 天新鲜期内，修正全额计入") +
          wNote("言论监控", true),
        counted: true,
      },
      {
        name: "Polymarket 赔率",
        mult: polyCounted ? polyCal : null,
        value: polyCounted ? fmtMult(polyCal) : "无数据",
        note:
          (polyCounted
            ? "分析时现拉预测市场相关市场 " +
              String(inp.polyUsed ?? 0) +
              " 个，合成信号 " +
              ((inp.polySignal ?? 0) >= 0 ? "+" : "") +
              (inp.polySignal ?? 0).toFixed(2) +
              "（>0 偏多头方向），权重封顶 [0.93, 1.07]、小于事件层"
            : "这次没拉到相关市场数据（接口无响应或无匹配市场），无数据") + wNote("Polymarket 赔率", polyCounted),
        counted: polyCounted,
      },
      {
        name: "盘口流动性",
        mult: liq.counted ? liq.mult : null,
        value: liq.counted
          ? fmtMult(liq.mult) + "（段内" + (dir === "long" ? "买盘" : "卖盘") + "占同侧总量 " + (liq.share * 100).toFixed(1) + "%）"
          : "无数据",
        note: (liq.counted
          ? "分析时现拉 Hyperliquid 订单簿（不画图、只进概率计算）：" +
            (dir === "long" ? "做多看买盘" : "做空看卖盘") +
            "——挂单价 " +
            fmtP(c.entry) +
            " 到止损价 " +
            fmtP(c.r.stop) +
            " 这一段里" +
            (dir === "long" ? "买盘" : "卖盘") +
            "挂单量 " +
            fmtQty(liq.segQty) +
            "（命中 " +
            liq.levels +
            " 档），占盘口同侧全部可见档位总挂单量 " +
            fmtQty(liq.totQty) +
            " 的 " +
            (liq.share * 100).toFixed(1) +
            "%（比重按该标的自己的盘口规模算、天然自适应）；盘厚下调、盘薄上调被止损概率，倍数＝1.06 − 比重×0.24、封顶 [0.94, 1.06]（比重 25% 为中性），权重低于事件日历与雷达后验、只做修正不做裁决"
          : "这次没拉到 Hyperliquid 订单簿（接口无响应或该标的不在 Hyperliquid），无数据") +
          wNote("盘口流动性", liq.counted),
        counted: liq.counted,
      },
      (() => {
        // 贝叶斯 v1 pStop 校准项：raw = 基础概率×波动修正×证据层总倍数
        // （与下方 pStop 计算同口径），校准后 = sigmoid(logit(raw)+δ)。
        const silentNow =
          termFactor * prox * patFactor * tpFactor * liq.mult;
        const raw = clamp(c.r.pBase * c.r.factor * silentNow, 0.01, 0.85);
        const cal = calibratePStop(raw);
        return {
          name: "贝叶斯校准（" + ENGINE_VERSION + "）",
          mult: raw > 0 ? cal / raw : null,
          value: (raw * 100).toFixed(2) + "% → " + (cal * 100).toFixed(2) + "%",
          note:
            "pStop 校准偏移 δ=" +
            PSTOP_DELTA.toFixed(3) +
            "（后验 sd " +
            PSTOP_DELTA_SD.toFixed(2) +
            "，n=" +
            PSTOP_DELTA_N +
            " 笔已分胜负、先验 N(0,0.5²) 在线更新的批量等价）：旧系统预测约三成、实际约五成，系统性低估止损风险，校准把概率往真实水平拉；2026-12-13 用 153 笔已分胜负重拟合，样本外 Brier 0.202 → 0.200，全样本预测均值 47% vs 实际 50%。δ 随已分胜负样本在每周回测里继续更新",
          counted: true,
        };
      })(),
    ];
  };
  candList.forEach((c) => {
    c.r.factors = buildFactors(c);
    if (!c.r.valid) {
      c.r.pStop = 1;
      c.r.expLoss = c.r.stopAmount;
    } else {
      c.r.silent = termFactor * radarProx(c.entry) * patFactor * tpFactor * liqFor(c.entry, c.r.stop).mult;
      // 贝叶斯 v1 pStop 校准：sigmoid(logit(raw) + δ)，δ=0.848 修基础
      // 先验低估（见 bayes.ts）；通知门①读校准后 pStop。
      c.r.pStop = calibratePStop(clamp(c.r.pBase * c.r.factor * c.r.silent, 0.01, 0.85));
      c.r.expLoss = c.r.stopAmount * c.r.pStop;
    }
    /* 距离惩罚评分（2026-12-19 用户报修「挂单价离当前价格太远」）：
       旧口径只比亏损期望，挂得越远被止损概率越低、越容易胜出，等于
       奖励够不着的远价单（GOOGL 做多挂单 276.28 距现价 281.92 约
       4.7 倍波幅）。新口径 score = |expLoss| × (1 + 0.3 × distAtr)，
       每远 1 倍波幅评分 ×1.3；distAtr 用引擎内同一 atrAbs
       （现价 × atrPct / 100）与调整后的最终挂单价算。expLoss 本身
       不变，方向比较仍比两边 best 的 expLoss。 */
    c.r.distAtr = atrAbs > 0 ? Math.abs(c.entry - cur) / atrAbs : 0;
    c.r.score = Math.abs(c.r.expLoss) * (1 + 0.3 * c.r.distAtr);
  });
  const tradable = candList.filter((c) => c.r.valid);
  if (!tradable.length) {
    return {
      error:
        "按投入金额 " +
        fmtInt(margin) +
        " USDC × " +
        lev +
        " 倍杠杆算出的数量太大，双边手续费已超过最多亏 " +
        fmtInt(maxLoss) +
        " USDC：请调小投入金额、调低杠杆，或把最多亏调大再算。",
    };
  }
  /* 推荐价比选（2026-12-19 新口径）：只在距现价 2.0 倍波幅内的可交易
     候选里按距离惩罚后评分 score 最小选（并列容差沿用旧口径换算到
     score：差 ≤0.005 按并列、pStop 更低者胜）。超过 2.0 倍波幅的
     候选不参与推荐，仍留在 candidates 列表里按 score 排序展示。
     2.0 倍波幅内无可交易候选时（理论上现价档恒在内、不应发生）
     回退到全部可交易候选按 score 选，不报错。手动挂单价不走这条
     比选、不受上限与惩罚影响（见下方 manualCand）。 */
  const withinCap = tradable.filter((c) => c.r.distAtr <= 2.0);
  const pickPool = withinCap.length ? withinCap : tradable;
  const pickRuleText = withinCap.length
    ? "距现价 2 倍波幅内、亏损期望经距离惩罚（每远 1 倍波幅 ×1.3）后评分最小"
    : "距现价 2 倍波幅内无可交易候选，回退到全部可交易候选里亏损期望经距离惩罚（每远 1 倍波幅 ×1.3）后评分最小";
  let bestCand = pickPool[0] as Candidate;
  pickPool.forEach((c) => {
    if (c === bestCand) return;
    if (c.r.score < bestCand.r.score - 0.005) bestCand = c;
    else if (Math.abs(c.r.score - bestCand.r.score) <= 0.005 && c.r.pStop < bestCand.r.pStop - 0.0005) bestCand = c;
  });
  // 手动挂单价：用户自己定的价，可以不在候选档里。命中候选档就用那一档；
  // 没命中就按同一口径（evalCand + 静默证据层修正）现算一档。手动价可交易时
  // 最终生效价（analysis.* 与盯盘盯的价）用手动价；不可交易时回退推荐价并在
  // 说明里讲清。推荐价 bestCand 与候选列表始终不变，供对比。
  let manualCand: Candidate | null = null;
  const mEntry =
    typeof inp.manualEntry === "number" && inp.manualEntry > 0 ? inp.manualEntry : null;
  if (mEntry !== null) {
    manualCand = candList.find((c) => Math.abs(c.entry - mEntry) < 1e-9) ?? null;
    if (!manualCand) {
      const mc = { entry: mEntry, label: "手动挂单价（你自己定的价）" } as Candidate;
      mc.r = evalCand(mc, false);
      mc.r.factors = buildFactors(mc);
      if (!mc.r.valid) {
        mc.r.pStop = 1;
        mc.r.expLoss = mc.r.stopAmount;
      } else {
        mc.r.silent = termFactor * radarProx(mc.entry) * patFactor * tpFactor * liqFor(mc.entry, mc.r.stop).mult;
        mc.r.pStop = calibratePStop(clamp(mc.r.pBase * mc.r.factor * mc.r.silent, 0.01, 0.85));
        mc.r.expLoss = mc.r.stopAmount * mc.r.pStop;
      }
      // 手动价照常填 distAtr/score 供展示，但不受距离上限与惩罚影响：
      // 可交易就生效，不参与也不被推荐价比选淘汰。
      mc.r.distAtr = atrAbs > 0 ? Math.abs(mc.entry - cur) / atrAbs : 0;
      mc.r.score = Math.abs(mc.r.expLoss) * (1 + 0.3 * mc.r.distAtr);
      manualCand = mc;
    }
  }
  const effCand = manualCand && manualCand.r.valid ? manualCand : bestCand;
  const entry = effCand.entry;
  const stop = effCand.r.stop;
  const stopDistPct = effCand.r.stopDistPct;
  const stopAmount = effCand.r.stopAmount;
  const factorNote = effCand.r.factorNote;
  termFactor = effCand.r.silent;
  const pStop = effCand.r.pStop;
  const expLoss = effCand.r.expLoss;
  const qty = effCand.r.qty;
  const needMargin = effCand.r.needMargin;
  const notional = qty * entry;
  const keyInputGiven = dir === "long" ? sup !== null : res !== null;
  const bePrice = entry * (1 + (s * dBe) / 100);
  const feeLabel = inp.feeLabel;

  const analysis: Analysis = {
    symbol,
    dir,
    entry,
    stop,
    margin,
    lev,
    notional,
    stopAmount,
    pStop,
    sup,
    res,
    atrAbs,
    atrPct,
    bePrice,
    cur,
    termFactor,
    holdC,
    feePct,
    feeLabel,
    qty,
    needMargin,
    maxLoss,
    time: inp.time,
    userNote,
    supFromNote,
    resFromNote,
  };

  const logic: string[] = [];
  if (userNote) {
    let noteLine = "旁聊补充：" + userNote;
    const got: string[] = [];
    if (supFromNote && sup !== null)
      got.push("支撑 " + fmtP(sup) + "（" + noteSrc + "，已用作关键支撑，参与候选价比选，并作为手动止损线与支撑破位提醒的依据）");
    else if (noteLevels.sup !== null && inp.manualSupport && sup !== null)
      got.push("支撑以手动填的 " + fmtP(sup) + " 为准（手动优先于旁聊补充里的 " + fmtP(noteLevels.sup) + "）");
    if (resFromNote && res !== null)
      got.push("阻力 " + fmtP(res) + "（" + noteSrc + "，已用作关键阻力，参与候选价比选，并作为手动止损线与阻力升破提醒的依据）");
    else if (noteLevels.res !== null && inp.manualResist && res !== null)
      got.push("阻力以手动填的 " + fmtP(res) + " 为准（手动优先于旁聊补充里的 " + fmtP(noteLevels.res) + "）");
    if (got.length) noteLine += "——从补充信息里取到关键位：" + got.join("；") + "。";
    else noteLine += "——补充信息里没有写出具体价位，未据此生成关键位，只保存原文作上下文。";
    logic.push(noteLine);
  }
  const curPct = (curCand.r.pStop * 100).toFixed(2),
    winPct = (pStop * 100).toFixed(2);
  const dPp = curCand.r.pStop * 100 - pStop * 100;
  const dLoss = curCand.r.expLoss - expLoss;
  const candDesc =
    "现价、斐波那契回撤位（" +
    (dir === "long" ? "上涨" : "下跌") +
    "波段 0.236/0.382/0.5/0.618/0.786）、整数关口与半位、图形位（波段高低点/前高转支撑、箱体上下沿与中轨、均线位、平均成本位；关键位一带按防插针口径挂到关键位外侧 0.35 倍波幅的针尖位）、0.5/0.8/1.2/1.8/2.5 倍平均波幅" +
    (dir === "long" ? "回踩" : "反弹") +
    "档" +
    (keyInputGiven ? "、关键位一带的价" : "") +
    ((dir === "long" ? derivedSup : derivedRes) ? "、近期 K 线自动推导的" + (dir === "long" ? "支撑" : "阻力") + "一带的价" : "") +
    "（太近的价已按最小间距合并标签、不单列）";
  if (effCand === curCand) {
    logic.push(
      "挂单价：你要在现价附近开单，价由我定——把分散在现价有利一侧的 " +
        candList.length +
        " 个候选价（" +
        candDesc +
        "）逐个按同一口径算了初始止损、被止损概率、亏损期望和距离惩罚后评分（明细见下方候选价对比；推荐价按" +
        pickRuleText +
        "选，距现价超过 2 倍波幅的候选只列出、不参与推荐，手动定的价不受此限），比下来现价 " +
        fmtP(cur) +
        " 本身就是推荐价：被止损概率 " +
        winPct +
        "%、亏损期望 -" +
        fmt2(expLoss) +
        " USDC，所以挂单价就定在现价，不必等回踩。",
    );
  } else {
    const probClause =
      dPp > 0.005
        ? "被止损概率低 " + dPp.toFixed(2) + " 个百分点（" + curPct + "% → " + winPct + "%）"
        : dPp < -0.005
          ? "被止损概率高 " + (-dPp).toFixed(2) + " 个百分点（" + curPct + "% → " + winPct + "%）"
          : "被止损概率基本相同（" + curPct + "% → " + winPct + "%）";
    const lossClause =
      dLoss >= 0.01
        ? "亏损期望少 " + (dLoss >= 1 ? String(Math.round(dLoss)) : dLoss.toFixed(2)) + " USDC"
        : dLoss <= -0.01
          ? "亏损期望多 " + (-dLoss >= 1 ? String(Math.round(-dLoss)) : (-dLoss).toFixed(2)) + " USDC"
          : "亏损期望与现价差不到 0.01 USDC、基本并列";
    logic.push(
      "挂单价：你要在现价附近开单，价由我定——把分散在现价有利一侧的 " +
        candList.length +
        " 个候选价（" +
        candDesc +
        "）逐个按同一口径算了初始止损、被止损概率、亏损期望和距离惩罚后评分（推荐价按" +
        pickRuleText +
        "选，距现价超过 2 倍波幅的候选只列出、不参与推荐，手动定的价不受此限），最终选 " +
        fmtP(entry) +
        "（" +
        effCand.label +
        "，距现价 " +
        effCand.r.distAtr.toFixed(2) +
        " 倍波幅）：在这个价开单比在现价 " +
        fmtP(cur) +
        " 开单" +
        probClause +
        "，" +
        lossClause +
        "，所以挂这个价、不按现价开（全部候选价的逐项明细见下方候选价对比）。",
    );
  }
  if (!curCand.r.valid) {
    logic.push("现价这一档按投入金额全额开满算，双边手续费已超过最多亏 " + fmtInt(maxLoss) + " USDC、不可交易，胜出价是从可交易的候选价里比出来的。");
  }
  if (manualCand && manualCand !== bestCand) {
    logic.push(
      manualCand.r.valid
        ? "挂单价已按你改的价为准：你把挂单价定为 " +
          fmtP(manualCand.entry) +
          "（推荐价是 " +
          fmtP(bestCand.entry) +
          "，亏损期望 -" +
          fmt2(bestCand.r.expLoss) +
          " USDC）；止损、数量、被止损概率已按你定的价重算，手动价亏损期望 -" +
          fmt2(manualCand.r.expLoss) +
          " USDC。点「盯盘」盯的就是框里这个价；把框清空或改回推荐价就恢复按推荐价算。"
        : "你定的挂单价 " +
          fmtP(manualCand.entry) +
          " 按当前投入金额/最多亏算不可交易（双边手续费已超过最多亏，或止损收到针尖区外沿、按全额仓位算止损金额仍会超过最多亏——手动价由你定版、系统不移动），已回退到推荐价 " +
          fmtP(bestCand.entry) +
          " 计算。",
    );
  }
  const finalStopDist = Math.abs(entry - stop);
  const entryAdjusted = effCand.r.entryAdjusted;
  const stopPulledIn = effCand.r.stopPulledIn;
  const stopPhrase = entryAdjusted
    ? (stopPulledIn
        ? "最终止损取针尖区外沿：图表止损（" +
          effCand.r.chartStopNote +
          "）比最多亏倒逼的资金止损更远，按最多亏硬上限先移止损——从图表止损向挂单价方向收到 " +
          fmtP(stop) +
          "（关键位外侧 0.6 倍平均波幅那条线，再收就进针尖区、插针能扫到），还不够的部分移挂单价：挂单价从 "
        : "最终止损就放在图表止损（" +
          effCand.r.chartStopNote +
          "）不动（已在针尖区外沿之外、比最多亏倒逼的资金止损更远），按最多亏硬上限只移挂单价：挂单价从 ") +
      fmtP(effCand.r.origEntry) +
      " 向止损方向移到 " +
      fmtP(entry) +
      "、缩短入场到止损的距离，移完仍在针尖区内、插针尖端照样接得住，所以这个价被扫止损时实际亏 " +
      fmt2(stopAmount) +
      " USDC（价格亏损加双边手续费 " +
      fmtP(effCand.r.feeAmt) +
      "），正好等于最多亏设置 " +
      fmtInt(maxLoss) +
      " USDC、绝不超过；仓位数量与保证金仍按投入全额开满、不缩量"
    : stopPulledIn
      ? "最终止损从图表止损（" +
        effCand.r.chartStopNote +
        "）向挂单价方向收到最多亏倒逼的资金止损 " +
        fmtP(stop) +
        "：没有越过针尖区外沿（关键位外侧 0.6 倍平均波幅那条线），挂单价 " +
        fmtP(entry) +
        " 一动不动、仍钉在针尖位上能接针，所以这个价被扫止损时实际亏 " +
        fmt2(stopAmount) +
        " USDC（价格亏损加双边手续费 " +
        fmtP(effCand.r.feeAmt) +
        "），正好等于最多亏设置 " +
        fmtInt(maxLoss) +
        " USDC、绝不超过；仓位数量与保证金仍按投入全额开满、不缩量"
      : "最终止损由最多亏 " +
        fmtInt(maxLoss) +
        " USDC 倒逼（止损距离 = 最多亏 ÷ 数量 − 双边手续费折算），且已不比图表止损（" +
        effCand.r.chartStopNote +
        "，止损距离 " +
        (effCand.r.chartStopDist / atrAbs).toFixed(2) +
        " 倍平均波幅）更近，这个价被扫止损时价格亏损加双边手续费正好亏 " +
        fmtInt(maxLoss) +
        " USDC";
  logic.push(
    "止损、仓位与概率：" +
      ("仓位按你手动填的投入金额 " +
        fmtInt(margin) +
        " USDC 全额开满：数量 = 投入金额 × " +
        lev +
        " 倍杠杆 ÷ 开单价 = " +
        fmtQty(qty) +
        "，名义仓位 " +
        fmtInt(notional) +
        " USDC，所需保证金 " +
        fmtInt(needMargin) +
        " USDC（投入金额已全额使用，没有剩余）。") +
      "止损距离 " +
      stopDistPct.toFixed(2) +
      "%（" +
      (finalStopDist / atrAbs).toFixed(2) +
      " 倍平均波幅）。" +
      stopPhrase +
      "。单边手续费按 " +
      fmtFeePct(feePct) +
      " 计入保本距离与数量——来源：" +
      feeLabel +
      "。被止损概率用带漂移的首达模型估：漂移强度随开单价贴关键位的程度连续变化（" +
      factorNote +
      "），越贴着关键位开单概率越低，不再用会被止损距离约掉的简单比值，所以每个价的概率都不同；亏损期望 = 被止损概率 × 实际止损金额。监控中若出现已确认的不利蜡烛形态（《日本蜡烛图技术》口径），止损优先取形态证伪位，不死守这个固定百分比止损。",
  );
  logic.push(
    "成交后操作：按挂单价挂好单后点下方「盯盘」，这笔单会自动同步到旁聊布防——价格到挂单价时在旁聊提醒你成交，成交瞬间立刻挂上初始止损 " +
      fmtP(stop) +
      "；成交后自动开始 K 线监控，价格越过开仓价、到达保本价 " +
      fmtP(bePrice) +
      " 一带，立刻把止损挪到成本价 " +
      fmtP(entry) +
      "；持仓后若跌破支撑／升破阻力，或连续收盘向不利方向走且幅度扩大、已接近手动止损线（形态证伪位或关键支撑／阻力），会提醒提前止损；消息面突发利空（川普发文、重要数据）也可提前止损，提醒都由艾露在旁聊里发；然后每根 15 分钟 K 线收盘按贝叶斯结论决定去留。观察窗 " +
      holdC +
      " 根：窗口内价格没到过盈亏平衡（没越过开仓价），第 " +
      holdC +
      " 根收盘直接发撤单通知，按市价平仓走人，不等止损被扫。",
  );

  /* 候选列表按距离惩罚后评分升序（无效档排最后、档内再按评分）；
     超过 2 倍波幅的候选照常列出，只是没参与推荐价比选。 */
  const sortedCands = candList
    .slice()
    .sort((a, b) =>
      a.r.valid !== b.r.valid ? (a.r.valid ? -1 : 1) : a.r.score - b.r.score || a.r.pStop - b.r.pStop,
    );
  // 基本并列判定：参与比选的候选里，推荐价与评分最接近的另一档差距
  // <1 USDC 时在 ★ 旁注明，免得「评分最小」被误读成明显更优。
  const rivalScores = pickPool.filter((c) => c !== bestCand).map((c) => c.r.score);
  const tieGap = rivalScores.length ? Math.min.apply(null, rivalScores) - bestCand.r.score : null;
  const tieNote =
    tieGap !== null && tieGap < 1
      ? "（与最接近的候选评分差距 " + tieGap.toFixed(2) + " USDC，基本并列）"
      : "";
  const resultText =
    "挂单价格：" +
    fmtP(entry) +
    "\n" +
    "建议初始止损价格：" +
    fmtP(stop) +
    "\n" +
    "对应止损金额（含双边手续费，正好等于最多亏、绝不超过）：-" +
    fmtInt(stopAmount) +
    "\n" +
    "仓位数量（按投入金额全额开满）：" +
    fmtQty(qty) +
    "\n" +
    "所需保证金：" +
    fmtInt(needMargin) +
    " USDC\n" +
    "投入金额使用：" +
    fmtInt(needMargin) +
    " / " +
    fmtInt(margin) +
    " USDC（已全额使用）\n" +
    "预估被止损概率：" +
    (pStop * 100).toFixed(2) +
    "%\n" +
    "概率因子拆解（生效价 " +
    fmtP(entry) +
    "：基础概率依次乘上各因子得到被止损概率，概率上下限 1%–85%）：\n" +
    effCand.r.factors
      .map(
        (fi) =>
          "• " +
          fi.name +
          "：" +
          (fi.counted ? fi.value + "（" + fi.note + "）" : "无数据、未计入（" + fi.note + "）"),
      )
      .join("\n") +
    "\n" +
    "亏损期望：-" +
    fmt2(expLoss) +
    " USDC\n" +
    "单边手续费：" +
    fmtFeePct(feePct) +
    "（" +
    feeLabel +
    "）\n" +
    "候选价对比（" +
    (dir === "long" ? "做多" : "做空") +
    "，按距离惩罚后评分从低到高；评分 = 亏损期望 ×（1 + 0.3 × 距现价倍波幅），距现价超过 2 倍波幅的不参与推荐）：\n" +
    sortedCands
      .map(
        (c) =>
          "• " +
          (dir === "long" ? "做多 " : "做空 ") +
          fmtP(c.entry) +
          "（" +
          c.label +
          (c === curCand ? "，现价" : "") +
          (c === bestCand ? "，★ 推荐价（" + pickRuleText + "）" + tieNote : "") +
          (c === manualCand ? "，挂单价框当前值" : "") +
          "）：初始止损 " +
          (c.r.valid ? fmtP(c.r.stop) : "—") +
          "，止损距离 " +
          (c.r.valid ? c.r.stopDistPct.toFixed(2) + "%" : "—") +
          "，数量 " +
          fmtQty(c.r.qty) +
          "，所需保证金 " +
          fmtInt(c.r.needMargin) +
          " USDC" +
          (!c.r.valid ? "（手续费已超过最多亏，不可交易）" : "") +
          "，止损金额 -" +
          fmtInt(c.r.stopAmount) +
          " USDC，被止损概率 " +
          (c.r.pStop * 100).toFixed(2) +
          "%，亏损期望 -" +
          fmt2(c.r.expLoss) +
          " USDC，距现价 " +
          c.r.distAtr.toFixed(2) +
          " 倍波幅，距离惩罚后评分 " +
          fmt2(c.r.score) +
          (c.r.valid && c.r.distAtr > 2.0 ? "（超过 2 倍波幅，不参与推荐）" : ""),
      )
      .join("\n") +
    (manualCand && !sortedCands.includes(manualCand)
      ? "\n• " +
        (dir === "long" ? "做多 " : "做空 ") +
        fmtP(manualCand.entry) +
        "（手动挂单价（你自己定的价），挂单价框当前值，不在候选档里）：初始止损 " +
        (manualCand.r.valid ? fmtP(manualCand.r.stop) : "—") +
        "，止损距离 " +
        (manualCand.r.valid ? manualCand.r.stopDistPct.toFixed(2) + "%" : "—") +
        "，数量 " +
        fmtQty(manualCand.r.qty) +
        "，所需保证金 " +
        fmtInt(manualCand.r.needMargin) +
        " USDC" +
        (!manualCand.r.valid ? "（手续费已超过最多亏，不可交易）" : "") +
        "，止损金额 -" +
        fmtInt(manualCand.r.stopAmount) +
        " USDC，被止损概率 " +
        (manualCand.r.pStop * 100).toFixed(2) +
        "%，亏损期望 -" +
        fmt2(manualCand.r.expLoss) +
        " USDC，距现价 " +
        manualCand.r.distAtr.toFixed(2) +
        " 倍波幅（手动价不受距离上限与惩罚影响）"
      : "") +
    "\n" +
    "简要逻辑：\n" +
    logic.map((t) => "• " + t).join("\n");

  return { analysis, candidates: sortedCands, best: bestCand, eff: effCand, manual: manualCand, curCand, resultText };
}
