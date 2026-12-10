import { useState, type ReactNode } from "react";
import { fmtPrice } from "../engine";
import { parseAna } from "../ana";
import { fmtTimeBJ, fmtTitleTimeBJ, wavePctText } from "../format";
import { rrLevelOf, rrRatioText, thresholdLevelOf } from "../form";
import type { Check, Watch } from "../types";
import { AnaParts, RecommendedDirectionCard } from "./AnaParts";
import { KlineChart } from "./KlineChart";
import { Row } from "./shared";
import { SignalIcon, TrendIcon, type SignalKind, type TrendKind } from "../icons";
import { WatchRules } from "./WatchItem";

export const OUTCOME_META: Record<Check["outcome"], { label: string; cls: string }> = {
  /* matched 不带标识（2026-12-04 用户定版：去掉「融合结论已通知」那个
     标识）；label 留空、标题行不渲染徽章。 */
  matched: {
    label: "",
    cls: "bg-emerald-500/15 text-emerald-300 border-emerald-500/40",
  },
  mismatch: {
    label: "方向不一致 · 未通知",
    cls: "bg-zinc-500/15 text-zinc-300 border-zinc-500/40",
  },
  tie: {
    label: "两方向基本并列 · 未通知",
    cls: "bg-zinc-500/15 text-zinc-300 border-zinc-500/40",
  },
  failed: {
    label: "自动分析失败 · 未通知",
    cls: "bg-red-500/15 text-red-300 border-red-500/40",
  },
  false_alarm: {
    label: "复核误报 · 未通知",
    cls: "bg-zinc-500/15 text-zinc-400 border-zinc-500/40",
  },
  filtered: {
    label: "只是去成交上一单 · 未通知",
    cls: "bg-zinc-500/15 text-zinc-300 border-zinc-500/40",
  },
};

/* ===== 未通知记录（每笔监控详情里按笔列出） =====
   列触发后最终没发通知的记录，原因分开标注、不混写：matched = 方向
   一致但被阈值卡掉，mismatch = 方向不一致，tie = 两方向并列且被阈值
   卡掉，false_alarm = 复核误报（单独一类，不混进前两类），filtered =
   上一单还没成交、这一波只是价格走到上一单的挂单价去成交那一单、
   不算新机会（成交上冲过滤，2026-12-04 用户定版；备注文案 2026-12-10
   按用户要求改说人话）。failed 是分析没跑成、没有结论，同样只留档不通知，进这个
   列表、原因写「分析失败，未出结论」。是否通知过优先读记录里的
   notified；旧记录没存这一项时按当时的固定 21% 门槛反推（matched 看
   message 是否为空，mismatch 看 recPStop，tie 看 anaJson 两边 pStop
   较小者），反推不出来的不列；false_alarm 与 failed 从未通知、恒列。 */
export function tieMinPStop(c: Check): number | null {
  const ana = parseAna(c.anaJson);
  if (!ana) return null;
  const ps = [ana.long?.pStop, ana.short?.pStop].filter(
    (v): v is number => typeof v === "number",
  );
  return ps.length > 0 ? Math.min(...ps) : null;
}

export function checkGatePStop(c: Check): number | null {
  if (c.outcome === "tie") return tieMinPStop(c);
  return c.recPStop;
}

export function checkWasNotified(c: Check): boolean | null {
  if (c.notified !== null) return c.notified;
  if (c.outcome === "false_alarm" || c.outcome === "failed") return false;
  if (c.outcome === "matched") return c.message !== "";
  const p = checkGatePStop(c);
  return p !== null ? p < 0.21 : null;
}

export function blockedChecksFor(checks: Check[], monitorId: string): Check[] {
  return checks.filter(
    (c) =>
      c.monitorId === monitorId &&
      (c.outcome === "matched" ||
        c.outcome === "mismatch" ||
        c.outcome === "tie" ||
        c.outcome === "failed" ||
        c.outcome === "false_alarm" ||
        c.outcome === "filtered") &&
      checkWasNotified(c) === false,
  );
}

/* 被盈亏比敏感度卡掉的判定（只认 outcome=matched + 存下的 RR 值低于
   当时档位下限）：返回展示用的短原因，否则返回 null。pStop 门卡掉
   的 matched（RR 过了档）不在这里，仍走止损敏感度。 */
