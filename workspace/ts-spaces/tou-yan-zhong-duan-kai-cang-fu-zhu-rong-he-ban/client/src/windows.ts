/* 特殊时刻窗口（与 hook fusion-ronghe-watch.sh 同一口径，改一处必须
   同步另一处）。窗口只决定「是否在盯」：窗口外不监控、不提醒，哪怕
   出现反弹也不报；通知只由价格形态触发，窗口本身从不产生通知。全部
   以北京时间展示，美股相关窗口按 America/New_York 换算，自动跟随
   夏令时。
   2026-12-10 用户定版：删掉写死的「美国数据公布」固定时段（原口径 =
   美东交易日 08:00–10:00 ET，天天出现、不查日历）——CPI、非农等数据
   发布只走事件日历窗口（具体事件前后各 1 小时、标签写事件真名），
   没有数据发布的日子就不再凭空多出一个数据窗口。hook 同步删除。 */

export interface WindowDef {
  id: string;
  label: string;
  hint: string;
}

export const WINDOW_DEFS: WindowDef[] = [
  { id: "overnight", label: "凌晨", hint: "北京 00:00–04:00" },
  { id: "us_close", label: "美股收盘前后", hint: "北京 04:00–06:30" },
  { id: "us_preopen", label: "美股开盘前后", hint: "开盘前 1 小时" },
  { id: "monday_open", label: "周一早晨", hint: "北京周一 00:00–09:30" },
  { id: "pre_holiday_close", label: "节前最后交易日收盘", hint: "北京 04:00–06:30" },
  { id: "post_holiday_morning", label: "节后首个交易日早晨", hint: "北京 06:30–10:00" },
  { id: "fomc", label: "美联储决议 / 鲍威尔发布会", hint: "议息日" },
  { id: "opex", label: "月度期权到期日", hint: "每月第三个周五" },
  { id: "sunday_futures", label: "周日期货开盘", hint: "北京周一 06:00–09:30" },
  { id: "deribit_expiry", label: "Deribit 期权到期", hint: "每月最后一个周五 · 北京 15:00–17:30" },
];

/* NYSE 2026 全天休市日（ET 日期）。与 hook 脚本内嵌表一致；假期类窗口
   在提醒发出前还会由核查员对照事件日历归档复核。 */
const US_HOLIDAYS_2026 = new Set([
  "2026-01-01", "2026-01-19", "2026-02-16", "2026-04-03", "2026-05-25",
  "2026-06-19", "2026-07-03", "2026-09-07", "2026-11-26", "2026-12-25",
]);

/* FOMC 议息决议日（ET 日期）：2026 年已公布日程 + 2025 年余下场次。 */
const FOMC_DAYS = new Set([
  "2025-12-10",
  "2026-01-28", "2026-03-18", "2026-04-29", "2026-06-17", "2026-07-29",
  "2026-09-16", "2026-10-28", "2026-12-09",
]);

interface Parts {
  y: number;
  mo: number;
  d: number;
  h: number;
  mi: number;
  dow: number; // 0=Sun..6=Sat in that zone
}

function partsIn(tz: string, when: Date): Parts {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    weekday: "short",
  });
  const map: Record<string, string> = {};
  for (const p of dtf.formatToParts(when)) map[p.type] = p.value;
  const dowMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return {
    y: Number(map.year),
    mo: Number(map.month),
    d: Number(map.day),
    h: Number(map.hour),
    mi: Number(map.minute),
    dow: dowMap[map.weekday ?? ""] ?? 0,
  };
}

function key(p: Parts): string {
  return `${p.y}-${String(p.mo).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`;
}

function mins(p: Parts): number {
  return p.h * 60 + p.mi;
}

function isTradingDayET(p: Parts): boolean {
  return p.dow >= 1 && p.dow <= 5 && !US_HOLIDAYS_2026.has(key(p));
}

