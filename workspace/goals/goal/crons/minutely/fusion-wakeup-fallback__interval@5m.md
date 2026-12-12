---
id: fusion-wakeup-fallback
title: 盯盘轮询断档唤醒兜底
enabled: true
owner: goal:goal
mode: task
schedule:
  kind: interval
  timezone: Asia/Shanghai
  at: 2026-12-12T13:17:16
  every: 5m
timeout_secs: 600
delivery:
  - chat_id: d9ed70e3-e377-44cd-8cb3-257a7d60bae6
metadata:
  tags: [cron:automatic-interval-anchor]
  originating_chat_context_json: '{"chat_id":"d9ed70e3-e377-44cd-8cb3-257a7d60bae6","origin_provider":"main","chat_kind":"direct","event_kind":"message","require_mention":false,"device_id":"094fad4f-9168-48b6-b8b5-3f58d16c5f48"}'
  presentation_locale: zh-CN
---
# 盯盘轮询断档唤醒兜底（2026-12-12 用户批准装）

背景：hook 后台轮询会整段断档（整台机器挂起时本地进程一起冻住，保活无效），但定时任务能把机器叫醒。本任务每 5 分钟醒一次，只做断档兜底，不做判定、不发提醒——判定与去重全部走原 hook 逻辑，提醒走原投递路径，本任务永远不向用户发消息。

每轮步骤：
1. 读 `~/hooks/state/fusion-ronghe-watch/last_round_ms` 与 `~/hooks/state/fusion-ronghe-trade-watch/last_round_ms`（毫秒时间戳），与当前时间比，算各自距上次轮询几分钟。
2. 两个都 <5 分钟：轮询健康，静默结束，不写日志、不发任何消息。
3. 任一 ≥5 分钟（断档）：先读对应 `state.json` 判断有无活跃监控/盯盘（拿不准就当有）。无活跃单：只往 `~/workspace/goals/goal/hidden_files/fusion-ronghe/wakeup-fallback.log` 追加一行（北京时间、哪个 hook、断档分钟数、无活跃单未触发），静默结束。有活跃单：用 hooks.run 对断档的 hook 做一次 live run（原脚本原逻辑原去重），并往同一日志追加一行（北京时间、哪个 hook、断档分钟数、已强制触发）。
4. hooks.run 失败或报错：把错误记进同一日志，静默结束，不重试、不发消息（下一轮 5 分钟后自然再试）。

禁止：自己算信号/判定成交、直接发任何聊天消息、改 hook 定义或脚本、改 state 文件。