export function rrBlockedReason(c: Check): string | null {
  if (c.outcome !== "matched" || c.rrValue == null) return null;
  const level = rrLevelOf(c.rrTier);
  if (c.rrValue >= level.min) return null;
  return `盈亏比 ${rrRatioText(c.rrValue)} 小于 ${level.ratio}，盈亏比敏感度${level.label}档`;
}

/* 未通知记录第二行：只写一个原因、一句话说完——有数字的带数字对比，
   没数字的直接写原因，不加多余字眼。档位一律按记录里当时的阈值取
   （严格 21% / 标准 50% / 宽松 79%），不写死。渲染时在原因末尾统一
   加上「，未通过」把结论说完整（2026-12-04 用户定版：只写原因、不
   写结论不行，例「32.16% 大于 21% 的止损敏感度严格档，未通过」）；
   原因本身已以「未通过」结尾的（复核未通过）不重复加。 */
export function blockedReason(c: Check): string {
  if (c.outcome === "mismatch") {
    const sig = c.signalDir === "long" ? "做多" : "做空";
    if (c.recDir === "long" || c.recDir === "short") {
      const rec = c.recDir === "long" ? "做多" : "做空";
      return `信号${sig}，推荐${rec}，方向不一致`;
    }
    return "方向不一致";
  }
  if (c.outcome === "false_alarm") return "复核未通过";
  if (c.outcome === "filtered")
    return "上一单还没成交，这一波只是价格走到上一单的挂单价、去成交那一单，不算新机会";
  if (c.outcome === "tie") return "两方向基本并列，无推荐";
  if (c.outcome === "failed") return "分析失败，未出结论";
  const rr = rrBlockedReason(c);
  if (rr) return rr;
  const p = checkGatePStop(c);
  const thr = c.notifyThresholdPct ?? 21;
  const label = thresholdLevelOf(thr).label;
  if (p === null) return `被止损敏感度${label}档卡住`;
  return `被止损概率 ${(p * 100).toFixed(2)}% 大于 ${thr}%，止损敏感度${label}档`;
}

/* 一条融合判定提醒的详情：K 线图 + 信号证据 + 分析三部分（AnaParts）；
   方向一致（matched）时底部带「盯盘」入口（watchSlot）。live=true 时
   K 线窗口延到当前时刻并持续重拉：最近提醒详情与结论卡片移入正在
   盯盘后都传 live，图里画的都是最新 48 根、打开期间每 30 秒更新
   （2026-12-07 用户定版，取代此前提醒生成时的快照图）。
   slim=true 是移入正在盯盘后的简化详情（2026-12-04 用户定版）：只留
   K 线图与推荐方向那一张小卡片，信号证据、当时输入、推荐候选价、
   双向探测汇总都不再显示（只删显示，判定与分析数据不动）。 */
export function CheckDetail({
  c,
  watchSlot,
  live = false,
  slim = false,
  watch = null,
}: {
  c: Check;
  watchSlot?: ReactNode;
  live?: boolean;
  slim?: boolean;
  /* 移入正在盯盘后传入这笔盯盘单：K 线图改用盯盘关键位置线、
     去掉触发价线（见 KlineChart 的 watch 口径）。 */
  watch?: Watch | null;
}) {
  const ana = parseAna(c.anaJson);
  const sigDirText = c.signalDir === "long" ? "做多（信号方向）" : "做空（信号方向）";
  return (
    <div className="mt-3 space-y-3">
      {/* K 线图（页面内直接画出，不走图片链接） */}
      <KlineChart c={c} live={live} watch={watch} />

      {!slim && (
        <>
          {/* 信号证据 */}
          <div className="rounded-lg bg-[var(--surface-alt)] p-3">
            <div className="text-xs font-medium text-[var(--dim)]">信号证据</div>
            <dl className="mt-1 text-sm">
              <Row
                k="这一波"
                v={
                  c.swingFrom !== null && c.extreme !== null
                    ? `${fmtPrice(c.swingFrom)} → ${fmtPrice(c.extreme)}${wavePctText(c) ? ` · ${wavePctText(c)}` : ""}${c.moveAtr !== null ? ` · ${c.moveAtr.toFixed(2)} ATR` : ""}`
                    : "—"
                }
              />
              {c.volRatio !== null && <Row k="确认根量比" v={c.volRatio.toFixed(2)} />}
              {c.level !== null && (
                <Row
                  k={c.kind === "rebound" ? "支撑（辅助证据）" : "阻力（辅助证据）"}
                  v={`${fmtPrice(c.level)}${c.levelDistAtr !== null ? ` · 极值距 ${c.levelDistAtr.toFixed(2)} ATR` : ""}`}
                />
              )}
              <Row k="触发价" v={fmtPrice(c.price)} />
            </dl>
          </div>

          {ana && (
            <AnaParts ana={ana} symbol={c.symbol} part2Dir={c.recDir} dirLabel={sigDirText} />
          )}
        </>
      )}
      {slim && ana && <RecommendedDirectionCard ana={ana} dir={c.recDir} />}
      {/* 判定备注（c.note）不显示（2026-12-04 用户定版）：那段长文里是
          核查过程的内部文字（getState、worker 工具集、chat_id 等），
          对用户没用。只删显示，库里的 note 字段原样保留。 */}
      {watchSlot}
    </div>
  );
}

