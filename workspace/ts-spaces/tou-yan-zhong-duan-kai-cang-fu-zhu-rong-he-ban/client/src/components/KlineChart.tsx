import { useCallback, useEffect, useState } from "react";
import { fetchCandlesAround, fmtPrice, type Candle } from "../engine";
import { api } from "../api";
import { parseAna } from "../ana";
import { fmtTimeBJ } from "../format";
import type { Check, Watch } from "../types";

/* K 线画布（判定详情与盯盘卡共用）：直接用交易所 15 分钟 K 线数据在
   页面里画出来，带成交量与调用方给的水平标记线。不依赖任何图片文件
   或图片链接——图就是页面本身画的，不会出现只剩一段链接文字的情况。
   拉不到数据时如实说拉不到。live=true 时窗口右端延到当前时刻、每
   30 秒重拉一次（K 线在盯盘卡里继续更新）；重拉失败时保留已画出的
   图、不闪空。 */
interface ChartLine {
  value: number | null;
  color: string;
  label: string;
  /* 实线（默认虚线）：止损价、成交价这类最要紧的线用实线区分。 */
  solid?: boolean;
}

/* 盯盘关键位置线（2026-12-04 用户定版，盯盘卡的图上只留这些）：
   挂单价、止损价、保本价，再加方向相关的那一个关键位——支撑/阻力
   用分析得出的那两个值（建单时存进盯盘单），但只画一个：做多只标
   支撑位、做空只标阻力位，不两个都标。已成交再加一条成交价——这是
   限价挂单，成交即按挂单价成交，成交价与挂单价同价，画成实线，与
   虚线的挂单价区分。未成交时没有成交价，挂单价那条线就是它，不另画。
   所有价格标签一律放绘图区右侧的标签栏里、贴图右边缘，不压在标记
   线上（2026-12-04 用户定版）。 */
function watchLines(w: Watch): ChartLine[] {
  /* 方向相关的关键位必须有值可画：盯盘单行上的 support/resistance
     若为空（个别旧单没存上），回退到这笔盯盘单自己的分析快照里当时
     的支撑/阻力——还是这笔单自己的数，不拿别处的值顶替。两个来源
     都没有才不画这条线。 */
  let support = w.support;
  let resistance = w.resistance;
  if ((support === null || resistance === null) && w.snapshotJson) {
    const ana = parseAna(w.snapshotJson);
    if (ana) {
      if (support === null) support = ana.input.sup;
      if (resistance === null) resistance = ana.input.res;
    }
  }
  const lines: ChartLine[] = [
    { value: w.entry, color: "var(--accent)", label: "挂单价" },
    { value: w.stop, color: "var(--bad)", label: "止损价", solid: true },
    { value: w.breakeven, color: "var(--dim)", label: "保本价" },
    w.direction === "long"
      ? { value: support, color: "var(--good)", label: "支撑" }
      : { value: resistance, color: "var(--bad)", label: "阻力" },
  ];
  if (w.filled) {
    lines.push({
      value: w.entry,
      color: "var(--accent)",
      label: "成交价",
      solid: true,
    });
  }
  return lines;
}

/* 最近提醒关键位置线（2026-12-05 用户定版，与盯盘图完整一致）：
   挂单价、止损价、保本价，再加方向相关的那一个关键位——做多只标
   支撑、做空只标阻力，不两个都标。数值全取这条判定自己的融合结论
   （recEntry / recStop / recBreakeven）与它自己的分析快照
   （anaJson 的 input.sup / input.res）；快照里没有时回退到判定行
   自己的 level（rebound 时是支撑、resistance_reject 时是阻力）。
   方向取推荐方向 recDir，没有时用信号方向 signalDir。没有结论价
   的判定（tie / failed 等）对应线值为 null、CandleChart 天然不画，
   不拿别的值顶替。价格标签由 CandleChart 统一放右侧标签栏、贴图
   右边缘，与盯盘图同一套画法。 */
