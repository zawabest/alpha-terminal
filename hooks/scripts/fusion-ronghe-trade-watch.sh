#!/usr/bin/env bash
# fusion-ronghe-trade-watch: 盯住「全部在盯的」超短线挂单/持仓（多笔并存），每笔独立判定触发，
# 触发时唤醒核查员在融合版旁聊（投研终端｜开仓辅助融合版）里提醒用户，提醒写明标的。
# 盯盘文件 trades.json 格式（融合版自己的文件，与原空间 trade-watch 的 active-trade.json 完全分开，互不读写）：{trades:[...]}（兼容旧单笔对象/裸数组，读时归一化）。
# 触发器（按优先级）：止损命中(终态) > 挂单成交 > 观察窗未成交提醒撤单（非终态、只提醒） > 到达盈亏平衡点 > 单根砸穿 > 跌破支撑/升破阻力 >
# 连续下跌幅度扩大且接近手动止损线 > 盈利里程碑（浮盈每增投入金额 10% 通知一次，仅保本后生效） > 观察窗到期(终态)。
# 单根砸穿触发（2026-11-25 新增，与五号并排跑，不替代五号/七号/硬止损）：
# 条件：已成交的单，最新一根已收盘 15m K 线单根砸穿手动线（做多：开盘在支撑上方、收盘在支撑下方；
# 做空镜像），且该根 K 线的不利实体幅度 >= 0.5 ATR；同时五号没有为同一波走势报警（本轮五号条件不成
# 立、且五号此前没有为同一波走势报过警），同一破位事件不重复报警（与 support_break 共用破位事件去重，
# 先报哪个算哪个），每笔单最多报两次（首次 + 一次跟进）。
# 阈值校准（2026-11-25，7 天回测窗口 2026-11-09~11-16，BTC + SPCX 各 673 根 15m K 线，校准脚本见
# workspace/.jarvis/idea-executions/1fce2de1-b939-42b7-bfbc-21c4b132dbb4/scratch/calib/analyze.py）：
# 0.5 ATR 取自五号自身的 0.5 ATR 两根累计口径（一根走完两根的量即为砸穿）；破位 K 线实体幅度中位数
# 1.14 ATR（BTC）/ 1.35 ATR（SPCX），下四分位 0.75/0.67，0.5 ATR 可覆盖 92%/91% 的收盘破位 K 线。
# 注意：若按字面“五号两根连续条件（streak>=2 且 tot2>=0.5）未触发”来卡，新增触发只能多覆盖约 9%（BTC）/
# 16%（SPCX）的收盘破位——因为砸穿那根往往是第二根不利 K 线（前一根略跌）；本实现按“五号没有报警”
# （本轮条件不成立、且此前没有为同一波走势报过警）来卡，覆盖约 31%（保守口径）~63%（按回测五号 11% 召回推算）。
# 2026-11-16 用户定版：五与七都保留。五是智能止损（K 线形态走坏预警），七是时间兜底
# （观察窗内没到盈亏平衡就撤单）；硬止损兜底大亏，五读形态、七读时间，分工不同。
# 五号触发除 15m 外再看 5m（用户 2026-11-16 定版）：5m 先走坏就提前预警，不等 15m 收线；
# 1m 太吵暂不接，只用 5m。5m 拉不到按 false，不阻塞主逻辑。
# 五号判定口径（2026-11-16 回测改进版，取代严格加速版）：连续逆向 2 根（阈值 0.01 ATR）
# 且 2 根累计跌幅 >= 0.5 ATR，现价在支撑上方 1.0 ATR 内。回测：BTC 精确率 89.7%、
# SPCX 88.0%（旧口径 64.7%/58.3%）；召回率仍低（~11%），七号时间兜底仍需保留。
# 盈利里程碑口径（用户 2026-11-12 定版，2026-12-04 显式锁入保本门）：浮盈按投入金额算，每 +10% 通知一次（+10%、+20%……），
# 只在达到盈亏平衡点后生效——现价须在保本价的盈利一侧（做多 price > breakeven_price，做空 price < breakeven_price，与保本触发同一口径）；
# 需 trade 对象带 investment（投入金额）与 quantity（数量）字段，缺失时跳过该触发器。
# 注：里程碑按净浮盈算（毛浮盈减双边吃单费与已 accrued 资金费），数学上净浮盈 ≥ 10% 时价格必然已过保本价；显式条件是把规则锁死，防以后改口径时漏掉。
# 观察窗未成交提醒撤单（用户 2026-12-04 定版，2026-12-04 改为观察窗口值，与成交后观察窗到期共用同一个窗口值）：盯盘单布防后观察窗口（window 根 15 分钟 K 线，默认 3 根=45 分钟）内仍未成交，发一次提醒建议撤单；只提醒、不自动撤单、不结束盯盘（非终态）；
# 每笔只提醒一次（alerted.unfilled_1h 去重，读写同一个键——2026-11-30 教训：写什么键、检查就读什么键；触发名仍叫 unfilled_1h 是历史名，时限已改）；
# 时间基准为 trade.armed_at（毫秒），时限 = window × 900000 毫秒；armed_at 缺失/为 0 的笔跳过，不许误报。
# 成本口径（用户 2026-11-12 定版）：盈亏平衡与浮盈均按净值算——毛浮盈减去双边吃单费（0.045%×2×名义）
# 与持有期间已 accrued 的资金费（当前资金费率×名义×持有小时数）；资金费率实时拉 Hyperliquid，
# 拉不到按 0 计。做多保本价 = 开仓价 + 总成本/数量，做空镜像。
# 70% 这类固定比例阈值一律不用；提前止损只看 K 线形态与关键位（用户 2026-11-11 定版）。
# 消息面触发（川普发帖/数据利空）不在本脚本里，由 trump-monitor 唤醒时主代理另行判断。
set -euo pipefail
source "$HATCH_HOOK_RUNTIME"

