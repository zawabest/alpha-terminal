import { useState } from "react";
import { fmtPrice } from "../engine";
import { fmtPct1 } from "../format";
import type { AnaData } from "../ana";
import { FactorItem, Row } from "./shared";

/* 分析三部分（当时输入 / 推荐候选价卡片含因子拆解 / 双向探测汇总）的
   只读呈现：融合判定详情与盯盘单的快照还原共用同一份渲染，数据都是
   AnaData 形状。part2Dir = 第二部分展示哪一方向（融合判定=推荐方向、
   盯盘还原=盯盘方向、无推荐时传 null）。第一与第三部分默认展开；
   第二部分默认折叠，点标题展开。 */
export function AnaParts({
  ana,
  symbol,
  part2Dir,
  dirLabel,
}: {
  ana: AnaData;
  symbol: string;
  part2Dir: "long" | "short" | null;
  dirLabel: string;
}) {
  const [part2Open, setPart2Open] = useState(false);
  const recSide = part2Dir ? (part2Dir === "long" ? ana.long : ana.short) : null;
  return (
    <>
      {/* 第一部分：当时输入（默认展开） */}
      <div className="rounded-lg bg-[var(--surface-alt)] p-3">
        <div className="text-xs font-medium text-[var(--dim)]">当时输入（布防表单快照）</div>
        <dl className="mt-1 text-sm">
          <Row k="标的" v={symbol} />
          <Row k="当前价格（分析时拉取）" v={fmtPrice(ana.input.cur)} />
          <Row k="方向" v={dirLabel} mono={false} />
          <Row k="投入金额" v={`${ana.input.margin.toLocaleString("en-US")} USDC`} />
          <Row k="最多亏" v={`${ana.input.maxLoss.toLocaleString("en-US")} USDC`} />
          <Row k="杠杆" v={`${ana.input.lev}x`} />
          <Row k="关键支撑" v={fmtPrice(ana.input.sup)} />
          <Row k="关键阻力" v={fmtPrice(ana.input.res)} />
          <Row k="15 分钟平均波幅" v={`${ana.input.atrPct.toFixed(2)}%`} />
        </dl>
      </div>

      {/* 第二部分：推荐候选价卡片（默认折叠） */}
      <div className="rounded-lg border border-[var(--border)] p-3">
        <button
          type="button"
          className="flex w-full items-center justify-between gap-3 text-left"
          aria-expanded={part2Open}
          onClick={() => setPart2Open((v) => !v)}
        >
          <span className="text-sm font-medium">
            推荐候选价
            {recSide && part2Dir ? (
              <span className={part2Dir === "long" ? "text-[var(--good)]" : "text-[var(--bad)]"}>
                {" "}
                · {part2Dir === "long" ? "做多" : "做空"} {fmtPrice(recSide.entry)}
              </span>
            ) : (
              <span className="text-[var(--dim)]"> · 无推荐（两方向基本并列）</span>
            )}
          </span>
          <span className="shrink-0 text-xs text-[var(--accent)]">
            {part2Open ? "收起" : "展开看因子拆解"}
          </span>
        </button>
        {part2Open &&
          (recSide ? (
            <div className="mt-2">
              <dl className="text-sm">
                <Row k="初始止损" v={fmtPrice(recSide.stop)} />
                <Row k="止损距离" v={`${recSide.stopDistPct.toFixed(2)}%`} />
                <Row k="数量" v={recSide.qty.toFixed(4)} />
                <Row k="所需保证金" v={`${recSide.needMargin.toLocaleString("en-US")} USDC`} />
                <Row k="止损金额" v={`-${recSide.stopAmount.toFixed(2)} USDC`} />
                <Row
                  k="被止损概率"
                  v={
                    Math.abs(recSide.basePStop - recSide.pStop) > 1e-9
                      ? `${fmtPct1(recSide.pStop)}（信号计入前 ${fmtPct1(recSide.basePStop)}）`
                      : fmtPct1(recSide.pStop)
                  }
                />
                <Row k="亏损期望" v={`-${recSide.expLoss.toFixed(2)} USDC`} />
              </dl>
              <div className="mt-2 border-t border-[var(--border)] pt-2">
                <div className="text-xs font-medium text-[var(--dim)]">概率因子拆解</div>
                <ul className="divide-y divide-[var(--border)]">
                  {recSide.factors.map((f, i) => (
                    <FactorItem key={i} f={f} />
                  ))}
                  {ana.signalFactor < 1 && (
                    <li className="py-1.5">
                      <div className="flex items-baseline justify-between gap-3">
                        <span className="text-sm">
                          触发信号（强度 {(ana.strength * 100).toFixed(0)}%）
                        </span>
                        <span className="shrink-0 font-mono text-sm text-[var(--accent)]">
                          ×{ana.signalFactor.toFixed(2)}
                        </span>
                      </div>
                    </li>
                  )}
                </ul>
              </div>
            </div>
          ) : (
            <p className="mt-2 text-sm text-[var(--dim)]">
              两方向修正后亏损期望基本并列，没有选出推荐候选价。
            </p>
          ))}
      </div>

      {/* 第三部分：双向探测汇总（默认展开） */}
      <div className="rounded-lg bg-[var(--surface-alt)] p-3">
        <div className="text-xs font-medium text-[var(--dim)]">双向探测汇总</div>
        <div className="mt-2 grid gap-3 sm:grid-cols-2">
          {(["long", "short"] as const).map((dir) => (
            <DirectionCard key={dir} ana={ana} dir={dir} />
          ))}
        </div>
        <p className="mt-2 font-mono text-xs text-[var(--dim)]">
          单边手续费 {ana.feePct}%（双边计入保本）
        </p>
      </div>
    </>
  );
}