/* ET 日期平移 n 天（用 UTC 正午构造，避免 DST 边界问题）。 */
function shiftETDate(p: Parts, n: number): Parts {
  const dt = new Date(Date.UTC(p.y, p.mo - 1, p.d + n, 12, 0));
  return {
    y: dt.getUTCFullYear(),
    mo: dt.getUTCMonth() + 1,
    d: dt.getUTCDate(),
    h: 12,
    mi: 0,
    dow: dt.getUTCDay(),
  };
}

function nextTradingDayET(p: Parts): Parts {
  let q = shiftETDate(p, 1);
  for (let i = 0; i < 10 && !isTradingDayET(q); i++) q = shiftETDate(q, 1);
  return q;
}

function prevTradingDayET(p: Parts): Parts {
  let q = shiftETDate(p, -1);
  for (let i = 0; i < 10 && !isTradingDayET(q); i++) q = shiftETDate(q, -1);
  return q;
}

/* 给定 ET 交易日：它与上一个交易日之间是否隔着假期（非普通周末）。 */
function gapHasHoliday(fromExclusive: Parts, toInclusive: Parts): boolean {
  let q = shiftETDate(fromExclusive, 1);
  for (let i = 0; i < 10; i++) {
    if (key(q) === key(toInclusive)) return false;
    if (q.dow >= 1 && q.dow <= 5 && US_HOLIDAYS_2026.has(key(q))) return true;
    q = shiftETDate(q, 1);
  }
  return false;
}

/* 当前激活的窗口 id 列表（与 hook 同口径）。 */
export function activeWindows(now: Date): string[] {
  const bj = partsIn("Asia/Shanghai", now);
  const et = partsIn("America/New_York", now);
  const bjMin = mins(bj);
  const etMin = mins(et);
  const out: string[] = [];

  if (bjMin >= 0 && bjMin < 240) out.push("overnight");

  const closeWin = bjMin >= 240 && bjMin < 390;
  if (closeWin) {
    out.push("us_close");
    // 此刻的收盘属于「刚刚结束的那个 ET 交易日」：ET 00:00–07:00 时
    // 刚收盘的是前一 ET 日；其余时间按当日 ET 日近似。
    const closedDay = et.h < 7 ? prevTradingDayET(shiftETDate(et, 1)) : et;
    if (isTradingDayET(closedDay)) {
      const nxt = nextTradingDayET(closedDay);
      const gapDays =
        (Date.UTC(nxt.y, nxt.mo - 1, nxt.d) - Date.UTC(closedDay.y, closedDay.mo - 1, closedDay.d)) / 86400000;
      if (gapDays >= 2 && gapHasHoliday(closedDay, nxt)) out.push("pre_holiday_close");
    }
  }

  if (isTradingDayET(et) && etMin >= 510 && etMin < 570) out.push("us_preopen");

  if (bj.dow === 1 && bjMin < 570) out.push("monday_open");

  if (bjMin >= 390 && bjMin < 600 && isTradingDayET(et)) {
    const prev = prevTradingDayET(et);
    const gapDays =
      (Date.UTC(et.y, et.mo - 1, et.d) - Date.UTC(prev.y, prev.mo - 1, prev.d)) / 86400000;
    if (gapDays >= 2 && gapHasHoliday(prev, et)) out.push("post_holiday_morning");
  }

  if (FOMC_DAYS.has(key(et)) && etMin >= 810 && etMin < 960) out.push("fomc");
  if (et.dow === 5 && et.d >= 15 && et.d <= 21 && etMin >= 570 && etMin < 990) out.push("opex");
  if (bj.dow === 1 && bjMin >= 360 && bjMin < 570) out.push("sunday_futures");
  if (bj.dow === 5 && bjMin >= 900 && bjMin < 1050) {
    const lastDay = new Date(Date.UTC(bj.y, bj.mo, 0)).getUTCDate();
    if (bj.d + 7 > lastDay) out.push("deribit_expiry");
  }

  return out;
}