# 代理修复（2026-11-30）：hook 运行时不继承 shell 的代理变量，curl 直连
# 2026-11-30 422 修复：5m 改造时把 interval 写成 jq 字面量 "$INTERVAL"（单引号内 bash 不展开），
# Hyperliquid 报 422；已改用 --arg interval 传入。教训：jq 单引号程序里的 $VAR 不是 bash 变量。
# 2026-11-30 五号去重键名修复：写状态用的键是 alerted.trend_deterioration
# （触发名），但三处去重检查读的是 alerted.trend（从未被写过），去重永远
# 立不住，条件成立期间每分钟重发一次 wake（11-30 05:39/05:43/05:52 三连发实测）。
# 已把三处检查统一改成 trend_deterioration 键；其余触发键名本来就是一致的。
# api.hyperliquid.xyz 会 SSL 失败（wrong version number），导致每轮都
# fetch_failed、无法判定触发。/etc/environment 提供无密码版 egress 代理，
# 已实测可通 Hyperliquid；已有变量时不覆盖。
export https_proxy="${https_proxy:-http://hatch-egress-proxy:3128}"
export http_proxy="${http_proxy:-http://hatch-egress-proxy:3128}"
export HTTPS_PROXY="${HTTPS_PROXY:-http://hatch-egress-proxy:3128}"
export HTTP_PROXY="${HTTP_PROXY:-http://hatch-egress-proxy:3128}"
export ALL_PROXY="${ALL_PROXY:-http://hatch-egress-proxy:3128}"
export all_proxy="${all_proxy:-http://hatch-egress-proxy:3128}"

TRADE_FILE="$HOME/workspace/goals/goal/hidden_files/fusion-ronghe/trades.json"
STATE_DIR="$HOME/hooks/state/fusion-ronghe-trade-watch"
STATE_FILE="$STATE_DIR/state.json"
mkdir -p "$STATE_DIR" "$(dirname "$TRADE_FILE")"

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

if [ ! -f "$TRADE_FILE" ]; then
  silent "no_active_trade" '{}'
fi

RAW=$(cat "$TRADE_FILE")
TRADES_JSON=$(echo "$RAW" | jq -c 'if type == "array" then . elif (.trades | type) == "array" then .trades else [.] end' 2>/dev/null) || {
  log "parse_failed" '{}'
  silent "incomplete_trade" '{}'
}
OPEN_COUNT=$(echo "$TRADES_JSON" | jq '[.[] | select((.ended // false) != true)] | length')
if [ "$OPEN_COUNT" = "0" ]; then
  silent "no_active_trade" '{}'
fi

NOW_MS=$(date +%s%3N)
START_MS=$((NOW_MS - 8*15*60*1000))

