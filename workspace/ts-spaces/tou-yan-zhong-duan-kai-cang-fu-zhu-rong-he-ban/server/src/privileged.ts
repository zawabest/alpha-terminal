// Privileged host handlers: the fusion-ronghe-watch hook on this machine
// polls a plain JSON file
// (~/workspace/goals/goal/hidden_files/fusion-ronghe/monitors.json) once a
// minute. The file holds { monitors: [...] } — every currently armed fused
// monitor, each with the analysis-parameter snapshot taken from the form
// at arm time. Writing/reading that file needs host filesystem access,
// which portable actions do not have, so it lives here behind contracts.
// This file is deliberately separate from rebound-watch's monitors.json,
// trade-watch's active-trade.json and the original space's fusion-watch
// file: the systems never touch each other's state.
//
// Contract names ALL carry a "Fusion" prefix on purpose: the daemon
// registers privileged implementations by contract name across ALL
// artifacts, and a name registered more than once makes every call to it
// fail. This space originally used the plain names readMonitors /
// writeMonitors / readTrades / writeTrades — the same plain names an
// earlier fusion attempt inside the original 开仓辅助 space had
// registered — and in production EVERY privileged call of this space
// failed: writes were silently rescued by the spawnTask file-sync
// fallback, but reads came back null, so monitor cards permanently
// showed 「同步中」 (fileConfirmed=false) and getState's eventsMarkdown
// was always null (diagnosed 2026-12-02 from the production screenshot
// plus a sandbox getState invoke whose fileConfirmed was false for all
// five monitors although monitors.json on disk contains exactly those
// ids). The signal-monitor space hit the identical failure on
// 2026-12-01 and fixed it by renaming its contracts to Signal-prefixed
// unique names; this rename is the same fix. Keep every name here
// unique to this artifact, forever.

import {
definePrivilegedContracts,
definePrivilegedHandlers,
z,
} from "@hatch/space-sdk";
import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const MONITOR_FILE = join(
  homedir(),
  "workspace/goals/goal/hidden_files/fusion-ronghe/monitors.json",
);

// 盯盘文件（与监控文件同目录、本空间自己的一份）：fusion-ronghe-trade-watch
// hook 每分钟轮询 { trades: [...] }，触发口径与原空间 trade-watch 一致。
// 与原空间的 trade-watch/active-trade.json 完全分开，互不读写。
const TRADES_FILE = join(
  homedir(),
  "workspace/goals/goal/hidden_files/fusion-ronghe/trades.json",
);

// 因子权重文件（与监控文件同目录）：每周回测校准出的概率因子权重
// （{ 因子名: 权重 } 的完整 9 键 JSON），setFactorWeights 动作写库的同
// 时经本契约同步到这里，供自动分析运行器 fusion-ronghe-analyze.ts 读。
const FACTOR_WEIGHTS_FILE = join(
  homedir(),
  "workspace/goals/goal/hidden_files/fusion-ronghe/factor_weights.json",
);

// 事件日历归档目录：fusion-ronghe-watch.sh 计算事件窗口时读这里最新一期
// （日期最大的子目录）的 events.md——每个带具体时刻的 🔴 事件，北京时间
// 前后各 1 小时算一个监控窗口。页面要与 hook 同口径显示当前生效窗口，
// 必须读同一份文件。
//
// 2026-12-02 故障根因（eventsMarkdown 恒为 null、事件窗口从不上页面）：
// 两层问题叠在一起。第一层：本契约最初挂的是 fs:read:fusion-ronghe
// 权限——那个权限只覆盖 fusion-ronghe 自己的目录，读
// hidden_files/events/ 会被特权通道拒绝；已改挂信号监控空间同功能契约
// 在用的 fs:read:events-calendar（其实测可用），且只回以「|」开头且
// 带 🔴 的表格行（与 hook 的 grep 口径一致；整份 events.md 约 40KB，
// 客户端 activeEventWindows 本来也只解析这些行，过滤后单次返回保持
// 小体积）。第二层：改完权限后生产仍为 null——本空间其余契约当时还
// 用着 readMonitors 等通用名，与原开仓辅助空间早期融合尝试注册过的
// 同名实现冲突，守护进程按契约名全局注册、重名即整批调用失败（写靠
// spawnTask 兜底看不出来，读全部回 null，连 fileConfirmed 都恒为
// false）；已把全部契约改成 Fusion 前缀唯一名（见文件头注释），注册
// 与授权随发布一并刷新，本契约才真正读得到。
// 只读，绝不写事件日历的任何文件。
// 2026-12-10 三层问题确认：注册修好后生产里本契约仍长期返回 null——
// 沙箱特权通道够不着 goals/goal/hidden_files/events 归档目录（盘上
// events.md 与信息图都正常，只有这条通道读不到）。用户定版改法：控制
// 台改去拿日历的后端文件——getState 先试本契约直读，为空时改用
// refreshEventCalendar 派本空间自己的 agent 从同一份 events.md 读回、
// saveEventCalendar 存进 app_state 的快照（agent 通道与每日事件日历
// 任务同路、文件系统直达）。本契约保留作第一顺位直读：哪天通道恢复，
// 页面自动回到实时直读，快照只作兜底、不覆盖直读结果。
const EVENTS_DIR = join(
  homedir(),
  "workspace/goals/goal/hidden_files/events",
);

