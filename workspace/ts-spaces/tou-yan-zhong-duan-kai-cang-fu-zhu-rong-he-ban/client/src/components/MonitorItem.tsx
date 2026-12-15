import { Fragment, useState, type ReactNode } from "react";
import { fmtPrice } from "../engine";
import { WINDOW_DEFS, activeWindows, windowHint, type EventWindow, type NextWindow, type WindowSpan } from "../windows";
import { fmtDayClockBJ, fmtRemain, fmtTimeBJ, spanPct } from "../format";
import { RR_LEVELS, THRESHOLD_LEVELS, rrLevelOf, thresholdLevelOf, type RrLevel } from "../form";
import { blockedReason } from "./checks";
import { ProgressBar } from "./shared";
import { SignalIcon, TrendIcon, type SignalKind, type TrendKind } from "../icons";
import { MonitorKlineChart } from "./KlineChart";
import type { Check, Monitor } from "../types";

/* 一笔监控（同一标的可以有多笔，各笔独立）：标题行只显标的、现价、
   价格旁的趋势/反弹小图标与关闭按钮——不带任何注释小字（模式、开始
   时间、同步中、价格未更新之类一律不显示，用户定版）；同标的多笔靠
   各自详情里的参数/进度区分，关闭按钮的无障碍名仍带开始时间。详情
   （支撑/阻力、K 线图、自动分析参数、进度、本笔生效窗口）默认折叠，
   点「展开详情」才看；支撑/阻力与 K 线图只在正在监控（在窗口内）时
   显示，等待窗口不显示、也不拉数据。只有「关闭」一个按钮：点关闭即停止并移除自己这一笔
   （按 id），其他同标的笔继续跑。 */
