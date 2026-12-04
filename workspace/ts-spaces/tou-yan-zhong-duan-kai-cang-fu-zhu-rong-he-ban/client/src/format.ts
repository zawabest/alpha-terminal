import type { Check } from "./types";
import type { WindowSpan } from "./windows";

/* 输入框回填用的价格文本：小数位规则与 fmtPrice 一致，但不带千分位
   逗号（逗号会让 Number() 解析失败），可直接放进 input 并被表单读回。 */
export function fmtInputPrice(v: number): string {
  const a = Math.abs(v);
  const d = a >= 100 ? 2 : a >= 1 ? 3 : 5;
  return v.toFixed(d);
}

export function fmtTimeBJ(ts: number): string {
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(ts));
}

/* 日期加时间（MM-DD HH:MM，北京时间）：窗口列表里所有窗口的标注统一
   用这个口径——一笔监控可能开一天以上、期间触发很多窗口，只写时间分
   不清是哪天的，所以起止两端都带日期。 */
export function fmtDayClockBJ(ts: number): string {
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(ts));
}

/* 提醒题目的日期时间（北京时间）：「12月4日 17:49」——月、日不补零，
   时、分两位。最近提醒每条的题目以它开头，后接信号描述，如「12月4日
   17:49，做空信号，涨不动回落」（2026-12-04 用户定版）。 */
export function fmtTitleTimeBJ(ts: number): string {
  const parts = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(ts));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("month")}月${get("day")}日 ${get("hour")}:${get("minute")}`;
}

export function fmtPct1(v: number): string {
  return (v * 100).toFixed(2) + "%";
}

/* 这一波的涨跌百分比，与通知同一口径：(极值 − 起点) ÷ 起点，保留两位
   小数。做多信号（rebound）这一波从波段高点跌到低点，写「跌 X.XX%」；
   做空信号（resistance_reject）这一波从波段低点涨到高点，写
   「涨 X.XX%」。起点或极值缺失时返回 null（不显示）。 */
export function wavePctText(c: Check): string | null {
  if (c.swingFrom === null || c.extreme === null || !(c.swingFrom > 0)) return null;
  const pct = (Math.abs(c.extreme - c.swingFrom) / c.swingFrom) * 100;
  return `${c.kind === "rebound" ? "跌" : "涨"} ${pct.toFixed(2)}%`;
}

/* 窗口进度只按窗口自己的起止时间与当前时间算：
   （现在 − 窗口开始）÷（窗口结束 − 窗口开始）。固定窗口与事件窗口的
   起止对所有监控都一样，所以同一时刻所有监控里同一个窗口的进度与
   剩余必须完全一致，绝不能按各笔监控自己的开始时间截断窗口起点。
   「点击后 1 小时」的 span 本身就是按各笔点击时刻算的（起点 =
   manualUntil − 1 小时），用同一公式自然每笔不同。 */
export function spanPct(span: WindowSpan, nowMs: number): number {
  if (span.end <= span.start) return 0;
  return ((nowMs - span.start) / (span.end - span.start)) * 100;
}

export function fmtRemain(ms: number): string {
  const mins = Math.max(0, Math.round(ms / 60000));
  if (mins < 60) return `${mins} 分钟`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `${h} 小时 ${m} 分钟` : `${h} 小时`;
}