/* 一条融合判定（最近提醒时间线）：标题区下方左对齐「展开详情」点开
   看详情（与监控卡、盯盘卡同一位置）。已通知过旁聊的
   判定（matched 完整通知 / mismatch / tie / failed 未通过通知）带
   「清除」：只删这一条提醒本身（记录保留在库里备查、不物理删），
   对应的监控一笔不动、继续跑，清除与监控关闭互不联动；
   false_alarm 从未通知、不带清除。 */
export function CheckItem({
  c,
  watchSlot,
  onClear,
  clearPending = false,
}: {
  c: Check;
  watchSlot?: ReactNode;
  onClear?: () => void;
  clearPending?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const notified = c.outcome !== "false_alarm";
  const meta = OUTCOME_META[c.outcome];
  return (
    <li className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-3">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          {/* 题目分两行（2026-12-04 用户定版）：第一行标的名称＋这条
              结论的挂单价（如「META 619.60」，价格取 recEntry、不是触
              发价；没有结论价的判定只写标的名）；第二行日期时间＋方向
              （如「12月4日 17:49，做空」——日期时间取这条判定自己的
              触发时刻、北京时间，方向只写做多/做空，不带「跌不动
              反弹」「涨不动回落」这类描述，2026-12-05 用户定版）。 */}
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <span className="font-mono text-base font-semibold">{c.symbol}</span>
            {c.recEntry !== null && (
              <span className="font-mono">{fmtPrice(c.recEntry)}</span>
            )}
            {meta.label && (
              <span className={`rounded-full border px-2 py-0.5 text-xs ${meta.cls}`}>
                {meta.label}
              </span>
            )}
            {c.windowLabel && (
              <span className="ml-auto text-xs text-[var(--dim)]">{c.windowLabel}</span>
            )}
          </div>
          <p
            className={`mt-0.5 text-sm font-semibold ${c.signalDir === "long" ? "text-[var(--good)]" : "text-[var(--bad)]"}`}
          >
            {fmtTitleTimeBJ(c.createdAt)}，
            {c.kind === "rebound" ? "做多" : "做空"}
          </p>
          {c.swingFrom !== null && c.extreme !== null && (
            <p className="mt-1 text-sm text-[var(--dim)]">
              这一波 <span className="font-mono">{fmtPrice(c.swingFrom)} → {fmtPrice(c.extreme)}</span>
              {wavePctText(c) && (
                <>
                  {" · "}
                  <span className={c.kind === "rebound" ? "text-[var(--bad)]" : "text-[var(--good)]"}>
                    {wavePctText(c)}
                  </span>
                </>
              )}
              {c.moveAtr !== null && <> · {c.moveAtr.toFixed(2)} ATR</>}
            </p>
          )}
          {/* 融合结论的文字描述块已删（2026-12-04 用户定版）：挂单价、
              止损、保本、被止损概率、亏损期望在展开详情的分析/双向探测
              里都有，标题区不再重复。判定备注（note）也不显示（同日
              用户定版，见 CheckDetail）。 */}
        </div>
        {notified && onClear && (
          <button
            type="button"
            aria-label={`清除提醒 ${c.symbol} ${fmtTimeBJ(c.createdAt)}`}
            onClick={onClear}
            disabled={clearPending}
            className="min-h-9 shrink-0 rounded-[var(--radius)] border border-[var(--border)] px-3 text-sm disabled:opacity-40"
          >
            清除
          </button>
        )}
      </div>
      {/* 「展开详情」与监控卡、盯盘卡同一位置：标题区下方、左对齐的
          独立按钮，不再整块标题可点、也不在时间行右侧。 */}
      <button
        type="button"
        className="mt-2 text-sm text-[var(--accent)]"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {open ? "收起详情" : "展开详情"}
      </button>
      {/* 最近提醒详情的 K 线图传 live：打开时拉最新 48 根、打开期间
          每 30 秒跟价格刷新同节奏更新（2026-12-07 用户定版）；详情
          只在展开时才挂载，收起即停拉。 */}
      {open && <CheckDetail c={c} watchSlot={watchSlot} live />}
    </li>
  );
}

