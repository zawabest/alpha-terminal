import type { EventWindow } from "./windows";
import type { Monitor } from "./types";

/* 一笔监控此刻是否在窗口里：与 hook 的窗口硬门控、卡片窗口列表同一
   口径——一直监控恒在窗口里；按窗口监控则看「点击后 1 小时」是否还没
   到期、或此刻是否有固定窗口 / 事件窗口正在生效（固定与事件窗口对所
   有按窗口监控同一时刻一致）。不在窗口里的监控页面不拉它的数据、
   也不显示价格（见价格 effect 与 MonitorItem 的 inWindow）。 */
export function monitorInWindow(
  m: Monitor,
  nowMs: number,
  activeIds: string[],
  eventWins: EventWindow[],
): boolean {
  if (m.mode === "always") return true;
  if (m.manualUntil !== null && m.manualUntil > nowMs) return true;
  return activeIds.length > 0 || eventWins.length > 0;
}
