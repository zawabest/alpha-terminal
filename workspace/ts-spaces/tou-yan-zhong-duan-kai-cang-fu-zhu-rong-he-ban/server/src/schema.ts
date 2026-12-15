// Drizzle schema for 投研终端｜开仓辅助融合版.
//
// This is a NEW, standalone space: it fuses the signal monitor's turning-
// point watch with the open-position analysis. It has its OWN tables, its
// OWN monitor file (hidden_files/fusion-ronghe/monitors.json) and its OWN
// hook (fusion-ronghe-watch). It never reads or writes the two original
// spaces' tables, files, hooks or side chats.
//
// Tables:
// - fusion_monitors: one row per armed fused monitor (multiple coexist;
//   stopping one never touches another). A monitor has NO direction: the
//   watcher looks for both a support rebound (long signal) and a
//   resistance rejection (short signal). margin / lev / max_loss /
//   fee_pct / hold_c are the snapshot of the user's own form values at
//   arm time — the auto-analysis on a trigger uses exactly these, never
//   fixed amounts. mode: 'window' = only inside the special sensitive
//   windows, PLUS one extra hour from the click (manual_until = click
//   time + 1h, ms epoch; re-clicking refreshes the hour); 'always' =
//   around the clock until stopped. notify_threshold is THIS monitor's
//   notification threshold as a fraction (0.21 = 21%): the checker only
//   notifies when the recommended direction's stop probability is
//   strictly below it; at/above it the check is only archived. It is a
//   per-monitor snapshot like the other form values, editable from the
//   monitor card; existing monitors all start at the 0.21 default.
//   Closing a monitor (stopMonitor, the card's 「关闭」 button) PHYSICALLY
//   DELETES its row (2026-12-04 user rule: 关闭即删) — the ended /
//   endedAt columns survive only as legacy schema; no new closed rows
//   accumulate. The monitor's fusion_checks rows are NOT deleted with
//   it; they stay as the notification / audit history.
// - fusion_checks: ONE row per verified trigger, written by the watcher's
//   checker agent via recordFusionCheck. Each row stores the signal side
//   (direction, wave amplitude in ATR, confirmation-candle volume ratio,
//   distance to support/resistance) AND the analysis side (recommended
//   direction, entry, stop, breakeven, stop probability, expected loss)
//   AND the single fused conclusion when the two directions agree
//   (outcome='matched': rec_* describe that one conclusion). The signal
//   is an input to the analysis, not a stapled-on label: signal_factor
//   is the multiplier the triggered signal's strength applied to the
//   stop probability / expected loss of this run (base_p_stop /
//   base_exp_loss keep the pre-factor values for comparison).
// - app_state: key/value pointers. 'side_chat_id' = chat_id of this
//   space's own side chat 「投研终端｜开仓辅助融合版」 that matched-opportunity notifications are
//   delivered to; if that chat is deleted, the delivering agent recreates
//   it under the same name and stores the new id here.
//   'events_calendar_lines' / 'events_calendar_meta' = the console's own
//   snapshot of the event calendar's backend file (the latest
//   hidden_files/events/<date>/events.md, filtered to the 🔴 table
//   lines): refreshEventCalendar sends this space's own agent to read
//   that file and saveEventCalendar stores it here, because the
//   privileged direct-read channel cannot reach the archive directory
//   in production (2026-12-10 user order: the console goes and gets the
//   calendar's backend file itself, same source as the infographic).

import { integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const fusionMonitors = sqliteTable("fusion_monitors", {
  id: text("id").primaryKey(),
  symbol: text("symbol").notNull(), // canonical, e.g. xyz:GOOGL / BTC
  mode: text("mode", { enum: ["window", "always"] }).notNull().default("window"),
  manualUntil: integer("manual_until"), // ms epoch; window 模式点击后额外监控 1 小时的截止
  margin: real("margin").notNull(), // 投入 USDC（布防时表单快照）
  lev: real("lev").notNull(), // 杠杆（布防时表单快照）
  maxLoss: real("max_loss").notNull(), // 最多亏 USDC（布防时表单快照）
  feePct: real("fee_pct"), // 单边费率 %（表单快照；null = 触发时现拉）
  holdC: integer("hold_c").notNull().default(3), // 观察窗口（根数）
  notifyThreshold: real("notify_threshold").notNull().default(0.21), // 通知阈值（被止损概率小数，0.21 = 21%；低于它才通知）
  // 盈亏比敏感度档位（2026-12-04 用户定版，第二道通知门）：strict =
  // 严格（比例写法 0.79:0.21，判定 RR ≥ 3.76）、standard = 标准
  // （0.5:0.5，RR ≥ 1）、loose = 宽松（0.21:0.79，RR ≥ 0.27），默认
  // 严格；每笔监控各自存档位，卡片详情里可改。
  // RR ＝ |目标位 − 挂单价| ÷ |挂单价 − 止损价|，目标位做多取压力位、
  // 做空取支撑位，绝不按 (1 − pStop) ÷ pStop 算。
  rrTier: text("rr_tier", { enum: ["strict", "standard", "loose"] })
    .notNull()
    .default("strict"),
  support: real("support"), // 布防时推导的支撑快照（仅存档；卡片展示已改 fetchLivePrices 随现价现推导，不读此值）
  resistance: real("resistance"),
  atrAbs: real("atr_abs"),
  startPrice: real("start_price"),
  ended: integer("ended").notNull().default(0),
  startedAt: integer("started_at").notNull(),
  endedAt: integer("ended_at"),
});

export const fusionChecks = sqliteTable("fusion_checks", {
  id: text("id").primaryKey(),
  monitorId: text("monitor_id").notNull(),
  symbol: text("symbol").notNull(),
  kind: text("kind", { enum: ["rebound", "resistance_reject"] }).notNull(),
  signalDir: text("signal_dir", { enum: ["long", "short"] }).notNull(),
  price: real("price").notNull(), // 触发时现价
  level: real("level"), // 支撑（rebound）或阻力（reject），辅助证据
  extreme: real("extreme"), // 这一波的低点（rebound）或高点（reject）
  swingFrom: real("swing_from"), // 这一波的起点价（波段高点 / 低点）
  moveAtr: real("move_atr"), // 这一波幅度（ATR 倍数）
  volRatio: real("vol_ratio"), // 确认根量 / 这一段平均量
  atrAbs: real("atr_abs"),
  levelDistAtr: real("level_dist_atr"), // 极值离支撑/阻力的距离（ATR 倍数）
  windowLabel: text("window_label").notNull().default(""),
  outcome: text("outcome", {
    enum: ["matched", "mismatch", "tie", "failed", "false_alarm", "filtered"],
  }).notNull(),
  signalFactor: real("signal_factor"), // 信号强度对被止损概率的修正倍数（计入分析）
  recDir: text("rec_dir", { enum: ["long", "short"] }),
  recEntry: real("rec_entry"),
  recStop: real("rec_stop"),
  recBreakeven: real("rec_breakeven"),
  recPStop: real("rec_p_stop"), // 计入信号因子后的被止损概率（0..1）
  recExpLoss: real("rec_exp_loss"), // 计入信号因子后的亏损期望（USDC，正数表示期望亏损额）
  basePStop: real("base_p_stop"), // 未计信号因子前的被止损概率（对照）
  baseExpLoss: real("base_exp_loss"),
  note: text("note").notNull().default(""),
  message: text("message").notNull().default(""), // matched 时的通知原文
  // 分析运行器的完整输出 JSON（当时输入快照 + 推荐候选价卡片含因子拆解
  // + 双向探测两边汇总），供提醒详情按开仓辅助的三部分原样呈现；
  // 分析没跑成（failed/false_alarm）时为空串。
  anaJson: text("ana_json").notNull().default(""),
  // 判定当时这笔监控的通知阈值（百分数，如 21）：监控卡片详情里的
  // 「未通知记录」靠它标注每条被卡掉结论当时的阈值。旧记录为空——
  // 那时门槛是全空间固定的 21%，读取时按 21 解读。
  notifyThresholdPct: real("notify_threshold_pct"),
  // 这笔判定最终有没有把通知发进融合旁聊：1 = 发了（完整版或未通过
  // 版），0 = 只留档没发，null = 旧记录未存（按 outcome、message 与
  // 当时固定 21% 门槛反推）。未通知记录的原因只分三类：mismatch =
  // 方向不一致；matched / tie = 被阈值卡掉（pStop ≥ 当时阈值）；filtered
  // = 上一单还没成交，这一波只是价格走到上一单的挂单价、去成交那一
  // 单，不算新机会（成交上冲过滤，2026-12-04 用户定版：上一单未成交
  // 时，新反方向结论的这一波穿过上一单挂单价即只留档、不通知；
  // 2026-12-10 用户追加：filtered 只在真有上一单时才成立——上一单 =
  // 同一监控同一标的最新一条 matched 且 notified=1、未被清除、未被
  // 移入盯盘的结论；没有这样的上一单时 recordFusionCheck 拒绝写入
  // filtered、不留档，触发按正常信号重新判定）。
  notified: integer("notified"),
  // 盈亏比门（2026-12-04 用户定版，第二道通知门）算出的 RR 值与当时
  // 档位：rrValue = |目标位 − 挂单价| ÷ |挂单价 − 止损价|（推荐方向
  // 那份，目标位做多取压力位、做空取支撑位；目标位不在盈利方向上时
  // 记 0），rrTier = 当时档位 strict / standard / loose。分析没跑成
  // 或无单一推荐方向（tie / failed / false_alarm）时为空。matched
  // 被盈亏比卡掉时 outcome 仍为 matched、notified=0，页面靠 rrValue
  // 低于 rrTier 下限认出是被盈亏比卡掉（不是被 pStop 卡掉）。
  rrValue: real("rr_value"),
  rrTier: text("rr_tier", { enum: ["strict", "standard", "loose"] }),
  // 用户在最近提醒里点「清除」后置 1：行保留作审计、只是不再展示。
  // 清除只删这一条提醒本身，绝不联动：对应的监控一笔不动、继续跑
  // （2026-12-03 用户定版，取代此前清提醒连带删监控的旧行为）。只有
  // 已通知过旁聊的判定（matched 完整通知 / mismatch / tie / failed
  // 的未通过通知）能清；false_alarm 从未通知、不给清除。
  cleared: integer("cleared").notNull().default(0),
  // 引擎版本标注（贝叶斯 v1，2026-12-12 用户令）：新判定记
  // 「贝叶斯 v1」，升级前历史记录为 null，回测按版本分开统计。
  engineVersion: text("engine_version"),
  createdAt: integer("created_at").notNull(),
});

export const appState = sqliteTable("app_state", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

// 盯盘单（从原「投研终端｜开仓辅助」搬来的盯盘功能，存融合版自己的表）：
// 一行一笔盯盘单，多笔并存，停一笔不动其他笔。建单不做任何去重：不按
// 标的去重、也不按融合结论去重，每次点「盯盘」都新建一笔——同一标的在
// 不同挂单价可各盯一笔，各笔独立触发、独立停止（与信号监控按标的更新
// 参数快照是两回事）。来源有两种：手动分析结果
// 上点「盯盘」(source='manual')、方向一致的融合结论上点「盯盘」
// (source='fusion'，check_id 指回那条融合判定)。盯盘文件是本空间自己的
// hidden_files/fusion-ronghe/trades.json，由 fusion-ronghe-trade-watch
// hook 每分钟轮询，触发口径与原空间 trade-watch 完全一致（挂单成交 /
// 到保本 / 提前止损含五号与单根砸穿 / 盈利里程碑 / 观察窗到期 / 硬止损），
// 提醒发融合版自己的旁聊。绝不写原空间的盯盘表与 active-trade.json。
// analysis_json 存这笔的完整分析快照（AnaData 形状的 JSON），点选这笔
// 时据此还原三部分分析视图。价格两位小数口径（2026-12-10 用户定版）：
// entry / stop / breakeven / support / resistance 在 startWatch 写入时
// 一律四舍五入到小数点后两位——行情只有两位小数，挂单价存四位
// （139.3346）时 K 线最高只能到 139.33、判定永远差 0.005，而通知写
// 的是 139.33，用户按 139.33 实际成交、系统却判未成交；收敛后判定、
// 通知、显示同口径，两位一样就算触及。只对新写入生效，历史行不回写。
// filled / filled_at 以库里这笔为准：核查员
// 复核成交后调 markWatchFilled 直写库；hook 回写文件、getState 合并
// 回库只是兜底（空间在后台被挂起时轮询不跑、合并就不发生）。
export const fusionWatches = sqliteTable("fusion_watches", {
  id: text("id").primaryKey(),
  symbol: text("symbol").notNull(),
  direction: text("direction", { enum: ["long", "short"] }).notNull(),
  entry: real("entry").notNull(),
  stop: real("stop").notNull(),
  breakeven: real("breakeven"), // 保本价（展示用；hook 按成本口径自己算）
  support: real("support"),
  resistance: real("resistance"),
  window: integer("window").notNull(), // 观察窗口（根数，= 分析时的 holdC）
  atrAbs: real("atr_abs").notNull(),
  investment: real("investment"), // 投入金额 USDC（盈利里程碑口径）
  quantity: real("quantity"), // 仓位数量 = 投入×杠杆÷挂单价
  leverage: real("leverage"),
  filled: integer("filled").notNull().default(0),
  // 成交时刻（ms epoch）：fusion-ronghe-trade-watch 核查员复核成交后调
  // markWatchFilled 直接写库（照 endWatch 的直写模式），成交状态以库里
  // 这笔为准；页面 30 秒轮询把盯盘文件 fill_ts 合并进库只是兜底。
  // 未成交时为 null。
  filledAt: integer("filled_at"),
  ended: integer("ended").notNull().default(0),
  source: text("source", { enum: ["manual", "fusion"] }).notNull().default("manual"),
  checkId: text("check_id"), // source='fusion' 时对应的 fusion_checks.id
  analysisTime: integer("analysis_time").notNull(),
  startedAt: integer("started_at").notNull(),
  endedAt: integer("ended_at"),
  // 结束原因（触发名 stop_hit / window_expired，或「手动停止」）：终态单
  // 不悄悄消失，带原因留在已结束记录里展示，直到用户手动清除。
  endReason: text("end_reason"),
  // 用户点「清除」（正在盯盘与已结束记录上都有）后置 1：这笔盯盘任务
  // 本身被删掉——盯盘文件整表重写时这笔彻底移除、不再盯，列表也不再
  // 展示；行保留在库里作审计，不物理删除。
  cleared: integer("cleared").notNull().default(0),
  analysisJson: text("analysis_json"),
});
