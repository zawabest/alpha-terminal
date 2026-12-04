export const FORM_KEY = "fusion-ronghe-form-v1";

/* 观察窗口的固定默认：3 根。它不取决于拉数据——Hyperliquid 的 meta
   里只有最大杠杆、没有观察窗口这个字段，原开仓辅助与自动分析运行
   器也都把它当用户参数、缺省就是 3。所以它不属于「按标的拉取的自
   动值」：标的删空或换掉时不清它、格子里有内容是正常的（2026-12-04
   用户定版）；识别新标的时格子空着才填这个默认，用户改过就用改过
   的。它也没有可刷新的来源，30 秒保鲜不碰它。 */
export const AUTO_HOLD_C = "3";

export interface FormStore {
  margin: string;
  lev: string;
  maxLoss: string;
  feePct: string;
  holdC: string;
}

export function loadForm(): FormStore {
  const base: FormStore = { margin: "", lev: "", maxLoss: "", feePct: "", holdC: AUTO_HOLD_C };
  try {
    const raw = localStorage.getItem(FORM_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<FormStore> & { symbol?: string };
      return {
        margin: p.margin ?? "",
        lev: p.lev ?? "",
        maxLoss: p.maxLoss ?? "",
        feePct: p.feePct ?? "",
        holdC: p.holdC ?? AUTO_HOLD_C,
      };
    }
  } catch {
    /* ignore */
  }
  return base;
}

/* 止损敏感度三档（定性口径，界面上不让用户填具体百分比）：底层存的
   仍是通知阈值百分数，判定口径不变——推荐方向被止损概率严格小于
   阈值才通知。严格 = 21%（默认，只有被止损概率很低的机会才通知）、
   标准 = 50%、宽松 = 79%（几乎不卡）。已存的任意百分数（如旧版手填
   的值）按数值最近的一档显示与选中。 */
export const THRESHOLD_LEVELS = [
  { key: "strict", label: "严格", pct: 21 },
  { key: "standard", label: "标准", pct: 50 },
  { key: "loose", label: "宽松", pct: 79 },
] as const;
export type ThresholdLevel = (typeof THRESHOLD_LEVELS)[number];
export function thresholdLevelOf(pct: number): ThresholdLevel {
  let best: ThresholdLevel = THRESHOLD_LEVELS[0];
  for (const l of THRESHOLD_LEVELS) {
    if (Math.abs(l.pct - pct) < Math.abs(best.pct - pct)) best = l;
  }
  return best;
}

/* 盈亏比敏感度三档（定性口径，第二道通知门，与止损敏感度各管各的、
   两道都过了才通知）：RR ＝ |目标位 − 挂单价| ÷ |挂单价 − 止损价|，
   目标位做多取压力位、做空取支撑位；目标位不在盈利方向上时 RR 记 0。
   判定下限不变：严格 RR ≥ 3.76、标准 RR ≥ 1、宽松 RR ≥ 0.27。显示一律
   用加起来等于 1 的比例写法（2026-12-04 用户定版）：档位写 严格
   0.79:0.21 / 标准 0.5:0.5 / 宽松 0.21:0.79，RR 数值也按同一口径换算
   （见 rrRatioText），不再出现 3.49、3.49:1、7.9:2.1 这类写法。底层
   存档位 key（strict / standard / loose），默认严格。RR 绝不按
   (1 − pStop) ÷ pStop 算——那与 pStop 门完全等效。 */
export const RR_LEVELS = [
  { key: "strict", label: "严格", min: 7.9 / 2.1, ratio: "0.79:0.21" },
  { key: "standard", label: "标准", min: 1, ratio: "0.5:0.5" },
  { key: "loose", label: "宽松", min: 2.1 / 7.9, ratio: "0.21:0.79" },
] as const;
export type RrLevel = (typeof RR_LEVELS)[number];
export function rrLevelOf(key: string | null | undefined): RrLevel {
  return RR_LEVELS.find((l) => l.key === key) ?? RR_LEVELS[0];
}

/* RR 数值 → 加起来等于 1 的比例写法：盈亏占比 = RR ÷ (RR + 1)、亏损
   占比 = 1 ÷ (RR + 1)，各取两位小数（如 RR 3.49 → 0.78:0.22、RR 4.12
   → 0.80:0.20）。比较时比第一项（盈亏占比）。 */
export function rrRatioText(rr: number): string {
  const win = rr / (rr + 1);
  const loss = 1 / (rr + 1);
  return `${win.toFixed(2)}:${loss.toFixed(2)}`;
}
