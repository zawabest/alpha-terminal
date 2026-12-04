/* 行情接口（移植自「投研终端｜超短线交易辅助」已上线口径）：
   全部来自 Hyperliquid 公开接口（api.hyperliquid.xyz/info），拉不到就如实
   返回 null / unknown，绝不编造价格。币安在本机返回 451 走不通，只走
   Hyperliquid；股票永续在 xyz dex。 */

export const STOCK = [
  "NVDA", "AAPL", "TSLA", "META", "MSFT", "AMD", "MU", "COIN", "MSTR",
  "AMZN", "GOOGL", "NFLX",
];

export interface Candle {
  ct: number; // 收盘时刻 ms
  o: number;
  h: number;
  l: number;
  c: number;
  v?: number; // 成交量（画图用；缺失时图上不画量柱）
}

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

/* 拉最近约 48 根 15 分钟 K 线（约 12 小时），供 ATR 与支撑/阻力推导。 */
export function fetchCandles(symbol: string): Promise<Candle[]> {
  const f = feedKind(symbol);
  if (f.type === "hl") {
    const now = Date.now();
    return fetchJSON<HlCandle[]>("https://api.hyperliquid.xyz/info", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "candleSnapshot",
        req: { coin: f.coin, interval: "15m", startTime: now - 50 * 15 * 60000, endTime: now },
      }),
    }).then((rows) => rows.map((r) => ({ ct: +r.T, o: +r.o, h: +r.h, l: +r.l, c: +r.c })));
  }
  const url =
    "https://fapi.binance.com/fapi/v1/klines?symbol=" +
    encodeURIComponent(f.symbol) +
    "&interval=15m&limit=50";
  return fetchJSON<unknown[][]>(url)
    .catch(() =>
      fetchJSON<unknown[][]>(
        "https://api.binance.com/api/v3/klines?symbol=" + encodeURIComponent(f.symbol) + "&interval=15m&limit=50",
      ),
    )
    .then((rows) =>
      rows.map((r) => ({ ct: Number(r[6]), o: Number(r[1]), h: Number(r[2]), l: Number(r[3]), c: Number(r[4]) })),
    );
}

/* 拉某个时刻附近约 50 根 15 分钟 K 线（提醒详情画图用）：以 endMs 为右界
   往前取，让图能覆盖触发前的那一波与触发点。拉不到就抛错，图位如实留空。 */
export function fetchCandlesAround(symbol: string, endMs: number): Promise<Candle[]> {
  const f = feedKind(symbol);
  if (f.type === "hl") {
    return fetchJSON<HlCandle[]>("https://api.hyperliquid.xyz/info", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "candleSnapshot",
        req: { coin: f.coin, interval: "15m", startTime: endMs - 50 * 15 * 60000, endTime: endMs },
      }),
    }).then((rows) =>
      rows.map((r) => ({ ct: +r.T, o: +r.o, h: +r.h, l: +r.l, c: +r.c, v: r.v !== undefined ? +r.v : undefined })),
    );
  }
  const url =
    "https://fapi.binance.com/fapi/v1/klines?symbol=" +
    encodeURIComponent(f.symbol) +
    "&interval=15m&limit=50&endTime=" +
    Math.round(endMs);
  return fetchJSON<unknown[][]>(url).then((rows) =>
    rows.map((r) => ({ ct: Number(r[6]), o: Number(r[1]), h: Number(r[2]), l: Number(r[3]), c: Number(r[4]), v: Number(r[5]) })),
  );
}

/* 只保留已收盘且数据 sane 的 K 线，最多取最近 48 根。 */
export function closedCandles(rows: Candle[]): Candle[] {
  const now = Date.now();
  return rows.filter((r) => r.ct < now && r.c > 0 && r.h >= r.l && r.l > 0).slice(-48);
}

export function atrOf(candles: Candle[]): number | null {
  if (!candles.length) return null;
  const sum = candles.reduce((a, r) => a + (r.h - r.l), 0);
  const v = sum / candles.length;
  return v > 0 ? v : null;
}