/* ===== 整卡移入正在盯盘的融合结论卡片（2026-12-04 用户定版） =====
   用户在最近提醒里对一条融合结论点了「盯盘」之后，这条结论整卡从
   最近提醒移走、只在正在盯盘里出现（纯显示层移动，判定与盯盘记录
   都不动）。卡片结构：
   - 标题行用盯盘自己的信息：方向、标的、现价（带与监控卡同一套的
     趋势/拐点小图标）、「盯盘中」标识、成交状态；标题行下面只留
     建单时间（挂单价、止损、保本都在 K 线图标记线里，顶部不重复，
     2026-12-04 用户定版）；最近提醒标题里的信号描述行（「做多信号，
     跌不动反弹」与这一波涨跌幅）不再出现。
   - 展开详情是简化版（2026-12-04 用户定版）：直接是 K 线图（在
     盯盘卡里继续更新，live）、推荐方向那一张小卡片、盯盘规则
     （含规则条目）。信号证据、当时输入、推荐候选价、双向
     探测汇总这些小卡片都不再显示。详情底部原有的「再建一笔盯盘」
     按钮已按用户要求删除（2026-12-04）。
   - 右上角只带盯盘卡同款的「关闭」按钮（关闭即删这笔盯盘；这条
     结论也随之从最近提醒里删除、不再回来，见 App.tsx 的
     movedCheckIds 口径）。 */
export function MovedWatchCard({
  c,
  w,
  price,
  trend = null,
  signal = null,
  onStop,
  stopPending = false,
}: {
  c: Check;
  w: Watch;
  price: number | null;
  trend?: TrendKind | null;
  signal?: SignalKind | null;
  onStop?: () => void;
  stopPending?: boolean;
}) {
  const [open, setOpen] = useState(false);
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
          <span className="rounded-full border border-[var(--accent)] px-2 py-0.5 text-xs font-semibold text-[var(--accent)]">
            盯盘中
          </span>
          <span className={`text-xs font-medium ${w.filled ? "text-[var(--good)]" : "text-[var(--dim)]"}`}>
            {w.filled ? "已成交" : "未成交"}
          </span>
        </div>
        <button
          type="button"
          aria-label={`关闭盯盘 ${w.symbol} 挂单价 ${fmtPrice(w.entry)}`}
          onClick={onStop}
          disabled={stopPending}
          className="min-h-9 shrink-0 rounded-[var(--radius)] border border-[var(--border)] px-3 text-sm disabled:opacity-40"
        >
          关闭
        </button>
      </div>
      {/* 顶部只留开始盯盘的时间（2026-12-04 用户定版，与盯盘卡同
          口径）：挂单价在下方 K 线图的标记线里有，不重复写。 */}
      <p className="mt-1 text-sm">{fmtTimeBJ(w.startedAt)} 建单</p>
      <button
        type="button"
        className="mt-2 text-sm text-[var(--accent)]"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {open ? "收起详情" : "展开详情"}
      </button>
      {open && (
        <div>
          {/* 简化详情：K 线图 + 推荐方向小卡片（slim），然后盯盘规则。
              止损/保本一行已删（2026-12-04 用户定版：图里标记线都有，
              顶部不重复）。图传这笔盯盘单：标盯盘关键位置线、无触发价线。 */}
          <CheckDetail c={c} live slim watch={w} />
          <WatchRules direction={w.direction} window={w.window} />
        </div>
      )}
    </li>
  );
}