/* 双向探测里的单方向小卡片：AnaParts 第三部分两个方向各一张，推荐
   方向那张标「★ 推荐方向」徽章并用强调色边框。hideBadge 时不写任何
   徽章、直接显示方向本身——盯盘卡的简化详情只留一个方向（非推荐那
   侧已随双向汇总去掉），没必要再标注推荐/手动（2026-12-04 用户
   定版）；手动分析建的盯盘单同理，直接显示用户手动选的方向。 */
export function DirectionCard({
  ana,
  dir,
  hideBadge = false,
}: {
  ana: AnaData;
  dir: "long" | "short";
  hideBadge?: boolean;
}) {
  const s = dir === "long" ? ana.long : ana.short;
  const isRec = ana.recommended === dir;
  const badge = !hideBadge && isRec ? "★ 推荐方向" : null;
  return (
    <div
      className={`rounded-lg border p-3 ${hideBadge || isRec ? "border-[var(--accent)]" : "border-[var(--border)]"}`}
    >
      <div className="flex items-center gap-2 text-sm font-semibold">
        <span className={dir === "long" ? "text-[var(--good)]" : "text-[var(--bad)]"}>
          {dir === "long" ? "▲ 做多" : "▼ 做空"}
        </span>
        {badge && (
          <span className="rounded-full bg-[var(--accent)] px-2 py-0.5 text-xs font-semibold text-black">
            {badge}
          </span>
        )}
      </div>
      {s ? (
        <dl className="mt-1 text-sm">
          <Row k="最优挂单价" v={fmtPrice(s.entry)} />
          <Row k="建议初始止损" v={fmtPrice(s.stop)} />
          <Row k="对应止损金额" v={`-${s.stopAmount.toFixed(2)} USDC`} />
          <Row k="仓位数量" v={s.qty.toFixed(4)} />
          <Row k="所需保证金" v={`${s.needMargin.toLocaleString("en-US")} USDC`} />
          <Row
            k="投入金额使用"
            v={`${s.needMargin.toLocaleString("en-US")} / ${ana.input.margin.toLocaleString("en-US")} USDC`}
          />
          <Row k="预估被止损概率" v={fmtPct1(s.pStop)} />
          <Row k="亏损期望" v={`-${s.expLoss.toFixed(2)} USDC`} />
        </dl>
      ) : (
        <p className="mt-1 text-sm text-[var(--dim)]">这一方向没有可交易候选价。</p>
      )}
    </div>
  );
}

/* 只渲染推荐方向那一张小卡片（整卡移入盯盘后的简化详情用，
   2026-12-04 用户定版）：dir 优先取判定存下的推荐方向，没存时回退
   分析自己的推荐方向；两者都没有（两方向并列、无推荐）就不渲染。 */
export function RecommendedDirectionCard({
  ana,
  dir,
}: {
  ana: AnaData;
  dir: "long" | "short" | null;
}) {
  const recDir =
    dir ?? (ana.recommended === "long" || ana.recommended === "short" ? ana.recommended : null);
  if (!recDir) return null;
  return <DirectionCard ana={ana} dir={recDir} hideBadge />;
}