export const contracts = definePrivilegedContracts({
  writeFusionMonitors: {
    request: z.object({ json: z.string().min(2) }),
    response: z.object({ ok: z.literal(true) }),
    capabilities: ["fs:write:fusion-ronghe"],
  },
  readFusionMonitors: {
    request: z.object({}),
    response: z.object({ json: z.string().nullable() }),
    capabilities: ["fs:read:fusion-ronghe"],
  },
  writeFusionTrades: {
    request: z.object({ json: z.string().min(2) }),
    response: z.object({ ok: z.literal(true) }),
    capabilities: ["fs:write:fusion-ronghe"],
  },
  readFusionTrades: {
    request: z.object({}),
    response: z.object({ json: z.string().nullable() }),
    capabilities: ["fs:read:fusion-ronghe"],
  },
  writeFusionFactorWeights: {
    request: z.object({ json: z.string().min(2) }),
    response: z.object({ ok: z.literal(true) }),
    capabilities: ["fs:write:fusion-ronghe"],
  },
  readFusionEventCalendar: {
    request: z.object({}),
    response: z.object({ lines: z.string().nullable() }),
    capabilities: ["fs:read:events-calendar"],
  },
});

export const handlers = definePrivilegedHandlers(contracts, {
  async writeFusionMonitors(args) {
    await mkdir(dirname(MONITOR_FILE), { recursive: true });
    const tmp = `${MONITOR_FILE}.tmp-${process.pid}`;
    await writeFile(tmp, args.json, "utf8");
    await rename(tmp, MONITOR_FILE);
    return { ok: true as const };
  },
  async readFusionMonitors() {
    try {
      const json = await readFile(MONITOR_FILE, "utf8");
      return { json };
    } catch {
      return { json: null };
    }
  },
  async writeFusionTrades(args) {
    await mkdir(dirname(TRADES_FILE), { recursive: true });
    const tmp = `${TRADES_FILE}.tmp-${process.pid}`;
    await writeFile(tmp, args.json, "utf8");
    await rename(tmp, TRADES_FILE);
    return { ok: true as const };
  },
  async readFusionTrades() {
    try {
      const json = await readFile(TRADES_FILE, "utf8");
      return { json };
    } catch {
      return { json: null };
    }
  },
  async writeFusionFactorWeights(args) {
    await mkdir(dirname(FACTOR_WEIGHTS_FILE), { recursive: true });
    const tmp = `${FACTOR_WEIGHTS_FILE}.tmp-${process.pid}`;
    await writeFile(tmp, args.json, "utf8");
    await rename(tmp, FACTOR_WEIGHTS_FILE);
    return { ok: true as const };
  },
  async readFusionEventCalendar() {
    // 与 hook 同口径：取 events 目录下日期最大的子目录里的 events.md，
    // 只回以「|」开头且带 🔴 的表格行（hook 的 grep 口径）；目录或文件
    // 不存在、或没有 🔴 行时返回 null（页面就没有事件窗口，不报错）。
    try {
      const entries = await readdir(EVENTS_DIR, { withFileTypes: true });
      const dirs = entries
        .filter((e) => e.isDirectory() && /^20\d{2}-\d{2}-\d{2}$/.test(e.name))
        .map((e) => e.name)
        .sort();
      const latest = dirs[dirs.length - 1];
      if (!latest) return { lines: null };
      const md = await readFile(join(EVENTS_DIR, latest, "events.md"), "utf8");
      const lines = md
        .split("\n")
        .filter((l) => l.startsWith("|") && l.includes("🔴"))
        .join("\n");
      return { lines: lines.length > 0 ? lines : null };
    } catch {
      return { lines: null };
    }
  },
});

export default handlers;
