import { fmtPrice } from "../engine";
import type { Dir as FullDir } from "../full-engine";
import type { ManualAna } from "../ana";
import { fmtPct1, fmtTimeBJ } from "../format";
import { FactorItem, Row } from "./shared";

/* 方向选择（与原开仓辅助同一套口径）：三档「做多 / 推荐 / 做空」。
   全页只有这一组，放在布防区表单里，样式按 iOS 分段选择器
   （UISegmentedControl）：圆角胶囊轨道、选中段是浮起的浅色胶囊
   （带细微阴影）、系统字体与间距，与下方「按窗口监控 / 一直监控 /
   分析」三个操作大按钮明确区分。choiceDir=null 即「推荐」档（默认）：显示按这次分析的推荐方向走；
   点做多/做空 = 手动选定，只切换手动分析的显示与从分析点盯盘的方向
   （两个方向分析时已同时算好，切换不重拉行情、不重新分析）；先在表单
   里选好再点「分析」，结果就按选定方向出。点「推荐」清除手动选择、
   回到按推荐方向显示。选择不保存、换标的会清掉；★ 推荐方向每次分析
   都重新算、如实标出，不被选择盖住。监控触发时的自动分析永远按推荐
   口径算（计入信号因子），与这里的选择互不影响。 */
export function DirChoiceSwitch({
  choiceDir,
  recommended,
  onChange,
  label,
}: {
  choiceDir: FullDir | null;
  recommended: FullDir | "tie" | null;
  onChange: (d: FullDir | null) => void;
  label: string;
}) {
  const seg =
    "min-h-8 flex-1 rounded-full px-3 text-[13px] font-medium leading-none transition-all";
  /* 选中段与下方三个操作按钮同一套无色中性样式（surface-alt 底 +
     正文色字），不用黄色高亮，保持整组表单配色统一。 */
  const sel =
    "bg-[var(--surface-alt)] font-semibold text-[var(--text)] shadow-[0_1px_4px_rgb(0_0_0/0.35)]";
  return (
    <div
      className="flex rounded-full bg-[var(--seg-track)] p-0.5 [font-family:-apple-system,BlinkMacSystemFont,'SF_Pro_Text','Helvetica_Neue',Arial,sans-serif]"
      role="radiogroup"
      aria-label={label}
    >
      <button
        type="button"
        role="radio"
        aria-checked={choiceDir === "long"}
        onClick={() => onChange("long")}
        className={`${seg} ${choiceDir === "long" ? sel : "text-[var(--dim)]"}`}
      >
        ▲ 做多{recommended === "long" ? " ★" : ""}
      </button>
      <button
        type="button"
        role="radio"
        aria-checked={choiceDir === null}
        aria-label="推荐（不手动选方向，按这次分析的推荐方向显示）"
        onClick={() => onChange(null)}
        className={`${seg} ${choiceDir === null ? sel : "text-[var(--dim)]"}`}
      >
        推荐
      </button>
      <button
        type="button"
        role="radio"
        aria-checked={choiceDir === "short"}
        onClick={() => onChange("short")}
        className={`${seg} ${choiceDir === "short" ? sel : "text-[var(--dim)]"}`}
      >
        ▼ 做空{recommended === "short" ? " ★" : ""}
      </button>
    </div>
  );
}

/* 手动分析结果呈现（2026-12-08 用户定版顺序）：顶部标题与当时输入
   不动，其下依次是——盯盘/清理按钮行、可改的挂单价、双向探测汇总、
   当前方向的候选价列表与概率因子拆解。方向选择在上方布防区表单里
   （DirChoiceSwitch 与这里共用同一个 choiceDir 状态）；双向汇总里的
   做多/做空卡片也能点，点哪张就切到哪个方向（走同一个 onDirChange），
   挂单价、候选价列表与因子拆解随 anaDir 立即换方向显示，不重拉行情；
   「盯盘这一单」按当前选中方向建单。挂单价改后由 App 的防抖 effect
   用同一份 ctx 本地重算。挂单价下方原有一组明细行（初始止损 / 保本价 /
   止损距离 / 数量 / 所需保证金 / 止损金额 / 被止损概率 / 亏损期望）与
   双向探测汇总重复，已去掉——这些数看汇总里对应方向那张卡。 */
