#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""信号监控提醒截图生成器（黑底版）。
输入：提醒字段 JSON（--input <payload.json>），脚本自行从 Hyperliquid（XYZ 股票 / 加密）
或 Binance（*USDT）拉取 15 分钟 K 线，输出一张黑底 PNG：上半部分是提醒文字原样，
下半部分是该标的 15 分钟 K 线 + 成交量图（低点/高点蓝点、确认根金框、支撑/阻力虚线、
波段高点/低点虚线，绿涨红跌，时间均为北京时间）。
成功时 stdout 输出 {"ok": true, "path": ..., "text": ..., "candles": N, ...}；
失败时 exit 1 并输出 {"ok": false, "error": ...}。提醒文字本身不经此脚本发送，
由核查 worker 把 path 写进投递指令、主代理发文字时同一条附图。
"""
import json
import math
import os
import sys
import urllib.request
import urllib.error
from datetime import datetime, timedelta, timezone

BJ = timezone(timedelta(hours=8))
FONT_DIR = os.path.expanduser("~/workspace/goals/goal/hidden_files/fonts")
REG_FONT = os.path.join(FONT_DIR, "NotoSansCJK-SC-Regular.otf")
BOLD_FONT = os.path.join(FONT_DIR, "NotoSansCJK-SC-Bold.otf")
TTC_REG = "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc"
TTC_BOLD = "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc"
OUT_DIR = os.path.expanduser(
    "~/workspace/goals/goal/hidden_files/rebound-watch/alert_images")

W = 1080
CONTENT_X = 68
CONTENT_W = W - 2 * CONTENT_X
BG = (0, 0, 0)
CARD = (24, 24, 27)
INK = (245, 245, 247)
MUTED = (150, 150, 158)
RED = (255, 92, 110)
GREEN = (52, 199, 123)
GOLD = (212, 160, 23)
BLUE = (90, 150, 255)
GRID = (50, 50, 56)
DIVIDER = (62, 62, 68)
WAVE_LINE = (150, 150, 155)


def fail(msg):
    print(json.dumps({"ok": False, "error": msg}, ensure_ascii=False))
    sys.exit(1)


def fmt_num(v):
    """数字按原值呈现，去掉无意义的尾零：41.318 / 636.48 / 58718。"""
    try:
        f = float(v)
    except (TypeError, ValueError):
        return str(v)
    return f"{f:g}"


def load_fonts():
    from PIL import ImageFont
    try:
        return (ImageFont.truetype(BOLD_FONT, 36),
                ImageFont.truetype(REG_FONT, 30),
                ImageFont.truetype(BOLD_FONT, 30),
                ImageFont.truetype(REG_FONT, 24),
                ImageFont.truetype(BOLD_FONT, 24),
                ImageFont.truetype(REG_FONT, 22))
    except OSError:
        # 兜底：系统 .ttc，索引 3 为 SC（HK/JP/KR/SC/TC 顺序）
        return (ImageFont.truetype(TTC_BOLD, 36, index=3),
                ImageFont.truetype(TTC_REG, 30, index=3),
                ImageFont.truetype(TTC_BOLD, 30, index=3),
                ImageFont.truetype(TTC_REG, 24, index=3),
                ImageFont.truetype(TTC_BOLD, 24, index=3),
                ImageFont.truetype(TTC_REG, 22, index=3))


def tokenize(s):
    toks, i = [], 0
    while i < len(s):
        ch = s[i]
        if ch.isascii() and ch.isalnum():
            j = i
            while j < len(s) and s[j].isascii() and (s[j].isalnum() or s[j] in ".,-/%"):
                j += 1
            while j > i and s[j - 1] in ".,-/%":
                j -= 1
            toks.append(s[i:j])
            i = j
        else:
            toks.append(ch)
            i += 1
    return toks


def wrap_value(text, first_w, rest_w, font):
    toks = tokenize(text)
    lines, cur, cur_w, limit = [], "", 0.0, first_w
    for t in toks:
        tw = font.getlength(t)
        if cur and cur_w + tw > limit:
            lines.append(cur)
            cur, cur_w, limit = t, tw, rest_w
        else:
            cur += t
            cur_w += tw
    if cur:
        lines.append(cur)
    return lines


def parse_trigger_time(s):
    """'MM-DD HH:MM'（北京时间）-> 最近一次出现该时刻的 datetime；年份取当年，若在未来则往前一年。"""
    now = datetime.now(BJ)
    try:
        mm, dd = int(s[0:2]), int(s[3:5])
        hh, mi = int(s[6:8]), int(s[9:11])
    except (ValueError, IndexError):
        fail(f"trigger_time 格式不对，应为 MM-DD HH:MM，收到：{s!r}")
    dt = datetime(now.year, mm, dd, hh, mi, tzinfo=BJ)
    if dt > now + timedelta(minutes=5):
        dt = dt.replace(year=now.year - 1)
    return dt


def resolve_feed(symbol):
    """与 rebound-watch.sh fetch_candles 相同规则。返回 (feed, coin_or_symbol)。"""
    up = symbol.strip().upper()
    if up.startswith("XYZ:"):
        return ("hyperliquid", "xyz:" + up[4:])
    if up.endswith("-USDC"):
        return ("hyperliquid", up[:-5])
    if up.endswith("USDT"):
        return ("binance", up)
    return ("hyperliquid", up)


def http_get_json(url, body=None, timeout=15):
    proxy = os.environ.get("https_proxy") or os.environ.get("HTTPS_PROXY")
    handlers = []
    if proxy:
        handlers.append(urllib.request.ProxyHandler({"http": proxy, "https": proxy}))
    opener = urllib.request.build_opener(*handlers)
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data,
                                 headers={"Content-Type": "application/json"})
    with opener.open(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def fetch_candles(symbol, start_ms, end_ms):
    """返回 [(HH:MM 北京时间, O, H, L, C, V), ...] 与数据来源名。"""
    feed, coin = resolve_feed(symbol)
    if feed == "hyperliquid":
        raw = http_get_json(
            "https://api.hyperliquid.xyz/info",
            {"type": "candleSnapshot",
             "req": {"coin": coin, "interval": "15m",
                     "startTime": start_ms, "endTime": end_ms}})
        out = []
        for c in raw:
            t = datetime.fromtimestamp(int(c["t"]) / 1000, tz=BJ)
            out.append((t.strftime("%H:%M"), float(c["o"]), float(c["h"]),
                        float(c["l"]), float(c["c"]), float(c["v"])))
        return out, "Hyperliquid"
    raw = http_get_json(
        "https://api.binance.com/api/v3/klines?symbol=%s&interval=15m&limit=50"
        "&startTime=%d&endTime=%d" % (coin, start_ms, end_ms))
    out = []
    for k in raw:
        t = datetime.fromtimestamp(int(k[0]) / 1000, tz=BJ)
        out.append((t.strftime("%H:%M"), float(k[1]), float(k[2]),
                    float(k[3]), float(k[4]), float(k[5])))
    return out, "Binance"


def nice_step(raw):
    if raw <= 0:
        return 1.0
    mag = 10 ** math.floor(math.log10(raw))
    for m in (1, 2, 2.5, 5, 10):
        if raw <= m * mag:
            return m * mag
    return 10 * mag


def draw_dashed(draw, x0, y, x1, color, dash=10, gap=6, width=2):
    x = x0
    while x < x1:
        draw.line([(x, y), (min(x + dash, x1), y)], fill=color, width=width)
        x += dash + gap


def main():
    import argparse
    ap = argparse.ArgumentParser()
    ap.add_argument("--input", required=True, help="提醒字段 JSON 文件路径")
    ap.add_argument("--out", default=None, help="输出 PNG 路径（默认按标的+触发时间生成）")
    args = ap.parse_args()

    try:
        with open(args.input, encoding="utf-8") as f:
            p = json.load(f)
    except (OSError, json.JSONDecodeError) as e:
        fail(f"读 payload 失败：{e}")

    for k in ("symbol", "direction", "trigger_time", "price", "wave_from",
              "wave_to", "move", "move_atr", "atr", "extreme", "extreme_time",
              "level", "level_distance", "level_distance_atr",
              "extreme_vs_level", "verify", "confirm_time", "windows"):
        if k not in p:
            fail(f"payload 缺字段：{k}")
    direction = p["direction"]
    if direction not in ("long", "short"):
        fail(f"direction 只能是 long/short，收到：{direction!r}")
    is_long = direction == "long"

    try:
        wave_from = float(p["wave_from"])
        wave_to = float(p["wave_to"])
        extreme = float(p["extreme"])
        level = float(p["level"])
    except (TypeError, ValueError):
        fail("wave_from/wave_to/extreme/level 必须是数字")

    # ---- 提醒文字（与旁聊发送的文字同一份，由本工具拼出，供 worker 直接取用）----
    kind = "做多机会：反弹" if is_long else "做空机会：回落"
    title = f"【信号监控｜{p['symbol']} {kind}】"
    if is_long:
        wave_line = (f"做多：{fmt_num(wave_from)} → {fmt_num(wave_to)}，跌 {p['move']} 美元，"
                     f"约 {p['move_atr']} ATR（ATR {p['atr']}）")
        level_line = (f"做多：低点 {fmt_num(extreme)}（{p['extreme_time']}），支撑 {fmt_num(level)}，"
                      f"低点比支撑{p['extreme_vs_level']}约 {p['level_distance']} 美元"
                      f"（约 {p['level_distance_atr']} ATR，支撑仅为辅助证据）")
    else:
        wave_line = (f"做空：{fmt_num(wave_from)} → {fmt_num(wave_to)}，涨 {p['move']} 美元，"
                     f"约 {p['move_atr']} ATR（ATR {p['atr']}）")
        level_line = (f"做空：高点 {fmt_num(extreme)}（{p['extreme_time']}），阻力 {fmt_num(level)}，"
                      f"高点比阻力{p['extreme_vs_level']}约 {p['level_distance']} 美元"
                      f"（约 {p['level_distance_atr']} ATR，阻力仅为辅助证据）")
    fields = [
        ("触发时间：", f"{p['trigger_time']}（北京时间）"),
        ("标的：", str(p["symbol"])),
        ("现价：", f"{p['price']} 美元"),
        ("这一波：", wave_line),
        ("低点 vs 支撑：" if is_long else "高点 vs 阻力：", level_line),
        ("核实：", str(p["verify"])),
        ("命中窗口：", str(p["windows"])),
    ]
    text = title + "\n\n" + "\n".join(f"**{k}**{v}" for k, v in fields)

    # ---- 拉 K 线：触发前 5 小时到触发后 45 分钟；波段高低点不在窗内则放宽到 12 小时 ----
    trig = parse_trigger_time(p["trigger_time"])
    candles, source = [], None
    warnings = []
    for back_hours in (5, 12):
        st = int((trig - timedelta(hours=back_hours)).timestamp() * 1000)
        en = int((trig + timedelta(minutes=45)).timestamp() * 1000)
        try:
            candles, source = fetch_candles(p["symbol"], st, en)
        except (urllib.error.URLError, OSError, ValueError, KeyError) as e:
            fail(f"拉 K 线失败（{p['symbol']}）：{e}")
        if len(candles) < 14:
            fail(f"K 线不足 14 根（{p['symbol']} 仅 {len(candles)} 根），无法绘图")
        lo_c = min(c[3] for c in candles)
        hi_c = max(c[2] for c in candles)
        if lo_c - 1e-9 <= min(wave_from, wave_to) and max(wave_from, wave_to) <= hi_c + 1e-9:
            break
        warnings.append(f"波段高低点超出 {back_hours} 小时窗口，已放宽重拉")
    else:
        warnings.append("波段高低点仍超出 12 小时窗口，波段虚线按窗内极值画")

    # ---- 绘图 ----
    from PIL import Image, ImageDraw
    f_title, f_body, f_label, f_small, f_small_b, f_tiny = load_fonts()

    line_h = 48
    lines_plan, total_text_h = [], 0
    for label, value in fields:
        lw = f_label.getlength(label)
        vlines = wrap_value(value, CONTENT_W - lw, CONTENT_W, f_body)
        lines_plan.append((label, lw, vlines))
        total_text_h += line_h * len(vlines)

    y_title = 64
    y_div = y_title + 56
    y_fields = y_div + 28
    text_end = y_fields + total_text_h
    y_chart_title = text_end + 32
    chart_x0, chart_x1 = CONTENT_X, W - CONTENT_X - 78
    chart_top = y_chart_title + 48
    chart_h = 400
    vol_top = chart_top + chart_h + 16
    vol_h = 110
    time_y = vol_top + vol_h + 12
    height = time_y + 64

    img = Image.new("RGB", (W, height), BG)
    d = ImageDraw.Draw(img)
    d.rounded_rectangle([24, 24, W - 24, height - 24], radius=28, fill=CARD)

    d.text((CONTENT_X, y_title), title, font=f_title, fill=INK)
    d.line([(CONTENT_X, y_div), (W - CONTENT_X, y_div)], fill=DIVIDER, width=2)

    y = y_fields
    for label, lw, vlines in lines_plan:
        d.text((CONTENT_X, y), label, font=f_label, fill=INK)
        d.text((CONTENT_X + lw, y), vlines[0], font=f_body, fill=INK)
        y += line_h
        for vl in vlines[1:]:
            d.text((CONTENT_X, y), vl, font=f_body, fill=INK)
            y += line_h

    d.text((CONTENT_X, y_chart_title), "拐点 K 线（15 分钟）和成交量",
           font=f_small_b, fill=INK)

    # ---- 价格区间：窗内极值 + 波段高低点；支撑/阻力在 1.5 倍窗幅内则纳入，否则贴边标图外 ----
    candle_lo = min(c[3] for c in candles)
    candle_hi = max(c[2] for c in candles)
    crange = max(candle_hi - candle_lo, 1e-9)
    lo = min(candle_lo, wave_from, wave_to)
    hi = max(candle_hi, wave_from, wave_to)
    level_off = None
    if level > hi:
        if level - hi <= 1.5 * crange:
            hi = level
        else:
            level_off = "above"
    elif level < lo:
        if lo - level <= 1.5 * crange:
            lo = level
        else:
            level_off = "below"
    pad = 0.08 * (hi - lo)
    pmin, pmax = lo - pad, hi + pad

    def py(v):
        return chart_top + (pmax - v) / (pmax - pmin) * chart_h

    n = len(candles)
    slot = (chart_x1 - chart_x0) / n
    body_w = max(10, slot * 0.62)
    vmax = max(c[5] for c in candles) or 1.0

    step = nice_step((pmax - pmin) / 4)
    g = math.ceil(pmin / step) * step
    while g <= pmax:
        yy = py(g)
        d.line([(chart_x0, yy), (chart_x1, yy)], fill=GRID, width=1)
        d.text((chart_x1 + 8, yy - 11), f"{g:g}", font=f_tiny, fill=MUTED)
        g += step

    # 波段虚线（灰）：做多画波段高点，做空画波段低点
    wave_lab = (f"波段高点 {fmt_num(wave_from)}" if is_long
                else f"波段低点 {fmt_num(wave_from)}")
    if pmin <= wave_from <= pmax:
        draw_dashed(d, chart_x0, py(wave_from), chart_x1, WAVE_LINE)
        d.text((chart_x1 - 8 - f_small.getlength(wave_lab), py(wave_from) - 32),
               wave_lab, font=f_small, fill=MUTED)
    # 支撑/阻力虚线（红）
    level_lab = (f"支撑 {fmt_num(level)}" if is_long else f"阻力 {fmt_num(level)}")
    if level_off is None:
        draw_dashed(d, chart_x0, py(level), chart_x1, RED)
        d.text((chart_x1 - 8 - f_small.getlength(level_lab), py(level) - 30),
               level_lab, font=f_small, fill=RED)
    elif level_off == "above":
        draw_dashed(d, chart_x0, chart_top + 4, chart_x1, RED)
        lab = level_lab + "（图外）"
        d.text((chart_x1 - 8 - f_small.getlength(lab), chart_top + 10),
               lab, font=f_small, fill=RED)
    else:
        draw_dashed(d, chart_x0, chart_top + chart_h - 4, chart_x1, RED)
        lab = level_lab + "（图外）"
        d.text((chart_x1 - 8 - f_small.getlength(lab),
                chart_top + chart_h - 34), lab, font=f_small, fill=RED)

    # K 线 + 成交量
    times = [c[0] for c in candles]
    for i, (t, o, h, l, c, v) in enumerate(candles):
        cx = chart_x0 + slot * i + slot / 2
        up = c >= o
        col = GREEN if up else RED
        d.line([(cx, py(h)), (cx, py(l))], fill=col, width=2)
        y1, y2 = py(max(o, c)), py(min(o, c))
        if abs(y2 - y1) < 2:
            y2 = y1 + 2
        d.rectangle([cx - body_w / 2, y1, cx + body_w / 2, y2], fill=col)
        vh = v / vmax * vol_h
        d.rectangle([cx - body_w / 2, vol_top + vol_h - vh,
                     cx + body_w / 2, vol_top + vol_h], fill=col)

    # 极值蓝点：做多为低点（标注在点下方），做空为高点（标注在点上方）
    if p["extreme_time"] in times:
        ei = times.index(p["extreme_time"])
    else:
        ei = min(range(n), key=lambda i: candles[i][3]) if is_long else \
            max(range(n), key=lambda i: candles[i][2])
        warnings.append(f"极值时间 {p['extreme_time']} 不在 K 线窗内，蓝点按窗内极值画")
    ecx = chart_x0 + slot * ei + slot / 2
    ey = py(extreme)
    d.ellipse([ecx - 7, ey - 7, ecx + 7, ey + 7], fill=BLUE,
              outline=(255, 255, 255), width=2)
    ext_lab = (f"低点 {fmt_num(extreme)}（{p['extreme_time']}）" if is_long
               else f"高点 {fmt_num(extreme)}（{p['extreme_time']}）")
    if is_long:
        d.text((ecx - 150, ey + 14), ext_lab, font=f_small, fill=BLUE)
    else:
        d.text((ecx - 150, ey - 40), ext_lab, font=f_small, fill=BLUE)

    # 确认根金框
    if p["confirm_time"] in times:
        ci = times.index(p["confirm_time"])
        _, co, _, _, cc, _ = candles[ci]
        cy1, cy2 = py(max(co, cc)), py(min(co, cc))
        ccx = chart_x0 + slot * ci + slot / 2
        d.rectangle([ccx - body_w / 2 - 5, cy1 - 5,
                     ccx + body_w / 2 + 5, cy2 + 5], outline=GOLD, width=3)
    else:
        warnings.append(f"确认根时间 {p['confirm_time']} 不在 K 线窗内，未画金框")

    for i in range(0, n, 4):
        cx = chart_x0 + slot * i + slot / 2
        d.text((cx - 26, time_y), times[i], font=f_tiny, fill=MUTED)

    # ---- 输出 ----
    os.makedirs(OUT_DIR, exist_ok=True)
    if args.out:
        out_path = os.path.expanduser(args.out)
    else:
        safe_sym = "".join(ch if ch.isalnum() else "_" for ch in p["symbol"])
        tag = p["trigger_time"].replace("-", "").replace(" ", "-").replace(":", "")
        out_path = os.path.join(OUT_DIR, f"{safe_sym}_{tag}.png")
    img.save(out_path)
    print(json.dumps({"ok": True, "path": out_path, "text": text,
                      "candles": n, "source": source, "warnings": warnings},
                     ensure_ascii=False))


if __name__ == "__main__":
    main()
