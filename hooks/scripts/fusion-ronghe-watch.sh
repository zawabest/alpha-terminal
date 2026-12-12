#!/usr/bin/env bash
# 贝叶斯 v1（2026-12-12 用户令）：拐点触发由四条硬规则改为朴素贝叶斯
# 后验概率触发——五特征分箱似然比（Jeffreys 平滑）+ Platt 校准，后验 ≥ τ
# 触发；参数在 hidden_files/fusion-ronghe/bayes-v1-params.json，由
# backtest/bayes-v1-calibrate.py 离线回放估计（不拍分数）。参数文件缺失/
# 损坏时自动回退旧四条硬规则。窗口门控、两道通知门、notified 语义、
# 成交上冲过滤、通知格式全部不变。回退：恢复
# hidden_files/fusion-ronghe/fusion-ronghe-watch.sh.bak-2026-12-12-pre-bayes-v1
# 或 git 回退 tag pre-bayes-v1 对应文件。
# fusion-ronghe-watch: 信号融合监控（空间「投研终端｜开仓辅助融合版」专用，与
# 「投研终端｜信号监控」空间完全独立：不读它的 monitors.json、不发它的
# 旁聊、不动它的任何状态）。空间经 fusion-watch/monitors.json 布防
# （{monitors:[...]}，多标的并存，每条带布防时表单的投入/杠杆/最多亏/
# 费率/观察窗口快照），本脚本每分钟轮询。
#
# 窗口计算、事件日历窗口、拐点形态判定（DECISION jq）与 rebound-watch
# 逐字同口径（用户定版的同一套判定，不另搞一套）：
# 1. 窗口是硬门控：window 模式只在特殊时间窗口内盯（点击时不在窗口，
#    从点击时刻起额外盯 1 小时，manual_until）；always 模式全天候。
#    窗口本身从不产生通知——通知只由价格形态触发。
# 2. 不分方向：同一标的同时盯 rebound（跌不动反弹＝做多信号）与
#    resistance_reject（涨不动回落＝做空信号）；支撑/阻力只是辅助证据。
# 3. 与 rebound-watch 的区别只在触发之后：payload 带上该条监控的分析
#    参数快照，核查员复核后用开仓辅助同一分析引擎双向各算一单，推荐
#    方向与信号方向一致发完整融合结论通知，不一致/并列/分析失败也发
#    一条简短未通过通知到融合旁聊（2026-12-02 用户定版），但受
#    2026-12-03 用户新定的通知门槛约束：只有推荐方向被止损概率 pStop
#    严格小于 21% 时才通知；pStop ≥ 21% 只留档、不发任何通知（包括
#    未通过也不发）；分析失败没有算出 pStop 时只留档。另受 2026-12-04
#    用户新定的盈亏比门槛约束（第二道门，与 pStop 门各管各的、两道都
#    过了才通知）：RR ＝ |目标位 − 挂单价| ÷ |挂单价 − 止损价|，目标位
#    做多取压力位、做空取支撑位；三档严格 7.9:2.1 / 标准 5:5 / 宽松
#    2.1:7.9，默认严格；被盈亏比卡掉的只留档、不通知、不进最近提醒
#    时间线，原因写进该笔监控卡片详情最下面的未通知记录。另受
#    2026-12-04 用户新定的成交上冲过滤约束：同一笔监控上一条融合结论未成交时，
#    新触发的反方向结论、且其这一波穿过了上一单的挂单价（为够到上一
#    单挂单价而走的移动、不算新方向），只留档、不通知，原因写进该笔
#    监控卡片详情最下面的未通知记录。已建盯盘单的
#    提醒（成交、保本、止损等）不受此门槛影响，照常发。门槛与过滤细则见
#    hook 定义 fusion-ronghe-watch.json 提示词第 3 步通知门槛段、盈亏比门段、成交上冲过滤段与第 4 步。
# 4. 无监控项时静默退出，永不自停用。
#
# 以下窗口/判定说明与 rebound-watch.sh 原文一致：
# 铁律（用户定版）：
# 1. 窗口是硬门控：只在特殊时间窗口内盯盘；窗口外不监控、不提醒，哪怕
#    价格出现教科书级反弹也静默。窗口本身从不产生通知——通知只由价格
#    形态触发。
# 2. 不分方向：同一标的同时盯两种拐点——跌不动开始反弹
#    （rebound，做多机会）与涨不动开始回落
#    （resistance_reject，做空机会）。只报拐点，不推荐方向。
#    支撑/阻力只是辅助证据，不是硬门控：主判据是 K 线形态 +
#    成交量；看上去像到顶/到底就报，不必等到严格触及支撑/阻力位
#    （2026-11-30 用户定版）。
# 3. 无监控项时静默退出，永不自停用（disable_after_run 不用）：避免
#    trade-watch 那种「hook 自停后空间按钮无法重开」的缺口。
#
# 窗口（北京时间展示；美股相关按 America/New_York 换算，自动跟随夏令时）：
#   overnight            凌晨：北京 00:00–04:00 每日
#   us_close             美股收盘前后：北京 04:00–06:30 每日（冬令收盘
#                        05:00、夏令 04:00，用户说的 4/5/6 点都在内）
#   us_preopen           美股开盘前 1 小时：ET 交易日 08:30–09:30 ET
#   monday_open          每周一：北京周一 00:00–09:30
#   pre_holiday_close    节前最后交易日收盘：us_close 窗口落在「下一个
#                        ET 交易日因假期跳空 >=2 天」的收盘日
#   post_holiday_morning 节后首个交易日早晨：北京 06:30–10:00 且当日为
#                        节后第一个 ET 交易日
#   （已删）us_data       原「美国重要数据公布」固定时段（ET 交易日
#                        08:00–10:00 ET）：2026-12-10 用户定版删除——
#                        它不查日历、天天出现，与事件日历对不上；CPI、
#                        非农等数据发布只走下面的事件日历窗口（具体
#                        事件前后各 1 小时）。页面 windows.ts 同步删除。
#   fomc                 美联储决议+鲍威尔发布会：FOMC 日 13:30–16:00 ET
#   opex                 月度期权到期：每月第三个周五 09:30–16:30 ET
#   sunday_futures       周日期货开盘跳空：北京周一 06:00–09:30
#   deribit_expiry       Deribit 月度期权到期：每月最后一个周五
#                        北京 15:00–17:30（到期 16:00 前后）
#   event_YYYYMMDD_HHMM 事件日历窗口：每个带具体时刻的 🔴 事件，
#                        北京时间前后各 1 小时（读最新 events.md，
#                        与固定窗口取并集；2026-11-30 接入 EVT）
#
# 形态判定（15m 已收盘 K 线 + 当前价；ATR = 已收盘 K 线平均波幅）：
#   下跌段：最近 20 根内自摆动高点回落 >= 0.8 ATR 且低点递减；
#   跌不动：低点后 >= 2 根已收盘 K 线低点 >= 低点 - 0.1 ATR；
#   反弹：  最新已收盘 K 线收盘高于前一根高点，或现价 >= 低点 + 0.4 ATR
#           且最后一根收阳 → rebound。
#   阻力侧全镜像 → resistance_reject。
#   成交量确认：反弹（回落）确认根的量 >= 这一段（波段高点→谷底 /
#           波段低点→峰顶）平均量，否则是无量空弹（回落），不报。
#   支撑/阻力（此前 K 线的摆动低点/高点）只作辅助证据写进 payload，
#   不参与触发判定：低点在支撑附近是加分项，不在附近也不否决
#   （2026-11-30 用户定版，之前是低点 <= 支撑 + 0.35 ATR 的硬门控）。
#   同一 monitor 同一 episode（以低点/高点那根 K 线时间标识）只报一次；
#   价格离开低点 >= 1.2 ATR 或跌破低点 - 0.5 ATR 后自然重新布防。
set -euo pipefail
source "$HATCH_HOOK_RUNTIME"