function checkLines(c: Check): ChartLine[] {
  const ana = parseAna(c.anaJson);
  let support = ana ? ana.input.sup : null;
  let resistance = ana ? ana.input.res : null;
  if (support === null && c.kind === "rebound") support = c.level;
  if (resistance === null && c.kind === "resistance_reject") resistance = c.level;
  const dir = c.recDir ?? c.signalDir;
  return [
    { value: c.recEntry, color: "var(--accent)", label: "挂单价" },
    { value: c.recStop, color: "var(--bad)", label: "止损价", solid: true },
    { value: c.recBreakeven, color: "var(--dim)", label: "保本价" },
    dir === "long"
      ? { value: support, color: "var(--good)", label: "支撑" }
      : { value: resistance, color: "var(--bad)", label: "阻力" },
  ];
}

function CandleChart({
  symbol,
  anchorAt,
  live = false,
  headingPrefix,
  lines,
  rangeExtra = [],
  ariaLabel,
  visibleCandles,
  glowLast = false,
  startAt = null,
  fillAt = null,
  fillPick = null,
  loadCandles,
}: {
  symbol: string;
  anchorAt: number;
  live?: boolean;
  /* 自定义取数（监控卡图走服务端代拉 fetchMonitorCandles，与现价/
     支撑阻力同一数据源；手机直连 Hyperliquid 不通）。不传时按原口径
     客户端直拉 fetchCandlesAround（盯盘/提醒图不变）。 */
  loadCandles?: () => Promise<Candle[]>;
  headingPrefix: string;
  lines: ChartLine[];
  rangeExtra?: (number | null)[];
  ariaLabel: string;
  /* 显示范围（最后 N 根 15 分钟 K 线，成交量柱同范围）：盯盘图
     24 根、约 6 小时（2026-12-04 用户定版）；提醒图 48 根、约
     12 小时，是盯盘图的两倍（2026-12-05 用户定版），其余画法
     （呼吸光晕、标记线、箭头）与盯盘图完全一致。不传则不裁、
     显示拉回的全部。 */
  visibleCandles?: number;
  /* 最新一根 K 线带呼吸光晕（2026-12-04 晚用户定版：直接抄价格旁
     小图标 GlowGlyph 那套——光晕是与 K 线同形状同颜色的宽描边过
     模糊，影线、实体、光晕三层一起呼吸，最暗时整个完全透明、
     彻底看不见；动画 .kline-heartbeat / .kline-glow-pulse 直接
     复用小图标的 price-heartbeat / icon-glow keyframes，见
     theme.css）。 */
  glowLast?: boolean;
  /* 盯盘起始时刻（建单时刻）：落在它里面的那根 K 线顶上画个金色
     小箭头指着它，标出盯盘是从哪根 K 线开始的（2026-12-04 用户
     定版；与最新那根的呼吸光晕是两个不同的标记）。 */
  startAt?: number | null;
  /* 成交标记（2026-12-04 用户定版，与起始箭头两个都标）：只在已成交
     时传。fillAt = hook 回写的成交时刻（ms），落在成交那根 K 线上
     画蓝色菱形标记（在 K 线下方，与金色起始箭头颜色、形状、位置都
     不同，一眼分得清）；fillAt 缺失（旧单文件已清理）时用 fillPick
     按 hook 同口径兜底定位：起始根起第一根价格区间穿过挂单价的
     K 线。未成交一律不传、不画。 */
  fillAt?: number | null;
  fillPick?: { entry: number; direction: "long" | "short" } | null;
}) {
  const [candles, setCandles] = useState<Candle[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let cancelled = false;
    let has = false;
    setCandles(null);
    setFailed(false);
    const load = () => {
      const end = live
        ? Math.max(anchorAt + 30 * 60000, Date.now())
        : anchorAt + 30 * 60000;
      (loadCandles ? loadCandles() : fetchCandlesAround(symbol, end))
        .then((rows) => {
          if (cancelled) return;
          const sane = rows.filter((r) => r.c > 0 && r.h >= r.l && r.l > 0);
          let display = sane;
          if (visibleCandles) {
            /* 只画最近 visibleCandles 根：拉回的 K 线按收盘时刻升序，
               取最后 N 根 15 分钟 K 线；成交量柱跟着同一批 K 线画，
               范围天然一致。盯盘图 24 根（约 6 小时，2026-12-04
               用户定版，此前按「触发前 1 小时起、最多 32 根」裁，
               刚建的单只剩约 5 根、画面挤成一团）；提醒图 48 根
               （约 12 小时，盯盘图的两倍，2026-12-05 用户定版）。 */
            display = sane.slice(-visibleCandles);
          }
          if (display.length >= 5) {
            has = true;
            setCandles(display);
            setFailed(false);
          } else if (!has) {
            setFailed(true);
          }
        })
        .catch(() => {
          if (!cancelled && !has) setFailed(true);
        });
    };
    load();
    if (!live) {
      return () => {
        cancelled = true;
      };
    }
    const t = setInterval(load, 30000);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [symbol, anchorAt, live, visibleCandles, loadCandles]);

  if (failed) {
    return (
      <div className="kline-press rounded-lg bg-[var(--surface-alt)] p-3">
        <div className="text-xs font-medium text-[var(--dim)]">{headingPrefix}</div>
        <p className="mt-2 text-sm text-[var(--dim)]">这段时间的 K 线暂时拉不到。</p>
      </div>
    );
  }
  if (!candles) {
    return (
      <div className="kline-press rounded-lg bg-[var(--surface-alt)] p-3">
        <div className="text-xs font-medium text-[var(--dim)]">{headingPrefix}</div>
        <p className="mt-2 text-sm text-[var(--dim)]">K 线图加载中…</p>
      </div>
    );
  }

  const W = 680;
  /* 右侧标签栏宽：标记线只画到绘图区右界为止，价格标签全部放进这
     栏里、右对齐贴图右边缘，横向不与任何标记线交叠（2026-12-04
     用户定版：标签跟线重叠看着难受，挪到边上、不压在线上）。 */
  const LABEL_W = 118;
  const PLOT_W = W - LABEL_W;
  /* 价格区高（2026-12-04 晚用户定版加高）：图太矮时几条标记线在
     纵向上挨得太近、右侧标签必然挤成一团；加高到 240 先把线与线
     拉开，再配合下面的标签纵向避让，标签才个个看得清。 */
  const PH = 240; // 价格区高
  const VH = 36; // 量区高
  const GAP = 6;
  const H = PH + GAP + VH;
  const marks = [
    ...lines.map((l) => l.value),
    ...rangeExtra,
  ].filter((v): v is number => v !== null && v > 0);
  let lo = Math.min(...candles.map((r) => r.l), ...marks);
  let hi = Math.max(...candles.map((r) => r.h), ...marks);
  if (!(hi > lo)) {
    hi = lo + 1;
  }
  const pad = (hi - lo) * 0.06;
  lo -= pad;
  hi += pad;
  const y = (v: number) => ((hi - v) / (hi - lo)) * PH;
  const maxV = Math.max(...candles.map((r) => r.v ?? 0), 0);
  const step = PLOT_W / candles.length;
  const bodyW = Math.max(1, step * 0.62);
  /* 右侧价格标签的纵向避让（2026-12-04 晚用户定版）：挂单价、保本
     价、成交价这些线经常只差一点点，标签都按各自线高写必然叠字。
     先给每条标签算理想基线（线高 +4，夹在 [11, PH-2]），按理想
     位置自上而下排开、相邻至少隔 LABEL_GAP（14，够一行 11 号字
     加行距）；排完若底部溢出，再自下而上收回、仍保住间距。线本
     身照旧画在真实价格高度、不动，标签靠颜色与线对应；同价的线
     （已成交时挂单价与成交价同价）天然按顺序上下错开，不再靠旧
     的同价计数偏移。 */
  const LABEL_GAP = 14;
  const labelYByIdx = new Map<number, number>();
  {
    const items = lines
      .map((l, idx) => ({ idx, v: l.value }))
      .filter((it): it is { idx: number; v: number } => it.v !== null && it.v > 0)
      .map((it) => ({
        idx: it.idx,
        y: Math.min(PH - 2, Math.max(11, y(it.v) + 4)),
      }))
      .sort((a, b) => a.y - b.y);
    let prevY = -Infinity;
    for (const it of items) {
      it.y = Math.max(it.y, prevY + LABEL_GAP);
      prevY = it.y;
    }
    let nextY = PH - 2 + LABEL_GAP;
    for (const it of [...items].reverse()) {
      it.y = Math.min(it.y, nextY - LABEL_GAP);
      nextY = it.y;
    }
    for (const it of items) labelYByIdx.set(it.idx, it.y);
  }
  const line = (
    { value: v, color, label, solid = false }: ChartLine,
    idx: number,
  ) =>
    v !== null && v > 0 ? (
      <g key={label}>
        <line
          x1={0}
          x2={PLOT_W}
          y1={y(v)}
          y2={y(v)}
          stroke={color}
          strokeWidth={1}
          strokeDasharray={solid ? undefined : "5 4"}
          opacity={0.85}
        />
        <text
          x={W - 4}
          y={labelYByIdx.get(idx) ?? y(v) + 4}
          textAnchor="end"
          fontSize={11}
          fill={color}
        >
          {label} {fmtPrice(v)}
        </text>
      </g>
    ) : null;

  /* 盯盘起始 K 线：建单时刻落在其中的那根（收盘时刻不早于建单时刻的
     第一根），在它顶上画个箭头（金色三角＋短杆）指着它。箭头尺寸按
     2026-12-04 用户定版放大过一档（此前三角半宽 4.5、总高约 9，在
     手机上几乎看不见）。起始根不在当前显示范围内时不画：起始时刻
     早于第一根显示 K 线的开盘时刻，就说明那根不在显示范围里。 */
  let startIdx = -1;
  const firstCandle = candles[0];
  if (startAt !== null && firstCandle && startAt > firstCandle.ct - 15 * 60000) {
    startIdx = candles.findIndex((r) => r.ct >= startAt);
  }
  const startCandle = startIdx >= 0 ? candles[startIdx] : undefined;
  const startMarker = startCandle ? (() => {
    const cx = startIdx * step + step / 2;
    const tipY = Math.max(19, y(startCandle.h) - 3);
    return (
      <g key="start-marker" fill="var(--accent)" stroke="var(--accent)">
        <line x1={cx} x2={cx} y1={tipY - 19} y2={tipY - 10} strokeWidth={2.6} />
        <polygon
          points={`${cx - 9},${tipY - 9} ${cx + 9},${tipY - 9} ${cx},${tipY}`}
          stroke="none"
        />
      </g>
    );
  })() : null;

  /* 成交 K 线：与起始箭头两个都标、样式一眼分得清（2026-12-04 用户
     定版）——起始是金色三角、在 K 线上方往下指；成交是蓝色菱形、在
     K 线下方，颜色、形状、位置全不同。定位：有 fillAt（hook 回写的
     成交时刻）时取收盘时刻不晚于它的最后一根（hook 是在成交那根收
     盘后才回写的，那根就是它）；没有 fillAt 时按 hook 同口径兜底
     （起始根起第一根价格区间穿过挂单价的 K 线）。定位不到（不在当
     前显示范围内）就不画，不硬凑。未成交时调用方不传参、天然不画。 */
  let fillIdx = -1;
  if (fillAt !== null) {
    for (let i = candles.length - 1; i >= 0; i--) {
      const c = candles[i];
      if (c && c.ct <= fillAt) {
        fillIdx = i;
        break;
      }
    }
  } else if (fillPick) {
    const from = startIdx >= 0 ? startIdx : 0;
    /* 两位小数口径（2026-12-10 用户定版）：挂单价与 K 线高低都先收敛
       到小数点后两位再比，两位一样就算穿过——与盯盘判定同口径，不再
       出现挂单价 139.3346、K 线最高 139.33、图上定位不到成交根。 */
    const r2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;
    const entry2 = r2(fillPick.entry);
    for (let i = from; i < candles.length; i++) {
      const c = candles[i];
      if (c && r2(c.l) <= entry2 && entry2 <= r2(c.h)) {
        fillIdx = i;
        break;
      }
    }
  }
  const fillCandle = fillIdx >= 0 ? candles[fillIdx] : undefined;
  const fillMarker = fillCandle ? (() => {
    const cx = fillIdx * step + step / 2;
    const cy = Math.min(PH - 9, y(fillCandle.l) + 16);
    return (
      <g key="fill-marker" fill="#60a5fa" stroke="#60a5fa">
        <line x1={cx} x2={cx} y1={cy - 15} y2={cy - 9} strokeWidth={2.2} />
        <polygon
          points={`${cx},${cy - 8} ${cx + 7},${cy} ${cx},${cy + 8} ${cx - 7},${cy}`}
          stroke="none"
        />
      </g>
    );
  })() : null;

  /* 最新一根 K 线的呼吸：直接抄价格旁小图标那套做法（GlowGlyph，
     2026-12-04 晚用户定版，不要另发明做法）——结构与小图标逐层
     对应：最外层一个呼吸组（.kline-heartbeat，animation 直接用
     小图标外层的 price-heartbeat keyframes）把光晕层和 K 线本体
     （影线＋实体）一起包住，三层同呼吸，最暗时外层 opacity 归
     零、本体连同光晕整个完全透明、彻底看不见；光晕层自己再套
     一层 .kline-glow-pulse（animation 直接用小图标光晕层的
     icon-glow keyframes）管雾团的明暗与缩放涨落。本体的影线与
     实体不在下方 candles.map 里画，只在这里画一份（map 里跳过
     最后一根的影线与实体，成交量柱不属于本体、照常画）。
     光晕的形状：拿 K 线自己的形状（细影线＋实体）适度加宽后整层
     过一道静态高斯模糊——与小图标「同形状同颜色的宽描边过模糊」
     同一做法，描边轮廓被彻底化开，只剩贴着 K 线边缘漫开的雾团，
     颜色就是这根 K 线自己的涨绿/跌红。不画圆、不加外框。尺寸
     比例照小图标收：影线描边 3（本体 1 的约 3 倍，与小图标 7 比
     2 同档）、实体只在自身轮廓外加 2 单位描边、模糊 σ=3，雾团
     只沿 K 线边缘漫开一小圈、不晕成方块。滤镜区域用 userSpace-
     OnUse 写死成整个价格区外扩一圈——默认的百分比区域按图形包
     围盒算，实体接近十字星时包围盒塌掉会把雾团裁成硬边方块
     （小图标横盘路径同款前科）。雾团叠两层同形模糊层增亮（此前
     定版：单层被模糊摊薄后峰值亮度不够），叠层只抬雾芯的饱和
     度，边缘仍是同一道模糊的渐晕，不描边、不成方块。 */
  const last = candles[candles.length - 1];
  const lastGlow = glowLast && last ? (() => {
    const i = candles.length - 1;
    const up = last.c >= last.o;
    const color = up ? "var(--good)" : "var(--bad)";
    const cx = i * step + step / 2;
    /* 影线与实体的几何量只算一份，雾层与本体共用。 */
    const wick = { x1: cx, x2: cx, y1: y(last.h), y2: y(last.l), stroke: color };
    const body = {
      x: cx - bodyW / 2,
      y: Math.min(y(last.o), y(last.c)),
      width: bodyW,
      height: Math.max(1, Math.abs(y(last.c) - y(last.o))),
      fill: color,
    };
    const fogLayer = (n: number) => (
      <g key={n} filter="url(#kline-glow-blur)">
        <line {...wick} strokeWidth={3} strokeLinecap="round" />
        <rect {...body} stroke={color} strokeWidth={2} />
      </g>
    );
    return (
      <g className="kline-heartbeat" key="last-glow">
        <g className="kline-glow-pulse">
          {fogLayer(0)}
          {fogLayer(1)}
        </g>
        <line {...wick} strokeWidth={1} />
        <rect {...body} />
      </g>
    );
  })() : null;

  return (
    <div className="kline-press rounded-lg bg-[var(--surface-alt)] p-3">
      <div className="text-xs font-medium text-[var(--dim)]">
        {headingPrefix}（{fmtTimeBJ(candles[0]?.ct ?? anchorAt)} – {fmtTimeBJ(candles[candles.length - 1]?.ct ?? anchorAt)}，北京时间）
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="mt-2 w-full"
        role="img"
        aria-label={ariaLabel}
      >
        {glowLast && (
          <defs>
            <filter
              id="kline-glow-blur"
              filterUnits="userSpaceOnUse"
              x={-24}
              y={-24}
              width={W + 48}
              height={PH + 48}
              colorInterpolationFilters="sRGB"
            >
              <feGaussianBlur stdDeviation="3" />
            </filter>
          </defs>
        )}
        {candles.map((r, i) => {
          const up = r.c >= r.o;
          const color = up ? "var(--good)" : "var(--bad)";
          const cx = i * step + step / 2;
          const yH = y(r.h);
          const yL = y(r.l);
          const yO = y(r.o);
          const yC = y(r.c);
          const vH = maxV > 0 ? ((r.v ?? 0) / maxV) * VH : 0;
          /* 最后一根的影线与实体不在这里画：它们在 lastGlow 的呼吸
             组里和光晕一起呼吸（抄小图标 GlowGlyph 的结构）。成交
             量柱不属于 K 线本体，照常在这里画、不跟着呼吸。 */
          const isBreathingLast = glowLast && i === candles.length - 1;
          return (
            <g key={r.ct}>
              {maxV > 0 && (
                <rect
                  x={cx - bodyW / 2}
                  y={PH + GAP + (VH - vH)}
                  width={bodyW}
                  height={Math.max(0.5, vH)}
                  fill={color}
                  opacity={0.45}
                />
              )}
              {!isBreathingLast && (
                <>
                  <line x1={cx} x2={cx} y1={yH} y2={yL} stroke={color} strokeWidth={1} />
                  <rect
                    x={cx - bodyW / 2}
                    y={Math.min(yO, yC)}
                    width={bodyW}
                    height={Math.max(1, Math.abs(yC - yO))}
                    fill={color}
                  />
                </>
              )}
            </g>
          );
        })}
        {lastGlow}
        {lines.map((l, idx) => line(l, idx))}
        {startMarker}
        {fillMarker}
      </svg>
      <p className="mt-1 text-xs text-[var(--dim)]">下方为成交量。</p>
    </div>
  );
}