export function windowLabel(id: string): string {
  return WINDOW_DEFS.find((w) => w.id === id)?.label ?? id;
}

/* ET 墙钟时刻换算成今天北京时间的 HH:MM（自动跟随夏令时）。 */
function bjClockForET(now: Date, h: number, mi: number): string {
  const et = partsIn("America/New_York", now);
  const ms = zonedMs("America/New_York", et.y, et.mo, et.d, h, mi);
  const bj = partsIn("Asia/Shanghai", new Date(ms));
  return `${String(bj.h).padStart(2, "0")}:${String(bj.mi).padStart(2, "0")}`;
}

/* 窗口标注文案：美东锚定的窗口只写当前日期实际生效的北京时间区间，
   按当天是夏令时还是冬令时现算，不再用斜杠并列两个季节的时间
   （冬令时开盘前是北京 21:30–22:30，夏令时自动变成 20:30–21:30）。
   只改标注文字，窗口激活判定仍在 activeWindows 里按 ET 时刻算。 */
export function windowHint(w: WindowDef, now: Date): string {
  if (w.id === "us_preopen")
    return `北京 ${bjClockForET(now, 8, 30)}–${bjClockForET(now, 9, 30)}`;
  if (w.id === "fomc")
    return `北京 ${bjClockForET(now, 13, 30)}–${bjClockForET(now, 16, 0)}`;
  if (w.id === "opex")
    return `北京 ${bjClockForET(now, 9, 30)}–${bjClockForET(now, 16, 30)}`;
  return w.hint;
}

export interface WindowSpan {
  start: number; // ms epoch
  end: number; // ms epoch
}

/* 把某时区的墙钟时间换算成毫秒时间戳（分钟精度，进度条够用）。 */
function zonedMs(
  tz: string,
  y: number,
  mo: number,
  d: number,
  h: number,
  mi: number,
): number {
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const p = partsIn(tz, new Date(guess));
  const shownAsUtc = Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi);
  return guess - (shownAsUtc - guess);
}

/* 当前激活窗口的起止时间（毫秒时间戳），供进度条算已走比例。
   只有激活中的窗口有条目，边界与 activeWindows 的判定一一对应；
   pre_holiday_close 只是 us_close 的标记，与它同界。 */
export function activeWindowSpans(now: Date): Record<string, WindowSpan> {
  const active = new Set(activeWindows(now));
  const spans: Record<string, WindowSpan> = {};
  if (active.size === 0) return spans;
  const bj = partsIn("Asia/Shanghai", now);
  const et = partsIn("America/New_York", now);
  const bjMs = (h: number, mi: number) =>
    zonedMs("Asia/Shanghai", bj.y, bj.mo, bj.d, h, mi);
  const etMs = (h: number, mi: number) =>
    zonedMs("America/New_York", et.y, et.mo, et.d, h, mi);
  if (active.has("overnight")) spans["overnight"] = { start: bjMs(0, 0), end: bjMs(4, 0) };
  if (active.has("us_close")) spans["us_close"] = { start: bjMs(4, 0), end: bjMs(6, 30) };
  if (active.has("pre_holiday_close") && spans["us_close"])
    spans["pre_holiday_close"] = spans["us_close"];
  if (active.has("us_preopen")) spans["us_preopen"] = { start: etMs(8, 30), end: etMs(9, 30) };
  if (active.has("monday_open")) spans["monday_open"] = { start: bjMs(0, 0), end: bjMs(9, 30) };
  if (active.has("post_holiday_morning"))
    spans["post_holiday_morning"] = { start: bjMs(6, 30), end: bjMs(10, 0) };
  if (active.has("fomc")) spans["fomc"] = { start: etMs(13, 30), end: etMs(16, 0) };
  if (active.has("opex")) spans["opex"] = { start: etMs(9, 30), end: etMs(16, 30) };
  if (active.has("sunday_futures")) spans["sunday_futures"] = { start: bjMs(6, 0), end: bjMs(9, 30) };
  if (active.has("deribit_expiry")) spans["deribit_expiry"] = { start: bjMs(15, 0), end: bjMs(17, 30) };
  return spans;
}

