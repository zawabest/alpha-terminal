import { useId } from "react";

/* ===== 监控卡片价格旁的小趋势图标（纯展示，不参与任何判定） =====
   判定只看已收盘的 15 分钟 K 线动量，绝不看 30 秒现价跳动（旧版拿
   30 秒价格序列判方向、阈值又小，价格噪声一抖图标就翻，用户
   2026-12-03 报的 bug 就是这个）。判定本体在服务端 fetchLivePrices
   里与现价同一次响应算好带回（serverClassifyTrend，与下面这套口径
   逐字一致），客户端只做防抖保持——图标与价格同轮落地，不再逐标
   的直连拉 K 线、各出各的。口径：
   - 取最近 6 根已收盘 15 分钟 K 线的收盘价；ATR 用同一批 K 线现
     算，拉不到 ATR 时退回最近收盘价的 1%。
   - 相邻收盘价步长超过 0.15×ATR 才算有意义的步；有意义的步里方向
     反转 ≥3 次 → 波动（折线）。单次回踩只产生 2 次翻转、仍按净
     变化判方向，不会把趋势中的一次回调误报成波动。
   - 否则看窗口首尾净变化：> 0.5×ATR → 上行（↗）；< −0.5×ATR →
     下行（↘）；其余 → 横盘（一条短横线，无箭头）。
   - 防抖/保持：图标状态只在一根新的 K 线收盘时才可能变；新方向要
     在连续 TREND_CONFIRM 根新收盘 K 线上都成立才切换显示，单根
     K 线的异动只记为待确认、不翻图标。所以图标最快 15 分钟才有
     可能变、通常要 30 分钟才确认切换。
   已收盘 K 线不足 3 根时不显示图标。 */
export type TrendKind = "up" | "down" | "flat" | "volatile";
const TREND_CONFIRM = 2;

/* 趋势图标的保持状态（每个标的一份，只存浏览器内存）：shown 是正在
   显示的方向；pending/pendingCt 是待确认的新方向及其连续成立的
   新收盘 K 线根数；lastCt 是上次评估时最新一根已收盘 K 线的收盘
   时刻——没有新 K 线收盘时直接沿用旧状态，判定不可能变。 */
export interface TrendHold {
  shown: TrendKind;
  pending: TrendKind | null;
  pendingCt: number;
  lastCt: number;
}

export function nextTrendHold(
  prev: TrendHold | null,
  kind: TrendKind,
  lastCt: number,
): TrendHold {
  if (prev === null) {
    return { shown: kind, pending: null, pendingCt: 0, lastCt };
  }
  if (lastCt <= prev.lastCt) return prev;
  if (kind === prev.shown) {
    return { shown: kind, pending: null, pendingCt: 0, lastCt };
  }
  const pendingCt = prev.pending === kind ? prev.pendingCt + 1 : 1;
  if (pendingCt >= TREND_CONFIRM) {
    return { shown: kind, pending: null, pendingCt: 0, lastCt };
  }
  return { shown: prev.shown, pending: kind, pendingCt, lastCt };
}

const TREND_LABEL: Record<TrendKind, string> = {
  up: "价格正在往上走",
  down: "价格正在往下走",
  flat: "价格正在横盘",
  volatile: "价格上下波动",
};
/* 箭头路径与信号监控空间逐字一致（16 单位框、描边 2）：用户真机定版
   那边除了没有光晕、其他都完美，融合版不许再自创几何。 */
const TREND_PATH: Record<TrendKind, string> = {
  up: "M2 13 L11 4 M6.5 4 H11 V8.5",
  down: "M2 3 L11 12 M6.5 12 H11 V7.5",
  flat: "M3 8 H13",
  volatile: "M1.5 10.5 L4.2 5.5 L6.8 11 L9.4 5.5 L12 9.5 L14.5 6",
};
const TREND_COLOR: Record<TrendKind, string> = {
  up: "text-[var(--good)]",
  down: "text-[var(--bad)]",
  flat: "text-[#60a5fa]",
  volatile: "text-[var(--accent)]",
};