/* 判定详情里的 K 线图：除显示范围外与盯盘（监控时）的图完整一致
   （2026-12-05 用户定版）——显示范围是盯盘图的两倍：最后 48 根
   15 分钟 K 线、约 12 小时（盯盘图 24 根、约 6 小时）；最新一根带
   呼吸光晕，标记线是挂单价/止损价/保本价/方向关键位
   （checkLines，与盯盘的 watchLines 同一套），提醒时刻那根 K 线顶上
   画金色小箭头（startAt = 触发时刻 c.createdAt，与盯盘图上标开始
   盯盘那根是同一个意思、同一画法），不再画原来标极值的小圆圈、也
   不再画「触发价」线。图是活的（2026-12-07 用户定版）：调用方恒传
   live，窗口延到当前时刻、画的恒是最新 48 根，详情打开期间每
   30 秒重拉一次，与盯盘图同一套刷新；触发金箭头只在触发那根仍落
   在最新 48 根范围内时才画（CandleChart 的 startAt 口径：触发时刻
   早于第一根显示 K 线的开盘时刻就不画），超出范围不硬凑。
   watch 传入时（结论卡已移入正在盯盘）这张图就是盯盘卡的图：改用
   盯盘关键位置线（挂单价/止损价/保本价/支撑/阻力，已成交再加成交
   价），黄色的「触发价」线删掉（2026-12-04 用户定版：盯盘图上只留
   盯盘关键位置的线）。标极值的金色小圆圈也已去掉（2026-12-08 用户
   定版：图上不再画极值点标记，极值价只参与纵轴范围计算）。 */