# ---- 取最近 N 根指定周期 K 线，归一化为 [{t,o,h,l,c}]（数字）；失败返回非 0（只跳过这一笔）----
# 用法：fetch_candles <标的> [周期]，周期默认 15m；5m 取 12 根（1 小时），1m 取 60 根（1 小时）。
fetch_candles() {
  local SYMBOL="$1" INTERVAL="${2:-15m}"
  local UP COIN BODY RESP BASE LIM_MS START BLIMIT
  case "$INTERVAL" in
    15m) LIM_MS=$((8*15*60*1000)); BLIMIT=8 ;;
    5m)  LIM_MS=$((12*5*60*1000)); BLIMIT=12 ;;
    1m)  LIM_MS=$((60*1*60*1000)); BLIMIT=60 ;;
    *)   LIM_MS=$((8*15*60*1000)); BLIMIT=8 ;;
  esac
  START=$((NOW_MS - LIM_MS))
  UP=$(echo "$SYMBOL" | tr '[:lower:]' '[:upper:]' | tr -d ' ')
  if [[ "$UP" == XYZ:* ]]; then
    COIN="xyz:${UP#XYZ:}"
    BODY=$(jq -nc --arg coin "$COIN" --arg interval "$INTERVAL" --argjson st "$START" --argjson en "$NOW_MS" \
      '{type:"candleSnapshot",req:{coin:$coin,interval:$interval,startTime:$st, endTime:$en}}')
    RESP=$(curl --fail --silent --show-error --max-time 10 -X POST \
      -H 'Content-Type: application/json' -d "$BODY" https://api.hyperliquid.xyz/info) || {
      log "fetch_failed" "{\"feed\":\"hyperliquid\",\"symbol\":\"$SYMBOL\"}"
      return 1
    }
    echo "$RESP" | jq -c '[.[] | {t:(.t|tonumber), o:(.o|tonumber), h:(.h|tonumber), l:(.l|tonumber), c:(.c|tonumber)}]' || {
      log "fetch_failed" "{\"feed\":\"hyperliquid\",\"symbol\":\"$SYMBOL\",\"why\":\"bad_json\"}"
      return 1
    }
  elif [[ "$UP" == *-USDC ]]; then
    COIN="${UP%-USDC}"
    BODY=$(jq -nc --arg coin "$COIN" --arg interval "$INTERVAL" --argjson st "$START" --argjson en "$NOW_MS" \
      '{type:"candleSnapshot",req:{coin:$coin,interval:$interval,startTime:$st, endTime:$en}}')
    RESP=$(curl --fail --silent --show-error --max-time 10 -X POST \
      -H 'Content-Type: application/json' -d "$BODY" https://api.hyperliquid.xyz/info) || {
      log "fetch_failed" "{\"feed\":\"hyperliquid\",\"symbol\":\"$SYMBOL\"}"
      return 1
    }
    echo "$RESP" | jq -c '[.[] | {t:(.t|tonumber), o:(.o|tonumber), h:(.h|tonumber), l:(.l|tonumber), c:(.c|tonumber)}]' || {
      log "fetch_failed" "{\"feed\":\"hyperliquid\",\"symbol\":\"$SYMBOL\",\"why\":\"bad_json\"}"
      return 1
    }
  else
    case "$UP" in
      SPX|SP500|ES|NVDA|AAPL|TSLA|META|MSFT|AMD|MU|COIN|MSTR|AMZN|GOOGL|NFLX|SPCX)
        COIN="xyz:$UP"
        [ "$UP" = "SPX" ] && COIN="xyz:SP500"
        BODY=$(jq -nc --arg coin "$COIN" --arg interval "$INTERVAL" --argjson st "$START" --argjson en "$NOW_MS" \
          '{type:"candleSnapshot",req:{coin:$coin,interval:$interval,startTime:$st, endTime:$en}}')
        RESP=$(curl --fail --silent --show-error --max-time 10 -X POST \
          -H 'Content-Type: application/json' -d "$BODY" https://api.hyperliquid.xyz/info) || {
          log "fetch_failed" "{\"feed\":\"hyperliquid\",\"symbol\":\"$SYMBOL\"}"
          return 1
        }
        echo "$RESP" | jq -c '[.[] | {t:(.t|tonumber), o:(.o|tonumber), h:(.h|tonumber), l:(.l|tonumber), c:(.c|tonumber)}]' || {
          log "fetch_failed" "{\"feed\":\"hyperliquid\",\"symbol\":\"$SYMBOL\",\"why\":\"bad_json\"}"
          return 1
        }
        ;;
      BTC|ETH|SOL)
        COIN="$UP"
        BODY=$(jq -nc --arg coin "$COIN" --arg interval "$INTERVAL" --argjson st "$START" --argjson en "$NOW_MS" \
          '{type:"candleSnapshot",req:{coin:$coin,interval:$interval,startTime:$st, endTime:$en}}')
        RESP=$(curl --fail --silent --show-error --max-time 10 -X POST \
          -H 'Content-Type: application/json' -d "$BODY" https://api.hyperliquid.xyz/info) || {
          log "fetch_failed" "{\"feed\":\"hyperliquid\",\"symbol\":\"$SYMBOL\"}"
          return 1
        }
        echo "$RESP" | jq -c '[.[] | {t:(.t|tonumber), o:(.o|tonumber), h:(.h|tonumber), l:(.l|tonumber), c:(.c|tonumber)}]' || {
          log "fetch_failed" "{\"feed\":\"hyperliquid\",\"symbol\":\"$SYMBOL\",\"why\":\"bad_json\"}"
          return 1
        }
        ;;
      *)
        BASE=$(echo "$UP" | sed -E 's/(USDT|USD|PERP)$//')
        RESP=$(curl --fail --silent --show-error --max-time 10 \
          "https://api.binance.com/api/v3/klines?symbol=${BASE}USDT&interval=${INTERVAL}&limit=${BLIMIT}") || {
          log "fetch_failed" "{\"feed\":\"binance\",\"symbol\":\"$SYMBOL\"}"
          return 1
        }
        echo "$RESP" | jq -c '[.[] | {t:(.[0]|tonumber), o:(.[1]|tonumber), h:(.[2]|tonumber), l:(.[3]|tonumber), c:(.[4]|tonumber)}]' || {
          log "fetch_failed" "{\"feed\":\"binance\",\"symbol\":\"$SYMBOL\",\"why\":\"bad_json\"}"
          return 1
        }
        ;;
    esac
  fi
}