# 代理修复（同 trade-watch 2026-11-30）：hook 运行时不继承 shell 代理
# 变量，curl 直连 api.hyperliquid.xyz 会 SSL 失败；/etc/environment 的
# egress 代理已实测可通，已有变量时不覆盖。
export https_proxy="${https_proxy:-http://hatch-egress-proxy:3128}"
export http_proxy="${http_proxy:-http://hatch-egress-proxy:3128}"
export HTTPS_PROXY="${HTTPS_PROXY:-http://hatch-egress-proxy:3128}"
export HTTP_PROXY="${HTTP_PROXY:-http://hatch-egress-proxy:3128}"
export ALL_PROXY="${ALL_PROXY:-http://hatch-egress-proxy:3128}"
export all_proxy="${all_proxy:-http://hatch-egress-proxy:3128}"

MON_FILE="$HOME/workspace/goals/goal/hidden_files/fusion-ronghe/monitors.json"
STATE_DIR="$HOME/hooks/state/fusion-ronghe-watch"
STATE_FILE="$STATE_DIR/state.json"
mkdir -p "$STATE_DIR" "$(dirname "$MON_FILE")"

DRY=0
[ "${HATCH_HOOK_DRY_RUN:-0}" = "1" ] && DRY=1

# 轮询心跳 + 保活自愈（2026-12-12 断档修复）：记录上一轮时刻，触发时 payload
# 带 poll_gap_minutes 与北京时间触发时刻 trigger_time_bj，迟到提醒必须标注
# （口径见 hook 定义）。保活服务只做心跳活动、不跑判定、不碰 state/去重；
# VM 被换后 /etc 里的 unit 消失，每轮检查并自愈重装。失败不阻塞本轮判定。
HB_FILE="$STATE_DIR/last_round_ms"
HB_NOW_MS=$(date +%s%3N)
POLL_GAP_MIN=0
if [ -f "$HB_FILE" ]; then
  HB_PREV_MS=$(cat "$HB_FILE" 2>/dev/null || echo 0)
  case "$HB_PREV_MS" in ''|*[!0-9]*) HB_PREV_MS=0 ;; esac
  if [ "$HB_PREV_MS" -gt 0 ] && [ "$HB_NOW_MS" -gt "$HB_PREV_MS" ]; then
    POLL_GAP_MIN=$(( (HB_NOW_MS - HB_PREV_MS) / 60000 ))
  fi