export function ManualAnalysisView({
  m,
  dir,
  choiceDir,
  entryText,
  onEntryText,
  onWatch,
  watchPending,
  onClear,
  onDirChange,
}: {
  m: ManualAna;
  dir: FullDir;
  choiceDir: FullDir | null;
  entryText: string;
  onEntryText: (v: string) => void;
  onWatch: () => void;
  watchPending: boolean;
  onClear: () => void;
  onDirChange: (d: FullDir) => void;
}) {
  const out = dir === "long" ? m.long : m.short;
  const err = dir === "long" ? m.longErr : m.shortErr;
  const eff = out?.eff ?? null;
  const isManualEntry = !!(out && out.manual && out.eff === out.manual);
  return (
    <div className="mt-4 space-y-3">
      <div className="flex flex-wrap items-baseline gap-x-3">
        <h3 className="text-base font-semibold">手动分析 · {m.ctx.symbol}</h3>
        <span className="text-xs text-[var(--dim)]">
          {fmtTimeBJ(m.ctx.time)}（北京时间）· 不计信号因子 · 不启动监控
        </span>
        {m.recommended !== "tie" ? (
          <span className="rounded-full bg-[var(--accent)] px-2 py-0.5 text-xs font-semibold text-[var(--on-accent)]">
            推荐{m.recommended === "long" ? "做多" : "做空"}
          </span>
        ) : (
          <span className="rounded-full border border-[var(--border)] px-2 py-0.5 text-xs text-[var(--dim)]">
            两方向基本并列
          </span>
        )}
      </div>

      {/* 当时输入（不动） */}
      <div className="rounded-lg bg-[var(--surface-alt)] p-3">
        <div className="text-xs font-medium text-[var(--dim)]">当时输入（表单）</div>
        <dl className="mt-1 text-sm">
          <Row k="标的" v={m.ctx.symbol} />
          <Row k="当前价格（分析时拉取）" v={fmtPrice(m.ctx.cur)} />
          <Row
            k="方向"
            v={
              choiceDir
                ? `${choiceDir === "long" ? "做多" : "做空"}（你手动选的）`
                : m.recommended === "tie"
                  ? "未手动选 · 两方向基本并列"
                  : `未手动选 · 按推荐方向（${m.recommended === "long" ? "做多" : "做空"}）`
            }
            mono={false}
          />
          <Row k="投入金额" v={`${m.ctx.margin.toLocaleString("en-US")} USDC`} />
          <Row k="最多亏" v={`${m.ctx.maxLoss.toLocaleString("en-US")} USDC`} />
          <Row k="杠杆" v={`${m.ctx.lev}x`} />
          <Row k="关键支撑" v={fmtPrice(m.ctx.sup)} />
          <Row k="关键阻力" v={fmtPrice(m.ctx.res)} />
          <Row k="15 分钟平均波幅" v={`${m.ctx.atrPct.toFixed(2)}%`} />
          <Row k="单边费率" v={`${m.ctx.feePct}%（${m.ctx.feeLabel}）`} mono={false} />
        </dl>
      </div>

      {/* 盯盘 / 清理按钮行（重排后区块的最上面） */}
      <div className="flex items-center gap-2">
        {/* 建单进行中只在按钮旁出小提示，按钮文案与可点状态不变。 */}
        {watchPending && (
          <span aria-live="polite" className="text-sm text-[var(--dim)]">
            建单中…
          </span>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={onWatch}
            disabled={!out}
            className="flex h-11 min-h-11 w-28 shrink-0 items-center justify-center rounded-[var(--radius)] bg-[var(--accent)] px-3 text-sm font-semibold text-[var(--on-accent)] disabled:opacity-40"
          >
            盯盘这一单
          </button>
          <button
            type="button"
            onClick={onClear}
            aria-label="清理分析结果"
            className="flex h-11 min-h-11 w-28 shrink-0 items-center justify-center rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-alt)] px-3 text-sm font-semibold text-[var(--text)]"
          >
            清理
          </button>
        </div>
      </div>

      {/* 挂单价（可改，改后自动重算；是当前显示方向那一侧的价） */}
      <div className="rounded-lg border border-[var(--border)] p-3">
        {out && eff ? (
          <div>
            <label className="mb-1 block text-xs text-[var(--dim)]" htmlFor={`ana-entry-${dir}`}>
              挂单价（可改，改后自动重算）
            </label>
            <input
              id={`ana-entry-${dir}`}
              value={entryText}
              onChange={(e) => onEntryText(e.target.value)}
              inputMode="decimal"
              className="min-h-11 w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 font-mono text-base outline-none focus:border-[var(--accent)]"
            />
            <p className="mt-1 text-xs text-[var(--dim)]">
              推荐价 {fmtPrice(out.best.entry)}
              {isManualEntry ? " · 当前是你改的价" : ""}
            </p>
          </div>
        ) : (
          <p className="text-sm text-[var(--dim)]">
            这一方向没有可交易候选价{err ? `（${err}）` : ""}。
          </p>
        )}
      </div>

      {/* 双向探测汇总（每边取最终生效价那一档）：卡片可点，点哪张就把
          显示方向切到哪边，下面的候选价列表与因子拆解跟着换。 */}
      <div className="rounded-lg bg-[var(--surface-alt)] p-3">
        <div className="text-xs font-medium text-[var(--dim)]">双向探测汇总（点卡片切换方向）</div>
        <div className="mt-2 grid gap-3 sm:grid-cols-2">
          {(["long", "short"] as const).map((d) => {
            const o = d === "long" ? m.long : m.short;
            const isRec = m.recommended === d;
            const isSel = dir === d;
            return (
              <div
                key={d}
                role="button"
                tabIndex={0}
                aria-pressed={isSel}
                aria-label={`显示${d === "long" ? "做多" : "做空"}方向的候选价`}
                onClick={() => onDirChange(d)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onDirChange(d);
                  }
                }}
                className={`cursor-pointer rounded-lg border p-3 ${isSel ? "border-[var(--accent)]" : "border-[var(--border)]"}`}
              >
                <div className="flex items-center gap-2 text-sm font-semibold">
                  <span className={d === "long" ? "text-[var(--good)]" : "text-[var(--bad)]"}>
                    {d === "long" ? "▲ 做多" : "▼ 做空"}
                  </span>
                  {isRec && (
                    <span className="rounded-full bg-[var(--accent)] px-2 py-0.5 text-xs font-semibold text-[var(--on-accent)]">
                      ★ 推荐方向
                    </span>
                  )}
                  {isSel && (
                    <span className="ml-auto text-xs font-medium text-[var(--accent)]">当前显示</span>
                  )}
                </div>
                {o ? (
                  <dl className="mt-1 text-sm">
                    <Row k="挂单价（生效）" v={fmtPrice(o.eff.entry)} />
                    <Row k="建议初始止损" v={fmtPrice(o.eff.r.stop)} />
                    <Row k="对应止损金额" v={`-${o.eff.r.stopAmount.toFixed(2)} USDC`} />
                    <Row k="仓位数量" v={o.eff.r.qty.toFixed(4)} />
                    <Row k="所需保证金" v={`${o.eff.r.needMargin.toLocaleString("en-US")} USDC`} />
                    <Row
                      k="投入金额使用"
                      v={`${o.eff.r.needMargin.toLocaleString("en-US")} / ${m.ctx.margin.toLocaleString("en-US")} USDC`}
                    />
                    <Row k="预估被止损概率" v={fmtPct1(o.eff.r.pStop)} />
                    <Row k="亏损期望" v={`-${Math.abs(o.eff.r.expLoss).toFixed(2)} USDC`} />
                  </dl>
                ) : (
                  <p className="mt-1 text-sm text-[var(--dim)]">这一方向没有可交易候选价。</p>
                )}
              </div>
            );
          })}
        </div>
        <p className="mt-2 font-mono text-xs text-[var(--dim)]">
          单边手续费 {m.ctx.feePct}%（双边计入保本）
        </p>
      </div>

      {/* 候选价列表 + 概率因子拆解（最下面，按上方汇总选中的方向显示） */}
      {out && eff && (
        <div className="rounded-lg border border-[var(--border)] p-3">
          <div className="text-sm font-medium">
            候选价 · {dir === "long" ? "做多" : "做空"}
            <span className="ml-2 text-xs font-normal text-[var(--dim)]">按距离惩罚后评分从低到高</span>
          </div>
          <ul className="mt-1 space-y-1 text-sm">
            {out.candidates.map((cand, i) => (
              <li key={i} className="flex flex-wrap items-baseline gap-x-2">
                <span className="font-mono">{fmtPrice(cand.entry)}</span>
                <span className="text-xs text-[var(--dim)]">{cand.label}</span>
                {cand === out.best && (
                  <span className="text-xs font-semibold text-[var(--accent)]">★ 推荐价</span>
                )}
                {cand === out.eff && <span className="text-xs text-[var(--good)]">生效</span>}
                <span className="ml-auto font-mono text-xs text-[var(--dim)]">
                  亏损期望 -{Math.abs(cand.r.expLoss).toFixed(2)} · 被止损 {fmtPct1(cand.r.pStop)}
                </span>
              </li>
            ))}
          </ul>
          <div className="mt-2 border-t border-[var(--border)] pt-2">
            <div className="text-xs font-medium text-[var(--dim)]">概率因子拆解（生效价这一档）</div>
            <ul className="divide-y divide-[var(--border)]">
              {eff.r.factors.map((f, i) => (
                <FactorItem key={i} f={f} />
              ))}
            </ul>
          </div>
        </div>
      )}
    </div>
  );
}
