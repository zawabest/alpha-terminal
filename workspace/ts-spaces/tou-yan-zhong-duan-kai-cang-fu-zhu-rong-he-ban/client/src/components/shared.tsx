import { useState } from "react";
import type { AnaFactor } from "../ana";

export function ProgressBar({
  pct,
  active,
  label,
}: {
  pct: number;
  active: boolean;
  label: string;
}) {
  const clamped = Math.max(0, Math.min(100, pct));
  return (
    <div className="mt-2">
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(clamped)}
        className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--border)]"
      >
        <div
          className={`h-full rounded-full ${active ? "bg-[var(--accent)]" : "bg-[var(--dim)]"}`}
          style={{ width: `${clamped}%` }}
        />
      </div>
      {label !== "" && <p className="mt-1 text-xs text-[var(--dim)]">{label}</p>}
    </div>
  );
}

export function Row({ k, v, mono = true }: { k: string; v: string; mono?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1">
      <dt className="shrink-0 text-[var(--dim)]">{k}</dt>
      <dd className={`text-right ${mono ? "font-mono" : ""}`}>{v}</dd>
    </div>
  );
}

/* 因子拆解里的一项：名称与倍数默认可见，长说明默认折叠，点开才看
   （尤其「信号监控拐点」那段长描述）。 */
export function FactorItem({ f }: { f: AnaFactor }) {
  const [open, setOpen] = useState(false);
  const multText =
    f.mult === null
      ? f.value
      : f.value.startsWith("×")
        ? f.value
        : `×${f.mult.toFixed(2)}${f.value ? `（${f.value}）` : ""}`;
  return (
    <li className="py-1.5">
      <button
        type="button"
        className="flex w-full items-baseline justify-between gap-3 text-left"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="text-sm">
          {f.name}
          {!f.counted && <span className="ml-1 text-xs text-[var(--dim)]">无数据 · 未计入</span>}
        </span>
        <span className="shrink-0 font-mono text-sm text-[var(--accent)]">
          {multText} <span className="text-xs text-[var(--dim)]">{open ? "收起" : "说明"}</span>
        </span>
      </button>
      {open && <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">{f.note}</p>}
    </li>
  );
}