/* ===== 事件日历窗口（与 hook fusion-ronghe-watch.sh 同口径） =====
   固定窗口之外，hook 还读事件日历最新一期 events.md：每个带具体时刻的
   🔴 事件，北京时间前后各 1 小时也是一个监控窗口，与固定窗口取并集。
   页面显示「当前生效窗口」必须与 hook 判定一致，所以这里按同一份
   events.md 原文（getState 经只读通道取回）、同一套解析规则现算；
   事件日历一更新，页面下一次拉状态（30 秒内）就跟着变。 */

export interface EventWindow {
  id: string; // event_YYYYMMDD_HHMM，与 hook 的窗口 id 同格式
  label: string; // 「简称（事件前后1小时）」，与 hook 的窗口标签同文案
  name: string; // 事件简称（同一时刻多个事件以「、」合并）
  eventMs: number; // 事件时刻（北京时间）
  start: number; // eventMs − 1 小时
  end: number; // eventMs + 1 小时
}

/* 事件简称：与 hook 里 jq 的缩名规则逐项对齐——去掉「美国 N 月 」前缀、
   去掉括号及之后的内容、去掉开头数字后的空格；纯 ASCII 短名原样保留，
   否则取前 8 个字、去尾部空格、末尾是 ≤2 字的词时去掉那个词；
   缩完为空则叫「事件」。 */