export function KlineChart({
  c,
  live = false,
  watch = null,
}: {
  c: Check;
  live?: boolean;
  watch?: Watch | null;
}) {
  if (watch) {
    return (
      <CandleChart
        symbol={c.symbol}
        anchorAt={c.createdAt}
        live={live}
        headingPrefix="触发前后 15 分钟 K 线"
        lines={watchLines(watch)}
        rangeExtra={[c.swingFrom, c.extreme]}
        ariaLabel={`${c.symbol} 触发前后的 15 分钟 K 线图`}
        visibleCandles={24}
        glowLast
        startAt={watch.startedAt}
        fillAt={watch.filled ? watch.fillTs : null}
        fillPick={
          watch.filled && watch.fillTs === null
            ? { entry: watch.entry, direction: watch.direction }
            : null
        }
      />
    );
  }
  return (
    <CandleChart
      symbol={c.symbol}
      anchorAt={c.createdAt}
      live={live}
      headingPrefix="触发前后 15 分钟 K 线"
      lines={checkLines(c)}
      rangeExtra={[c.swingFrom, c.extreme]}
      ariaLabel={`${c.symbol} 触发前后的 15 分钟 K 线图`}
      visibleCandles={48}
      glowLast
      startAt={c.createdAt}
    />
  );
}