fi
TRIGGER_TIME_BJ=$(TZ=Asia/Shanghai date -d "@$((HB_NOW_MS/1000))" '+%m-%d %H:%M')
if [ "$DRY" = "0" ]; then
  echo "$HB_NOW_MS" > "$HB_FILE" 2>/dev/null || true
  if ! systemctl is-active --quiet fusion-keepalive.service 2>/dev/null; then
    {
      cat > /etc/systemd/system/fusion-keepalive.service <<'UNIT'
[Unit]
Description=Fusion console keepalive (polling gap mitigation)
After=network.target
[Service]
Type=simple
ExecStart=/bin/bash /home/hatch/workspace/goals/goal/hidden_files/fusion-ronghe/keepalive.sh
Restart=always
RestartSec=5
[Install]
WantedBy=multi-user.target
UNIT
      systemctl daemon-reload
      systemctl enable --now fusion-keepalive.service
    } >/dev/null 2>&1 || true
  fi
fi

if [ ! -f "$MON_FILE" ]; then
  silent "no_monitors" '{}'
fi
RAW=$(cat "$MON_FILE")
MONITORS_JSON=$(echo "$RAW" | jq -c 'if type == "array" then . elif (.monitors | type) == "array" then .monitors else [] end' 2>/dev/null) || {
  log "parse_failed" '{}'
  silent "no_monitors" '{}'
}
MON_COUNT=$(echo "$MONITORS_JSON" | jq 'length')
if [ "$MON_COUNT" = "0" ]; then
  silent "no_monitors" '{}'
fi

# ---------------- 窗口判定（硬门控） ----------------
# NYSE 全天休市日（ET 日期）：2025 末尾两个 + 2026 全年 + 2027-01-01。
is_us_holiday() {
  case "$1" in
    2025-11-27|2025-12-25|\
    2026-01-01|2026-01-19|2026-02-16|2026-04-03|2026-05-25|2026-06-19|\
    2026-07-03|2026-09-07|2026-11-26|2026-12-25|2027-01-01) return 0 ;;
    *) return 1 ;;
  esac
}
# FOMC 议息决议日（ET 日期）：2025-12 余下一场 + 2026 已公布日程。
is_fomc_day() {
  case "$1" in
    2025-12-10|2026-01-28|2026-03-18|2026-04-29|2026-06-17|2026-07-29|\
    2026-09-16|2026-10-28|2026-12-09) return 0 ;;
    *) return 1 ;;
  esac
}
# $1=ET 日期 YYYY-MM-DD；输出 dow（1=周一..7=周日）
et_dow() { TZ=America/New_York date -d "$1" +%u; }
is_trading_day() {
  local d
  d=$(et_dow "$1")
  [ "$d" -le 5 ] && ! is_us_holiday "$1"
}
shift_day() { date -d "$1 $2 days" +%F; }
next_trading_day() {
  local d="$1" i
  for i in 1 2 3 4 5 6 7 8 9 10; do
    d=$(shift_day "$d" 1)
    if is_trading_day "$d"; then echo "$d"; return; fi
  done
  echo "$d"
}
prev_trading_day() {
  local d="$1" i
  for i in 1 2 3 4 5 6 7 8 9 10; do
    d=$(shift_day "$d" -1)
    if is_trading_day "$d"; then echo "$d"; return; fi
  done
  echo "$d"
}
# $1 $2 两个 ET 日期之间（不含起点、含终点前的日子）是否有工作日假期
gap_has_holiday() {
  local d="$1"
  while true; do
    d=$(shift_day "$d" 1)
    [ "$d" = "$2" ] && return 1
    local dw
    dw=$(et_dow "$d")
    if [ "$dw" -le 5 ] && is_us_holiday "$d"; then return 0; fi
  done
}
day_diff() {
  echo $(( ( $(date -d "$2" +%s) - $(date -d "$1" +%s) ) / 86400 ))
}