function eventShortName(raw: string): string {
  let s = raw.trim();
  s = s.replace(/^美国 \d{1,2} ?月 ?/, "");
  s = s.replace(/[（(][\s\S]*$/, "");
  s = s.replace(/^(\d+) /, "$1");
  if (/^[A-Za-z]{1,12}$/.test(s)) return s;
  let t = [...s].slice(0, 8).join("");
  t = t.replace(/[ 　]+$/, "");
  if (t.includes(" ")) {
    const last = t.split(" ").pop() ?? "";
    if (last.length <= 2) t = t.replace(/ [^ ]*$/, "");
  }
  return t === "" ? "事件" : t;
}

/* 解析最新一期 events.md 原文，返回里面全部带具体时刻的 🔴 事件窗口
   （含已过去的与未来的）。与 hook 的解析逐项同口径：
   - 只看以 | 开头且含 🔴 的行，且重要度列本身含 🔴；
   - 日期取日期列第一个 MM-DD，时刻取北京时间列第一个 HH:MM
     （「清晨约 05:30」取 05:30；「全天」「时刻未定」等无具体时刻的行
     跳过——全天事件没有时刻、进不了窗口，与 hook 一致）；
   - 年份拼当年；拼出的日期比今天（北京时间）早超过 7 天则算下一年；
   - 窗口 = 事件时刻前后各 1 小时；
   - 同一时刻的多个事件合并成一个窗口，简称以「、」连接。
   markdown 为 null（归档读不到）时返回空数组：这里只管算窗口；读不到
   这件事本身由页面明说（监控区上方的事件日历读取提示，2026-12-10
   用户定版：不许静默降级、装作没有事件窗口）。 */
function parseEventWindows(markdown: string | null, now: Date): EventWindow[] {
  if (!markdown) return [];
  const bj = partsIn("Asia/Shanghai", now);
  const todayMs = zonedMs("Asia/Shanghai", bj.y, bj.mo, bj.d, 0, 0);
  const byId = new Map<string, { name: string; eventMs: number }>();
  for (const line of markdown.split("\n")) {
    if (!line.startsWith("|") || !line.includes("🔴")) continue;
    const f = line.split("|");
    const dateC = (f[1] ?? "").trim();
    const timeC = (f[2] ?? "").trim();
    const nameC = (f[4] ?? "").trim();
    const impC = (f[6] ?? "").trim();
    if (!impC.includes("🔴")) continue;
    const md = /(\d{2})-(\d{2})/.exec(dateC);
    if (!md) continue;
    const hm = /(\d{1,2}):(\d{2})/.exec(timeC);
    if (!hm) continue;
    const mo = Number(md[1]);
    const dd = Number(md[2]);
    const hh = Number(hm[1]);
    const mi = Number(hm[2]);
    let year = bj.y;
    const dayMs = zonedMs("Asia/Shanghai", year, mo, dd, 0, 0);
    if (dayMs < todayMs - 7 * 86400000) year += 1;
    const eventMs = zonedMs("Asia/Shanghai", year, mo, dd, hh, mi);
    const id = `event_${year}${md[1]}${md[2]}_${String(hh).padStart(2, "0")}${String(mi).padStart(2, "0")}`;
    const short = eventShortName(nameC);
    const prev = byId.get(id);
    if (prev) {
      prev.name = `${prev.name}、${short}`;
    } else {
      byId.set(id, { name: short, eventMs });
    }
  }
  return [...byId.entries()]
    .map(([id, v]) => ({
      id,
      name: v.name,
      label: `${v.name}（事件前后1小时）`,
      eventMs: v.eventMs,
      start: v.eventMs - 3600000,
      end: v.eventMs + 3600000,
    }))
    .sort((a, b) => a.start - b.start);
}

/* 此刻正在生效的事件窗口：解析出的窗口里，当前时刻落在 [−1h, +1h]
   闭区间内的那些（与 hook 的生效判定一致）。 */
export function activeEventWindows(
  markdown: string | null,
  now: Date,
): EventWindow[] {
  const nowMs = now.getTime();
  return parseEventWindows(markdown, now).filter(
    (w) => nowMs >= w.start && nowMs <= w.end,
  );
}

/* ===== 下一个窗口（供等待窗口区的卡片直接显示） =====
   当前时刻之后最近一个会生效的窗口（固定窗口 + 事件窗口）。不另立
   判定：固定窗口按各自周期生成候选起止，再逐个拿 activeWindows 在
   候选跨度中点验算——验得过才算数，口径与生效判定天然一致；事件
   窗口直接取 parseEventWindows 里开始时间在未来的最近一个。候选只
   取开始时间严格在当前时刻之后的（正在生效的不算「下一个」）。
   算不出时返回 null，调用方就不显示这一行。 */

export interface NextWindow {
  id: string;
  label: string;
  start: number; // ms epoch
  end: number; // ms epoch
  /* 事件窗口才有：事件本身的时刻（北京时间）。等待窗口的卡片据此把
     「等的是哪个事件、几点」写清（2026-12-10 用户定版：不许只写笼统
     的窗口名，简写可以，但必须说清是啥事件、几点）。固定窗口为
     undefined。 */
  eventMs?: number;
}

function dateParts(y: number, mo: number, d: number): Parts {
  return {
    y,
    mo,
    d,
    h: 12,
    mi: 0,
    dow: new Date(Date.UTC(y, mo - 1, d)).getUTCDay(),
  };
}

export function nextWindowAfter(
  now: Date,
  markdown: string | null,
): NextWindow | null {
  const nowMs = now.getTime();
  const cands: NextWindow[] = [];
  const consider = (id: string, start: number, end: number) => {
    if (start <= nowMs || end <= start) return;
    if (!activeWindows(new Date((start + end) / 2)).includes(id)) return;
    cands.push({ id, label: windowLabel(id), start, end });
  };
  const bj = partsIn("Asia/Shanghai", now);
  const et = partsIn("America/New_York", now);
  const bjMsOn = (p: Parts, h: number, mi: number) =>
    zonedMs("Asia/Shanghai", p.y, p.mo, p.d, h, mi);
  const etMsOn = (p: Parts, h: number, mi: number) =>
    zonedMs("America/New_York", p.y, p.mo, p.d, h, mi);

  /* 北京锚定的每日窗口：今天起三天内取最近的未来一次。 */
  for (let i = 0; i < 3; i++) {
    const d = shiftETDate(bj, i);
    consider("overnight", bjMsOn(d, 0, 0), bjMsOn(d, 4, 0));
    consider("us_close", bjMsOn(d, 4, 0), bjMsOn(d, 6, 30));
    consider("post_holiday_morning", bjMsOn(d, 6, 30), bjMsOn(d, 10, 0));
  }
  /* 周一窗口（北京）：最近两个周一都生成候选（本周一的窗口可能已经
     过去，过去的会被 consider 按开始时间滤掉，下周一的自然入选）。 */
  for (let i = 0; i < 15; i++) {
    const d = shiftETDate(bj, i);
    if (d.dow !== 1) continue;
    consider("monday_open", bjMsOn(d, 0, 0), bjMsOn(d, 9, 30));
    consider("sunday_futures", bjMsOn(d, 6, 0), bjMsOn(d, 9, 30));
  }
  /* Deribit 到期：往后逐个周五验算，命中月末周五即停。 */
  for (let i = 0; i < 40; i++) {
    const d = shiftETDate(bj, i);
    if (d.dow !== 5) continue;
    consider("deribit_expiry", bjMsOn(d, 15, 0), bjMsOn(d, 17, 30));
    if (cands.some((c) => c.id === "deribit_expiry")) break;
  }
  /* 美东锚定的每日窗口（验算里含交易日判定）。数据发布不再有固定
     时段候选：只走下面的事件窗口（2026-12-10 用户定版）。 */
  for (let i = 0; i < 4; i++) {
    const d = shiftETDate(et, i);
    consider("us_preopen", etMsOn(d, 8, 30), etMsOn(d, 9, 30));
  }
  /* 月度期权到期：往后逐个周五（ET）验算，命中第三个周五即停。 */
  for (let i = 0; i < 25; i++) {
    const d = shiftETDate(et, i);
    if (d.dow !== 5) continue;
    consider("opex", etMsOn(d, 9, 30), etMsOn(d, 16, 30));
    if (cands.some((c) => c.id === "opex")) break;
  }
  /* FOMC：按已公布日程逐日生成候选、验算。 */
  for (const k of FOMC_DAYS) {
    const [yy = 0, mm = 1, dd = 1] = k.split("-").map(Number);
    const p = dateParts(yy, mm, dd);
    consider("fomc", etMsOn(p, 13, 30), etMsOn(p, 16, 0));
  }
  /* 假期类窗口：从休市日表往两边推——节前收盘 = 假期前最后交易日收盘
     对应的北京清晨（04:00–06:30）；节后早晨 = 假期后首个交易日对应的
     北京早晨（06:30–10:00）。都由 consider 里的 activeWindows 验算
     把关，推错了不会入选。 */
  for (const k of US_HOLIDAYS_2026) {
    const [yy = 0, mm = 1, dd = 1] = k.split("-").map(Number);
    const hp = dateParts(yy, mm, dd);
    const prev = prevTradingDayET(hp);
    const closeBj = shiftETDate(prev, 1);
    consider("pre_holiday_close", bjMsOn(closeBj, 4, 0), bjMsOn(closeBj, 6, 30));
    const next = nextTradingDayET(hp);
    const morningBj = shiftETDate(next, 1);
    consider("post_holiday_morning", bjMsOn(morningBj, 6, 30), bjMsOn(morningBj, 10, 0));
  }
  /* 事件窗口：解析出的窗口里开始时间在未来的最近一个，带上事件时刻，
     等待卡片据此写清等的是哪个事件、几点。 */
  for (const w of parseEventWindows(markdown, now)) {
    if (w.start > nowMs)
      cands.push({
        id: w.id,
        label: w.label,
        start: w.start,
        end: w.end,
        eventMs: w.eventMs,
      });
  }

  cands.sort((a, b) => a.start - b.start);
  return cands[0] ?? null;
}