/* 正在监控卡详情里的 K 线图（2026-12-15 用户令）：与盯盘图同一套
   口径——15 分钟、最后 24 根约 6 小时、成交量同范围、最新一根呼吸
   光晕、价格标签贴图右边缘；live 恒开，详情打开时拉最新 K 线、开着
   每 30 秒重拉，详情关闭即卸载、刷新随之停止（与最近提醒详情同
   口径）。K 线走服务端代拉 fetchMonitorCandles，与现价/支撑阻力
   同一数据源（手机直连 Hyperliquid 不通，客户端直拉图会拉不到）。
   图上只标当前支撑、阻力两条线，数值由调用方传入、与卡片详情文字
   同一份（fetchLivePrices 随现价同源推导的那份），某一侧为 null
   时那条线不画，绝不回退布防快照旧值。等待窗口的监控卡不渲染本
   组件、不因图拉数据。 */
export function MonitorKlineChart({
  symbol,
  anchorAt,
  support,
  resistance,
}: {
  symbol: string;
  anchorAt: number;
  support: number | null;
  resistance: number | null;
}) {
  const loadCandles = useCallback(async (): Promise<Candle[]> => {
    const res = await api.fetchMonitorCandles({ symbol });
    return res.candles.map((r) => ({
      ct: r.ct,
      o: r.o,
      h: r.h,
      l: r.l,
      c: r.c,
      v: r.v ?? undefined,
    }));
  }, [symbol]);
  return (
    <CandleChart
      symbol={symbol}
      anchorAt={anchorAt}
      live
      loadCandles={loadCandles}
      headingPrefix="15 分钟 K 线"
      lines={[
        { value: support, color: "var(--good)", label: "支撑" },
        { value: resistance, color: "var(--bad)", label: "阻力" },
      ]}
      ariaLabel={`${symbol} 的 15 分钟 K 线图，标有当前支撑与阻力`}
      visibleCandles={24}
      glowLast
    />
  );
}

/* 盯盘卡里的 K 线图（手动分析建的单没有判定条目、用盯盘单自己的
   数据画）：以分析时刻为锚、窗口延到当前时刻持续更新；标记线是这笔
   盯盘的关键位置（挂单价/止损价/保本价/支撑/阻力，已成交再加成交
   价），显示范围缩短，最新一根 K 线带呼吸光晕。 */
export function WatchKlineChart({ w }: { w: Watch }) {
  return (
    <CandleChart
      symbol={w.symbol}
      anchorAt={w.analysisTime}
      live
      headingPrefix="15 分钟 K 线"
      lines={watchLines(w)}
      ariaLabel={`${w.symbol} 的 15 分钟 K 线图`}
      visibleCandles={24}
      glowLast
      startAt={w.startedAt}
      fillAt={w.filled ? w.fillTs : null}
      fillPick={
        w.filled && w.fillTs === null
          ? { entry: w.entry, direction: w.direction }
          : null
      }
    />
  );
}