BJ_DATE=$(TZ=Asia/Shanghai date +%F)
BJ_MIN=$(( 10#$(TZ=Asia/Shanghai date +%H) * 60 + 10#$(TZ=Asia/Shanghai date +%M) ))
BJ_DOW=$(TZ=Asia/Shanghai date +%u)   # 1=周一..7=周日
BJ_DOM=$(( 10#$(TZ=Asia/Shanghai date +%d) ))
ET_DATE=$(TZ=America/New_York date +%F)
ET_MIN=$(( 10#$(TZ=America/New_York date +%H) * 60 + 10#$(TZ=America/New_York date +%M) ))
ET_DOM=$(( 10#$(TZ=America/New_York date +%d) ))

WINDOWS=()
LABELS=()
add_window() { WINDOWS+=("$1"); LABELS+=("$2"); }

if [ "$BJ_MIN" -lt 240 ]; then add_window overnight "凌晨"; fi

if [ "$BJ_MIN" -ge 240 ] && [ "$BJ_MIN" -lt 390 ]; then
  add_window us_close "美股收盘前后"
  # 此刻正在收盘的是 ET 当日（ET 下午）的那个交易日
  if is_trading_day "$ET_DATE"; then
    NXT=$(next_trading_day "$ET_DATE")
    if [ "$(day_diff "$ET_DATE" "$NXT")" -ge 2 ] && gap_has_holiday "$ET_DATE" "$NXT"; then
      add_window pre_holiday_close "节前最后交易日收盘"
    fi
  fi
fi

if is_trading_day "$ET_DATE" && [ "$ET_MIN" -ge 510 ] && [ "$ET_MIN" -lt 570 ]; then
  add_window us_preopen "美股开盘前后"
fi

if [ "$BJ_DOW" = "1" ] && [ "$BJ_MIN" -lt 570 ]; then add_window monday_open "周一早晨"; fi

if [ "$BJ_MIN" -ge 390 ] && [ "$BJ_MIN" -lt 600 ] && is_trading_day "$ET_DATE"; then
  PRV=$(prev_trading_day "$ET_DATE")
  if [ "$(day_diff "$PRV" "$ET_DATE")" -ge 2 ] && gap_has_holiday "$PRV" "$ET_DATE"; then
    add_window post_holiday_morning "节后首个交易日早晨"
  fi
fi

if is_fomc_day "$ET_DATE" && [ "$ET_MIN" -ge 810 ] && [ "$ET_MIN" -lt 960 ]; then
  add_window fomc "美联储决议/鲍威尔发布会"
fi

ET_DOW=$(et_dow "$ET_DATE")
if [ "$ET_DOW" = "5" ] && [ "$ET_DOM" -ge 15 ] && [ "$ET_DOM" -le 21 ] && [ "$ET_MIN" -ge 570 ] && [ "$ET_MIN" -lt 990 ]; then
  add_window opex "月度期权到期日"
fi

if [ "$BJ_DOW" = "1" ] && [ "$BJ_MIN" -ge 360 ] && [ "$BJ_MIN" -lt 570 ]; then
  add_window sunday_futures "周日期货开盘"
fi

if [ "$BJ_DOW" = "5" ] && [ "$BJ_MIN" -ge 900 ] && [ "$BJ_MIN" -lt 1050 ]; then
  LAST_DOM=$(date -d "$(TZ=Asia/Shanghai date +%Y-%m-01) +1 month -1 day" +%d)
  if [ $(( BJ_DOM + 7 )) -gt "$LAST_DOM" ]; then
    add_window deribit_expiry "Deribit期权到期"
  fi
fi

# ---- 事件日历窗口（2026-11-30 接入 EVT）：每个带具体时刻的 🔴 事件，
# 在其北京时间前后各 1 小时加一个监控窗口，与固定窗口取并集。
# 读最新一期 events.md（取 hidden_files/events 下日期最大的目录）；
# 文件不存在或无带时刻的 🔴 行时跳过，不报错、不停监控。
# 时间只取北京时间列里的第一个 HH:MM（「清晨约 05:30」取 05:30；
# 「全天」「时刻未定」「日期待定」等无具体时刻的行跳过）。
# 年份：月日拼到当年；拼出的日期比今天早超过 7 天则算下一年（跨年）。
EVT_DIR=$(ls -d "$HOME/workspace/goals/goal/hidden_files/events"/20[0-9][0-9]-[0-9][0-9]-[0-9][0-9] 2>/dev/null | sort | tail -n 1 || true)
if [ -n "${EVT_DIR:-}" ] && [ -f "$EVT_DIR/events.md" ]; then
  BJ_YEAR=$(TZ=Asia/Shanghai date +%Y)
  TODAY_EPOCH=$(TZ=Asia/Shanghai date -d "$BJ_DATE" +%s)
  EV_NOW_S=$(date +%s)
  EV_SEEN=" "
  while IFS='|' read -r _X EV_DATE_C EV_TIME_C _M EV_NAME_C _A EV_IMP_C _REST; do
    EV_DATE_C=$(echo "$EV_DATE_C" | sed 's/^ *//;s/ *$//')
    EV_TIME_C=$(echo "$EV_TIME_C" | sed 's/^ *//;s/ *$//')
    EV_NAME_C=$(echo "$EV_NAME_C" | sed 's/^ *//;s/ *$//')
    EV_IMP_C=$(echo "$EV_IMP_C" | sed 's/^ *//;s/ *$//')
    echo "$EV_IMP_C" | grep -q '🔴' || continue
    EV_MD=$(echo "$EV_DATE_C" | grep -oE '[0-9]{2}-[0-9]{2}' | head -n 1 || true)
    [ -z "$EV_MD" ] && continue
    EV_HM=$(echo "$EV_TIME_C" | grep -oE '[0-9]{1,2}:[0-9]{2}' | head -n 1 || true)
    [ -z "$EV_HM" ] && continue
    EV_MM="${EV_MD%%-*}"
    EV_DD="${EV_MD##*-}"
    EV_HH="${EV_HM%%:*}"
    EV_MI="${EV_HM##*:}"
    EV_HH=$(printf '%02d' $((10#$EV_HH)))
    EV_MI=$(printf '%02d' $((10#$EV_MI)))
    EV_Y="$BJ_YEAR"
    EV_D="${EV_Y}-${EV_MM}-${EV_DD}"
    EV_DAY_EPOCH=$(TZ=Asia/Shanghai date -d "$EV_D" +%s 2>/dev/null) || continue
    if [ "$EV_DAY_EPOCH" -lt $(( TODAY_EPOCH - 7*86400 )) ]; then
      EV_Y=$(( BJ_YEAR + 1 ))
      EV_D="${EV_Y}-${EV_MM}-${EV_DD}"
      EV_DAY_EPOCH=$(TZ=Asia/Shanghai date -d "$EV_D" +%s 2>/dev/null) || continue
    fi
    EV_EPOCH=$(( EV_DAY_EPOCH + 10#$EV_HH*3600 + 10#$EV_MI*60 ))
    if [ "$EV_NOW_S" -lt $(( EV_EPOCH - 3600 )) ] || [ "$EV_NOW_S" -gt $(( EV_EPOCH + 3600 )) ]; then
      continue
    fi
    EV_ID="event_${EV_Y}${EV_MM}${EV_DD}_${EV_HH}${EV_MI}"
    EV_SHORT=$(printf '%s' "$EV_NAME_C" | jq -Rr '
      sub("^美国 [0-9]{1,2} ?月 ?"; "")
      | sub("[（(].*$"; "")
      | sub("^(?<n>[0-9]+) "; "\(.n)")
      | if test("^[A-Za-z]{1,12}$") then .
        else (.[0:8] | sub("[ 　]+$"; "")
          | if test(" ") and ((split(" ") | last | length) <= 2) then sub(" [^ ]*$"; "") else . end)
        end')
    [ -z "$EV_SHORT" ] && EV_SHORT="事件"
    case "$EV_SEEN" in
      *" $EV_ID "*)
        for _i in "${!WINDOWS[@]}"; do
          if [ "${WINDOWS[$_i]}" = "$EV_ID" ]; then LABELS[$_i]+="、$EV_SHORT"; break; fi
        done
        ;;
      *)
        add_window "$EV_ID" "$EV_SHORT（事件前后1小时）"
        EV_SEEN="$EV_SEEN$EV_ID "
        log "event_window" "{\"id\":\"$EV_ID\",\"label\":\"$EV_SHORT\",\"bj\":\"$EV_D $EV_HH:$EV_MI\"}"
        ;;
    esac
  done < <(grep -E '^\|.*🔴' "$EVT_DIR/events.md" || true)
fi

# 手动点监控：从点击时刻起额外监控 1 小时；一直监控：全天候（2026-11-30 用户定版）。
# monitors.json 里每笔可带 manual_until（毫秒时间戳）和 always（true/false）；
# 任一笔满足即视为在窗口内，window_label 里带上对应说明；窗口外的其余标的仍不查。
NOW_MS=$(date +%s%3N)
FIXED_COUNT=${#WINDOWS[@]}
MANUAL_N=$(echo "$MONITORS_JSON" | jq --argjson now "$NOW_MS" '[.[] | select((.manual_until // 0) > $now)] | length')
ALWAYS_N=$(echo "$MONITORS_JSON" | jq '[.[] | select(.always == true)] | length')
if [ "$MANUAL_N" -gt 0 ]; then add_window manual "手动监控1小时"; fi
if [ "$ALWAYS_N" -gt 0 ]; then add_window always "一直监控"; fi

if [ "${#WINDOWS[@]}" = "0" ]; then
  silent "outside_window" "{\"bj\":\"$BJ_DATE\"}"
fi
WINDOW_IDS=$(printf '%s\n' "${WINDOWS[@]}" | jq -R . | jq -sc .)
WINDOW_LABEL=$(IFS='、'; echo "${LABELS[*]}")

# ---------------- 状态（按 monitor id 存 episode 去重标记） ----------------
STATE_JSON='{"monitors":{}}'
if [ -f "$STATE_FILE" ]; then
  STATE_JSON=$(jq -c 'if (.monitors | type) == "object" then . else {"monitors":{}} end' "$STATE_FILE" 2>/dev/null || echo '{"monitors":{}}')
fi

NOW_MS=$(date +%s%3N)

# 贝叶斯 v1 参数（缺失/损坏 → null，DECISION 内回退旧四条）
POLL_GAP_MIN="${POLL_GAP_MIN:-0}"
TRIGGER_TIME_BJ="${TRIGGER_TIME_BJ:-$(TZ=Asia/Shanghai date '+%m-%d %H:%M')}"
BAYES_PARAMS_FILE="$HOME/workspace/goals/goal/hidden_files/fusion-ronghe/bayes-v1-params.json"
BAYES_PARAMS='null'
if [ -f "$BAYES_PARAMS_FILE" ]; then
  BAYES_PARAMS=$(jq -c 'if (.tau|type)=="number" and (.log_lr|type)=="array" then . else null end' "$BAYES_PARAMS_FILE" 2>/dev/null || echo 'null')
fi
if [ "$BAYES_PARAMS" = "null" ]; then
  log "bayes_params_missing" '{"fallback":"old_rules"}'
fi
# 断档重放根数：轮询间隔 >5 分钟时按 15 分钟一根补算中间已收盘 K 线（上限 20 根）
REPLAY_N=1
if [ "${POLL_GAP_MIN:-0}" -gt 5 ]; then
  REPLAY_N=$(( 1 + POLL_GAP_MIN / 15 ))
  [ "$REPLAY_N" -gt 20 ] && REPLAY_N=20
fi

# ---- 取最近 50 根 15m K 线，归一化 [{t,o,h,l,c}]；失败返回非 0 ----
fetch_candles() {
  local SYMBOL="$1"
  local UP COIN BODY RESP START
  START=$((NOW_MS - 50*15*60*1000))
  UP=$(echo "$SYMBOL" | tr '[:lower:]' '[:upper:]' | tr -d ' ')
  if [[ "$UP" == XYZ:* ]]; then
    COIN="xyz:${UP#XYZ:}"
  elif [[ "$UP" == *-USDC ]]; then
    COIN="${UP%-USDC}"
  elif [[ " NVDA AAPL TSLA META MSFT AMD MU COIN MSTR AMZN GOOGL NFLX SPCX " == *" $UP "* ]]; then
    # 与开仓辅助 engine 的 feedKind 同口径：裸股票名走 xyz 板块
    COIN="xyz:$UP"
  elif [[ "$UP" == *USDT ]]; then
    RESP=$(curl --fail --silent --show-error --max-time 10 \
      "https://api.binance.com/api/v3/klines?symbol=${UP}&interval=15m&limit=50") || {
      log "fetch_failed" "{\"feed\":\"binance\",\"symbol\":\"$SYMBOL\"}"
      return 1
    }
    echo "$RESP" | jq -c '[.[] | {t:(.[0]|tonumber), o:(.[1]|tonumber), h:(.[2]|tonumber), l:(.[3]|tonumber), c:(.[4]|tonumber), v:(.[5]|tonumber)}]' || {
      log "fetch_failed" "{\"feed\":\"binance\",\"symbol\":\"$SYMBOL\",\"why\":\"bad_json\"}"
      return 1
    }
    return 0
  else
    COIN="$UP"
  fi
  BODY=$(jq -nc --arg coin "$COIN" --argjson st "$START" --argjson en "$NOW_MS" \
    '{type:"candleSnapshot",req:{coin:$coin,interval:"15m",startTime:$st,endTime:$en}}')
  RESP=$(curl --fail --silent --show-error --max-time 10 -X POST \
    -H 'Content-Type: application/json' -d "$BODY" https://api.hyperliquid.xyz/info) || {
    log "fetch_failed" "{\"feed\":\"hyperliquid\",\"symbol\":\"$SYMBOL\"}"
    return 1
  }
  echo "$RESP" | jq -c '[.[] | {t:(.t|tonumber), o:(.o|tonumber), h:(.h|tonumber), l:(.l|tonumber), c:(.c|tonumber), v:(.v|tonumber)}]' || {
    log "fetch_failed" "{\"feed\":\"hyperliquid\",\"symbol\":\"$SYMBOL\",\"why\":\"bad_json\"}"
    return 1
  }
}

TRIGGERS='[]'

while IFS= read -r MON; do
  MON_ID=$(echo "$MON" | jq -r '.id // empty')
  SYMBOL=$(echo "$MON" | jq -r '.symbol // empty')
  [ -z "$MON_ID" ] || [ -z "$SYMBOL" ] && continue

  # 固定窗口外时，只查一直监控、或手动1小时内的标的
  if [ "$FIXED_COUNT" = "0" ]; then
    MON_ALWAYS=$(echo "$MON" | jq -r '.always // false')
    MON_MANUAL_UNTIL=$(echo "$MON" | jq -r '.manual_until // 0')
    if [ "$MON_ALWAYS" != "true" ] && [ "$MON_MANUAL_UNTIL" -le "$NOW_MS" ]; then continue; fi
  fi

  CANDLES=$(fetch_candles "$SYMBOL") || continue
  N=$(echo "$CANDLES" | jq 'length')
  if [ "$N" -lt 14 ]; then
    log "fetch_failed" "{\"symbol\":\"$SYMBOL\",\"why\":\"too_few_candles\",\"n\":$N}"
    continue
  fi

  # 贝叶斯 v1 断档重放：从旧到新逐根补算（REPLAY_N=1 时只算最新一根，与旧行为一致）；
  # 每根切片以该根为最新已收盘、下一根为成形中，与当时实时判定同口径；episode 去重靠 state。
  for ((OFF=REPLAY_N-1; OFF>=0; OFF--)); do
  CANDLES_SLICE=$(echo "$CANDLES" | jq -c --argjson off "$OFF" 'if $off == 0 then . else .[:length-$off] end')
  SLICE_N=$(echo "$CANDLES_SLICE" | jq 'length')
  [ "$SLICE_N" -lt 14 ] && continue
  MSTATE=$(echo "$STATE_JSON" | jq -c --arg id "$MON_ID" '.monitors[$id] // {}')
  DECISION=$(echo "$CANDLES_SLICE" | jq -c --argjson mon "$MON" --argjson st "$MSTATE" --argjson bp "$BAYES_PARAMS" '
    (if ($mon.atrAbs // 0) > 0 then ($mon.atrAbs | tonumber) else 0 end) as $monAtr
    | (.[:-1]) as $closed
    | (.[-1]) as $f
    | ($f.c) as $price
    | (if $monAtr > 0 then $monAtr else ([$closed[] | (.h - .l)] | add / ($closed | length)) end) as $atr
    | ($closed[-20:]) as $seg
    | ($closed[:($closed | length) - ($seg | length)]) as $prior
    | ([$seg | to_entries[] | .value.h] | max) as $segHi
    | ([$seg | to_entries[] | select(.value.h == $segHi) | .key] | first) as $hiI
    | ([$seg[($hiI):] | .[].l] | min) as $trough
    | ([$seg[($hiI):] | to_entries[] | select(.value.l == $trough) | .key] | first) as $trI
    | ($segHi - $trough) as $fall
    | ([$prior[].l, $seg[:($hiI)][].l] | map(select(. != null))) as $priorLows
    | (if ($priorLows | length) > 0 then ($priorLows | min) else null end) as $support
    | (if $support == null then true else ($trough <= $support + 0.35 * $atr) end) as $nearSup
    | ($seg[($hiI + $trI):]) as $afterT
    | ((($afterT | length) >= 3) and ([$afterT[] | select(.l < $trough - 0.1 * $atr)] | length) == 0) as $stall
    | ($closed[-1]) as $lc
    | ($closed[-2]) as $pc
    | (($lc.c > $pc.h) or ($price >= $trough + 0.4 * $atr and $lc.c > $lc.o)) as $reboundNow
    # 成交量确认（2026-11-30 用户要求：反弹判断除 K 线形态外必须看量）：
    # 反弹确认根（最近已收盘 K 线）的量 ≥ 下跌段（波段高点→谷底）平均量，
    # 才算有资金进场接；量比下跌段均量还小就是无量空弹，不报。
    # 量缺失（v 为 null）时不拦，避免数据源缺量字段导致永不触发。
    | ([$seg[($hiI):($hiI+$trI+1)] | .[].v] | map(select(. != null))) as $fallVols
    | (if ($fallVols | length) > 0 then ($fallVols | add / length) else null end) as $fallVolAvg
    | (if $fallVolAvg == null then true else (($lc.v // $fallVolAvg) >= $fallVolAvg) end) as $volOk
    | (if $fallVolAvg == null or $fallVolAvg == 0 then null else (($lc.v // 0) / $fallVolAvg) end) as $volRatio
    | ($seg[$hiI + $trI].t) as $troughT
    | ([$seg | to_entries[] | .value.l] | min) as $segLo
    | ([$seg | to_entries[] | select(.value.l == $segLo) | .key] | first) as $loI
    | ([$seg[($loI):] | .[].h] | max) as $peak
    | ([$seg[($loI):] | to_entries[] | select(.value.h == $peak) | .key] | first) as $pkI
    | ($peak - $segLo) as $rise
    | ([$prior[].h, $seg[:($loI)][].h] | map(select(. != null))) as $priorHighs
    | (if ($priorHighs | length) > 0 then ($priorHighs | max) else null end) as $resistance
    | (if $resistance == null then true else ($peak >= $resistance - 0.35 * $atr) end) as $nearRes
    | ($seg[($loI + $pkI):]) as $afterP
    | ((($afterP | length) >= 3) and ([$afterP[] | select(.h > $peak + 0.1 * $atr)] | length) == 0) as $stallUp
    | (($lc.c < $pc.l) or ($price <= $peak - 0.4 * $atr and $lc.c < $lc.o)) as $rejectNow
    # 阻力回落同理：回落确认根的量 ≥ 上涨段（波段低点→峰顶）平均量（2026-11-30 用户要求）。
    | ([$seg[($loI):($loI+$pkI+1)] | .[].v] | map(select(. != null))) as $riseVols
    | (if ($riseVols | length) > 0 then ($riseVols | add / length) else null end) as $riseVolAvg
    | (if $riseVolAvg == null then true else (($lc.v // $riseVolAvg) >= $riseVolAvg) end) as $volOkUp
    | (if $riseVolAvg == null or $riseVolAvg == 0 then null else (($lc.v // 0) / $riseVolAvg) end) as $volRatioUp
    | ($seg[$loI + $pkI].t) as $peakT
    # 贝叶斯 v1：五特征 + 朴素贝叶斯后验（参数 bp；bp 为 null 时 posterior=null）
    | (if $atr > 0 then [
        ($fall / $atr),
        (($seg | length) - 1 - ($hiI + $trI)),
        (($lc.c - $lc.o) / $atr),
        $volRatio,
        (if $support == null then null else ((($trough - $support) | if . < 0 then -. else . end) / $atr) end)
      ] else null end) as $xReb
    | (if $atr > 0 then [
        ($rise / $atr),
        (($seg | length) - 1 - ($loI + $pkI)),
        (($lc.o - $lc.c) / $atr),
        $volRatioUp,
        (if $resistance == null then null else ((($peak - $resistance) | if . < 0 then -. else . end) / $atr) end)
      ] else null end) as $xRej
    | def binof($fi; $v):
        if $v == null then ($bp.edges[$fi] | length)
        else ([$bp.edges[$fi][] | select($v >= .)] | length) end;
      def posterior($x):
        if $bp == null or $x == null then null
        else
          ((($bp.prior_pi / (1 - $bp.prior_pi)) | log)
           + ([range(0; 5) | $bp.log_lr[.][binof(.; $x[.])]] | add)) as $lo
          | (1 / (1 + ((-(($bp.platt.a * $lo) + $bp.platt.b)) | exp)))
        end;
      def candidate($x; $runaway):
        $x != null and $x[0] >= ($bp.candidate_min_move_atr // 0.5)
        and $x[1] <= ($bp.candidate_max_bars_after_extreme // 10) and ($runaway | not);
      (posterior($xReb)) as $postReb
    | (posterior($xRej)) as $postRej
    | (($price > $trough + 1.2 * $atr) or ($price < $trough - 0.5 * $atr)) as $runReb
    | (($price < $peak - 1.2 * $atr) or ($price > $peak + 0.5 * $atr)) as $runRej
    | {
        atr: $atr, price: $price, closed_t: $lc.t,
        rebound: (
          $atr > 0 and (($st.rebound_t // 0) != $troughT) and
          (if $postReb != null
           then (candidate($xReb; $runReb) and $postReb >= $bp.tau)
           else ($fall >= 0.8 * $atr and $stall and $reboundNow and $volOk) end)
        ),
        rebound_info: {
          trough: $trough, trough_t: $troughT, support: $support,
          near_support: $nearSup,
          swing_high: $segHi, fall_atr: (if $atr > 0 then ($fall / $atr) else 0 end),
          vol_ratio: $volRatio, posterior: $postReb, features: $xReb,
          old_rule: ($fall >= 0.8 * $atr and $stall and $reboundNow and $volOk)
        },
        reject: (
          $atr > 0 and (($st.reject_t // 0) != $peakT) and
          (if $postRej != null
           then (candidate($xRej; $runRej) and $postRej >= $bp.tau)
           else ($rise >= 0.8 * $atr and $stallUp and $rejectNow and $volOkUp) end)
        ),
        reject_info: {
          peak: $peak, peak_t: $peakT, resistance: $resistance,
          near_resistance: $nearRes,
          swing_low: $segLo, rise_atr: (if $atr > 0 then ($rise / $atr) else 0 end),
          vol_ratio: $volRatioUp, posterior: $postRej, features: $xRej,
          old_rule: ($rise >= 0.8 * $atr and $stallUp and $rejectNow and $volOkUp)
        }
      }
  ')

  for KIND in rebound reject; do
    HIT=$(echo "$DECISION" | jq -r --arg k "$KIND" '.[$k]')
    if [ "$HIT" = "true" ]; then
      INFO=$(echo "$DECISION" | jq -c --arg k "${KIND}_info" '.[$k]')
      TRIG=$(jq -nc --arg id "$MON_ID" --arg sym "$SYMBOL" --arg kind "$KIND" \
        --argjson info "$INFO" --argjson dec "$DECISION" --arg wl "$WINDOW_LABEL" --argjson wins "$WINDOW_IDS" \
        --argjson mon "$MON" '
        {
          monitor_id: $id, symbol: $sym,
          trigger: (if $kind == "rebound" then "rebound" else "resistance_reject" end),
          price: $dec.price, atr: $dec.atr,
          level: (if $kind == "rebound" then $info.support else $info.resistance end),
          extreme: (if $kind == "rebound" then $info.trough else $info.peak end),
          extreme_t: (if $kind == "rebound" then $info.trough_t else $info.peak_t end),
          swing_from: (if $kind == "rebound" then $info.swing_high else $info.swing_low end),
          move_atr: (if $kind == "rebound" then $info.fall_atr else $info.rise_atr end),
          windows: $wins, window_label: $wl,
          mode: ($mon.mode // "window"),
          margin: ($mon.margin // null), lev: ($mon.lev // null),
          max_loss: ($mon.max_loss // null), fee_pct: ($mon.fee_pct // null),
          hold_c: ($mon.hold_c // 3),
          notify_threshold_pct: ($mon.notify_threshold_pct // 21),
          rr_tier: ($mon.rr_tier // "strict"),
          engine_version: "贝叶斯 v1",
          posterior: $info.posterior,
          features: $info.features,
          old_rule_would_fire: $info.old_rule,
          trigger_candle_t: $dec.closed_t
        }')
      TRIGGERS=$(echo "$TRIGGERS" | jq -c --argjson t "$TRIG" '. + [$t]')
      log "trigger" "$TRIG"
      if [ "$DRY" = "0" ]; then
        if [ "$KIND" = "rebound" ]; then
          ET=$(echo "$INFO" | jq -r '.trough_t')
          STATE_JSON=$(echo "$STATE_JSON" | jq -c --arg id "$MON_ID" --argjson t "$ET" '.monitors[$id].rebound_t = $t')
        else
          ET=$(echo "$INFO" | jq -r '.peak_t')
          STATE_JSON=$(echo "$STATE_JSON" | jq -c --arg id "$MON_ID" --argjson t "$ET" '.monitors[$id].reject_t = $t')
        fi
      fi
    fi
  done
  done
done < <(echo "$MONITORS_JSON" | jq -c '.[]')

# 清理已停止 monitor 的状态条目
if [ "$DRY" = "0" ]; then
  IDS=$(echo "$MONITORS_JSON" | jq -c '[.[].id | select(type == "string")]')
  STATE_JSON=$(echo "$STATE_JSON" | jq -c --argjson ids "$IDS" '.monitors |= with_entries(select(.key | IN($ids[])))')
  echo "$STATE_JSON" | jq '.' > "$STATE_FILE"
fi

if [ "$(echo "$TRIGGERS" | jq 'length')" = "0" ]; then
  silent "no_trigger" "{\"monitors\": $MON_COUNT, \"windows\": $WINDOW_IDS}"
fi

FIRST=$(echo "$TRIGGERS" | jq -c '.[0]')
# 触发时刻取触发那根 K 线的收盘时刻（断档重放时不是检出时刻）
FIRST_CT=$(echo "$FIRST" | jq -r '.trigger_candle_t // empty')
if [ -n "$FIRST_CT" ]; then
  TRIGGER_TIME_BJ=$(TZ=Asia/Shanghai date -d "@$(( (FIRST_CT + 900000) / 1000 ))" '+%m-%d %H:%M')
fi
PAYLOAD=$(jq -nc --argjson first "$FIRST" --argjson triggers "$TRIGGERS" --argjson gap "${POLL_GAP_MIN:-0}" --arg ttb "$TRIGGER_TIME_BJ" '$first + {triggers: $triggers, poll_gap_minutes: $gap, trigger_time_bj: $ttb}')
REASON=$(echo "$FIRST" | jq -r '.trigger')
wake "$REASON" "$PAYLOAD"