/* 支撑/阻力推导（与超短线交易辅助同一口径）：已收盘 K 线里现价下方的
   最低点 = 支撑，现价上方的最高点 = 阻力。 */
export function deriveLevels(
  candles: Candle[],
  cur: number,
): { sup: number | null; res: number | null } {
  let sup: number | null = null;
  let res: number | null = null;
  (candles || []).forEach((r) => {
    if (r.l > 0 && r.l < cur && (sup === null || r.l < sup)) sup = r.l;
    if (r.h > 0 && r.h > cur && (res === null || r.h > res)) res = r.h;
  });
  return { sup, res };
}

/* 拉实时现价：只拉这一个标的，不拉全市场。
   旧写法用 allMids 把整个板块成千上万个标的的价格表整张下载、只取其中
   一个——盯几个标的就整张拉几遍。现在改用单标的 l2Book（只带 coin 参数、
   只回这一个标的的订单簿）：现价取最优买价与最优卖价的中间价——allMids
   给的本来就是中间价，口径不变、数值定义不变，只是拉取范围从全市场缩
   到这一个标的；不活跃标的盘口是实时挂单、不会拿几分钟前的成交价冒充
   现价。单边盘口只有一侧时用那一侧的价；两侧都没有才返回 null。单次
   尝试带 4 秒超时、网络/超时/5xx 交给 withRetry 退避重试（postInfo
   内置）；未知标的接口直接报错、重试后仍失败才返回 null，绝不拿旧价
   冒充现价。币安兜底的标的本来就是单标的 ticker 接口，口径不变。 */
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

/* 强制现拉一份 meta 并刷新缓存：metaUniverseCached 的缓存是整页生命
   周期级的，只靠它，杠杆永远停在页面打开后第一次拉到的值。标的在位
   期间的 30 秒保鲜刷新要真正重拉标的信息（最大杠杆），必须走这条。 */
function metaUniverseFresh(dex: string): Promise<HlMetaAsset[] | null> {
  metaCache.delete(dex);
  return metaUniverseCached(dex);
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
  canonical: string; // 交易所官方标识，如 xyz:GOOGL / BTC
  dex: "main" | "xyz" | "binance";
  maxLeverage: number | null; // 该标的交易所最大杠杆（币安路径拿不到 = null）
}

/* meta 里 maxLeverage 字段转数字（拿不到 / 非正数 = null）。 */
function maxLevOf(a: HlMetaAsset): number | null {
  const v =
    typeof a.maxLeverage === "number"
      ? a.maxLeverage
      : parseFloat(String(a.maxLeverage ?? ""));
  return v > 0 ? v : null;
}

/* 按规范名现拉该标的的交易所最大杠杆（保鲜刷新专用）：绕过整页缓存
   现拉对应板块的 meta 再查这个标的——xyz 标的查 xyz 板块、其余查主
   板块。币安口径标的（规范名以 USDT 结尾、不在 Hyperliquid meta 里）
   没有这个数据源，返回 null；接口拉不到同样返回 null，调用方保留
   上一轮的好值、不拿空值顶掉。 */
export async function fetchMaxLeverageFresh(canonical: string): Promise<number | null> {
  const name = (canonical || "").trim().toUpperCase();
  if (!name) return null;
  const u = await metaUniverseFresh(name.startsWith("XYZ:") ? "xyz" : "").catch(
    () => null,
  );
  if (!u) return null;
  const a = metaIndex(u).get(name);
  return a ? maxLevOf(a) : null;
}
export type ResolveResult =
  /* correctedFrom：精确匹配没命中、靠唯一近似纠正命中时，存用户实际
     输入的（归一化后的）错名；调用方据此把输入框直接改成规范名。 */
  | { status: "found"; info: SymbolResolution; correctedFrom?: string }
  | { status: "notfound" }
  | { status: "unknown" };

/* Damerau–Levenshtein 编辑距离（相邻两字写反算 1 次编辑）：覆盖打错
   字母、漏字、多字、相邻换位这几类常见手误。 */
function editDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev2: number[] | null = null;
  let prev: number[] = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur: number[] = [i, ...new Array<number>(n).fill(0)];
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min((prev[j] ?? 0) + 1, (cur[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + cost);
      if (prev2 && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        v = Math.min(v, (prev2[j - 2] ?? 0) + 1);
      }
      cur[j] = v;
    }
    prev2 = prev;
    prev = cur;
  }
  return prev[n] ?? 0;
}

/* 唯一近似纠正：在主板块 + xyz 板块全部真实标的里找与 base 编辑距离
   最近的那个。只有「最近距离不超阈值、且最近的只有一个」才纠正——
   并列最近（两个一样近）或都不近，一律返回 null 不猜，交给上层报
   找不到。阈值：名字 ≤4 字只许错 1 处，≥5 字许错 2 处；名字不足 3 字
   不纠正（太短、像的太多）。xyz 标的比较时去掉 XYZ: 前缀比名字本体，
   纠正结果仍用带前缀的规范名。 */
export function findUniqueCorrection(
  base: string,
  mainU: HlMetaAsset[] | null,
  xyzU: HlMetaAsset[] | null,
): SymbolResolution | null {
  if (base.length < 3) return null;
  const maxDist = base.length <= 4 ? 1 : 2;
  let best: SymbolResolution | null = null;
  let bestDist = Infinity;
  let tie = false;
  const seen = new Set<string>();
  const consider = (u: HlMetaAsset[] | null, dex: "main" | "xyz") => {
    if (!u) return;
    for (const a of u) {
      const rawName = String(a.name ?? "");
      if (!rawName || seen.has(rawName)) continue;
      seen.add(rawName);
      const cmp =
        dex === "xyz" ? rawName.toUpperCase().replace(/^XYZ:/, "") : rawName.toUpperCase();
      if (cmp === base) continue;
      if (Math.abs(cmp.length - base.length) > maxDist) continue;
      const dist = editDistance(base, cmp);
      if (dist > maxDist) continue;
      if (dist < bestDist) {
        bestDist = dist;
        best = { canonical: rawName, dex, maxLeverage: maxLevOf(a) };
        tie = false;
      } else if (dist === bestDist) {
        tie = true;
      }
    }
  };
  consider(mainU, "main");
  consider(xyzU, "xyz");
  return best !== null && !tie ? best : null;
}

/* 把手填的标的名解析成交易所规范名：先查 Hyperliquid 主板块 meta，再查
   xyz 板块 meta（股票永续）；精确名两边都没有时，在全部真实标的里找
   唯一近似的自动纠正（打错字母/漏字/换位，correctedFrom 标明纠正前
   的错名，并列最近或都不近不纠正）；仍没有、币安也拉不到价 →
   notfound；接口本身没响应 → unknown（不冒充找不到）。 */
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
    return { canonical: String(a.name), dex, maxLeverage: maxLevOf(a) };
  };
  const first = hintXyz ? tryDex("xyz") : tryDex("main");
  if (first) return { status: "found", info: first };
  const second = hintXyz ? tryDex("main") : tryDex("xyz");
  if (second) return { status: "found", info: second };
  if (mainU && xyzU) {
    /* 精确名两边都没有：名字很可能打错了——在两边全部真实标的里找
       唯一近似的那个自动纠正（并列最近或都不近就不纠正，继续往下
       走币安核对、最终如实报找不到，绝不乱猜）。 */
    const fixed = findUniqueCorrection(base, mainU, xyzU);
    if (fixed) return { status: "found", info: fixed, correctedFrom: base };
    const p = await fetchLivePrice(raw).catch(() => null);
    if (p && p > 0)
      return {
        status: "found",
        info: { canonical: base + "USDT", dex: "binance", maxLeverage: null },
      };
    return { status: "notfound" };
  }
  return { status: "unknown" };
}

/* 价格显示：按量级给小数位（与交易终端观感一致）。 */
export function fmtPrice(v: number | null | undefined): string {
  if (v === null || v === undefined || !isFinite(v)) return "—";
  const a = Math.abs(v);
  const d = a >= 1000 ? 2 : a >= 100 ? 2 : a >= 1 ? 3 : 5;
  return v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
}
