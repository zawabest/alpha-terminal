#!/usr/bin/env bash
# TRUMP 言论监控：Truth Social 归档 RSS 轮询触发器
#
# 定稿口径（2026-10-30 用户定版，已启用）：
# - 信源只限 Truth Social 原帖（archive:postType == original），X 一律不进；
#   核实走原帖 + trumpstruth.org 归档 RSS（limit 100，带 archive status ID 与原帖链接）。
# - 每约 5 分钟拉一次 RSS，比对已见原帖 ID 集合：无新帖静默、不耗 LLM token；
#   只有命中市场相关关键词的新帖才 wake，由 worker 核实原帖后做字面情感分析并提醒。
# - 水位规则：抓取/解析失败不推进水位（下轮重拉，不跳号）；
#   首次运行无 state 时建基线（把当轮全部 ID 记为已见，不唤醒、不补报旧帖）；
#   dry-run（HATCH_HOOK_DRY_RUN=1）不写 state，不消耗任何一次检测。
# - 缺口规则：一次拉满 100 条且最老一条仍未见过 → 窗口可能截断，payload 置 gap=true，
#   由 worker 用日期过滤再拉一遍补查。
# - 内容去重（2026-12-15 用户报修后加）：Trump 会隔天转发一字不差的同一标题，
#   新原帖 ID 会绕过 ID 去重、重复提醒。命中帖另按规范化文本指纹去重：
#   14 天内同指纹只报第一次，后续同内容帖静默（ID 照常记已见）。
#   规范化后不足 20 字符的短帖不指纹，防空文本/图片帖互相误杀。
set -euo pipefail
source "$HATCH_HOOK_RUNTIME"

STATE_DIR="$HOME/hooks/state/trump-monitor"
STATE_FILE="$STATE_DIR/seen.json"
TMP_FEED=$(mktemp)
TMP_PAYLOAD=$(mktemp)
trap 'rm -f "$TMP_FEED" "$TMP_PAYLOAD"' EXIT
mkdir -p "$STATE_DIR"

if ! curl --fail --silent --show-error --max-time 20 'https://www.trumpstruth.org/feed?limit=100' -o "$TMP_FEED"; then
  log "trump rss fetch failed" '{}'
  silent "rss fetch failed, state unchanged" '{}'
  exit 0
fi

OUT=$(python3 - "$TMP_FEED" "$STATE_FILE" "$TMP_PAYLOAD" <<'PYEOF'
import sys, os, json, re, hashlib, time
import xml.etree.ElementTree as ET

feed_path, state_path, payload_path = sys.argv[1:4]
NS = {"truth": "https://truthsocial.com/ns",
      "archive": "https://www.trumpstruth.org/rss-extensions"}
KEYWORDS = ["iran", "israel", "tariff", "federal reserve", "powell",
            "interest rate", "rate hike", "rate cut", "oil", "inflation",
            "gdp", "jobs", "unemployment", "cpi", "ppi", "china",
            "sanction", "strike", "military", "gold", "bitcoin", "crypto",
            "stock market", "dollar", "treasury", "bond", "recession",
            "nuclear", "ceasefire", "attack"]
DRY = os.environ.get("HATCH_HOOK_DRY_RUN") == "1"
FP_WINDOW_SECS = 14 * 86400

def fingerprint(text):
    norm = re.sub(r"[^a-z0-9]+", "", text.lower())
    if len(norm) < 20:
        return None
    return hashlib.sha1(norm.encode()).hexdigest()

def is_hit(text):
    low = text.lower()
    return any(k in low for k in KEYWORDS)

try:
    root = ET.parse(feed_path).getroot()
except Exception:
    print("silent")
    print("rss parse failed, state unchanged")
    sys.exit(0)

items = []
for it in root.iter("item"):
    oid = it.findtext("truth:originalId", namespaces=NS)
    guid = it.findtext("guid")
    link = it.findtext("link")
    pid = (oid or guid or link or "").strip()
    if not pid:
        continue
    ptype = it.findtext("archive:postType", namespaces=NS)
    if ptype and ptype.strip().lower() != "original":
        continue
    title = it.findtext("title") or ""
    text = re.sub(r"\s+", " ", title).strip()
    # 纯背书帖不报：他的标准背书句式（集会动员/州议员背书/拉票）即使撞到军事等词也跳过；
    # 真带市场内容的帖不会用这句式，RDR 早晚扫描也是第二道网。
    if "complete and total endorsement" in text.lower():
        continue
    url = it.findtext("truth:originalUrl", namespaces=NS) or link or ""
    pub = it.findtext("pubDate") or ""
    items.append({"id": pid,
                  "url": (url or "").strip(),
                  "published_at": (pub or "").strip(),
                  "text": text})

now = int(time.time())
if not os.path.exists(state_path):
    if not DRY:
        fps = {}
        for i in items:
            if is_hit(i["text"]):
                fp = fingerprint(i["text"])
                if fp:
                    fps[fp] = now
        with open(state_path, "w") as f:
            json.dump({"ids": [i["id"] for i in items],
                       "fingerprints": fps}, f)
    print("silent")
    print("baseline initialized")
    sys.exit(0)

try:
    state = json.load(open(state_path))
    seen = set(state.get("ids", []))
    fingerprints = {k: v for k, v in state.get("fingerprints", {}).items()
                    if now - v < FP_WINDOW_SECS}
except Exception:
    seen = set()
    fingerprints = {}

fetched_ids = [i["id"] for i in items]
new = [i for i in items if i["id"] not in seen]
gap = len(items) == 100 and bool(items) and items[-1]["id"] not in seen
hits = []
for i in new:
    if is_hit(i["text"]):
        fp = fingerprint(i["text"])
        if fp and fp in fingerprints:
            continue  # 同内容 14 天内已报过（隔天转发同标题），不重复唤醒
        if fp:
            fingerprints[fp] = now
        hits.append({"id": i["id"], "url": i["url"],
                     "published_at": i["published_at"],
                     "text": i["text"][:400]})

if not DRY:
    merged = fetched_ids + [x for x in seen if x not in set(fetched_ids)]
    with open(state_path, "w") as f:
        json.dump({"ids": merged[:2000],
                   "fingerprints": fingerprints}, f)

if hits:
    with open(payload_path, "w") as f:
        json.dump({"posts": hits, "gap": gap}, f)
    print("wake")
    print(str(len(hits)) + " new market-related truth posts")
else:
    print("silent")
    print("no new market posts")
PYEOF
)

decision=$(printf '%s' "$OUT" | sed -n '1p')
reason=$(printf '%s' "$OUT" | sed -n '2p')
if [ "$decision" = "wake" ]; then
  wake "$reason" "$(cat "$TMP_PAYLOAD")"
else
  silent "$reason" '{}'
fi
