import { useState } from "react";
import { fmtPrice } from "../engine";
import { parseAna } from "../ana";
import { fmtTimeBJ } from "../format";
import { AnaParts, DirectionCard } from "./AnaParts";
import { WatchKlineChart } from "./KlineChart";
import { SignalIcon, TrendIcon, type SignalKind, type TrendKind } from "../icons";
import type { Watch } from "../types";

/* 盯盘结束原因的展示名：核查员按触发名存（stop_hit / window_expired），
   用户手动停止存「手动停止」。展示一律中文（2026-12-10 用户令：盯盘
   处的注释改中文）：认识的英文触发名逐个翻；不认识的若是纯英文代码，
   不把英文原样摆给用户、只写「盯盘结束」；本来就是中文的原因原样显示。 */
export function endReasonLabel(reason: string): string {
  if (reason === "stop_hit" || reason === "hard_stop") return "止损命中";
  if (reason === "window_expired") return "观察窗到期";
  if (reason === "manual_stop" || reason === "manual") return "手动停止";
  if (/^[A-Za-z0-9_ -]+$/.test(reason)) return "盯盘结束";
  return reason;
}

/* 盯盘规则（触发条件）清单：正在盯盘卡片与「整卡移入盯盘」的融合结论
   卡片共用同一份文案，规则只在这里维护一处。不写「盯盘规则」标题、
   只列规则内容本身；提前止损一条写明按观察窗根数（用户自设、默认
   3 根）判定：窗口内趋势不对、没到止损价也提醒（2026-12-04 用户定版）。 */
export function WatchRules({
  direction,
  window: win,
}: {
  direction: "long" | "short";
  window: number;
}) {
  return (
    <div className="mt-2">
      <ul className="space-y-0.5 text-sm text-[var(--dim)]">
        <li>挂单成交 → 提醒（价格按小数点后两位判定，两位相同就算成交）</li>
        <li>到达保本价 → 提醒</li>
        <li>提前止损：观察窗 {win} 根内趋势不对（K 线形态走坏、{direction === "long" ? "跌破支撑" : "涨破阻力"}），没到止损价也提醒</li>
        <li>盈利里程碑：保本后浮盈每 +10% 提醒一次</li>
        <li>观察窗 {win} 根 K 线内仍未成交 → 通知建议撤单（只提醒、不自动撤单、不结束盯盘，每笔只提醒一次）</li>
        <li>观察窗 {win} 根到期：未成交提醒撤单，盯盘结束</li>
        <li>硬止损：触及止损价，盯盘结束</li>
      </ul>
    </div>
  );
}

/* 一笔盯盘单（正在盯盘与已结束记录共用）：标题行常显——方向、标的、现价、
   成交状态；正在盯盘的标题行下面只留建单时间（挂单价、止损、保本
   都在详情的 K 线图标记线里，顶部不重复，2026-12-04 用户定版），
   已结束记录仍带挂单价与结束时间。其余详情默认折叠，点「展开详情」
   才看。
   正在盯盘的详情与整卡移入的融合结论卡同结构（2026-12-04 用户
   定版）：直接是 K 线图（持续更新）、方向小卡片、盯盘规则（止损/
   保本一行已删，同上定版）。方向卡片只显示这笔的方向本身、不写「推荐方向」或
   「手动盯盘」之类的标题——手动分析建的单（没有判定条目可移）也
   是同一套结构，方向卡片显示用户手动选的方向。分析快照那套（当时
   输入/推荐候选价含因子拆解/双向探测汇总整表，以及支撑阻力、投入/
   杠杆/数量）一概不显示（只删显示，快照数据不动）。已结束记录的
   详情维持原样、仍显示这些并还原快照。
   卡片标题行不带来源标注（「来自融合结论/手动分析」是融合版时期
   的旧名残留，空间已改名控制台）：正在盯盘与已结束记录都不显示。
   正在盯盘的只带一个「关闭」按钮：点关闭即停止该笔并把这笔盯盘任务
   本身删掉（从盯盘文件移除、不再盯、从列表移除，不转入已结束区）；
   已结束的只带一个「清除」按钮，另标出结束时间与原因。
   是否已结束不只看父组件传的 ended 属性：行数据自己带了 endedAt 时
   一律按已结束渲染（旧缓存结果、服务端划分出岔也不会改变按钮口径）。 */
