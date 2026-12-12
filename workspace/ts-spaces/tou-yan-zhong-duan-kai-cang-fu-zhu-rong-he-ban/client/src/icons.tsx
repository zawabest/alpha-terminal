import { useId } from "react";

/* ===== 监控卡片价格旁的小趋势图标（贝叶斯 v1 状态后验）=====
   判定本体在服务端 fetchLivePrices：HMM 状态后验递推（涨/跌/横盘/
   波动四态，转移/发射由 45 天回放 EM 估计，对角 0.80–0.91 即状态
   黏性），与现价同一次响应带回四态后验 probs。客户端只做迟滞显示：
   新状态后验须领先当前显示状态 ≥0.15（离线扫描选定的迟滞带宽，
   切换频率较旧无记忆分类约降一半）才切换，且只在新 K 线收盘时
   评估——单根噪声翻不动图标，图标真实反映当前状态。呼吸光晕形状/
   颜色规则一字不动，只换状态判定来源。 */
export type TrendKind = "up" | "down" | "flat" | "volatile";
const TREND_ORDER: TrendKind[] = ["up", "down", "flat", "volatile"];
const HYSTERESIS_BAND = 0.15;

/* 趋势图标的保持状态（每个标的一份，只存浏览器内存）：shown 是正在
   显示的状态；lastCt 是上次评估时最新一根已收盘 K 线的收盘时刻——
   没有新 K 线收盘时直接沿用旧状态，后验不可能变。 */
export interface TrendHold {
  shown: TrendKind;
  lastCt: number;
}

export function nextTrendHold(
  prev: TrendHold | null,
  probs: number[],
  lastCt: number,
): TrendHold {
  let top = 0;
  for (let k = 1; k < 4; k++)
    if ((probs[k] ?? 0) > (probs[top] ?? 0)) top = k;
  const topKind = TREND_ORDER[top] as TrendKind;
  if (prev === null) return { shown: topKind, lastCt };
  if (lastCt <= prev.lastCt) return prev;
  if (topKind === prev.shown) return { shown: topKind, lastCt };
  const shownIdx = TREND_ORDER.indexOf(prev.shown);
  const lead = (probs[top] ?? 0) - (probs[shownIdx] ?? 0);
  if (lead >= HYSTERESIS_BAND) return { shown: topKind, lastCt };
  return { shown: prev.shown, lastCt };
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

/* ===== 监控卡片价格旁的拐点图标（贝叶斯 v1，与监控同源）=====
   当前候选段的拐点后验 ≥ τ=0.62（与监控触发同一份信念、同一阈值）
   时才显示，按过线方向画，二选一：
   - rebound（跌不动反弹 · 做多信号）：先往下、再从低点拐上去的 V 形
     折线箭头，箭头朝上，绿色；
   - resistance_reject（涨不动回落 · 做空信号）：先往上、再从高点拐
     下来的倒 V 形折线箭头，箭头朝下，红色。
   数据由服务端 fetchLivePrices 随趋势后验同一次带回（turn/
   turnPosterior），不再拿最近一条历史判定冒充当前状态——后验跌回
   τ 以下图标就消失。显示规则不变：有拐点图标时只显示它、不显示
   趋势图标；没有时才显示趋势图标。二选一，同一张卡片同一时刻
   绝不同时出现两个图标。 */
export type SignalKind = "rebound" | "resistance_reject";
const SIGNAL_LABEL: Record<SignalKind, string> = {
  rebound: "拐点后验过线：跌不动反弹（做多信号）",
  resistance_reject: "拐点后验过线：涨不动回落（做空信号）",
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