/* 图标本体＋光晕的共用画法，结构照信号监控空间的老实写法：固定尺寸
   的 SVG、正常 viewBox、元素在布局里占多少就是多少——此前 51px 大
   画布＋负 margin 溢出的写法在真机 WebView 里把图标压成了近一个像素，
   已彻底弃用（不许再用负 margin 或超大画布）。
   画布 30×30，箭头按信号监控的渲染尺寸居中（16 单位框 ×1.125 ＝
   18 单位，translate(6,6) 居中，描边 2，与那边 18px 盒里画出来的
   箭头逐像素一致），箭头本体一字不动。
   光晕的质感（2026-12-03 晚用户定版）：要雾朦朦的泛光、像小灯一样
   晕开——此前两层宽描边（6／3.5）是顺着箭头描出的硬边、没有雾感，
   作废。现画法：同一条箭头路径的宽描边（7）整层过一道 SVG 高斯
   模糊（feGaussianBlur，stdDeviation 2.1），描边自身的轮廓被模糊
   彻底化开，只剩一团以箭头为芯、向外渐晕消失的雾光；颜色仍取图标
   自己的 currentColor（涨绿、跌红、横盘蓝、波动黄）。不画任何圆、
   圆环、圆盘或径向渐变——雾团的形状只来自被模糊的箭头本身。
   filter 区域必须用 filterUnits="userSpaceOnUse" 写死成字形框外
   ±10 单位：默认的 objectBoundingBox 百分比区域按路径包围盒算，
   横盘路径是一条水平线、包围盒高为 0，百分比区域会跟着塌成零高、
   把它的雾光上下裁死（10 倍渲染实测：横盘光晕包围盒只剩字形的
   1.01 倍，其余三种均 ≥1.4 倍）。写死区域后四种图标同口径。
   光晕层整层挂 .icon-glow 随呼吸明暗＋缩放（见 theme.css：雾团
   随亮度由小变大再收回是此前定版，本轮只改质感不取消）；模糊是
   静态 SVG 滤镜，动画只动 group 的 opacity／transform 合成，不
   依赖 CSS filter 动画（真机 WebView 里 drop-shadow 动画不重绘
   的前科）。注意 CSS 动画挂在
   .icon-glow 组上、SVG 的 translate/scale 与 filter 必须放在它里层
   再套的 <g> 上，层级不要合并。filter id 用 useId 逐实例唯一，
   多个图标同页时不串滤镜。 */
function GlowGlyph({ d }: { d: string }) {
  const fid = `gg-${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  return (
    <svg
      width="30"
      height="30"
      viewBox="0 0 30 30"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <defs>
        <filter
          id={fid}
          filterUnits="userSpaceOnUse"
          x="-10"
          y="-10"
          width="36"
          height="36"
          colorInterpolationFilters="sRGB"
        >
          <feGaussianBlur stdDeviation="2.1" />
        </filter>
      </defs>
      <g className="icon-glow">
        <g transform="translate(6 6) scale(1.125)" filter={`url(#${fid})`}>
          <path d={d} strokeWidth="7" opacity="0.85" />
        </g>
      </g>
      <g transform="translate(6 6) scale(1.125)">
        <path d={d} strokeWidth="2" />
      </g>
    </svg>
  );
}

export function TrendIcon({ kind }: { kind: TrendKind }) {
  const label = TREND_LABEL[kind];
  return (
    <span
      role="img"
      aria-label={label}
      data-trend={kind}
      className={`price-heartbeat inline-flex shrink-0 items-center ${TREND_COLOR[kind]}`}
    >
      <GlowGlyph d={TREND_PATH[kind]} />
    </span>
  );
}

/* ===== 监控卡片价格旁的拐点提醒图标（与趋势图标是两个独立图标） =====
   该标的在「最近提醒」里有已通知的拐点判定时才显示，按该标的最新一条
   判定的方向画，二选一：
   - rebound（跌不动反弹 · 做多信号）：先往下、再从低点拐上去的 V 形
     折线箭头，箭头朝上，绿色；
   - resistance_reject（涨不动回落 · 做空信号）：先往上、再从高点拐
     下来的倒 V 形折线箭头，箭头朝下，红色。
   数据直接取 getState 的 checks（与下方最近提醒列表同一份、已按时间
   倒序），从未通知过的 false_alarm 不算提醒、不显示。它只标记「最近
   触发过哪种拐点」。显示规则（2026-12-03 用户定版）：有最近拐点
   提醒时，价格旁只显示反弹图标、不显示趋势图标；没有提醒时才显示
   趋势图标。二选一，同一张卡片同一时刻绝不同时出现两个图标。 */
export type SignalKind = "rebound" | "resistance_reject";
const SIGNAL_LABEL: Record<SignalKind, string> = {
  rebound: "最近提醒：跌不动反弹（做多信号）",
  resistance_reject: "最近提醒：涨不动回落（做空信号）",
};
/* 与信号监控空间的拐点图标逐字一致（16 单位框、描边 2）。 */
const SIGNAL_PATH: Record<SignalKind, string> = {
  rebound: "M2 3 L8 13 L14 5 M10.5 5 H14 V8.5",
  resistance_reject: "M2 13 L8 3 L14 11 M10.5 11 H14 V7.5",
};
const SIGNAL_COLOR: Record<SignalKind, string> = {
  rebound: "text-[var(--good)]",
  resistance_reject: "text-[var(--bad)]",
};

export function SignalIcon({ kind }: { kind: SignalKind }) {
  const label = SIGNAL_LABEL[kind];
  return (
    <span
      role="img"
      aria-label={label}
      data-turn={kind}
      className={`price-heartbeat inline-flex shrink-0 items-center ${SIGNAL_COLOR[kind]}`}
    >
      <GlowGlyph d={SIGNAL_PATH[kind]} />
    </span>
  );
}