export function MonitorItem({
  m,
  price,
  levels,
  trend,
  signal,
  inWindow,
  nextWindow,
  nowMs,
  active,
  spans,
  eventWins,
  onStop,
  stopPending,
  onThresholdSave,
  thresholdPending,
  onRrSave,
  rrPending,
  blocked,
}: {
  m: Monitor;
  price: number | null;
  /* 当前支撑/阻力：服务端 fetchLivePrices 随现价同源推导（最近约
     20 根已收盘 15 分钟 K 线，现价下方最低点/上方最高点），与详情
     K 线图上两条线同一份数值。取不到为 null、显示「—」，绝不回退
     布防快照 m.support/m.resistance（2026-12-15 用户令）。等待窗口
     时传 null 且整行与 K 线图都不显示、不拉数据。 */
  levels: { support: number | null; resistance: number | null } | null;
  trend: TrendKind | null;
  signal: SignalKind | null;
  /* 本笔止损敏感度的保存（按 monitorId 只改这一笔，传档位对应的阈值
     百分数）；保存中时三档禁用。 */
  onThresholdSave: (pct: number) => void;
  thresholdPending: boolean;
  /* 本笔盈亏比敏感度档位的保存（按 monitorId 只改这一笔，传档位 key）；
     保存中时三档禁用。 */
  onRrSave: (key: RrLevel["key"]) => void;
  rrPending: boolean;
  /* 本笔被分析卡掉、没通知的结论（已按时间倒序）；为空时详情里整块
     不显示、不留占位。 */
  blocked: Check[];
  /* 本笔此刻是否在窗口里：不在窗口里时价格连同旁边的小图标（趋势 /
     反弹）整块不出现，也不加任何替代文字。价格没取到时也一样：只显
     示“—”，图标不渲染（2026-12-04 用户定版，图标只在价格拿到后
     才出现，所有标的同一逻辑）。 */
  inWindow: boolean;
  /* 等待窗口时显示的下一个窗口（窗口名＋起止）；在窗口里或算不出时
     为 null，这行就不显示。 */
  nextWindow: NextWindow | null;
  nowMs: number;
  active: ReturnType<typeof activeWindows>;
  spans: Record<string, WindowSpan>;
  eventWins: EventWindow[];
  onStop: () => void;
  stopPending: boolean;
}) {
  const [open, setOpen] = useState(false);
  /* 本笔当前的止损敏感度档位：由存着的阈值百分数按最近档得出，点
     另一档即刻保存（没有单独的保存按钮），服务端值回来后选中态随之
     更新。 */
  const thrLevel = thresholdLevelOf(m.notifyThresholdPct);
  /* 本笔当前的盈亏比敏感度档位：由存着的档位 key 得出（旧记录没有时按
     严格），点另一档即刻保存，服务端值回来后选中态随之更新。 */
  const rrLevel = rrLevelOf(m.rrTier);
  /* 呼吸灯：价格旁的趋势小图标挂 CSS 常驻呼吸动画（约 1.8 秒一个
     周期：靠 opacity 从完全透明渐渐显形、再淡回完全透明，图标自身的
     颜色全程不变、不发黑；光晕是画进 SVG 本身的同色径向渐变光团
     （中心约 0.5 向外平滑衰减到 0、无描边、无硬边），随呼吸由小变大、在黑底
     的 price-heartbeat / icon-glow），与 30 秒拉价完全独立。价格
     数字本身不动；价格变没变图标都照常呼吸，让人一眼看出页面还
     活着、没死机。 */
  /* 本笔自己的覆盖来源：固定窗口与事件窗口对所有按窗口监控的标的同一
     时刻一致（事件窗口与 hook 同口径：带具体时刻的 🔴 事件前后各 1 小
     时，读最新 events.md 现算），但「点击后 1 小时」按各笔自己的点击
     时刻算、「一直监控」只属于该笔——所以窗口只在本笔卡片里显示，
     不设全局窗口区。这里显示的是现在这一刻的生效窗口；触发记录里存
     的 windowLabel 是触发那一刻命中的窗口，两者不要混。 */
  const boostSpanM: WindowSpan | null =
    m.mode !== "always" && m.manualUntil !== null && m.manualUntil > nowMs
      ? { start: m.manualUntil - 60 * 60 * 1000, end: m.manualUntil }
      : null;
  const activeFixed =
    m.mode === "always" ? [] : WINDOW_DEFS.filter((w) => active.includes(w.id));
  const activeEvents = m.mode === "always" ? [] : eventWins;
  const hasWindows =
    m.mode === "always" ||
    boostSpanM !== null ||
    activeFixed.length > 0 ||
    activeEvents.length > 0;
  return (
    <li className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-3">
      <div className="flex items-center justify-between gap-3">
        <div className="flex flex-wrap items-baseline gap-x-3">
          <span className="font-mono text-xl font-semibold">{m.symbol}</span>
          {inWindow && (
            <span className="inline-flex items-center gap-2">
              <span className="font-mono text-lg">{fmtPrice(price)}</span>
              {price !== null && signal !== null ? (
                <SignalIcon kind={signal} />
              ) : price !== null && trend !== null ? (
                <TrendIcon kind={trend} />
              ) : null}
            </span>
          )}
        </div>
        <button
          type="button"
          aria-label={`关闭监控 ${m.symbol} ${fmtTimeBJ(m.startedAt)} 开始的那笔`}
          onClick={onStop}
          disabled={stopPending}
          className="min-h-9 shrink-0 rounded-[var(--radius)] border border-[var(--border)] px-3 text-sm disabled:opacity-40"
        >
          关闭
        </button>
      </div>
      {/* 下一个窗口必须写清等的是啥：事件窗口带事件名与事件时刻
          （如「CPI（事件前后1小时） · 事件 12-10 21:30 · 窗口
          12-10 20:30–12-10 22:30」），不许再出现「美国数据公布」这类
          对不上日历的笼统说法（2026-12-10 用户定版）。 */}
      {!inWindow && nextWindow !== null && (
        <p className="mt-2 text-sm text-[var(--dim)]">
          {nextWindow.eventMs !== undefined ? (
            <>
              下一个窗口：{nextWindow.label} · 事件{" "}
              {fmtDayClockBJ(nextWindow.eventMs)} · 窗口{" "}
              {fmtDayClockBJ(nextWindow.start)}–{fmtDayClockBJ(nextWindow.end)}
            </>
          ) : (
            <>
              下一个窗口：{nextWindow.label} · {fmtDayClockBJ(nextWindow.start)}–
              {fmtDayClockBJ(nextWindow.end)}
            </>
          )}
        </p>
      )}
      <button
        type="button"
        className="mt-2 text-sm text-[var(--accent)]"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {open ? "收起详情" : "展开详情"}
      </button>
      {open && (
        <div className="mt-2">
          {inWindow && (
            <>
              <p className="text-sm text-[var(--dim)]">
                支撑{" "}
                <span className="font-mono text-[var(--good)]">
                  {fmtPrice(levels?.support ?? null)}
                </span>
                {" · "}
                阻力{" "}
                <span className="font-mono text-[var(--bad)]">
                  {fmtPrice(levels?.resistance ?? null)}
                </span>
              </p>
              {/* K 线图紧跟支撑/阻力行下方：15m、24 根约 6 小时，图上
                  支撑/阻力两条线与上一行同一份数值；详情打开才挂载
                  拉图、开着每 30 秒刷新，关闭详情即卸载停刷。 */}
              <div className="mt-2">
                <MonitorKlineChart
                  symbol={m.symbol}
                  anchorAt={m.startedAt}
                  support={levels?.support ?? null}
                  resistance={levels?.resistance ?? null}
                />
              </div>
            </>
          )}
          <p className="mt-1 font-mono text-xs text-[var(--dim)]">
            自动分析参数：投入 {m.margin} USDC · 杠杆 {m.lev}x · 最多亏 {m.maxLoss} USDC ·
            费率 {m.feePct !== null ? `${m.feePct}%` : "触发时现拉"} · 观察 {m.holdC} 根
          </p>
          {/* 止损敏感度：与方向选择同一套 iOS 分段选择器样式，点哪档
              立即按那档的阈值保存到本笔（严格 21% / 标准 50% / 宽松
              79%），不用再填数字、没有保存按钮。 */}
          <div className="mt-2 flex items-center gap-2">
            <span className="text-sm whitespace-nowrap text-[var(--dim)]">止损敏感度</span>
            <div
              className="flex rounded-full bg-[var(--seg-track)] p-0.5 [font-family:-apple-system,BlinkMacSystemFont,'SF_Pro_Text','Helvetica_Neue',Arial,sans-serif]"
              role="radiogroup"
              aria-label={`止损敏感度 ${m.symbol} ${fmtTimeBJ(m.startedAt)} 开始的那笔`}
            >
              {THRESHOLD_LEVELS.map((l) => (
                <button
                  key={l.key}
                  type="button"
                  role="radio"
                  aria-checked={thrLevel.key === l.key}
                  disabled={thresholdPending}
                  onClick={() => {
                    if (l.key !== thrLevel.key) onThresholdSave(l.pct);
                  }}
                  className={`min-h-8 rounded-full px-4 text-[13px] font-medium leading-none transition-all disabled:opacity-40 ${
                    thrLevel.key === l.key
                      ? "bg-[var(--surface-alt)] font-semibold text-[var(--text)] shadow-[0_1px_4px_rgb(0_0_0/0.35)]"
                      : "text-[var(--dim)]"
                  }`}
                >
                  {l.label}
                </button>
              ))}
            </div>
          </div>
          {/* 盈亏比敏感度：与止损敏感度同一套 iOS 分段选择器样式，点哪档
              立即按那档保存到本笔，没有保存按钮。按钮上只写严格 / 标准 /
              宽松，不写比例——比例写法（0.79:0.21 之类）只出现在通知与
              未通知记录的原因里（2026-12-04 用户定版）。两道门各管各的、
              都过了才通知。 */}
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <span className="text-sm whitespace-nowrap text-[var(--dim)]">盈亏比敏感度</span>
            <div
              className="flex rounded-full bg-[var(--seg-track)] p-0.5 [font-family:-apple-system,BlinkMacSystemFont,'SF_Pro_Text','Helvetica_Neue',Arial,sans-serif]"
              role="radiogroup"
              aria-label={`盈亏比敏感度 ${m.symbol} ${fmtTimeBJ(m.startedAt)} 开始的那笔`}
            >
              {RR_LEVELS.map((l) => (
                <button
                  key={l.key}
                  type="button"
                  role="radio"
                  aria-checked={rrLevel.key === l.key}
                  aria-label={l.label}
                  disabled={rrPending}
                  onClick={() => {
                    if (l.key !== rrLevel.key) onRrSave(l.key);
                  }}
                  className={`min-h-8 rounded-full px-4 text-[13px] font-medium leading-none transition-all disabled:opacity-40 ${
                    rrLevel.key === l.key
                      ? "bg-[var(--surface-alt)] font-semibold text-[var(--text)] shadow-[0_1px_4px_rgb(0_0_0/0.35)]"
                      : "text-[var(--dim)]"
                  }`}
                >
                  {l.label}
                </button>
              ))}
            </div>
          </div>
          {/* 本笔生效的窗口：只列当前正在生效的，已结束或未开始的不列；
              每个窗口的进度只按窗口自己的起止与当前时间算（见 spanPct），
              同一时刻所有监控的同一个固定/事件窗口进度完全一致，只有
              「点击后 1 小时」因起点是各自点击时刻而每笔不同。 */}
          <div className="mt-3 border-t border-[var(--border)] pt-2">
            <div className="text-xs font-medium text-[var(--dim)]">
              本标的生效窗口（北京时间）
            </div>
            {m.mode === "always" ? (
              <div className="mt-1.5">
                <div className="flex flex-wrap items-center gap-x-2">
                  <span
                    aria-hidden
                    className="inline-block h-2 w-2 shrink-0 rounded-full bg-[var(--accent)]"
                  />
                  <span className="text-sm font-medium">一直监控</span>
                  <span className="text-xs text-[var(--dim)]">全天候，不限窗口</span>
                </div>
                <div className="pl-4">
                  <ProgressBar pct={100} active label="" />
                </div>
              </div>
            ) : (
              <>
                {boostSpanM && (
                  <div className="mt-1.5">
                    <div className="flex flex-wrap items-center gap-x-2">
                      <span
                        aria-hidden
                        className="inline-block h-2 w-2 shrink-0 rounded-full bg-[var(--accent)]"
                      />
                      <span className="text-sm font-medium">点击后 1 小时</span>
                      <span className="text-xs text-[var(--dim)]">
                        {fmtDayClockBJ(boostSpanM.start)}–{fmtDayClockBJ(boostSpanM.end)}
                      </span>
                    </div>
                    <div className="pl-4">
                      <ProgressBar
                        pct={spanPct(boostSpanM, nowMs)}
                        active
                        label={`已进行 ${Math.round(spanPct(boostSpanM, nowMs))}% · 还剩 ${fmtRemain(boostSpanM.end - nowMs)}`}
                      />
                    </div>
                  </div>
                )}
                {activeFixed.map((w) => {
                  const span = spans[w.id];
                  const pct = span ? spanPct(span, nowMs) : 0;
                  return (
                    <div key={w.id} className="mt-1.5">
                      <div className="flex flex-wrap items-center gap-x-2">
                        <span
                          aria-hidden
                          className="inline-block h-2 w-2 shrink-0 rounded-full bg-[var(--accent)]"
                        />
                        <span className="text-sm font-medium">{w.label}</span>
                        <span className="text-xs text-[var(--dim)]">
                          {span
                            ? `${fmtDayClockBJ(span.start)}–${fmtDayClockBJ(span.end)}`
                            : windowHint(w, new Date(nowMs))}
                        </span>
                      </div>
                      <div className="pl-4">
                        {span ? (
                          <ProgressBar
                            pct={pct}
                            active
                            label={`已进行 ${Math.round(pct)}% · 还剩 ${fmtRemain(span.end - nowMs)}`}
                          />
                        ) : (
                          <ProgressBar pct={0} active={false} label="" />
                        )}
                      </div>
                    </div>
                  );
                })}
                {activeEvents.map((w) => {
                  const span: WindowSpan = { start: w.start, end: w.end };
                  const pct = spanPct(span, nowMs);
                  return (
                    <div key={w.id} className="mt-1.5">
                      <div className="flex flex-wrap items-center gap-x-2">
                        <span
                          aria-hidden
                          className="inline-block h-2 w-2 shrink-0 rounded-full bg-[var(--accent)]"
                        />
                        <span className="text-sm font-medium">{w.label}</span>
                        <span className="text-xs text-[var(--dim)]">
                          事件 {fmtDayClockBJ(w.eventMs)} · 窗口 {fmtDayClockBJ(w.start)}–
                          {fmtDayClockBJ(w.end)}
                        </span>
                      </div>
                      <div className="pl-4">
                        <ProgressBar
                          pct={pct}
                          active
                          label={`已进行 ${Math.round(pct)}% · 还剩 ${fmtRemain(span.end - nowMs)}`}
                        />
                      </div>
                    </div>
                  );
                })}
                {!hasWindows && <p className="mt-1.5 text-sm text-[var(--dim)]">当前没有生效的窗口。</p>}
              </>
            )}
          </div>
          {blocked.length > 0 && (
            <div className="mt-3 border-t border-[var(--border)] pt-2">
              <div className="text-xs font-medium text-[var(--dim)]">未通知记录</div>
              <ul className="mt-1.5 space-y-2">
                {blocked.map((c) => {
                  /* 第一行最简：日期时间 · 价格（只写数字，不加「当时
                     价格」字样） · 做多/做空；被止损概率不在第一行重复，
                     只在第二行原因里带数字对比出现。价格取不到就整段
                     不写，不拿占位符顶替。标的名称不在这里重复（卡片
                     标题已有）。 */
                  const segs: ReactNode[] = [
                    <span key="time" className="font-mono">{fmtTimeBJ(c.createdAt)}</span>,
                  ];
                  if (c.price !== null) {
                    segs.push(
                      <span key="price" className="font-mono">{fmtPrice(c.price)}</span>,
                    );
                  }
                  segs.push(
                    <span
                      key="dir"
                      className={
                        c.signalDir === "long" ? "text-[var(--good)]" : "text-[var(--bad)]"
                      }
                    >
                      {c.signalDir === "long" ? "做多" : "做空"}
                    </span>,
                  );
                  /* 第二行：原因一句话，末尾带「，未通过」收尾（原因本
                     身已以未通过结尾的不重复）。 */
                  const reason = blockedReason(c);
                  const reasonText = reason.endsWith("未通过")
                    ? reason
                    : `${reason}，未通过`;
                  return (
                    <li key={c.id} className="text-sm">
                      <div>
                        {segs.map((s, i) => (
                          <Fragment key={i}>
                            {i > 0 && <span className="text-[var(--dim)]"> · </span>}
                            {s}
                          </Fragment>
                        ))}
                      </div>
                      <p className="mt-0.5 text-xs text-[var(--dim)]">{reasonText}</p>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </div>
      )}
    </li>
  );
}