export function WatchItem({
  w,
  price,
  trend = null,
  signal = null,
  ended = false,
  onStop,
  stopPending = false,
  onClear,
  clearPending = false,
}: {
  w: Watch;
  price: number | null;
  /* 价格旁的小图标：与正在监控卡片完全同一套组件与逻辑
     （TrendIcon / SignalIcon / GlowGlyph），按同一份 trendBySymbol /
     latestSignalBySymbol 取；有最近拐点提醒时只显示反弹图标、无提醒
     时显示趋势图标，二选一。已结束的盯盘卡不传这两项、不显示图标。
     图标只在价格已取到（price !== null）时才渲染；价格拿不到
     （显示“—”）时图标整个不出现（2026-12-04 用户定版，所有标的
     同一逻辑）。 */
  trend?: TrendKind | null;
  signal?: SignalKind | null;
  ended?: boolean;
  onStop?: () => void;
  stopPending?: boolean;
  onClear?: () => void;
  clearPending?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const isEnded = ended || w.endedAt !== null;
  /* 分析快照只在展开详情时才解析：折叠时 ana 根本用不到，不再每
     30 秒轮询都把每笔的大快照重解析一遍；展开后 parseAna 有缓存，
     同一份快照也不会重复解析。已结束记录用它还原分析三部分；正在
     盯盘只用它渲染方向小卡片。 */
  const ana = open && w.snapshotJson ? parseAna(w.snapshotJson) : null;
  return (
    <li className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-3">
      <div className="flex items-center justify-between gap-3">
        <div className="flex flex-wrap items-baseline gap-x-3">
          <span
            className={`rounded-full border px-2 py-0.5 text-xs font-semibold ${
              w.direction === "long"
                ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                : "border-red-500/40 bg-red-500/15 text-red-300"
            }`}
          >
            {w.direction === "long" ? "做多" : "做空"}
          </span>
          <span className="font-mono text-xl font-semibold">{w.symbol}</span>
          <span className="inline-flex items-center gap-2">
            <span className="font-mono text-lg">{fmtPrice(price)}</span>
            {price !== null && signal !== null ? (
              <SignalIcon kind={signal} />
            ) : price !== null && trend !== null ? (
              <TrendIcon kind={trend} />
            ) : null}
          </span>
          {isEnded ? (
            <span className="rounded-full bg-[var(--surface-alt)] px-2.5 py-0.5 text-sm font-bold text-[var(--dim)]">
              已结束
            </span>
          ) : w.filled ? (
            <span className="rounded-full bg-[var(--good)]/15 px-2.5 py-0.5 text-sm font-bold text-[var(--good)]">
              已成交
            </span>
          ) : (
            <span className="rounded-full bg-[var(--accent)]/15 px-2.5 py-0.5 text-sm font-bold text-[var(--accent)]">
              未成交
            </span>
          )}
        </div>
        {isEnded ? (
          <button
            type="button"
            aria-label={`清除已结束盯盘 ${w.symbol} 挂单价 ${fmtPrice(w.entry)}`}
            onClick={onClear}
            disabled={clearPending}
            className="min-h-9 shrink-0 rounded-[var(--radius)] border border-[var(--border)] px-3 text-sm disabled:opacity-40"
          >
            清除
          </button>
        ) : (
          <button
            type="button"
            aria-label={`关闭盯盘 ${w.symbol} 挂单价 ${fmtPrice(w.entry)}`}
            onClick={onStop}
            disabled={stopPending}
            className="min-h-9 shrink-0 rounded-[var(--radius)] border border-[var(--border)] px-3 text-sm disabled:opacity-40"
          >
            关闭
          </button>
        )}
      </div>
      {/* 正在盯盘卡片顶部只留开始盯盘的时间（2026-12-04 用户定版）：
          挂单价、止损、保本在下方 K 线图里都有带标签的标记线，顶部
          不再重复写。已结束记录没有那张图，维持原样（挂单价、建单与
          结束时间一行）。 */}
      <p className="mt-1 text-sm">
        {isEnded ? (
          <>
            挂单价 <span className="font-mono">{fmtPrice(w.entry)}</span>
            {" · "}
            {fmtTimeBJ(w.startedAt)} 建单
            {w.endedAt !== null && (
              <>
                {" · "}
                {fmtTimeBJ(w.endedAt)} 结束
                {w.endReason ? `（${endReasonLabel(w.endReason)}）` : ""}
              </>
            )}
          </>
        ) : (
          <>{fmtTimeBJ(w.startedAt)} 建单</>
        )}
      </p>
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
          {/* 止损/保本一行只在已结束记录里留：正在盯盘的详情里下方
              K 线图有止损价/保本价标记线，这行是重复（2026-12-04
              用户定版，顶部不重复写图里已有的价）。 */}
          {isEnded && (
            <p className="text-sm">
              止损 <span className="font-mono">{fmtPrice(w.stop)}</span>
              {w.breakeven !== null && (
                <>
                  {" · "}
                  保本 <span className="font-mono">{fmtPrice(w.breakeven)}</span>
                </>
              )}
            </p>
          )}
          {isEnded && (
            <>
              <p className="mt-1 text-sm text-[var(--dim)]">
                支撑 <span className="font-mono text-[var(--good)]">{fmtPrice(w.support)}</span>
                {" · "}
                阻力 <span className="font-mono text-[var(--bad)]">{fmtPrice(w.resistance)}</span>
                {" · "}
                观察 {w.window} 根
              </p>
              <p className="mt-1 font-mono text-xs text-[var(--dim)]">
                投入 {w.investment ?? "—"} USDC · 杠杆 {w.leverage ?? "—"}x · 数量{" "}
                {w.quantity !== null ? w.quantity.toFixed(4) : "—"}
              </p>
            </>
          )}
          {!isEnded && (
            <div className="mt-2 space-y-3">
              <WatchKlineChart w={w} />
              {ana && <DirectionCard ana={ana} dir={w.direction} hideBadge />}
            </div>
          )}
          {!isEnded && <WatchRules direction={w.direction} window={w.window} />}
          {ana && isEnded && (
            <div className="mt-2 space-y-3">
              <AnaParts
                ana={ana}
                symbol={w.symbol}
                part2Dir={w.direction}
                dirLabel={w.direction === "long" ? "做多" : "做空"}
              />
            </div>
          )}
        </div>
      )}
    </li>
  );
}
