#!/usr/bin/env bash
# EVT 事件日历 → iPhone 日历同步队列 flush 触发器
#
# 设计背景（2026-10-19 用户亲验）：
# - iPhone 日历写入必须经由手机 Muse App，且只有 App 在前台亮屏时直连通道才通；
#   息屏/切后台即"离线"是常态，不是故障。每天 07:46 定时直写注定连败（曾连续 13 轮失败）。
# - 因此 cron 只把同步操作写入队列文件，不再直写手机；
#   本脚本每 30 分钟检查一次：队列有到期 op 且距上次唤醒超过 3 小时 → wake，
#   由 worker 先查设备在线再执行写入。离线时静默，不打扰、不报错、不耗 token。
# - 主力触发其实是"用户打开 App 用手机发消息时顺手 flush"（见 AGENTS.md 兜底约定），
#   本 hook 是兜底：覆盖"只打开 App 看看、没发消息"的场景。
set -euo pipefail
source "$HATCH_HOOK_RUNTIME"

QUEUE="$HOME/workspace/goals/goal/hidden_files/events/calendar_sync_queue.json"
STATE_DIR="$HOME/hooks/state/evt-calendar-sync-flush"
STATE_FILE="$STATE_DIR/state.json"
mkdir -p "$STATE_DIR"

TODAY=$(date +%F)
BACKOFF_SECS=10800  # 3 小时退避：离线时不反复唤醒烧 token

due=0
if [ -f "$QUEUE" ]; then
  due=$(jq -r --arg today "$TODAY" '[.ops[] | select((.not_before // "2000-01-01") <= $today)] | length' "$QUEUE" 2>/dev/null || echo 0)
fi

if [ "${due:-0}" -eq 0 ]; then
  silent "queue empty or nothing due" "{\"due\": ${due:-0}}"
  exit 0
fi

last_wake=0
[ -f "$STATE_FILE" ] && last_wake=$(jq -r '.last_wake // 0' "$STATE_FILE" 2>/dev/null || echo 0)
now=$(date +%s)
elapsed=$(( now - last_wake ))

if [ "$elapsed" -lt "$BACKOFF_SECS" ]; then
  silent "backoff" "{\"due\": $due, \"elapsed_secs\": $elapsed}"
  exit 0
fi

if [ "${HATCH_HOOK_DRY_RUN:-0}" != "1" ]; then
  jq -n --argjson t "$now" '{last_wake: $t}' > "$STATE_FILE"
fi
wake "calendar sync queue has due ops" "{\"due\": $due, \"queue\": \"$QUEUE\"}"
