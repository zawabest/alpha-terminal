import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import { api, type ApiResponse } from "./api";
import type { Actions } from "../../server/src/actions";
import {
  atrOf,
  closedCandles,
  deriveLevels,
  fetchCandles,
  fetchLivePrice,
  resolveSymbol,
  type ResolveResult,
} from "./engine";
import {
  activeEventWindows,
  activeWindowSpans,
  activeWindows,
  nextWindowAfter,
  type WindowSpan,
} from "./windows";
/* 完整开仓分析引擎（与原「投研终端｜开仓辅助」同一个 analyzeCore，逐字
   复制自原空间 engine.ts）：手动「分析」按钮在浏览器里现算，与信号触发
   时 fusion-ronghe-analyze.ts 在主机上跑的是同一套口径、同一批现拉数据，
   唯一区别是手动分析不计信号因子。 */
import {
  fetchOrderBook,
  fetchPolymarketFactor,
  fetchRecentCandles,
  fetchTakerFeePct,
  deriveLevels as fullDeriveLevels,
  fetchLivePrice as fullFetchLivePrice,
  type Candle as FullCandle,
  type Dir as FullDir,
  type PolyResult,
} from "./full-engine";
import { fmtInputPrice } from "./format";
import { AUTO_HOLD_C, FORM_KEY, loadForm, type FormStore, type RrLevel } from "./form";
import { manualSnapshotAna, parseAna, runAnalyzeSide, type ManualAna, type ManualAnaCtx } from "./ana";
import { monitorInWindow } from "./helpers";
import { CheckItem, MovedWatchCard, blockedChecksFor, checkWasNotified } from "./components/checks";
import { DirChoiceSwitch, ManualAnalysisView } from "./components/ManualAnalysisView";
import { WatchItem } from "./components/WatchItem";
import { MonitorItem } from "./components/MonitorItem";
import { nextTrendHold, type SignalKind, type TrendHold, type TrendKind } from "./icons";
import type {
  Check,
  Monitor,
  Snapshot,
  StartWatchArgs,
  Watch,
} from "./types";

const FIELDS = actionFields<typeof Actions>();

/* 标的找不到时的统一提示：识别完成即明确报出来（按钮禁用时点不到
   校验，也要让用户当场知道是找不到、不是卡住了）。 */
const SYMBOL_NOTFOUND_MSG =
  "找不到这个标的（Hyperliquid 主板块与 xyz 股票板块都没有），换个名字试试。";

/* 布防前手续费预检（2026-12-06 用户定版）：手续费按名义本金（投入 ×
   杠杆）收、不按投入收，双边手续费 = 名义本金 × 单边费率% × 2。分析
   引擎的口径里，候选价的止损距离 = 最多亏 ÷ 数量 − 每单位双边手续
   费，手续费一旦 ≥ 最多亏，止损距离 ≤ 0、任何候选价都算不出有效止
   损（引擎原文「不可交易：双边手续费已超过最多亏」）——这种参数布
   防下去，触发了也永远算不出单。所以布防入口先按布防当下的费率
   （表单值，空时现拉实时 taker 费率）算一遍：填完参数就看到手续
   费与最多亏的对比；手续费 ≥ 最多亏时直接拦住布防，并列出能算出
   单的调整方向（调小投入 / 调低杠杆 / 提高最多亏，各给一个照着改
   就能通过的具体数）。预检通过时不改变原有布防与分析流程。 */
export interface FeePrecheck {
  notional: number; // 名义本金 = 投入 × 杠杆
  doubleFee: number; // 双边手续费 USDC
  blocked: boolean; // 手续费 ≥ 最多亏 → 算不出候选价
  suggestions: string[]; // blocked 时能算出单的调整方向
}