# ---- 读已提醒状态（按 trade id 分开存：{trades:{<id>:{alerted:{...}}}}；
#      兼容旧格式 {trade_id, alerted}，读入时迁到对应 id 名下）----
STATE_JSON='{"trades":{}}'
if [ -f "$STATE_FILE" ]; then
  STATE_JSON=$(jq -c 'if (.trades | type) == "object" then {trades: .trades}
    elif .trade_id then {trades: {(.trade_id): {alerted: (.alerted // {})}}}
    else {trades: {}} end' "$STATE_FILE" 2>/dev/null || echo '{"trades":{}}')
fi

declare -A CANDLE_CACHE=()
declare -A CANDLE5_CACHE=()
declare -A FUNDING_CACHE=()
TRIGGERS='[]'
UPDATED_RAW="$RAW"

# ---- 取某标的当前资金费率（metaAndAssetCtxs；失败返回 0，不阻塞监控）----
fetch_funding() {
  local SYMBOL="$1"
  local UP COIN RESP
  UP=$(echo "$SYMBOL" | tr '[:lower:]' '[:upper:]' | tr -d ' ')
  if [[ "$UP" == XYZ:* ]]; then COIN="xyz:${UP#XYZ:}";
  elif [[ "$UP" == *-USDC ]]; then COIN="${UP%-USDC}";
  else case "$UP" in
    SPX) COIN="xyz:SP500" ;;
    SP500|ES|NVDA|AAPL|TSLA|META|MSFT|AMD|MU|COIN|MSTR|AMZN|GOOGL|NFLX|SPCX) COIN="xyz:$UP" ;;
    BTC|ETH|SOL) COIN="$UP" ;;
    *) echo "0"; return 0 ;;
  esac; fi
  RESP=$(curl --fail --silent --show-error --max-time 10 -X POST \
    -H 'Content-Type: application/json' -d '{"type":"metaAndAssetCtxs"}' https://api.hyperliquid.xyz/info) || { echo "0"; return 0; }
  echo "$RESP" | jq -r --arg coin "$COIN" '
    (.[0].universe | to_entries[] | select(.value.name == $coin) | .key) as $i
    | if $i == null then "0" else (.[1][$i].funding // "0") end' 2>/dev/null || echo "0"
}

while IFS= read -r TRADE; do
  ENDED=$(echo "$TRADE" | jq -r 'if (.ended // false) == true then "1" else "0" end')
  [ "$ENDED" = "1" ] && continue
  SYMBOL=$(echo "$TRADE" | jq -r '.symbol // empty')
  ENTRY=$(echo "$TRADE" | jq -r '.entry // empty')
  STOP=$(echo "$TRADE" | jq -r '.stop // empty')
  if [ -z "$SYMBOL" ] || [ -z "$ENTRY" ] || [ -z "$STOP" ]; then
    log "incomplete_trade" "{\"symbol\":\"$SYMBOL\"}"
    continue
  fi
  TRADE_ID=$(echo "$TRADE" | jq -r '.id // empty')
  [ -z "$TRADE_ID" ] && TRADE_ID="sym-$SYMBOL-$ENTRY"
  ALERTED=$(echo "$STATE_JSON" | jq -c --arg id "$TRADE_ID" '.trades[$id].alerted // {}')
  PM_STORED=$(echo "$STATE_JSON" | jq -r --arg id "$TRADE_ID" '.trades[$id].profit_milestone // 0')
  BREACH=$(echo "$STATE_JSON" | jq -c --arg id "$TRADE_ID" '.trades[$id].breach // {}')
  SMASH_COUNT=$(echo "$STATE_JSON" | jq -r --arg id "$TRADE_ID" '.trades[$id].smash_count // 0')
  TREND_T=$(echo "$STATE_JSON" | jq -r --arg id "$TRADE_ID" '.trades[$id].trend_t // 0')

  if [[ -v CANDLE_CACHE["$SYMBOL"] ]]; then
    CANDLES="${CANDLE_CACHE[$SYMBOL]}"
  else
    CANDLES=$(fetch_candles "$SYMBOL") || continue
    CANDLE_CACHE["$SYMBOL"]="$CANDLES"
  fi
  N=$(echo "$CANDLES" | jq 'length')
  if [ "$N" -lt 3 ]; then
    log "fetch_failed" "{\"symbol\":\"$SYMBOL\",\"why\":\"too_few_candles\",\"n\":$N}"
    continue
  fi

  if [[ -v FUNDING_CACHE["$SYMBOL"] ]]; then
    FUNDING_RATE="${FUNDING_CACHE[$SYMBOL]}"
  else
    FUNDING_RATE=$(fetch_funding "$SYMBOL")
    FUNDING_CACHE["$SYMBOL"]="$FUNDING_RATE"
  fi
  [ -z "$FUNDING_RATE" ] && FUNDING_RATE="0"

  # ---- 五分钟级形态（用户 2026-11-16 定版）：五号智能止损除 15m 外再看 5m，
  # 5m 先走坏就提前预警，不等 15m 收线。5m 拉不到或根数不够时按 false，不阻塞主逻辑。----
  DET5="false"
  if [[ -v CANDLE5_CACHE["$SYMBOL"] ]]; then
    CANDLES5="${CANDLE5_CACHE[$SYMBOL]}"
  else
    CANDLES5=$(fetch_candles "$SYMBOL" "5m") || CANDLES5=""
    CANDLE5_CACHE["$SYMBOL"]="$CANDLES5"
  fi
  if [ -n "$CANDLES5" ] && [ "$(echo "$CANDLES5" | jq 'length')" -ge 3 ]; then
    DET5=$(echo "$CANDLES5" | jq -r --argjson trade "$TRADE" '
      {
        s: (if ($trade.direction // "long") == "short" then -1 else 1 end),
        entry: ($trade.entry | tonumber),
        stop: ($trade.stop | tonumber),
        sup: ($trade.support // null),
        res: ($trade.resistance // null),
        atr: ($trade.atrAbs // 0)
      } as $p
      | (.[-1]) as $f
      | (.[:-1]) as $closed
      | ($f.c) as $price
      | (if $p.atr > 0 then $p.atr else ([$closed[] | (.h - .l)] | add / length) end) as $atr
      | (if $p.s == 1 then $p.sup else $p.res end) as $manualLine
      | (if $p.s == 1 then ($manualLine != null and $manualLine < $p.entry and $manualLine > $p.stop)
         else ($manualLine != null and $manualLine > $p.entry and $manualLine < $p.stop) end) as $manualValid
      | ([range(1; ($closed|length)) as $i | ((($closed[$i-1].c) - ($closed[$i].c)) * $p.s)]) as $advs
      | ([$advs | reverse | to_entries[] | select(.value <= 0.01*$atr) | .key] | first // ($advs|length)) as $streak
      | ($advs[-1] // 0) as $lastAdv
      | ($advs[-2] // 0) as $prevAdv
      | (($advs[-2:] | add) // 0) as $tot2
      | ($manualValid and $streak >= 2 and $tot2 >= 0.5*$atr and ((($price - $manualLine) * $p.s) > 0) and ((($price - $manualLine) * $p.s) <= 1.0*$atr))
    ' 2>/dev/null || echo "false")
  fi
  [ "$DET5" != "true" ] && DET5="false"

  # ---- 判定触发器（jq 一次算完；口径与单笔版完全一致）----
  DECISION=$(echo "$CANDLES" | jq -c --argjson trade "$TRADE" --argjson alerted "$ALERTED" --argjson now "$NOW_MS" --argjson pm_stored "$PM_STORED" --argjson funding_rate "$FUNDING_RATE" --argjson det5 "$DET5" --argjson breach "$BREACH" --argjson smash_count "$SMASH_COUNT" --argjson trend_t "$TREND_T" '
  {
    s: (if ($trade.direction // "long") == "short" then -1 else 1 end),
    entry: ($trade.entry | tonumber),
    stop: ($trade.stop | tonumber),
    sup: ($trade.support // null),
    res: ($trade.resistance // null),
    window: ($trade.window // 3),
    filled: ($trade.filled // false),
    fill_ts: ($trade.fill_ts // 0),
    armed_at: ($trade.armed_at // 0),
    atr: ($trade.atrAbs // 0),
    investment: ($trade.investment // 0 | tonumber),
    quantity: ($trade.quantity // 0 | tonumber)
  } as $p
  | (length) as $n
  | (.[-1]) as $f
  | (.[:-1]) as $closed
  | ($f.c) as $price
  | ($f.h) as $hi
  | ($f.l) as $lo
  | (if $p.atr > 0 then $p.atr else ([$closed[] | (.h - .l)] | add / length) end) as $atr
  | (if $p.s == 1 then $p.sup else $p.res end) as $manualLine
  | (if $p.s == 1 then ($manualLine != null and $manualLine < $p.entry and $manualLine > $p.stop)
     else ($manualLine != null and $manualLine > $p.entry and $manualLine < $p.stop) end) as $manualValid
  | ([range(1; ($closed|length)) as $i | ((($closed[$i-1].c) - ($closed[$i].c)) * $p.s)]) as $advs
  | ([$advs | reverse | to_entries[] | select(.value <= 0.01*$atr) | .key] | first // ($advs|length)) as $streak
  | ($advs[-1] // 0) as $lastAdv
  | ($advs[-2] // 0) as $prevAdv
  | (($advs[-2:] | add) // 0) as $tot2
  | ([$closed[] | select(.t >= $p.fill_ts)] | length) as $barsSinceFill
  | ((($price - $p.entry) * $p.s * $p.quantity)) as $gross_profit
  | (($p.quantity * $p.entry)) as $nominal
  | (if $p.fill_ts > 0 then (($now - $p.fill_ts) / 3600000) else 0 end) as $hours_held
  | (($funding_rate * $nominal * $hours_held)) as $funding_accrued
  | ((2 * 0.00045 * $nominal)) as $taker_fees
  | (($taker_fees + $funding_accrued)) as $total_costs
  | (if $p.quantity > 0 then ($p.entry + ($p.s * $total_costs / $p.quantity)) else $p.entry end) as $breakeven_price
  | (($gross_profit - $total_costs)) as $profit
  | (($p.investment * 0.10)) as $milestone_step
  | (if $p.investment > 0 and $p.quantity > 0 and $milestone_step > 0 then (($profit / $milestone_step) | floor) else 0 end) as $pm_level
  | ($closed[-1]) as $C
  | ( ($closed + [$f]) as $all
      | (($all | reverse | map((($p.s==1 and .c < $manualLine) or ($p.s==-1 and .c > $manualLine)))) as $flags
         | ([$flags | to_entries[] | select(.value == false) | .key] | first // ($flags | length)) as $k
         | if $k == 0 then null else $all[($all | length) - $k].t end) ) as $exc_start
  | (if $atr > 0 then (if $p.s == 1 then (($C.o - $C.c) / $atr) else (($C.c - $C.o) / $atr) end) else 0 end) as $smash_mag
  | (if $p.s == 1 then ($C.o >= $manualLine and $C.c < $manualLine) else ($C.o <= $manualLine and $C.c > $manualLine) end) as $smash_cross
  | (((($price - $manualLine) * $p.s) > 0) and ((($price - $manualLine) * $p.s) <= 1.0*$atr)) as $near_line
  | ($p.filled and $manualValid and (($alerted.trend_deterioration//false)|not) and ((($streak>=2 and $tot2>=0.5*$atr and $near_line)) or $det5)) as $no5_will
  | ((($alerted.trend_deterioration//false) and ($trend_t > 0) and (($C.t - $trend_t) <= 7200000) and ([$closed[] | select(.t > $trend_t and .t <= $C.t and ((($p.s==1 and .c >= $manualLine) or ($p.s==-1 and .c <= $manualLine))))] | length) == 0)) as $no5_same
  | ((($breach.start_t // null) != null) and ($breach.start_t == $exc_start)) as $breach_hit
  | ($p.filled and $manualValid and $smash_cross and ($smash_mag >= 0.5) and ($no5_will | not) and ($no5_same | not) and ($breach_hit | not) and ($smash_count < 2)) as $smash
  | (
    if ($p.filled and (
        ([$closed[] | select(.t >= $p.fill_ts and (($p.s==1 and .l <= $p.stop) or ($p.s==-1 and .h >= $p.stop)))] | length) > 0
        or (($p.s==1 and $lo <= $p.stop) or ($p.s==-1 and $hi >= $p.stop))
      )) then {trigger:"stop_hit", terminal:true}
    # 成交判定：限价单成交当且仅当 K 线价格区间穿过挂单价（最低 ≤ 挂单价 ≤ 最高），多空同口径。
    # 单边判定会误报——做空回踩单（挂单价低于现价）最高价恒 ≥ 挂单价、做多突破单（挂单价高于现价）最低价恒 ≤ 挂单价
    # （2026-12-02 原 trade-watch.sh META 做空 636.39、现价约 650 误报成交实测，同款修复）。
    # 开盘已破位补丁（2026-12-02）：若一根已收盘 K 线开盘价已在挂单价之外——做多开盘 ≤ 挂单价、
    # 做空开盘 ≥ 挂单价——说明价格在两根 K 线之间跳空穿过挂单价、限价单已在开盘成交，但该根 K 线区间
    # 整体在挂单价同一侧、区间判定看不到这次穿越，因此也判成交。只补已收盘 K 线（t >= armed_at），
    # 成交在该根 K 线收盘后的第一轮报出；成形中 K 线不开这个口子（沿用原区间判定）。
    elif ((($p.filled|not) and (
        ([$closed[] | select(.t >= $p.armed_at and (
            (.l <= $p.entry and .h >= $p.entry)
            or (if $p.s == 1 then (.o <= $p.entry) else (.o >= $p.entry) end)
          ))] | length) > 0
        or ($lo <= $p.entry and $hi >= $p.entry)
      ))) then {trigger:"fill", terminal:false}
    # 观察窗未成交提醒撤单（2026-12-04 改为观察窗口值）：只对未成交的笔生效；成交分支已在上面先判过，
    # 本轮刚成交的笔走 fill，不会走到这里。armed_at 缺失/为 0 的笔跳过。时限 = window 根 × 15 分钟（默认 3 根=45 分钟）。
    elif ((($p.filled|not) and (($alerted.unfilled_1h//false)|not) and $p.armed_at > 0 and ($now - $p.armed_at) >= ($p.window * 900000))) then {trigger:"unfilled_1h", terminal:false}
    elif ($p.filled and (($alerted.breakeven//false)|not) and (
        ([$closed[] | select(.t >= $p.fill_ts and (($p.s==1 and .h > $breakeven_price) or ($p.s==-1 and .l < $breakeven_price)))] | length) > 0
        or (($p.s==1 and $price > $breakeven_price) or ($p.s==-1 and $price < $breakeven_price))
      )) then {trigger:"breakeven", terminal:false}
    # 注：breakeven 成形中 K 线只看现价（收盘价），不用整根最高/最低价——
    # 2026-11-11 SPCX 做空误报教训：23:30–23:45 那根 K 线最低 141.21 出现在 23:32 成交前，
    # 成交在 23:40，用整根最低价会把成交前的价格算成成交后跌破开仓价，误触 breakeven 并占掉提醒标记。
    elif $smash then {trigger:"smash_break", terminal:false}
    elif ($p.filled and (($alerted.support_break//false)|not) and $manualValid and ($breach_hit | not) and
        (($p.s==1 and $price < $manualLine) or ($p.s==-1 and $price > $manualLine))) then {trigger:"support_break", terminal:false}
    elif ($p.filled and (($alerted.trend_deterioration//false)|not) and $manualValid and (
        ($streak >= 2 and $tot2 >= 0.5*$atr and
          ((($price - $manualLine) * $p.s) > 0) and ((($price - $manualLine) * $p.s) <= 1.0*$atr)) or $det5
      )) then {trigger:"trend_deterioration", terminal:false}
    elif ($p.filled and $pm_level >= 1 and $pm_level > $pm_stored and (($p.s == 1 and $price > $breakeven_price) or ($p.s == -1 and $price < $breakeven_price))) then {trigger:"profit_milestone", terminal:false}
    elif ($p.filled and (($alerted.window_expired//false)|not) and (($alerted.breakeven//false)|not) and $p.fill_ts > 0 and $barsSinceFill >= $p.window) then {trigger:"window_expired", terminal:true}
    else {trigger:null, terminal:false}
    end
  ) as $d
  | {
    trigger: $d.trigger, terminal: $d.terminal,
    trade_id: ($trade.id // null),
    symbol: $trade.symbol, direction: ($trade.direction // "long"),
    price: $price, entry: $p.entry, stop: $p.stop,
    manualLine: $manualLine, streak: $streak, lastAdv: $lastAdv,
    trend_5m: $det5,
    barsSinceFill: $barsSinceFill, filled: $p.filled,
    armed_at: $p.armed_at, unfilled_minutes: (if $p.armed_at > 0 then ((($now - $p.armed_at) / 60000) | floor) else 0 end), window: $p.window,
    unfilled_due_bj: (if $p.armed_at > 0 then ((($p.armed_at/1000) + $p.window*900 + 28800) | strftime("%m-%d %H:%M")) else null end),
    unfilled_late_minutes: (if $p.armed_at > 0 then (((($now - $p.armed_at) / 60000) | floor) - $p.window*15) else 0 end),
    profit_milestone_level: $pm_level, profit: $profit, investment: $p.investment,
    breakeven_price: $breakeven_price, funding_accrued: $funding_accrued, total_costs: $total_costs,
    smash_candle_t: $C.t, smash_magnitude_atr: $smash_mag, smash_level: $manualLine,
    smash_followup: ($smash_count >= 1),
    exc_start: $exc_start, forming_t: $f.t, no5_will_alert: $no5_will, no5_same_move: $no5_same
  }
  ')

  TRIGGER=$(echo "$DECISION" | jq -r '.trigger // empty')
  if [ -z "$TRIGGER" ] || [ "$TRIGGER" = "null" ]; then
    continue
  fi

  # ---- 写状态（干跑不写）：成交只回写这一笔；已提醒标记只记这一笔名下 ----
  if [ "$DRY" = "0" ]; then
    if [ "$TRIGGER" = "fill" ]; then
      UPDATED_RAW=$(echo "$UPDATED_RAW" | jq -c --arg id "$TRADE_ID" --argjson now "$NOW_MS" '
        if type == "array" then map(if .id == $id then (.filled = true | .fill_ts = $now) else . end)
        elif (.trades | type) == "array" then .trades |= map(if .id == $id then (.filled = true | .fill_ts = $now) else . end)
        else (if .id == $id then (.filled = true | .fill_ts = $now) else . end) end')
    fi
    STATE_JSON=$(echo "$STATE_JSON" | jq -c --arg id "$TRADE_ID" --arg t "$TRIGGER" '.trades[$id].alerted[$t] = true')
    if [ "$TRIGGER" = "smash_break" ]; then
      EXC_START=$(echo "$DECISION" | jq -r '.exc_start // empty')
      STATE_JSON=$(echo "$STATE_JSON" | jq -c --arg id "$TRADE_ID" --argjson es "${EXC_START:-null}" '.trades[$id].breach = {start_t: $es, via: "smash"} | .trades[$id].smash_count = ((.trades[$id].smash_count // 0) + 1)')
    elif [ "$TRIGGER" = "support_break" ]; then
      EXC_START=$(echo "$DECISION" | jq -r '.exc_start // empty')
      STATE_JSON=$(echo "$STATE_JSON" | jq -c --arg id "$TRADE_ID" --argjson es "${EXC_START:-null}" '.trades[$id].breach = {start_t: $es, via: "support_break"}')
    elif [ "$TRIGGER" = "trend_deterioration" ]; then
      FORMING_T=$(echo "$DECISION" | jq -r '.forming_t // empty')
      STATE_JSON=$(echo "$STATE_JSON" | jq -c --arg id "$TRADE_ID" --argjson ft "${FORMING_T:-0}" '.trades[$id].trend_t = $ft')
    fi
    if [ "$TRIGGER" = "profit_milestone" ]; then
      PM_LEVEL=$(echo "$DECISION" | jq -r '.profit_milestone_level // 0')
      STATE_JSON=$(echo "$STATE_JSON" | jq -c --arg id "$TRADE_ID" --argjson lv "$PM_LEVEL" '.trades[$id].profit_milestone = $lv')
    fi
  fi

  TRIGGERS=$(echo "$TRIGGERS" | jq -c --argjson d "$DECISION" '. + [$d]')
  log "trigger" "$DECISION"
done < <(echo "$TRADES_JSON" | jq -c '.[]')

if [ "$(echo "$TRIGGERS" | jq 'length')" = "0" ]; then
  silent "no_trigger" "{\"open\": $OPEN_COUNT}"
fi

# 结束的单不保留（用户 2026-11-12 定版）：本轮终态触发的单 + 文件里已标 ended 的单，
# 从盯盘文件里删掉，不再保留；对应 state 条目一并清掉，避免越积越多。
TERM_IDS=$(echo "$TRIGGERS" | jq -c '[.[] | select(.terminal == true) | (.trade_id // ("sym-" + (.symbol // "") + "-" + ((.entry // 0) | tostring)))]')
if [ "$DRY" = "0" ]; then
  STATE_JSON=$(echo "$STATE_JSON" | jq -c --argjson term "$TERM_IDS" '
    .trades |= with_entries(select((.key | IN($term[])) | not))')
  # 写回必须以「此刻文件里的内容」为底合并，绝不能拿本轮开始时读到的
  # 旧快照（UPDATED_RAW）整表覆盖：一轮轮询要跑几秒，期间空间可能刚
  # 关掉一笔（文件里已删）或新布防一笔（文件里已加）——旧快照整表
  # 写回会把已关闭的单复活（页面上删了、后台还在盯，正是用户报的
  # 「关闭没同步到后台」隐患）、也会把新单抹掉。合并口径：以当前
  # 文件为准，只叠加本轮增量——本轮成交的按 id 补 filled/fill_ts，
  # 本轮终态的与当前文件里已标 ended 的删掉，其余一律按当前文件
  # 原样保留（包括轮询期间新加的单与刚被空间关掉后已消失的单）。
  CURRENT_RAW=$(cat "$TRADE_FILE" 2>/dev/null || echo '{"trades":[]}')
  MERGED_RAW=$(jq -ncS --argjson cur "$CURRENT_RAW" --argjson upd "$UPDATED_RAW" --argjson term "$TERM_IDS" '
    def trades_of: if type == "array" then . elif (.trades | type) == "array" then .trades elif .symbol then [.] else [] end;
    def tid: (.id // ("sym-" + (.symbol // "") + "-" + ((.entry // 0) | tostring)));
    (($upd | trades_of) | map(select(.filled == true)) | map({(tid): {fill_ts: (.fill_ts // null)}}) | add // {}) as $fills
    | {trades: [($cur | trades_of)[] | select((.ended // false) != true) | select((tid) as $i | ($term | index($i)) == null)
        | if $fills[(tid)] then (.filled = true | if $fills[(tid)].fill_ts != null then .fill_ts = $fills[(tid)].fill_ts else . end) else . end]}' 2>/dev/null || echo '')
  CURRENT_NORM=$(echo "$CURRENT_RAW" | jq -cS 'if type == "array" then {trades: .} elif (.trades | type) == "array" then {trades: .trades} elif .symbol then {trades: [.]} else {trades: []} end' 2>/dev/null || echo '{"trades":[]}')
  if [ -n "$MERGED_RAW" ] && [ "$MERGED_RAW" != "$CURRENT_NORM" ]; then
    echo "$MERGED_RAW" | jq '.' > "$TRADE_FILE.tmp" && mv "$TRADE_FILE.tmp" "$TRADE_FILE"
  fi
  echo "$STATE_JSON" | jq '.' > "$STATE_FILE"
fi

# 一轮只有一次 wake：payload 顶层是第一笔触发（兼容旧核查口径），
# triggers 数组带全部触发笔，核查员须逐笔核实、逐笔提醒（写明标的）。
FIRST=$(echo "$TRIGGERS" | jq -c '.[0]')
PAYLOAD=$(jq -nc --argjson first "$FIRST" --argjson triggers "$TRIGGERS" --argjson gap "${POLL_GAP_MIN:-0}" --arg ttb "$TRIGGER_TIME_BJ" '$first + {triggers: $triggers, poll_gap_minutes: $gap, trigger_time_bj: $ttb}')
REASON=$(echo "$FIRST" | jq -r '.trigger')

# 只有当全部在盯笔都在本轮终态触发时才停用 hook；还有任何一笔在盯就绝不停。
OPEN_IDS=$(echo "$TRADES_JSON" | jq -c '[.[] | select((.ended // false) != true) | (.id // ("sym-" + (.symbol // "") + "-" + ((.entry // 0) | tostring)))]')
ALL_TERMINAL=$(jq -n --argjson o "$OPEN_IDS" --argjson t "$TERM_IDS" '($o | length) > 0 and (($o - $t) | length) == 0')
if [ "$ALL_TERMINAL" = "true" ]; then
  disable_after_run
fi
wake "$REASON" "$PAYLOAD"