function fmtFeeMoney(v: number): string {
  return v.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

/* 把「恰好等于门槛」的边界值往可行一侧收一档：手续费必须严格小于
   最多亏，等于门槛的建议值照着填仍会被拦，所以建议值一律取门槛
   以内的整数/整档。 */
function floorBelow(raw: number, step: number): number {
  let v = Math.floor(raw / step) * step;
  if (v >= raw) v -= step;
  return v;
}

export function feePrecheck(
  margin: number,
  lev: number,
  maxLoss: number,
  feePct: number,
): FeePrecheck {
  const notional = margin * lev;
  const doubleFee = (notional * feePct * 2) / 100;
  const blocked = feePct > 0 && doubleFee >= maxLoss;
  const suggestions: string[] = [];
  if (blocked) {
    // 名义本金上限：手续费恰好吃掉最多亏时的名义本金，实际必须比它小。
    const maxNotional = (maxLoss * 100) / (feePct * 2);
    const rawMargin = maxNotional / lev;
    const marginStep = rawMargin >= 1000 ? 100 : rawMargin >= 100 ? 10 : 1;
    const sugMargin = floorBelow(rawMargin, marginStep);
    if (sugMargin > 0)
      suggestions.push(`调小投入：降到 ${fmtFeeMoney(sugMargin)} USDC 以内`);
    const rawLev = maxNotional / margin;
    const levStep = rawLev >= 10 ? 1 : 0.5;
    const sugLev = floorBelow(rawLev, levStep);
    if (sugLev >= 1)
      suggestions.push(`调低杠杆：降到 ${fmtFeeMoney(sugLev)} 倍以内`);
    const sugMaxLoss = Math.floor(doubleFee) + 1;
    suggestions.push(`提高最多亏：提到 ${fmtFeeMoney(sugMaxLoss)} USDC 以上`);
  }
  return { notional, doubleFee, blocked, suggestions };
}

export function App() {
  const queryClient = useQueryClient();
  const [symbolInput, setSymbolInput] = useState("");
  const [form, setForm] = useState<FormStore>(loadForm);
  const [resolveState, setResolveState] = useState<
    | { phase: "idle" }
    | { phase: "resolving" }
    | { phase: "done"; result: ResolveResult }
  >({ phase: "idle" });
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [snapshotLoading, setSnapshotLoading] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  /* 事件日历重读按钮的回执（点了「重新读取」之后显示在提示条里）。 */
  const [calendarMsg, setCalendarMsg] = useState<string | null>(null);
  /* 布防预检正在现拉费率（表单费率留空时）：进行中只在按钮行下方出
     小提示，按钮文案不变、保持可点，防重复在 onStart 里按此状态拦。 */
  const [armChecking, setArmChecking] = useState(false);
  const [prices, setPrices] = useState<Record<string, number>>({});
  /* 每个标的的趋势图标显示方向（只供监控卡片价格旁的趋势图标用，
     纯展示、不进任何监控/分析判定）：由已收盘 15 分钟 K 线动量算出、
     经 nextTrendHold 迟滞保持（贝叶斯 v1），30 秒现价不参与。判定由服务端在
     fetchLivePrices 同一次响应里随价格一起带回（手机直连拉 K 线
     时通时不通、各标的图标会错开时间冒出来），客户端只做迟滞显示。
     trendHoldRef 存每标的的保持状态，trendFetchRef 存每标的上次随
     刷价请求趋势的时刻（60 秒内不重复请求，已收盘集合 15 分钟才变
     一次）。 */
  const [trendBySymbol, setTrendBySymbol] = useState<Record<string, TrendKind>>({});
  /* 贝叶斯 v1 拐点图标：当前候选段后验 ≥ τ 的方向（服务端随趋势后验
     同一次带回），后验跌回 τ 以下即消失，不拿历史判定冒充当前状态。 */
  const [turnBySymbol, setTurnBySymbol] = useState<Record<string, SignalKind>>({});
  /* 正在监控卡的当前支撑/阻力（2026-12-15 用户令）：服务端
     fetchLivePrices 随现价同一次响应带回、按自动分析口径现推导
     （最近约 20 根已收盘 15 分钟 K 线，现价下方最低点/上方最高点），
     卡片详情文字与 K 线图两条线共用这一份。取不到为 null 显示
     「—」，绝不回退布防快照；等待窗口的标的不进取数集合。 */
  const [levelsBySymbol, setLevelsBySymbol] = useState<
    Record<string, { support: number | null; resistance: number | null }>
  >({});
  const levelSymbolsKeyRef = useRef<string>("");
  const trendHoldRef = useRef<Record<string, TrendHold>>({});
  const trendFetchRef = useRef<Record<string, number>>({});
  /* priceLoadRef 指向当前价格 effect 的 load（标的集合变了跟着换），
     供页面回前台时立刻补拉一轮；priceLoadInFlightRef 防止 30 秒定
     时器与回前台补拉叠在一起重拉。 */
  const priceLoadRef = useRef<() => void>(() => {});
  const priceLoadInFlightRef = useRef(false);
  const [nowTick, setNowTick] = useState(() => new Date());
  const resolveSeq = useRef(0);
  /* 手动分析与盯盘（从原开仓辅助搬来）：manualAna 存最近一次手动分析的
     取数快照与双向输出；entryEdits 是两个方向各自的挂单价编辑框文本，
     改后用同一份 ctx 本地重算；watchMsg 是盯盘建单/关闭的反馈。 */
  const [manualAna, setManualAna] = useState<ManualAna | null>(null);
  const [anaRunning, setAnaRunning] = useState(false);
  const [anaError, setAnaError] = useState<string | null>(null);
  /* 方向选择（三档口径）：null = 「推荐」档（默认，没手动选），显示与
     盯盘都按最近一次分析的推荐方向；选做多/做空 = 手动选定——先在表单
     里选好再点「分析」，结果就按选定方向出，分析后也能随时切换（两边
     结果已同时算好）。选择不保存：换标的清回「推荐」；选择器只有表单
     里这一组（分析结果卡片里不再重复放），始终高亮当前档，不存在看不见
     的残留方向。手动分析与监控是
     两条独立入口：这里的选择只活在手动分析里，监控触发时的自动分析
     永远按推荐口径算，不读这个状态。 */
  const [choiceDir, setChoiceDir] = useState<FullDir | null>(null);
  const [entryEdits, setEntryEdits] = useState<Record<FullDir, string>>({ long: "", short: "" });
  const [watchMsg, setWatchMsg] = useState<string | null>(null);
  const manualAnaRef = useRef<ManualAna | null>(null);
  const appliedEntryRef = useRef<Record<FullDir, number | null>>({ long: null, short: null });
  /* 表单里的开仓价 / 关键支撑 / 关键阻力（2026-12-04 用户定版补回，
     与原开仓辅助同口径）：识别成功时用自动算出的值填默认——开仓价 =
     识别快照现价、支撑/阻力 = 快照推导的关键位；用户手改后以手改的
     为准（priceManualRef 标记，换标的时标记与值一起按新标的重置）。
     不进 localStorage 持久化：这三个值只对当前标的有意义，存下来只会
     在下次打开时拿旧标的的价冒充。开仓价手改后只喂手动分析（作为
     manualEntry，手改才传、没改传 null 与此前完全一致）；支撑/阻力
     手改后喂手动分析的关键位，并作为布防快照存进这一笔监控（监控
     触发时的自动分析仍由运行器现算关键位，不读这里）。 */
  const [priceForm, setPriceForm] = useState({ entry: "", support: "", resistance: "" });
  const priceManualRef = useRef({ entry: false, support: false, resistance: false });
  const priceSymbolRef = useRef<string | null>(null);
  /* 识别标的后系统自动填进表单的、按标的拉取的默认值（单边费率 =
     现拉的 taker 费率、杠杆 = 该标的交易所最大杠杆）：记下系统当时
     填入的确切文本，供 30 秒保鲜判断「格子里的还是不是系统值」——
     只有仍是系统值（或还空着）才刷新，用户手改过的在 onChange 里
     把对应记录抹掉、保鲜一律不覆盖。清空不看这个记录：标的删空或
     换掉时，费率与杠杆整格无条件清空（见 clearAutoValues）。观察窗
     口是固定默认、不按标的拉取，不进这套清空（见 AUTO_HOLD_C 处注
     释）；投入、最多亏是用户自己的参数，永远不碰（2026-12-04 用户
     定版）。 */
  const autoFormRef = useRef<{
    feePct: string | null;
    lev: string | null;
    holdC: string | null;
  }>({
    feePct: null,
    lev: null,
    holdC: null,
  });
  /* 当前已识别成功的标的（规范名 + 交易所最大杠杆）与产生它的原始
     输入：供标的在位期间的定时刷新用（开仓价 / 支撑阻力 / 费率一直
     保持最新；杠杆不在刷新里——它只在识别标的、换标的时拉一次，这
     里的 maxLeverage 就是识别那一刻的值，供布防与分析取用），也供
     识别 effect 判断「输入已经不是刚才那个标的了」——是就先清掉旧
     标的的自动值再重新拉（2026-12-04 用户定版）。纠正流程把输入框
     改成规范名时，raw === 规范名，不算换标的。 */
  const resolvedRef = useRef<{ canonical: string; maxLeverage: number | null } | null>(null);
  const lastRawRef = useRef<string | null>(null);

  /* 清掉全部「按标的拉取的自动值」：开仓价 / 关键支撑 / 关键阻力整
     组清，单边费率与杠杆也整格无条件清——它们都是按标的拉的值，标
     的删空或换掉时旧值没有任何意义，必须空出来等新标的的值填进来
     （2026-12-04 用户定版：用户实测标的没填时费率、杠杆两个格子还
     有内容，就是没清干净）。此前只在格子里的值仍等于系统登记的自
     动值时才清，但表单会持久化进 localStorage、登记值不会，页面重
     载后登记对不上、旧值就赖在格子里清不掉，所以改为无条件清。观
     察窗口不是按标的拉的（固定默认，见 AUTO_HOLD_C 处注释），不清；
     投入、最多亏是用户自己的参数，永远不碰。标的删空与换新标的共
     用这一套。 */
  const clearAutoValues = () => {
    setPriceForm({ entry: "", support: "", resistance: "" });
    priceManualRef.current = { entry: false, support: false, resistance: false };
    priceSymbolRef.current = null;
    resolvedRef.current = null;
    lastRawRef.current = null;
    setForm((f) => ({ ...f, feePct: "", lev: "" }));
    autoFormRef.current = {
      feePct: null,
      lev: null,
      holdC: autoFormRef.current.holdC,
    };
  };

  useEffect(() => {
    try {
      localStorage.setItem(FORM_KEY, JSON.stringify(form));
    } catch {
      /* ignore */
    }
  }, [form]);

  /* 状态首拉必须扛得住一次抖动：手机网络下 getState 偶发失败/超时，
     以前失败后页面就拿空数组当真——监控区按「没内容就隐藏」的规则
     全部消失，只剩布防表单，看起来像监控被删光了（2026-12-04 用户
     实报：打开只剩小表格、以为正在监控的任务都没了，其实数据一笔
     没少、是这一拉没回来）。对策：自动重试（指数退避）＋回到前台 /
     网络恢复时立刻重拉；数据没回来之前页面显示明确的加载中 /
     加载失败状态（见下方渲染），绝不把「还没拉到」渲染成「没有」。 */
  const stateQuery = useQuery({
    queryKey: ["fusion-state"],
    queryFn: () => api.getState({}),
    refetchInterval: 30000,
    retry: 3,
    retryDelay: (attempt) => Math.min(1000 * 2 ** attempt, 8000),
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
  });
  /* 只有真正拿到过数据，才允许按空列表渲染各区；没拿到时 monitors
     等一律只是占位空数组，不能据此把监控区藏起来冒充「没有监控」。 */
  const stateLoaded = stateQuery.data !== undefined;
  const monitors: Monitor[] = stateQuery.data?.monitors ?? [];
  const checks: Check[] = stateQuery.data?.checks ?? [];
  /* 最近提醒时间线的过滤在盯盘列表划分之后算（见下方 notifiedChecks）：
     已建过盯盘的融合结论整卡移入正在盯盘、时间线里不再显示。 */
  /* 盯盘列表划分兜底：服务端已按 ended 划分 watches / endedWatches，这里
     再按行自己的 endedAt 复核一遍——带结束时间的行一律归已结束（哪怕它
     出现在 watches 里，也并回已结束区展示、只带「清除」），未结束的行
     绝不进已结束区。已结束的行只带「清除」、不可能再留在正在盯盘区。 */
  const rawWatches: Watch[] = stateQuery.data?.watches ?? [];
  const rawEndedWatches: Watch[] = stateQuery.data?.endedWatches ?? [];
  /* watches / endedWatches 必须 memo 住：它们若每次渲染都新建数组，下方
     priceSymbols 与价格/趋势 effect 的依赖就跟着每次渲染都变，effect
     不停重跑、把在飞的 K 线请求全部作废——趋势图标就是这样被弄没的
     （2026-12-03 用户报「线都没了」）。 */
  const watches: Watch[] = useMemo(
    () => rawWatches.filter((w) => w.endedAt === null),
    [rawWatches],
  );
  const endedWatches: Watch[] = useMemo(
    () => [
      ...rawEndedWatches,
      ...rawWatches.filter(
        (w) =>
          w.endedAt !== null && !rawEndedWatches.some((e) => e.id === w.id),
      ),
    ],
    [rawWatches, rawEndedWatches],
  );
  /* 融合结论整卡移动（2026-12-04 用户定版，只改显示、记录不动）：一条
     结论只要建过盯盘（source='fusion' 且 checkId 对上），就从最近提醒
     移走、只在正在盯盘里以移入卡片出现；盯盘单已结束的同样算移走
     （盯盘单进已结束区、结论不回最近提醒）。手动分析建的盯盘单没有
     对应结论条目、不参与移动。
     删除口径（同日用户再定版）：点盯盘时最近提醒里那条一并删掉、不是
     临时隐藏——关掉盯盘（关闭即删那笔盯盘单）后结论也不回最近提醒、
     彻底从时间线消失。所以集合以服务端 getState 的 movedCheckIds 为
     准：它按全部融合盯盘单行算、含已被关闭清除的行；本地再并上当前
     可见盯盘单的 checkId 兜底（刚建单、服务端列表还没刷新到的那一
     瞬）。判定记录本身一律不动。 */
  const checksById = useMemo(
    () => new Map(checks.map((c) => [c.id, c])),
    [checks],
  );
  const movedCheckIds = useMemo(() => {
    const s = new Set<string>(stateQuery.data?.movedCheckIds ?? []);
    for (const w of [...watches, ...endedWatches]) {
      if (w.source === "fusion" && w.checkId) s.add(w.checkId);
    }
    return s;
  }, [stateQuery.data, watches, endedWatches]);
  /* 移入卡片挂在哪一笔盯盘上：同一结论建了多笔时，挂最早建的那笔
     （其余笔仍是普通盯盘卡）。结论已被用户从时间线清除（getState 不
     再返回）时查不到、回退普通盯盘卡。 */
  const carrierWatchIdByCheck = useMemo(() => {
    const map = new Map<string, string>();
    const byStart = [...watches].sort((a, b) => a.startedAt - b.startedAt);
    for (const w of byStart) {
      if (w.source !== "fusion" || !w.checkId) continue;
      if (!checksById.has(w.checkId)) continue;
      if (!map.has(w.checkId)) map.set(w.checkId, w.id);
    }
    return map;
  }, [watches, checksById]);
  /* 最近提醒时间线只放真正通知过的判定（checkWasNotified === true）；
     未通知的被卡结论只留在各笔监控卡片详情的被卡列表里（blockedChecksFor
     用 === false，正好互补、不重不漏）；已移入盯盘的结论在这里排除。 */
  const notifiedChecks = useMemo(
    () =>
      checks.filter(
        (c) => checkWasNotified(c) === true && !movedCheckIds.has(c.id),
      ),
    [checks, movedCheckIds],
  );
  const active = useMemo(() => activeWindows(nowTick), [nowTick]);
  const spans = useMemo(() => activeWindowSpans(nowTick), [nowTick]);
  /* 事件窗口：与 hook 同口径——读 getState 带回的最新一期 events.md 原文，
     现算此刻生效的事件窗口（带具体时刻的 🔴 事件，北京时间前后各 1 小时）。
     卡片显示的「当前生效窗口」= 固定窗口 + 事件窗口 + 本笔点击后 1 小时 /
     一直监控，与 hook 的硬门控判定一致；触发记录里存的 windowLabel 是
     触发那一刻的窗口，两者不是一回事、不互相覆盖。 */
  const eventsMarkdown = stateQuery.data?.eventsMarkdown ?? null;
  /* 事件日历读不到（eventsMarkdown 为 null）：事件窗口一条都算不出
     来，页面必须明说，不许静默降级成「只有固定窗口」——2026-12-10
     就这么出的事：日历整天读不到，页面一声不吭，下一个窗口只剩写死
     的固定时段，用户对着日历怎么看怎么对不上。提示只在状态已加载、
     且确有监控卡片会受影响时出现。 */
  const eventsUnreadable =
    stateQuery.data !== undefined && eventsMarkdown === null;
  const eventWins = useMemo(
    () => activeEventWindows(eventsMarkdown, nowTick),
    [eventsMarkdown, nowTick],
  );
  const allSpans = useMemo(() => {
    const merged: Record<string, WindowSpan> = { ...spans };
    for (const w of eventWins) merged[w.id] = { start: w.start, end: w.end };
    return merged;
  }, [spans, eventWins]);
  const nowMs = nowTick.getTime();

  /* 监控按此刻是否在窗口里分两区：在窗口内的进「正在监控」，不在的进
     「等待窗口」。窗口状态随 nowTick（30 秒一跳）重算，窗口一开一关，
     分区、取数集合与价格显示都跟着变，不用手动刷新。 */
  const inWindowMonitors = useMemo(
    () => monitors.filter((m) => monitorInWindow(m, nowMs, active, eventWins)),
    [monitors, nowMs, active, eventWins],
  );
  const waitingMonitors = useMemo(
    () => monitors.filter((m) => !monitorInWindow(m, nowMs, active, eventWins)),
    [monitors, nowMs, active, eventWins],
  );
  /* 等待窗口区卡片上显示的下一个窗口：固定窗口与事件窗口对所有等待中
     的监控是同一个（窗口与标的无关），全页只算一次；随 nowTick 与事件
     日历更新重算，窗口一到对应卡片就自动进「正在监控」区、这里随之
     换成再下一个窗口。算不出时为 null，卡片上不显示这一行。 */
  const nextWin = useMemo(
    () => nextWindowAfter(nowTick, eventsMarkdown),
    [nowTick, eventsMarkdown],
  );
  /* 现价取数集合：只含「有卡片需要这个价格」的标的——在窗口内的监控
     ＋全部盯盘单（盯盘单有自己的观察窗、与敏感窗口无关，照旧拉）。
     等待窗口的监控不进集合；同一标的只要还有一张在窗口内的监控卡或
     任意一张盯盘卡需要它，就继续拉。 */
  const priceSymbols = useMemo(() => {
    const s = new Set<string>();
    inWindowMonitors.forEach((m) => s.add(m.symbol));
    watches.forEach((w) => s.add(w.symbol));
    endedWatches.forEach((w) => s.add(w.symbol));
    return [...s];
  }, [inWindowMonitors, watches, endedWatches]);
  /* effect 依赖用拼好的字符串：标的集合没变就绝不重跑 effect。窗口开 /
     关切换会改变集合、字符串随之变，effect 立刻重跑补拉一轮，不等下
     一个 30 秒定时器。 */
  const priceSymbolsKey = priceSymbols.join(",");
  /* 趋势图标的 15 分钟 K 线给在窗口内的监控卡片与正在盯盘的卡片拉
     （两处共用同一套取数与同一套图标）；等待窗口的监控不拉，已结束
     的盯盘单不拉。 */
  const trendSymbolsKey = useMemo(
    () =>
      [
        ...new Set([
          ...inWindowMonitors.map((m) => m.symbol),
          ...watches.map((w) => w.symbol),
        ]),
      ].join(","),
    [inWindowMonitors, watches],
  );
  /* 支撑/阻力取数集合：只含正在监控（在窗口内）的标的，随现价每
     30 秒同一次 fetchLivePrices 推导刷新；等待窗口的监控不进集合、
     不拉数据，盯盘单不走这条（盯盘卡关键位是建单快照、不动）。 */
  const levelSymbolsKey = useMemo(
    () => [...new Set(inWindowMonitors.map((m) => m.symbol))].join(","),
    [inWindowMonitors],
  );

  useEffect(() => {
    const t = setInterval(() => setNowTick(new Date()), 30000);
    return () => clearInterval(t);
  }, []);

  /* 输入标的 → 自动识别规范名 + 拉现价/关键位（防抖 600ms）。
     输入一变就先清掉旧快照：识别没完成前不许拿上一个标的的行情放行。 */
  useEffect(() => {
    const raw = symbolInput.trim();
    const seq = ++resolveSeq.current;
    setSnapshot(null);
    setSnapshotLoading(false);
    if (!raw) {
      setResolveState({ phase: "idle" });
      setFormError((prev) => (prev === SYMBOL_NOTFOUND_MSG ? null : prev));
      /* 标的被删空：系统自动填的东西全部跟着清空（见 clearAutoValues），
         下次填标的时整组重新按新标的的自动值填（2026-12-04 用户定版）。 */
      clearAutoValues();
      return;
    }
    /* 输入已经不是刚才识别成功的那个标的（也不是纠正流程写回的规范
       名）：先把旧标的的自动值清掉，再重新识别拉取，不让旧值在新标的
       识别完成前冒充新值（2026-12-04 用户定版）。 */
    if (
      priceSymbolRef.current !== null &&
      raw !== lastRawRef.current &&
      raw !== priceSymbolRef.current
    ) {
      clearAutoValues();
    }
    setResolveState({ phase: "resolving" });
    const timer = setTimeout(() => {
      void (async () => {
        const result = await resolveSymbol(raw).catch(
          (): ResolveResult => ({ status: "unknown" }),
        );
        if (resolveSeq.current !== seq) return;
        setResolveState({ phase: "done", result });
        if (result.status === "found" && result.correctedFrom) {
          /* 打错字被唯一近似纠正：直接把输入框里的错字改成规范名，
             纠正就发生在格子里面；改完 effect 会以新名字重跑识别与
             快照，本轮到此为止。 */
          setFormError((prev) => (prev === SYMBOL_NOTFOUND_MSG ? null : prev));
          setSymbolInput(result.info.canonical);
          return;
        }
        if (result.status === "notfound") {
          /* 对不上、也没有唯一接近的：明确提示找不到，不乱猜。 */
          setFormError(SYMBOL_NOTFOUND_MSG);
          return;
        }
        if (result.status !== "found") return;
        setFormError((prev) => (prev === SYMBOL_NOTFOUND_MSG ? null : prev));
        setSnapshotLoading(true);
        const canonical = result.info.canonical;
        const [price, candles] = await Promise.all([
          fetchLivePrice(canonical).catch(() => null),
          fetchCandles(canonical).then(closedCandles).catch(() => [] as ReturnType<typeof closedCandles>),
        ]);
        if (resolveSeq.current !== seq) return;
        setSnapshotLoading(false);
        const levels = price !== null ? deriveLevels(candles, price) : { sup: null, res: null };
        setSnapshot({
          price,
          support: levels.sup,
          resistance: levels.res,
          atrAbs: atrOf(candles),
        });
        /* 开仓价 / 关键支撑 / 关键阻力回填默认值：换了标的就整组换成
           新标的的自动值、手改标记清零；同一标的重复识别时只填没被
           手改过的格，手改过的一律不动（与原开仓辅助同口径）。 */
        if (priceSymbolRef.current !== canonical) {
          priceSymbolRef.current = canonical;
          priceManualRef.current = { entry: false, support: false, resistance: false };
          setPriceForm({
            entry: price !== null ? fmtInputPrice(price) : "",
            support: levels.sup !== null ? fmtInputPrice(levels.sup) : "",
            resistance: levels.res !== null ? fmtInputPrice(levels.res) : "",
          });
        } else {
          setPriceForm((pf) => ({
            entry:
              !priceManualRef.current.entry && price !== null ? fmtInputPrice(price) : pf.entry,
            support:
              !priceManualRef.current.support && levels.sup !== null
                ? fmtInputPrice(levels.sup)
                : pf.support,
            resistance:
              !priceManualRef.current.resistance && levels.res !== null
                ? fmtInputPrice(levels.res)
                : pf.resistance,
          }));
        }
        /* 登记当前标的：在位期间的定时刷新（下方 effect）靠它知道刷
           哪个标的、最大杠杆是多少。 */
        resolvedRef.current = { canonical, maxLeverage: result.info.maxLeverage };
        lastRawRef.current = raw;
        /* 识别成功即把系统默认值填进表单（只填还空着的格，用户已经
           填的一律不动）：单边费率现拉真实 taker 费率填上（拉不到就
           保持留空，分析 / 触发时还会现拉兜底）；杠杆填该标的的交易
           所最大杠杆；观察窗口填固定默认 AUTO_HOLD_C 并登记为自动值
           （它没有按标的拉取的来源，见 AUTO_HOLD_C 处注释）——格子
           里已经是别的值（用户手改过）时不填、不登记。 */
        const fee = await fetchTakerFeePct().catch(() => null);
        if (resolveSeq.current !== seq) return;
        const maxLev = result.info.maxLeverage;
        setForm((f) => {
          let next = f;
          if (f.feePct.trim() === "" && fee !== null && fee > 0) {
            const v = String(Math.round(fee * 10000) / 10000);
            next = { ...next, feePct: v };
            autoFormRef.current.feePct = v;
          }
          if (f.lev.trim() === "" && maxLev !== null && maxLev > 0) {
            const v = String(maxLev);
            next = { ...next, lev: v };
            autoFormRef.current.lev = v;
          }
          if (f.holdC.trim() === "" || f.holdC === AUTO_HOLD_C) {
            if (f.holdC !== AUTO_HOLD_C) next = { ...next, holdC: AUTO_HOLD_C };
            autoFormRef.current.holdC = AUTO_HOLD_C;
          } else {
            autoFormRef.current.holdC = null;
          }
          return next;
        });
      })();
    }, 600);
    return () => clearTimeout(timer);
  }, [symbolInput]);

  /* 标的在位期间的自动值保鲜（2026-12-04 用户定版）：识别成功后、到
     用户下一步操作（布防 / 分析 / 换标的 / 删空）前，每 30 秒把按标
     的拉取的自动值重拉一遍保持最新——开仓价（现价）、关键支撑 / 阻
     力（K 线推导）、单边费率（现拉 taker 费率）。杠杆不在保鲜里：
     它只在识别标的、换标的时拉一次交易所最大杠杆，之后不刷新（用
     户定版：杠杆没必要三十秒刷新）；观察窗口是固定默认、没有拉取
     来源，也不碰。用户手动改过的格子一律不覆盖——开仓价/支撑/阻
     力看 priceManualRef，费率只有格子里仍是系统自动值（或还空着）
     时才更新。
     某一项本轮拉不到只跳过那一项、保留上一轮的好值，不拿空值顶掉，
     也不连累其他项的刷新。 */
  useEffect(() => {
    const t = setInterval(() => {
      const cur = resolvedRef.current;
      if (!cur) return;
      const seq = resolveSeq.current;
      void (async () => {
        const canonical = cur.canonical;
        const [price, candles] = await Promise.all([
          fetchLivePrice(canonical).catch(() => null),
          fetchCandles(canonical).then(closedCandles).catch(() => [] as ReturnType<typeof closedCandles>),
        ]);
        if (resolveSeq.current !== seq) return;
        if (resolvedRef.current?.canonical !== canonical) return;
        if (price !== null) {
          const levels = deriveLevels(candles, price);
          setSnapshot({
            price,
            support: levels.sup,
            resistance: levels.res,
            atrAbs: atrOf(candles),
          });
          setPriceForm((pf) => ({
            entry:
              !priceManualRef.current.entry ? fmtInputPrice(price) : pf.entry,
            support:
              !priceManualRef.current.support && levels.sup !== null
                ? fmtInputPrice(levels.sup)
                : pf.support,
            resistance:
              !priceManualRef.current.resistance && levels.res !== null
                ? fmtInputPrice(levels.res)
                : pf.resistance,
          }));
        }
        const fee = await fetchTakerFeePct().catch(() => null);
        if (resolveSeq.current !== seq) return;
        if (resolvedRef.current?.canonical !== canonical) return;
        setForm((f) => {
          let next = f;
          if (fee !== null && fee > 0) {
            const v = String(Math.round(fee * 10000) / 10000);
            if (
              f.feePct.trim() === "" ||
              (autoFormRef.current.feePct !== null && f.feePct === autoFormRef.current.feePct)
            ) {
              next = { ...next, feePct: v };
              autoFormRef.current.feePct = v;
            }
          }
          /* 杠杆与观察窗口都不在这里写：杠杆只在识别/换标的时拉
             一次、不跟 30 秒刷新；观察窗口是固定默认、没有拉取值
             （见 AUTO_HOLD_C 处注释）。 */
          return next;
        });
      })();
    }, 30000);
    return () => clearInterval(t);
  }, []);

  /* 需要现价的标的（在窗口内的监控＋全部盯盘单，见 priceSymbols）的
     现价与趋势判定：每 30 秒刷新。等待窗口的监控不在集合里、不拉价
     也不拉趋势；窗口开 / 关会改变集合字符串、effect 立刻重跑补拉，
     不等下一个 30 秒。effect 依赖只用标的集合拼成的字符串——集合没
     变就绝不重跑。旧版依赖 priceSymbols 数组引用，而 watches/
     endedWatches 每次渲染都新建数组，effect 被不停重跑、cleanup 每
     次都把在飞的请求作废，图标结果永远落不了地（2026-12-03 用户报
     「线都没了」的根因）。
     价格与趋势图标严格同一步调（2026-12-04 用户定版）：两者都走服务
     端代拉、同一次 fetchLivePrices 响应一起回来、同一轮渲染一起落
     地——价格出来图标就出来，价格拿不到就只有「—」、图标不出，所
     有标的同一逻辑、同一时刻。此前趋势 K 线由手机浏览器逐标的直连
     拉取，各标的的请求各自成败、图标一个一个错开冒出来（SP500 先
     出、其他慢半天），就是不一致的来源，现已废除那条路。拉不到价时
     卡片保留上次数字，不加任何注释小字（用户定版：卡片不要注释）。 */
  useEffect(() => {
    const symbols = priceSymbolsKey === "" ? [] : priceSymbolsKey.split(",");
    const trendSymbols = trendSymbolsKey === "" ? [] : trendSymbolsKey.split(",");
    const levelSymbols = levelSymbolsKey === "" ? [] : levelSymbolsKey.split(",");
    /* 正在监控集合变了（窗口开/关、监控增减）：先清掉旧的支撑/阻力，
       新一轮推导回来前显示「—」，不拿上一段窗口的值冒充当前值。 */
    if (levelSymbolsKeyRef.current !== levelSymbolsKey) {
      levelSymbolsKeyRef.current = levelSymbolsKey;
      setLevelsBySymbol({});
    }
    if (!symbols.length && !trendSymbols.length && !levelSymbols.length) return;
    let cancelled = false;
    const load = async () => {
      if (priceLoadInFlightRef.current) return;
      priceLoadInFlightRef.current = true;
      try {
        /* 趋势判定随现价同一次请求：只带 60 秒内没请求过的标的（已
           收盘 K 线 15 分钟才变一根，不必每 30 秒都重判）；请求发出
           即记时刻占住 60 秒门，本轮没带回判定的（拉不到 / K 线不
           足）释放门，下一轮 30 秒刷新就重试。 */
        const fetchStartedAt = Date.now();
        const dueTrendSymbols = trendSymbols.filter(
          (sym) => fetchStartedAt - (trendFetchRef.current[sym] ?? 0) >= 60000,
        );
        for (const sym of dueTrendSymbols)
          trendFetchRef.current[sym] = fetchStartedAt;
        /* 现价与趋势都走服务端代拉（fetchLivePrices 动作）：手机浏览
           器直连 Hyperliquid 在大陆电信网络下不通，服务端本机拉是通
           的。一次取回全部标的的价与趋势判定，口径与原客户端直拉一
           致（现价 = l2Book 中间价 / 币安 ticker；趋势 = 已收盘 15
           分钟 K 线，HMM 状态后验在服务端算、贝叶斯 v1），
           拿不到的标的价格返回 null、不写价——从没成功过的卡片如实
           显示「—」、图标也不出现，不回退布防价。 */
        const res = await api
          .fetchLivePrices({ symbols, trendSymbols: dueTrendSymbols, levelSymbols })
          .catch(() => null);
        if (cancelled || !res) {
          for (const sym of dueTrendSymbols) {
            if (trendFetchRef.current[sym] === fetchStartedAt)
              trendFetchRef.current[sym] = 0;
          }
          /* 本轮没拉到：支撑/阻力清成 null 显示「—」，不保留旧值
             冒充当前值（现价保留上次数字的既有口径不动）。 */
          if (!cancelled && levelSymbols.length) {
            setLevelsBySymbol((prev) => {
              const next = { ...prev };
              for (const sym of levelSymbols)
                next[sym] = { support: null, resistance: null };
              return next;
            });
          }
          return;
        }
        setPrices((prev) => {
          const next = { ...prev };
          for (const sym of symbols) {
            const p = res.prices[sym];
            if (p !== null && p !== undefined) next[sym] = p;
          }
          return next;
        });
        /* 支撑/阻力与现价同一轮落地：服务端按本次现价现推导的值整份
           覆盖，null 就显示「—」，绝不保留旧值或回退布防快照。 */
        if (levelSymbols.length) {
          setLevelsBySymbol((prev) => {
            const next = { ...prev };
            for (const sym of levelSymbols) {
              next[sym] = res.levels[sym] ?? { support: null, resistance: null };
            }
            return next;
          });
        }
        /* 趋势图标与价格同一轮落地：服务端回的判定先过 nextTrendHold
           迟滞（新状态后验领先当前显示 ≥0.15 才切换）再写 trendBySymbol；
           本轮没判出的标的保留上次图标、不拿现价顶替，并释放 60 秒
           门让下一轮重试。 */
        for (const sym of dueTrendSymbols) {
          const t = res.trends[sym];
          if (!t || t.kind === null || t.lastCt === null || !t.probs) {
            if (trendFetchRef.current[sym] === fetchStartedAt)
              trendFetchRef.current[sym] = 0;
            continue;
          }
          // 贝叶斯 v1：HMM 四态后验 + 迟滞带宽 0.15 决定显示状态；
          // 拐点 V 图标只认当前后验过 τ（t.turn），不过线即清除。
          const prevHold = trendHoldRef.current[sym] ?? null;
          const nextHold = nextTrendHold(prevHold, t.probs, t.lastCt);
          trendHoldRef.current[sym] = nextHold;
          if (prevHold === null || prevHold.shown !== nextHold.shown) {
            setTrendBySymbol((prev) =>
              prev[sym] === nextHold.shown
                ? prev
                : { ...prev, [sym]: nextHold.shown },
            );
          }
          setTurnBySymbol((prev) => {
            if (t.turn === null) {
              if (prev[sym] === undefined) return prev;
              const next = { ...prev };
              delete next[sym];
              return next;
            }
            return prev[sym] === t.turn ? prev : { ...prev, [sym]: t.turn };
          });
        }
      } finally {
        priceLoadInFlightRef.current = false;
      }
    };
    priceLoadRef.current = () => {
      void load();
    };
    void load();
    const t = setInterval(() => void load(), 30000);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [priceSymbolsKey, trendSymbolsKey, levelSymbolsKey]);

  /* 页面回前台立刻补拉一轮现价：手机上页面切到后台 / 息屏时，浏览器的
     定时器会被系统挂起，30 秒刷新实际就停了；回前台后若干等下一轮
     定时器，数字就一直停在旧价上、像死机一样。可见性恢复或窗口重新
     获得焦点时马上补拉（与定时器共用同一个 load，在飞时不叠加）。 */
  useEffect(() => {
    const kick = () => {
      if (document.visibilityState !== "visible") return;
      /* 先刷新时刻：窗口状态（在窗口 / 等待窗口分区、取数集合）按新
         时刻重算，取数集合一变价格 effect 自己会立刻补拉一轮；再走
         一次当前 load 兜底（集合没变时也把价格刷到最新）。 */
      setNowTick(new Date());
      priceLoadRef.current();
    };
    document.addEventListener("visibilitychange", kick);
    window.addEventListener("focus", kick);
    return () => {
      document.removeEventListener("visibilitychange", kick);
      window.removeEventListener("focus", kick);
    };
  }, []);

  const startMutation = useMutation({
    mutationFn: async (mode: "window" | "always") => {
      // 只许用识别成功的规范名布防；没识别出来绝不用手填原文凑数。
      const canonical =
        resolveState.phase === "done" && resolveState.result.status === "found"
          ? resolveState.result.info.canonical
          : null;
      if (!canonical) throw new Error("标的还没识别成功，先确认标的能识别再开始监控。");
      return await api.startMonitor({
        symbol: canonical,
        mode,
        margin: Number(form.margin),
        lev: Number(form.lev),
        maxLoss: Number(form.maxLoss),
        feePct: form.feePct.trim() === "" ? null : Number(form.feePct),
        holdC: Math.max(1, Math.min(12, Math.round(Number(form.holdC) || 3))),
        notifyThresholdPct: 21, // 新布防默认止损敏感度「严格」档（21%）
        rrTier: "strict", // 新布防默认盈亏比敏感度「严格」档（0.79:0.21）
        // 布防快照的关键位：表单里关键支撑/阻力填了合法值就用表单的
        // （含用户手改值），没填才用识别快照的自动推导值。
        support:
          priceForm.support.trim() !== "" && Number(priceForm.support) > 0
            ? Number(priceForm.support)
            : (snapshot?.support ?? null),
        resistance:
          priceForm.resistance.trim() !== "" && Number(priceForm.resistance) > 0
            ? Number(priceForm.resistance)
            : (snapshot?.resistance ?? null),
        atrAbs: snapshot?.atrAbs ?? null,
        startPrice: snapshot?.price ?? null,
      });
    },
    onSuccess: (res) => {
      setFormError(null);
      // 布防成功后自动清空整个表单（标的 + 全部参数 + 方向选择回到
      // 「推荐」档），方便直接填下一笔；刚布防那笔的详情在上方监控
      // 列表里看，按钮下方不再重复显示识别价与已新增提示。
      setSymbolInput("");
      setForm({ margin: "", lev: "", maxLoss: "", feePct: "", holdC: AUTO_HOLD_C });
      setPriceForm({ entry: "", support: "", resistance: "" });
      priceManualRef.current = { entry: false, support: false, resistance: false };
      priceSymbolRef.current = null;
      autoFormRef.current = { feePct: null, lev: null, holdC: null };
      setChoiceDir(null);
      if (!res.fileSynced && !res.syncQueued) {
        setFormError("已保存，但监控文件同步失败，监控可能未生效，请稍后重试或联系助手处理。");
      }
      void queryClient.invalidateQueries({ queryKey: ["fusion-state"] });
    },
    onError: (e) => setFormError(e instanceof Error ? e.message : String(e)),
  });

  /* 重新读取事件日历：派后台 agent 去拿日历的后端文件（最新一期
     events.md）存回本空间；读取是异步的，存回后状态刷新（30 秒轮询）
     自动带上事件窗口、提示条随之消失。回执直接显示在提示条里。 */
  const calendarRefreshMutation = useMutation({
    mutationFn: async () => await api.refreshEventCalendar({}),
    onSuccess: (res) => {
      setCalendarMsg(
        res.started
          ? "已开始重新读取，读完存回后事件窗口会自动补上，稍等一会儿再看。"
          : res.message,
      );
      void queryClient.invalidateQueries({ queryKey: ["fusion-state"] });
    },
    onError: (e) =>
      setCalendarMsg(
        `重新读取没启动起来：${e instanceof Error ? e.message : String(e)}`,
      ),
  });

  const stopMutation = useMutation({
    mutationFn: async (monitorId: string) => await api.stopMonitor({ monitorId }),
    onSuccess: (res) => {
      // 关闭必须连后台一起关：服务端回读核验过文件才算 fileSynced，
      // 直写失败会排后台代写（syncQueued）；两者都没有就是没同步上，
      // 这笔可能还在后台跑——必须让用户看见，绝不装作关干净了。
      if (!res.fileSynced && !res.syncQueued) {
        setFormError("已关闭，但监控文件同步失败，后台任务可能还在运行，请稍后重试或联系助手处理。");
      }
      void queryClient.invalidateQueries({ queryKey: ["fusion-state"] });
    },
    onError: (e) => setFormError(e instanceof Error ? e.message : String(e)),
  });

  /* 改一笔监控的通知阈值：只改那一笔（按 monitorId），保存后服务端同步
     监控文件，下一轮触发即按新阈值判定通知。 */
  const thresholdMutation = useMutation({
    mutationFn: async (args: { monitorId: string; notifyThresholdPct: number }) =>
      await api.updateMonitorThreshold(args),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["fusion-state"] });
    },
    onError: (e) => setFormError(e instanceof Error ? e.message : String(e)),
  });

  /* 改一笔监控的盈亏比敏感度档位：只改那一笔（按 monitorId），保存后
     服务端同步监控文件，下一轮触发即按新档位判定通知。 */
  const rrMutation = useMutation({
    mutationFn: async (args: { monitorId: string; rrTier: RrLevel["key"] }) =>
      await api.updateMonitorRrTier(args),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["fusion-state"] });
    },
    onError: (e) => setFormError(e instanceof Error ? e.message : String(e)),
  });

  const startWatchMutation = useMutation({
    mutationFn: async (args: StartWatchArgs) => await api.startWatch(args),
    onSuccess: (_res, args) => {
      // 建单不去重：每次点都新建一笔。报出该标的现在共几笔在盯，让用户
      // 一眼确认同标的多笔并存、没有互相覆盖（缓存里是建单前的列表，+1）。
      const cached = queryClient.getQueryData<ApiResponse<typeof api, "getState">>([
        "fusion-state",
      ]);
      const sameSymbol = (cached?.watches ?? []).filter(
        (w) => w.symbol === args.symbol,
      ).length;
      setWatchMsg(
        `已新建一笔盯盘（${args.symbol} 现在共 ${sameSymbol + 1} 笔在盯，各笔独立）：成交、到保本、提前止损、观察窗到期、止损命中都会发到旁聊「投研终端｜开仓辅助融合版」。`,
      );
      if (!_res.fileSynced && !_res.syncQueued) {
        setWatchMsg("已保存，但盯盘文件同步失败，盯盘可能未生效，请稍后重试或联系助手处理。");
      }
      void queryClient.invalidateQueries({ queryKey: ["fusion-state"] });
    },
    onError: (e) => setWatchMsg(e instanceof Error ? e.message : String(e)),
  });

  const clearEndedWatchMutation = useMutation({
    mutationFn: async (watchId: string) => await api.clearEndedWatch({ watchId }),
    onSuccess: (res) => {
      if (!res.fileSynced && !res.syncQueued) {
        setWatchMsg("已清除，但盯盘文件同步失败，后台可能还留着这笔，请稍后重试或联系助手处理。");
      }
      void queryClient.invalidateQueries({ queryKey: ["fusion-state"] });
    },
    onError: (e) => setWatchMsg(e instanceof Error ? e.message : String(e)),
  });

  /* 正在盯盘卡片上唯一的「关闭」按钮走这条：关闭即停止并把这笔盯盘
     任务本身删掉（文件移除、不再盯、从列表移除，不转入已结束区），记
     录留在库里备查；只影响这一笔（clearWatch 按 watchId 精确删除）。 */
  const clearWatchMutation = useMutation({
    mutationFn: async (watchId: string) => await api.clearWatch({ watchId }),
    onSuccess: (res) => {
      // 与监控关闭同口径：文件没同步上、也没排上后台代写时必须报错，
      // 不能让用户以为关了、后台却还在盯。
      if (!res.fileSynced && !res.syncQueued) {
        setWatchMsg("已关闭，但盯盘文件同步失败，后台任务可能还在运行，请稍后重试或联系助手处理。");
      }
      void queryClient.invalidateQueries({ queryKey: ["fusion-state"] });
    },
    onError: (e) => setWatchMsg(e instanceof Error ? e.message : String(e)),
  });

  /* 清除一条已通知的融合判定提醒：只删这一条提醒本身，记录留在库里
     备查；对应的监控一笔不动、继续跑，其他监控、盯盘单和提醒也
     不受影响（清除与监控关闭互不联动）。 */
  const clearCheckMutation = useMutation({
    mutationFn: async (checkId: string) => await api.clearCheck({ checkId }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["fusion-state"] });
    },
  });

  const resolvedCanonical =
    resolveState.phase === "done" && resolveState.result.status === "found"
      ? resolveState.result.info.canonical
      : null;
  /* 识别成功 = 换到交易所规范名 + 拉到现价和行情快照。按钮保持可点，
     没识别成功时点按钮由 validateArmInputs 拦下并在表单下方报错，
     绝不用未识别的手填原文凑数布防。 */
  const recognized =
    resolvedCanonical !== null && snapshot !== null && snapshot.price !== null;

  /* 布防与手动分析共用的前置校验：标的已识别成功 + 表单数字合法。 */
  const validateArmInputs = (): string | null => {
    if (!symbolInput.trim()) return "先填标的（比如 BTC、SPCX、GOOGL）。";
    if (resolveState.phase === "done" && resolveState.result.status === "notfound")
      return SYMBOL_NOTFOUND_MSG;
    if (resolveState.phase === "resolving" || snapshotLoading)
      return "正在识别标的，识别成功后才能操作。";
    if (resolveState.phase === "done" && resolveState.result.status === "unknown")
      return "行情接口暂时无响应，没法确认这个标的，识别不出来不能操作，稍后再试。";
    if (!recognized)
      return "标的还没识别成功（要先换成交易所规范名并拉到现价），识别出来才能操作。";
    if (!(Number(form.margin) > 0)) return "投入金额要填一个大于 0 的数（USDC）。";
    if (!(Number(form.lev) >= 1)) return "杠杆要填一个 ≥1 的数。";
    if (!(Number(form.maxLoss) > 0)) return "最多亏要填一个大于 0 的数（USDC）。";
    if (form.feePct.trim() !== "" && !(Number(form.feePct) >= 0))
      return "费率要么留空（触发时现拉真实费率），要么填一个 ≥0 的数。";
    if (priceForm.entry.trim() !== "" && !(Number(priceForm.entry) > 0))
      return "开仓价要么留空（用识别到的现价），要么填一个大于 0 的数。";
    if (priceForm.support.trim() !== "" && !(Number(priceForm.support) > 0))
      return "关键支撑要么留空（用自动推导值），要么填一个大于 0 的数。";
    if (priceForm.resistance.trim() !== "" && !(Number(priceForm.resistance) > 0))
      return "关键阻力要么留空（用自动推导值），要么填一个大于 0 的数。";
    return null;
  };

  /* 表单实时预检：投入 / 杠杆 / 最多亏 / 单边费率四项都填了合法值
     就立刻算（费率格是识别时现拉的实时 taker 费率、30 秒保鲜，用
     户手改过则以手改值为准，与分析口径一致），对比行直接显示在表
     单里、不用点按钮才知道。费率留空时这里算不了（返回 null 不显
     示对比行），点布防时再现拉实时费率补检（见 onStart）。 */
  const liveFeeCheck = useMemo<FeePrecheck | null>(() => {
    const margin = Number(form.margin);
    const lev = Number(form.lev);
    const maxLoss = Number(form.maxLoss);
    const feePct = form.feePct.trim() === "" ? NaN : Number(form.feePct);
    if (!(margin > 0) || !(lev >= 1) || !(maxLoss > 0) || !(feePct >= 0)) return null;
    return feePrecheck(margin, lev, maxLoss, feePct);
  }, [form.margin, form.lev, form.maxLoss, form.feePct]);

  const onStart = (mode: "window" | "always") => {
    /* 按钮保持可点（文案不变、不置灰），连点由这里拦：一笔启动在飞时
       再点直接忽略，不重复布防。 */
    if (startMutation.isPending || armChecking) return;
    setFormError(null);
    const err = validateArmInputs();
    if (err) {
      setFormError(err);
      return;
    }
    /* 手续费预检（布防入口最后一道）：按布防当下的费率算双边手续
       费——表单里有费率就用表单的（识别时现拉的实时值或用户手填
       值）；留空则此刻现拉实时 taker 费率，现拉也拿不到就停在布
       防前报错，绝不跳过预检硬布防。手续费 ≥ 最多亏 = 引擎算不
       出任何候选价，拦住并列出能算出单的调整方向；通过则走原有
       布防流程、一字不变（布防快照的 feePct 仍按原口径：表单空
       就存 null、触发时现拉）。 */
    void (async () => {
      let feePct = form.feePct.trim() === "" ? null : Number(form.feePct);
      if (feePct === null) {
        setArmChecking(true);
        const live = await fetchTakerFeePct().catch(() => null);
        setArmChecking(false);
        if (live === null || !(live > 0)) {
          setFormError(
            "布防前预检没算成：单边费率现拉不到、表单里也没填，算不出这笔单的双边手续费。先在表单里填一个单边费率，或稍后重试布防。",
          );
          return;
        }
        feePct = live;
      }
      const chk = feePrecheck(
        Number(form.margin),
        Number(form.lev),
        Number(form.maxLoss),
        feePct,
      );
      if (chk.blocked) {
        setFormError(
          `布防被预检拦下：双边手续费约 ${fmtFeeMoney(chk.doubleFee)} USDC（名义本金 ${fmtFeeMoney(chk.notional)} × 单边费率 ${feePct}% × 2），已 ≥ 最多亏 ${fmtFeeMoney(Number(form.maxLoss))} USDC——这样布防，触发后任何候选价都算不出有效止损。改一项再布防：${chk.suggestions.join("；")}。`,
        );
        return;
      }
      startMutation.mutate(mode);
    })();
  };

  const onAnalyze = () => {
    if (anaRunning) return;
    setFormError(null);
    const err = validateArmInputs();
    if (err) {
      setFormError(err);
      return;
    }
    void runManualAnalysis();
  };

  /* 手动分析：取数与组装和自动分析运行器逐项对齐，区别只有不计信号因子、
     不启动任何监控。结果存 manualAna（含取数快照 ctx），改价本地重算。 */
  const runManualAnalysis = async () => {
    const info =
      resolveState.phase === "done" && resolveState.result.status === "found"
        ? resolveState.result.info
        : null;
    if (!info) return;
    const canonical = info.canonical;
    setAnaRunning(true);
    setAnaError(null);
    try {
      // 取数路由与运行器一致：主盘币种用 XXX-USDC 形式走 Hyperliquid 主盘
      // （纯币名在完整引擎里会走币安，本机返回 451 不通）。
      const fetchSym = info.dex === "main" ? `${canonical}-USDC` : canonical;
      const polyFallback: PolyResult = { factor: 1, used: 0, signal: 0, ok: false };
      const [polyLong, polyShort, candles, livePrice, book, liveFee] = await Promise.all([
        fetchPolymarketFactor(canonical, "long").catch(() => polyFallback),
        fetchPolymarketFactor(canonical, "short").catch(() => polyFallback),
        fetchRecentCandles(fetchSym).catch(() => [] as FullCandle[]),
        fullFetchLivePrice(fetchSym).catch(() => null),
        fetchOrderBook(fetchSym).catch(() => null),
        fetchTakerFeePct().catch(() => null),
      ]);
      const lastCandle = candles.length ? candles[candles.length - 1] : undefined;
      const cur =
        livePrice && livePrice > 0 ? livePrice : lastCandle && lastCandle.c > 0 ? lastCandle.c : 0;
      if (!(cur > 0)) {
        setAnaError("现价这一步没拉到（已自动多次重试，仍是网络/接口无响应），没有用旧价顶替，点重试分析再试。");
        return;
      }
      if (candles.length < 5) {
        setAnaError(`15 分钟 K 线这一步只拉到 ${candles.length} 根（至少要 5 根，已自动多次重试），点重试分析再试。`);
        return;
      }
      let atrSum = 0;
      candles.forEach((r) => {
        atrSum += ((r.h - r.l) / r.c) * 100;
      });
      const atrPct = atrSum / candles.length;
      const formFee = form.feePct.trim() === "" ? null : Number(form.feePct);
      let feePct: number | null = formFee !== null && formFee > 0 ? formFee : null;
      let feeLabel = feePct !== null ? "表单里填的单边手续费" : "";
      if (feePct === null && liveFee !== null && liveFee > 0) {
        feePct = liveFee;
        feeLabel = "分析时现拉的 Hyperliquid 基础等级 taker 费率";
      }
      if (feePct === null) {
        setAnaError("费率这一步没拉到（已自动多次重试）、表单里也没填：先在表单里填一个单边费率再分析，或点重试分析。");
        return;
      }
      const derived = fullDeriveLevels(candles, cur);
      /* 关键支撑/阻力（与原开仓辅助同口径）：用户在表单里手改过的以
         手改值为准；没手改的用这次现拉 K 线现算的推导值，并回填到表
         单里——框里显示的永远是这次真正用的值。开仓价同理：没手改时
         回填这次用的现价，手改过的不动。 */
      const parsedSup =
        priceForm.support.trim() !== "" && Number(priceForm.support) > 0
          ? Number(priceForm.support)
          : null;
      const parsedRes =
        priceForm.resistance.trim() !== "" && Number(priceForm.resistance) > 0
          ? Number(priceForm.resistance)
          : null;
      const manualSup = priceManualRef.current.support && parsedSup !== null;
      const manualRes = priceManualRef.current.resistance && parsedRes !== null;
      const ctxSup = manualSup ? parsedSup : derived.sup;
      const ctxRes = manualRes ? parsedRes : derived.res;
      setPriceForm((pf) => ({
        entry: priceManualRef.current.entry ? pf.entry : fmtInputPrice(cur),
        support: manualSup ? pf.support : derived.sup !== null ? fmtInputPrice(derived.sup) : pf.support,
        resistance: manualRes ? pf.resistance : derived.res !== null ? fmtInputPrice(derived.res) : pf.resistance,
      }));
      const ctx: ManualAnaCtx = {
        symbol: canonical,
        cur,
        atrPct,
        atrAbs: (atrPct / 100) * cur,
        feePct,
        feeLabel,
        sup: ctxSup,
        res: ctxRes,
        manualSup,
        manualRes,
        margin: Number(form.margin),
        lev: Number(form.lev),
        maxLoss: Number(form.maxLoss),
        holdC: Math.max(1, Math.min(12, Math.round(Number(form.holdC) || 3))),
        candles,
        book,
        polyLong,
        polyShort,
        time: Date.now(),
        factorWeights: stateQuery.data?.factorWeights ?? undefined,
      };
      /* 开仓价：只有用户在表单里亲手改过才作为 manualEntry 传给引擎
         （引擎按手动挂单价口径算生效价）；没改过传 null，分析与此前
         完全一致——自动回填的默认现价不冒充用户定的价。 */
      const formEntry =
        priceManualRef.current.entry &&
        priceForm.entry.trim() !== "" &&
        Number(priceForm.entry) > 0
          ? Number(priceForm.entry)
          : null;
      const longR = runAnalyzeSide(ctx, "long", formEntry);
      const shortR = runAnalyzeSide(ctx, "short", formEntry);
      if (!longR.out && !shortR.out) {
        setAnaError(
          `两个方向都没有可交易候选价（做多：${longR.err ?? "无"}；做空：${shortR.err ?? "无"}）。`,
        );
        return;
      }
      // 推荐方向与运行器同一口径：亏损期望差距 <1 USDC 时比被止损概率，
      // 概率也基本并列记 tie。手动分析不做信号修正，两边都是原值。
      let recommended: ManualAna["recommended"];
      if (longR.out && shortR.out) {
        const la = Math.abs(longR.out.best.r.expLoss);
        const sa = Math.abs(shortR.out.best.r.expLoss);
        if (Math.abs(la - sa) < 1) {
          recommended =
            Math.abs(longR.out.best.r.pStop - shortR.out.best.r.pStop) > 0.0005
              ? longR.out.best.r.pStop < shortR.out.best.r.pStop
                ? "long"
                : "short"
              : "tie";
        } else {
          recommended = la < sa ? "long" : "short";
        }
      } else {
        recommended = longR.out ? "long" : "short";
      }
      const m: ManualAna = {
        ctx,
        long: longR.out,
        short: shortR.out,
        longErr: longR.err,
        shortErr: shortR.err,
        recommended,
      };
      manualAnaRef.current = m;
      appliedEntryRef.current = { long: null, short: null };
      setManualAna(m);
      /* 方向选择不在这里清：分析前在表单里选好的方向，就是这一次结果的
         显示与盯盘方向（派生 anaDir 认 choiceDir）；没选（「推荐」档）时
         才按这一次算出的推荐方向显示。推荐方向本身每次都重新算，★ 在
         双向探测汇总里如实标出，不被手动选择盖住。 */
      setEntryEdits({
        long: longR.out ? String(longR.out.eff.entry) : "",
        short: shortR.out ? String(shortR.out.eff.entry) : "",
      });
    } catch (e) {
      setAnaError(e instanceof Error ? e.message : String(e));
    } finally {
      setAnaRunning(false);
    }
  };

  /* 挂单价改后重算：防抖 800ms，用分析时存下的 ctx 本地重算那一方向
     （manualEntry），不重新拉行情；清空输入框 = 回到推荐价。 */
  useEffect(() => {
    if (!manualAnaRef.current) return;
    const t = setTimeout(() => {
      (["long", "short"] as const).forEach((d) => {
        const raw = entryEdits[d].trim();
        const parsed = raw === "" ? null : Number(raw);
        const want = parsed !== null && isFinite(parsed) && parsed > 0 ? parsed : null;
        if (appliedEntryRef.current[d] === want) return;
        appliedEntryRef.current[d] = want;
        const cur = manualAnaRef.current;
        if (!cur) return;
        const { out, err } = runAnalyzeSide(cur.ctx, d, want);
        setManualAna((prev) => {
          if (!prev) return prev;
          const next =
            d === "long" ? { ...prev, long: out, longErr: err } : { ...prev, short: out, shortErr: err };
          manualAnaRef.current = next;
          return next;
        });
      });
    }, 800);
    return () => clearTimeout(t);
  }, [entryEdits]);

  /* 手动分析当前生效方向：手动选了就按选的，没选（「推荐」档）按最近
     一次分析的推荐方向（并列时取有结果的一边）。候选价卡片、因子拆解、
     双向探测对应侧与盯盘建单都认这个方向。 */
  const anaDir: FullDir =
    choiceDir ??
    (manualAna
      ? manualAna.recommended === "tie"
        ? manualAna.long
          ? "long"
          : "short"
        : manualAna.recommended
      : "long");

  /* 清理手动分析结果：只清当前显示的这份分析（manualAna + 挂单价编辑
     文本 + 本地重算引用），回到没分析的状态；不碰监控、盯盘单、融合
     判定与其他记录，也不清表单与方向选择。 */
  const clearManualAnalysis = () => {
    manualAnaRef.current = null;
    appliedEntryRef.current = { long: null, short: null };
    setManualAna(null);
    setEntryEdits({ long: "", short: "" });
    setAnaError(null);
  };

  /* 盯盘入口一：手动分析结果（当前选中方向的最终生效价那一单）。不依赖
     任何监控：没布防、没有监控在跑也能从手动分析直接建盯盘单。 */
  const onWatchManual = () => {
    if (startWatchMutation.isPending) return;
    const m = manualAna;
    if (!m) return;
    const out = anaDir === "long" ? m.long : m.short;
    if (!out) return;
    startWatchMutation.mutate({
      symbol: m.ctx.symbol,
      direction: anaDir,
      entry: out.eff.entry,
      stop: out.eff.r.stop,
      breakeven: out.analysis.bePrice,
      support: m.ctx.sup,
      resistance: m.ctx.res,
      window: m.ctx.holdC,
      atrAbs: m.ctx.atrAbs,
      investment: m.ctx.margin,
      quantity: out.eff.r.qty,
      leverage: m.ctx.lev,
      analysisTime: m.ctx.time,
      snapshotJson: JSON.stringify(manualSnapshotAna(m, anaDir)),
      source: "manual",
      checkId: null,
    });
  };

  /* 盯盘入口二：方向一致的融合结论（用那条判定存下的唯一结论数值）。 */
  const onWatchCheck = (c: Check) => {
    if (startWatchMutation.isPending) return;
    const ana = parseAna(c.anaJson);
    if (!ana || !c.recDir || c.recEntry === null || c.recStop === null) return;
    const side = c.recDir === "long" ? ana.long : ana.short;
    if (!side) return;
    startWatchMutation.mutate({
      symbol: c.symbol,
      direction: c.recDir,
      entry: c.recEntry,
      stop: c.recStop,
      breakeven: c.recBreakeven,
      support: ana.input.sup,
      resistance: ana.input.res,
      window: ana.input.holdC,
      atrAbs: c.atrAbs ?? (ana.input.atrPct / 100) * ana.input.cur,
      investment: ana.input.margin,
      quantity: side.qty,
      leverage: ana.input.lev,
      analysisTime: c.createdAt,
      snapshotJson: c.anaJson,
      source: "fusion",
      checkId: c.id,
    });
  };

  const inputCls =
    "min-h-12 w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 font-mono text-base outline-none focus:border-[var(--accent)]";
  /* 标签区统一固定两行高、底部对齐：单边费率带一行短注释（两行），
     其他标签一行——高度一致，同排输入格的顶边就齐平，不再被注释
     挤下去。 */
  const labelCls =
    "mb-1 flex h-8 flex-col justify-end text-xs leading-4 text-[var(--dim)]";
  const labelLineCls = "block truncate whitespace-nowrap";

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <div className="mx-auto w-full max-w-2xl px-4 pt-safe pb-10">
        {/* ===== 状态未就绪：加载中 / 加载失败。数据没回来之前先占住
            这个位置明说状态，不让页面只剩布防表单、看起来像监控全没
            了；重试按钮文案不变、保持可点，进行中提示放按钮旁边。 ===== */}
        {!stateLoaded && (
        <section aria-label="监控列表状态" className="pt-5">
          {stateQuery.isError ? (
            <div>
              <h2 className="text-base font-semibold">监控列表没加载出来</h2>
              <p className="mt-1 text-sm text-[var(--dim)]">
                监控都还在，只是这次没拉到数据。
              </p>
              <div className="mt-3 flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => void stateQuery.refetch()}
                  className="min-h-11 rounded-[var(--radius)] bg-[var(--accent)] px-4 text-base font-semibold text-black"
                >
                  重试
                </button>
                {stateQuery.isFetching && (
                  <span aria-live="polite" className="text-sm text-[var(--dim)]">
                    重试中…
                  </span>
                )}
              </div>
            </div>
          ) : (
            <p aria-live="polite" className="text-sm text-[var(--dim)]">
              正在加载监控列表…
            </p>
          )}
        </section>
        )}

        {/* ===== 最近提醒（融合判定时间线；没记录时整个区连标题一起不显示） =====
            置顶：排在所有监控/盯盘区之前，打开空间第一眼就看到，与旁聊
            通知一一对应（2026-12-04 用户实测：时间线排在五、六个区之后
            等于找不到、「空间里没有显示的地方」——此前它排在正在监控/
            等待窗口/正在盯盘/已结束之后，用户从旁聊点进来翻不到，当作
            空间里根本没有这条时间线）。
            只显示真正通知过的判定：未通知的（被阈值卡掉 / 方向不一致 /
            成交上冲过滤 filtered 等）不进这条时间线，只留在各笔监控卡片
            详情的被卡列表里看。与 blockedChecksFor 恰好互补（2026-12-04
            用户定版）。已建过盯盘的结论整卡移入正在盯盘、这里不再显示
            （见 movedCheckIds，同日用户定版）。 */}
        {stateLoaded && notifiedChecks.length > 0 && (
        <section aria-label="最近提醒" className="pt-5">
          <h2 className="text-base font-semibold">最近提醒</h2>
          <ul className="mt-3 space-y-2">
            {notifiedChecks.map((c) => {
              // 从这条融合结论已建的盯盘笔数：建单不去重，按钮一直都在，
              // 已建过时改文案提示再点是另建一笔、不覆盖已有的。
              const fromCheck =
                c.outcome === "matched"
                  ? watches.filter((w) => w.checkId === c.id).length
                  : 0;
              return (
                <CheckItem
                  key={c.id}
                  c={c}
                  onClear={() => clearCheckMutation.mutate(c.id)}
                  clearPending={clearCheckMutation.isPending}
                  watchSlot={
                    c.outcome === "matched" ? (
                      <div>
                        {fromCheck > 0 && (
                          <p className="mb-2 text-sm font-medium text-[var(--good)]">
                            已从这条结论建了 {fromCheck} 笔盯盘
                          </p>
                        )}
                        {/* 建单进行中只在按钮上方出小提示，按钮文案不变、
                            保持可点（防重复建单在 onWatchCheck 里拦）。 */}
                        {startWatchMutation.isPending && (
                          <p aria-live="polite" className="mb-2 text-sm text-[var(--dim)]">
                            建单中…
                          </p>
                        )}
                        <button
                          type="button"
                          onClick={() => onWatchCheck(c)}
                          className="min-h-11 w-full rounded-[var(--radius)] bg-[var(--accent)] px-3 text-base font-semibold text-black disabled:opacity-40"
                        >
                          {fromCheck > 0 ? "再建一笔盯盘" : "盯盘这一单"}
                        </button>
                      </div>
                    ) : undefined
                  }
                />
              );
            })}
          </ul>
        </section>
        )}

        {/* ===== 事件日历读不到的明确提示：事件窗口算不出来时明说，
            不静默降级（2026-12-10 用户定版）。没有监控卡片时不显示，
            免得空页面挂一条用不上的警告。 ===== */}
        {eventsUnreadable &&
          (inWindowMonitors.length > 0 || waitingMonitors.length > 0) && (
            <div
              role="alert"
              className="mt-5 rounded-[var(--radius)] border border-[var(--bad)] px-3 py-2 text-sm text-[var(--bad)]"
            >
              <p>
                事件日历暂时读不到：CPI、财报这类事件窗口现在算不出来，下面只按固定时段窗口算；日历恢复后事件窗口会自动补上。
              </p>
              <button
                type="button"
                className="mt-2 rounded-full border border-current px-3 py-1 text-sm font-medium"
                disabled={calendarRefreshMutation.isPending}
                onClick={() => calendarRefreshMutation.mutate()}
              >
                {calendarRefreshMutation.isPending
                  ? "正在启动读取…"
                  : "重新读取事件日历"}
              </button>
              {calendarMsg && <p className="mt-2">{calendarMsg}</p>}
            </div>
          )}

        {/* ===== 正在监控（此刻在窗口里；没内容时整个区连标题一起不显示） ===== */}
        {stateLoaded && inWindowMonitors.length > 0 && (
        <section aria-label="正在监控" className="pt-5">
          <h2 className="text-base font-semibold">正在监控（{inWindowMonitors.length}）</h2>
          <ul className="mt-3 space-y-2">
            {inWindowMonitors.map((m) => (
              <MonitorItem
                key={m.id}
                m={m}
                price={prices[m.symbol] ?? null}
                levels={levelsBySymbol[m.symbol] ?? null}
                trend={trendBySymbol[m.symbol] ?? null}
                signal={turnBySymbol[m.symbol] ?? null}
                inWindow
                nextWindow={null}
                nowMs={nowMs}
                active={active}
                spans={allSpans}
                eventWins={eventWins}
                onStop={() => stopMutation.mutate(m.id)}
                stopPending={stopMutation.isPending}
                onThresholdSave={(pct) =>
                  thresholdMutation.mutate({ monitorId: m.id, notifyThresholdPct: pct })
                }
                thresholdPending={thresholdMutation.isPending}
                onRrSave={(key) =>
                  rrMutation.mutate({ monitorId: m.id, rrTier: key })
                }
                rrPending={rrMutation.isPending}
                blocked={blockedChecksFor(checks, m.id)}
              />
            ))}
          </ul>
        </section>
        )}

        {/* ===== 等待窗口（此刻不在任何窗口里：不拉数据、不显示价格，
            卡片上只多一行下一个窗口；没内容时整个区连标题一起不显示） ===== */}
        {stateLoaded && waitingMonitors.length > 0 && (
        <section aria-label="等待窗口" className="pt-5">
          <h2 className="text-base font-semibold">等待窗口（{waitingMonitors.length}）</h2>
          <ul className="mt-3 space-y-2">
            {waitingMonitors.map((m) => (
              <MonitorItem
                key={m.id}
                m={m}
                price={null}
                levels={null}
                trend={null}
                signal={null}
                inWindow={false}
                nextWindow={nextWin}
                nowMs={nowMs}
                active={active}
                spans={allSpans}
                eventWins={eventWins}
                onStop={() => stopMutation.mutate(m.id)}
                stopPending={stopMutation.isPending}
                onThresholdSave={(pct) =>
                  thresholdMutation.mutate({ monitorId: m.id, notifyThresholdPct: pct })
                }
                thresholdPending={thresholdMutation.isPending}
                onRrSave={(key) =>
                  rrMutation.mutate({ monitorId: m.id, rrTier: key })
                }
                rrPending={rrMutation.isPending}
                blocked={blockedChecksFor(checks, m.id)}
              />
            ))}
          </ul>
        </section>
        )}

        {/* ===== 正在盯盘 ===== */}
        {stateLoaded && (watches.length > 0 || watchMsg) && (
        <section aria-label="正在盯盘" className="mt-6">
          <h2 className="text-base font-semibold">正在盯盘（{watches.length}）</h2>
          {watchMsg && (
            <p className="mt-2 text-sm text-[var(--good)]" aria-live="polite">
              {watchMsg}
            </p>
          )}
          <ul className="mt-3 space-y-2">
            {watches.map((w) => {
              /* 融合结论整卡移入：这笔是某条结论的承载笔时，渲染移入
                 卡片（结论详情 + 盯盘信息合一），不再是普通盯盘卡。 */
              const movedCheck =
                w.checkId !== null &&
                carrierWatchIdByCheck.get(w.checkId) === w.id
                  ? checksById.get(w.checkId)
                  : undefined;
              if (movedCheck) {
                return (
                  <MovedWatchCard
                    key={w.id}
                    c={movedCheck}
                    w={w}
                    price={prices[w.symbol] ?? null}
                    trend={trendBySymbol[w.symbol] ?? null}
                    signal={turnBySymbol[w.symbol] ?? null}
                    onStop={() => clearWatchMutation.mutate(w.id)}
                    stopPending={clearWatchMutation.isPending}
                  />
                );
              }
              return (
                <WatchItem
                  key={w.id}
                  w={w}
                  price={prices[w.symbol] ?? null}
                  trend={trendBySymbol[w.symbol] ?? null}
                  signal={turnBySymbol[w.symbol] ?? null}
                  onStop={() => clearWatchMutation.mutate(w.id)}
                  stopPending={clearWatchMutation.isPending}
                />
              );
            })}
          </ul>
        </section>
        )}

        {/* ===== 已结束的盯盘（记录保留，手动清除才消失） ===== */}
        {stateLoaded && endedWatches.length > 0 && (
          <section aria-label="已结束的盯盘" className="mt-6">
            <h2 className="text-base font-semibold">已结束（{endedWatches.length}）</h2>
            <ul className="mt-3 space-y-2">
              {endedWatches.map((w) => (
                <WatchItem
                  key={w.id}
                  w={w}
                  price={prices[w.symbol] ?? null}
                  ended
                  onClear={() => clearEndedWatchMutation.mutate(w.id)}
                  clearPending={clearEndedWatchMutation.isPending}
                />
              ))}
            </ul>
          </section>
        )}

        {/* ===== 布防区 ===== */}
        <section aria-label="新增监控" className="mt-8">
          <label htmlFor="fr-symbol" className="text-sm text-[var(--dim)]">
            标的（只填名字，自动识别规范名）
          </label>
          <div className="mt-2">
            <input
              id="fr-symbol"
              {...FIELDS.startMonitor.symbol}
              value={symbolInput}
              onChange={(e) => {
                setSymbolInput(e.target.value);
                /* 换标的：手动方向选择一并清回「推荐」档（原空间口径），
                   新标的按它自己的推荐方向显示。 */
                setChoiceDir(null);
              }}
              placeholder="如 SPCX / BTC / GOOGL"
              autoCapitalize="characters"
              autoCorrect="off"
              className="min-h-12 w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 font-mono text-lg uppercase outline-none focus:border-[var(--accent)]"
            />
          </div>

          <div className="mt-3 grid grid-cols-2 gap-3">
            <div>
              <label className={labelCls} htmlFor="fr-margin">
                <span className={labelLineCls}>投入金额（保证金 USDC）</span>
              </label>
              <input
                id="fr-margin"
                {...FIELDS.startMonitor.margin}
                className={inputCls}
                inputMode="decimal"
                placeholder="你自己定"
                value={form.margin}
                onChange={(e) => setForm((f) => ({ ...f, margin: e.target.value }))}
              />
            </div>
            <div>
              <label className={labelCls} htmlFor="fr-maxloss">
                <span className={labelLineCls}>最多亏多少 USDC</span>
              </label>
              <input
                id="fr-maxloss"
                {...FIELDS.startMonitor.maxLoss}
                className={inputCls}
                inputMode="decimal"
                placeholder="你自己定"
                value={form.maxLoss}
                onChange={(e) => setForm((f) => ({ ...f, maxLoss: e.target.value }))}
              />
            </div>
            <div>
              <label className={labelCls} htmlFor="fr-lev">
                <span className={labelLineCls}>杠杆（倍）</span>
              </label>
              <input
                id="fr-lev"
                {...FIELDS.startMonitor.lev}
                className={inputCls}
                inputMode="decimal"
                placeholder="你自己定"
                value={form.lev}
                onChange={(e) => {
                  autoFormRef.current.lev = null;
                  setForm((f) => ({ ...f, lev: e.target.value }));
                }}
              />
            </div>
            <div>
              <label className={labelCls} htmlFor="fr-fee">
                <span className={labelLineCls}>单边费率 %</span>
                <span className={labelLineCls}>可空，空=触发时现拉</span>
              </label>
              <input
                id="fr-fee"
                {...FIELDS.startMonitor.feePct}
                className={inputCls}
                inputMode="decimal"
                placeholder="留空自动拉"
                value={form.feePct}
                onChange={(e) => {
                  autoFormRef.current.feePct = null;
                  setForm((f) => ({ ...f, feePct: e.target.value }));
                }}
              />
            </div>
            <div>
              <label className={labelCls} htmlFor="fr-holdc">
                <span className={labelLineCls}>观察窗口（根 15 分钟 K 线）</span>
                <span className={labelLineCls}>默认 3 根，盯盘按这个窗口算</span>
              </label>
              <input
                id="fr-holdc"
                {...FIELDS.startMonitor.holdC}
                /* 字段名覆盖成中文：FIELDS 带的英文 name（holdC）会
                   被页面文本抓取成「holdC = 3」这样的英文注释，用户
                   看着是英文（2026-12-10 用户令：盯盘相关的注释改
                   中文）。输入是受控组件、按状态取值，不靠 name 提交，
                   改名不影响布防与盯盘建单。 */
                name="观察窗口"
                className={inputCls}
                inputMode="numeric"
                placeholder="默认 3 根"
                value={form.holdC}
                onChange={(e) => {
                  autoFormRef.current.holdC = null;
                  setForm((f) => ({ ...f, holdC: e.target.value }));
                }}
              />
            </div>
            <div>
              <label className={labelCls} htmlFor="fr-support">
                <span className={labelLineCls}>关键支撑</span>
                <span className={labelLineCls}>自动推导，可手改</span>
              </label>
              <input
                id="fr-support"
                {...FIELDS.startMonitor.support}
                className={inputCls}
                inputMode="decimal"
                placeholder="自动推导"
                value={priceForm.support}
                onChange={(e) => {
                  priceManualRef.current.support = true;
                  setPriceForm((pf) => ({ ...pf, support: e.target.value }));
                }}
              />
            </div>
            <div>
              <label className={labelCls} htmlFor="fr-resistance">
                <span className={labelLineCls}>关键阻力</span>
                <span className={labelLineCls}>自动推导，可手改</span>
              </label>
              <input
                id="fr-resistance"
                {...FIELDS.startMonitor.resistance}
                className={inputCls}
                inputMode="decimal"
                placeholder="自动推导"
                value={priceForm.resistance}
                onChange={(e) => {
                  priceManualRef.current.resistance = true;
                  setPriceForm((pf) => ({ ...pf, resistance: e.target.value }));
                }}
              />
            </div>
            <div>
              <label className={labelCls} htmlFor="fr-entry">
                <span className={labelLineCls}>开仓价</span>
                <span className={labelLineCls}>默认现价，可手改</span>
              </label>
              <input
                id="fr-entry"
                className={inputCls}
                inputMode="decimal"
                placeholder="识别后自动填现价"
                value={priceForm.entry}
                onChange={(e) => {
                  priceManualRef.current.entry = true;
                  setPriceForm((pf) => ({ ...pf, entry: e.target.value }));
                }}
              />
            </div>
            <div className="col-span-2">
              <div className={labelCls}>方向（只管手动分析）</div>
              <DirChoiceSwitch
                choiceDir={choiceDir}
                recommended={manualAna ? manualAna.recommended : null}
                onChange={setChoiceDir}
                label="方向（你的选择）"
              />
            </div>
          </div>

          {/* 布防前手续费预检对比行：四项参数齐了就实时显示双边手续
              费与最多亏的对比；手续费 ≥ 最多亏时标红并列出能算出单
              的调整方向（点布防也会被同一道预检拦下，见 onStart）。
              费率留空时不显示（点布防时现拉实时费率补检）。 */}
          {liveFeeCheck && (
            <div aria-live="polite" className="mt-3">
              <p className="text-sm">
                双边手续费约{" "}
                <span className="font-mono font-semibold">
                  {fmtFeeMoney(liveFeeCheck.doubleFee)}
                </span>{" "}
                USDC
                <span className="text-[var(--dim)]">
                  （名义本金 {fmtFeeMoney(liveFeeCheck.notional)} × 单边费率{" "}
                  {form.feePct.trim()}% × 2）
                </span>
                ，最多亏{" "}
                <span className="font-mono font-semibold">
                  {fmtFeeMoney(Number(form.maxLoss))}
                </span>{" "}
                USDC
              </p>
              {liveFeeCheck.blocked ? (
                <div className="mt-1 text-sm text-[var(--bad)]">
                  <p>
                    手续费已 ≥ 最多亏：这样布防，触发后任何候选价都算不出有效止损。改一项再布防：
                  </p>
                  <ul className="mt-1 list-disc pl-5">
                    {liveFeeCheck.suggestions.map((s) => (
                      <li key={s}>{s}</li>
                    ))}
                  </ul>
                </div>
              ) : (
                <p className="mt-1 text-sm text-[var(--dim)]">
                  手续费占最多亏的{" "}
                  {((liveFeeCheck.doubleFee / Number(form.maxLoss)) * 100).toFixed(1)}%
                </p>
              )}
            </div>
          )}

          {/* 三个按钮的文案永远不变、保持可点：进行中的状态只在按钮行
              下方出一行小提示，不替换按钮本身（2026-12-03 用户定版）。
              防重复提交在 onStart / onAnalyze 里按在飞状态拦截。 */}
          <div className="mt-3 grid grid-cols-3 gap-2">
            <button
              type="button"
              onClick={() => onStart("window")}
              className="min-h-12 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-alt)] px-2 text-sm font-semibold text-[var(--text)] sm:text-base"
            >
              按窗口监控
            </button>
            <button
              type="button"
              onClick={() => onStart("always")}
              className="min-h-12 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-alt)] px-2 text-sm font-semibold text-[var(--text)] sm:text-base"
            >
              一直监控
            </button>
            <button
              type="button"
              onClick={onAnalyze}
              className="min-h-12 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-alt)] px-2 text-sm font-semibold text-[var(--text)] sm:text-base"
            >
              分析
            </button>
          </div>
          {(startMutation.isPending || anaRunning || armChecking) && (
            <p aria-live="polite" className="mt-2 text-sm text-[var(--dim)]">
              {startMutation.isPending
                ? "启动中…"
                : armChecking
                  ? "预检中（现拉实时费率）…"
                  : "分析中…"}
            </p>
          )}

          {anaError && (
            <p role="alert" className="mt-3 text-sm text-[var(--bad)]">
              {anaError}{" "}
              <button
                type="button"
                onClick={onAnalyze}
                disabled={anaRunning}
                className="font-semibold underline disabled:opacity-40"
              >
                重试分析
              </button>
            </p>
          )}
          {manualAna && (
            <ManualAnalysisView
              m={manualAna}
              dir={anaDir}
              choiceDir={choiceDir}
              entryText={entryEdits[anaDir]}
              onEntryText={(v) => setEntryEdits((prev) => ({ ...prev, [anaDir]: v }))}
              onWatch={onWatchManual}
              watchPending={startWatchMutation.isPending}
              onClear={clearManualAnalysis}
              onDirChange={(d) => setChoiceDir(d)}
            />
          )}

          {formError && (
            <p role="alert" className="mt-1 text-sm text-[var(--bad)]">
              {formError}
            </p>
          )}
        </section>

        {/* 引擎版本标注（贝叶斯 v1，2026-12-12 用户令）：小字一行，
            判定记录、参数文件与代码注释同标，回测按版本分开统计。 */}
        <p className="pt-6 text-center text-xs text-[var(--dim)]">
          {stateQuery.data?.engineVersion ?? "贝叶斯 v1"}
        </p>
      </div>
    </div>
  );
}
