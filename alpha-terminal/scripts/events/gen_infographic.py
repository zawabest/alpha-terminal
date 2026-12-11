# 规范模板（统一库）：EVT 事件日历信息图生成器。来源：hidden_files/events/2026-12-08/gen_infographic.py（最新版）。
# 用法：每轮复制本文件到本轮归档目录 hidden_files/events/<YYYY-MM-DD>/gen_infographic.py，替换数据/日期与 BASE/OUT 路径为本轮后运行；
# 不要从上一轮目录复制。模板本身有改动时，同步更新本文件并提交。
#!/usr/bin/env python3
# 规范模板（统一库）：EVT 事件日历信息图生成器。来源：hidden_files/events/2026-12-04/gen_infographic.py（最新版）。
# 用法：每轮复制本文件到本轮归档目录 hidden_files/events/<YYYY-MM-DD>/gen_infographic.py，替换数据/日期与 BASE/OUT 路径为本轮后运行；
# 不要从上一轮目录复制。模板本身有改动时，同步更新本文件并提交。
"""EVT infographic generator - 2026-11-07 v2 red-only edition.
Reads events.md table rows (RED ONLY since 2026-11-06 user decision).
yellow rows dropped from the table, full 26-row version archived as
events_all_20261106.md), renders one dark card table grouped by date
(one section header per day). Within each day, published rows (focus
contains '实际') come first, then unpublished rows - green and non-green
never interleave inside a day. Published rows get a GREEN background tint
(the green itself is the progress marker, so today gets NO separate
highlight); their last column writes out the result data AND a direction
line mapping bullish/bearish one-to-one onto each asset in the assets
column (e.g. "方向：美股利空；2Y利空"). Unpublished rows get an EXPECTED
direction line ("预计：...") in the same one-to-one mapping, based on the
consensus / current trajectory as stated in the table: nonfarm consensus
is soft (cooling) -> stocks/2Y bullish; CPI nowcast re-accelerates ->
all-assets/2Y bearish; US-Iran trajectory leans talks over strike, Hormuz
reopen offered -> oil/gold bearish (risk premium fading). No per-row left
accent bar: importance is shown only by the red dot. Token-aware wrap:
ASCII alnum runs (incl. fullwidth ＄) kept whole; CJK single chars. Band
left edge >= MARGIN+18, right <= W-MARGIN-6.
2026-11-11 user decision: the undated/ongoing row (date cell
'日期待定/持续', e.g. US-Iran war / Hormuz) keeps only its LATEST
update (first dated 'MM-DD 更新：' segment) on the infographic; the
full rolling log stays in events.md only.
2026-11-11 user decision: group header leads with the WEEKDAY,
emphasized (larger bold), then the date (e.g. '周二 11-10'), so the
weekday is what the eye catches first.
"""
import re
from collections import OrderedDict
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont, ImageFilter, ImageChops

BASE = Path('/home/hatch/workspace/goals/goal/hidden_files/events/2026-12-11')
SRC = BASE / 'events.md'
OUT_V = BASE / 'infographic_20261211_v11.png'
OUT_C = BASE / 'infographic.png'
REG = '/home/hatch/.fonts/static/NotoSansSC-Regular.otf'
BOLD = '/home/hatch/.fonts/static/NotoSansSC-Bold.otf'
W = 2560
MARGIN = 40
CW = W - MARGIN * 2

def font(size, bold=False):
    return ImageFont.truetype(BOLD if bold else REG, size)

# v10 纯黑背景（2026-12-10 用户定版：用户不喜欢蓝底）：背景定为纯黑 #000000，
# 不做渐变、不留任何蓝色 tint；左上冷蓝光晕已去掉，右下暖金光晕保留；
# 色带用白色渐变罩 + 顶部内高光；语义色按 settled tokens。
# PIL 注意：paste(…, mask) 会忽略图块自身的 alpha，玻璃罩必须用
# putalpha + alpha_composite；半透明描边/高光须画在透明 overlay 层上再合成。
BG_TOP = (0, 0, 0); BG_BOT = (0, 0, 0)  # v10 纯黑背景（用户不喜欢蓝底）
TEXT = (235, 242, 251); MUTED = (165, 184, 209)
RED = (248, 113, 113); YELLOW = (250, 204, 21)
GREEN = (74, 222, 128)
GREEN_TOP = (22, 90, 58); GREEN_BOT = (15, 58, 38)
HDR_TOP = (29, 29, 29); HDR_BOT = (21, 21, 21)  # v10 中性灰（原值带蓝 tint，已去蓝；亮度不变）
SEP = (51, 51, 51)            # 行分隔线（v10 中性灰去蓝；亮度不变）
HDR_SEP = (63, 63, 63)        # 表头条底边（v10 中性灰去蓝；亮度不变）
MOD = {'A': (76, 195, 255), 'B': (45, 212, 191), 'C': (167, 139, 250),
       'D': (245, 185, 66), 'E': (249, 115, 22), 'F': (248, 113, 113),
       'G': (74, 222, 128)}
MOD_NAME = {'A': '央行', 'B': '宏观', 'C': '财报', 'D': '美债',
            'E': '加密', 'F': '地缘', 'G': '交易日历'}

def _vgrad_l(w, h, top_a, bot_a):
    g = Image.new("L", (1, h))
    g.putdata([int(top_a + (bot_a - top_a) * y / max(h - 1, 1)) for y in range(h)])
    return g.resize((w, h))

def _glow(base, cx, cy, rw, rh, color, alpha):
    layer = Image.new("RGBA", base.size, (0, 0, 0, 0))
    ImageDraw.Draw(layer).ellipse([cx - rw, cy - rh, cx + rw, cy + rh], fill=color + (alpha,))
    base.alpha_composite(layer.filter(ImageFilter.GaussianBlur(160)))

def _band(base, box, top_a=20, bot_a=8):
    """全宽色带玻璃罩：白色纵向渐变（顶亮底暗），方角。"""
    x0, y0, x1, y1 = box
    w, h = x1 - x0, y1 - y0
    layer = Image.new("RGBA", (w, h), (255, 255, 255, 255))
    layer.putalpha(_vgrad_l(w, h, top_a, bot_a))
    base.alpha_composite(layer, (x0, y0))

def _green_band(base, box):
    """已公布行：绿色纵向渐变底 + 白色玻璃罩。"""
    x0, y0, x1, y1 = box
    w, h = x1 - x0, y1 - y0
    g = Image.new("RGBA", (1, h))
    g.putdata([tuple(int(GREEN_TOP[i] + (GREEN_BOT[i] - GREEN_TOP[i]) * y / max(h - 1, 1))
                     for i in range(3)) + (255,) for y in range(h)])
    base.alpha_composite(g.resize((w, h)), (x0, y0))
    _band(base, box, top_a=14, bot_a=4)

def _glass_card(base, box, radius):
    """圆角玻璃卡（标题栏）：白渐变罩，描边与高光由调用方在 overlay 上画。"""
    x0, y0, x1, y1 = box
    w, h = x1 - x0, y1 - y0
    mask = Image.new("L", (w, h), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, w - 1, h - 1], radius=radius, fill=255)
    alpha = ImageChops.multiply(_vgrad_l(w, h, 22, 8), mask)
    layer = Image.new("RGBA", (w, h), (255, 255, 255, 255))
    layer.putalpha(alpha)
    base.alpha_composite(layer, (x0, y0))

TOKEN = re.compile(r'[A-Za-z0-9＄]+(?:[.,\-/%][A-Za-z0-9＄]+)*')

def tokens(s):
    out = []
    i = 0
    for m in TOKEN.finditer(s):
        for ch in s[i:m.start()]:
            out.append(ch)
        out.append(m.group(0))
        i = m.end()
    for ch in s[i:]:
        out.append(ch)
    return out

def unit(tok, fs):
    u = 0.0
    for ch in tok:
        u += 1.0 if ord(ch) > 0x2E7F else 0.55
    return u

def wrap(text, max_units, fs):
    lines, cur, cur_u = [], '', 0.0
    for tok in tokens(text):
        tu = unit(tok, fs)
        if cur and cur_u + tu > max_units:
            lines.append(cur); cur, cur_u = '', 0.0
        cur += tok; cur_u += tu
    if cur:
        lines.append(cur)
    return lines or ['']

rows = []
for line in SRC.read_text(encoding='utf-8').splitlines():
    if not line.startswith('|'):
        continue
    cells = [c.strip() for c in line.strip().strip('|').split('|')]
    if len(cells) < 7 or cells[0].startswith('---') or cells[0] == '日期（星期）':
        continue
    cells = [c.replace('**', '') for c in cells]
    rows.append(cells)
assert rows, 'no rows parsed'
assert all(c[5] == '🔴' for c in rows), 'non-red row present'

# group by date, preserving first-seen order; within each day, published
# rows first (stable partition, file order kept inside each part)
groups = OrderedDict()
for c in rows:
    groups.setdefault(c[0], []).append(c)
for gdate in groups:
    grows = groups[gdate]
    groups[gdate] = [c for c in grows if '实际' in c[6]] + [c for c in grows if '实际' not in c[6]]

published = [c for c in rows if '实际' in c[6]]

# Per-asset direction for each published row. Direction = price direction
# of that asset. Basis (Nov-2026 hike-pricing regime): hotter data = more
# hawkish = bearish for stocks/bonds (yields up, prices down); a hike
# supports its currency; earnings judged by market reaction + guidance,
# not the headline beat. The asset list must match the row's assets column
# one-to-one (checked below).
DIRECTIONS = [
    ('ISM 制造业', [('美股', '利空'), ('2Y', '利空')]),
    ('JOLTS', [('美股', '利空'), ('2Y', '利空')]),
    ('众议院闭门作证', [('NVDA', '利多'), ('AI股', '利多')]),
    ('BAAJA', [('美股', '利多'), ('电力股', '利多')]),
    ('Marvell', [('MRVL', '利空'), ('AI股', '利空')]),
    ('ADP', [('美股', '利多'), ('2Y', '利多')]),
    ('Salesforce', [('CRM', '利空'), ('软件股', '利空')]),
    ('ISM 服务业', [('美股', '利空'), ('2Y', '利空')]),
    ('参议院银行委员会', [('NVDA', '中性'), ('AI股', '中性')]),
    ('非农', [('美股', '利多'), ('2Y', '利多')]),
    ('密歇根', [('美股', '利多'), ('消费股', '利多')]),
    ('23/5', [('美股', '中性'), ('ETF', '中性')]),
    ('3 年期国债', [('美债', '利多'), ('美股', '利多')]),
    ('FERC', [('电力股', '利多'), ('数据中心', '利空')]),
    ('10 年期国债', [('美债', '利多'), ('美股', '利多')]),
    ('SPCX', [('SPCX', '利多'), ('美股', '中性')]),
    ('FOMC', [('美股', '利多'), ('2Y', '利空')]),
    ('Broadcom', [('AVGO', '利多'), ('AI股', '利多')]),
    ('Adobe', [('ADBE', '利空'), ('软件股', '利空')]),
    ('DRAM', [('MU', '利多'), ('内存股', '利多')]),
    ('Ciena', [('CIEN', '利空'), ('光通信股', '利空')]),
    ('30 年期国债', [('美债', '利空'), ('美股', '中性')]),
    ('ERCOT', [('电力股', '利多'), ('数据中心', '利多')]),
    ('CPI', [('美股', '利空'), ('2Y', '利空')]),
    ('台积电', [('TSM', '利多'), ('AI股', '利多')]),
    ('Costco', [('COST', '利多'), ('消费股', '利多')]),
    ('Colossus', [('电力股', '利多'), ('数据中心', '利多')]),
]

# Expected (not yet published) direction, one-to-one onto assets, based on
# the consensus / current trajectory stated in the table (see docstring).
# 2026-12-10 round (Thu, window unchanged 12-07 ~ 12-18): 4 rows newly
# published (FOMC, Broadcom, Adobe, DRAM) -> moved to DIRECTIONS.
# FOMC: +25bp to 4.00-4.25%, unanimous 12-0; 2027 median dot 4.6% (Sep
# 4.1%), 9 see two more hikes / 8 see three / 1 sees two cuts; 2027 core
# PCE 2.7% (Sep 2.5%), inflation back to target only in 2029; Jan hike
# priced ~76%; S&P dipped ~1% then closed higher, dollar gave back gains
# -> stocks bullish (actual close), 2Y bearish (hawkish front-end repricing).
# Broadcom: Q4 rev $35.44bn (+97%, cons ~$34.89bn), adj EPS $3.91 (cons
# ~$3.83); AI semi $22.3bn (+245%, above Sep guide $21.7bn); Q1 FY27 guide
# ~$38.7bn (cons ~$36.98bn); dividend +11% to $0.72; AH +~4.3% -> bullish.
# Adobe: Q4 rev $6.87bn (+11%, cons ~$6.83bn), adj EPS $6.38 (cons ~$6.33)
# but FY27 guide $27.9-28.1bn vs cons ~$29.05bn; AH -~5.7% -> bearish.
# DRAM: Samsung filed its answer on 12-07 (Doc 75), denying coordination,
# calling the 2023 output cut an independent business decision; SK hynix
# and Micron answers not yet publicly seen; case mgmt conf 2027-01-12.
# Denial removes near-term admission risk -> MU/memory bullish.
# Colossus 3 hearing began 05:00 Beijing as scheduled; outcome not yet
# published as of this round -> stays expected, fill next round.
# US-Iran 12-10 update: Brent settled 12-09 $89.70 (-1.05%, 2-wk+ low),
# WTI $82.01; EIA crude +2.4mb to 424.6mb (exp +1.3mb); Nakilat confirmed
# the 12-07 Hormuz LNG carrier as its Q-Max Umm Slal, Qatar MFA formally
# blamed Iran 12-08; Houthis hit Riyadh Kingdom Tower (13 hurt) 12-09 and
# Khamis Mushait gas facility 12-08; US Treasury sanctioned shadow fleet
# 12-08; IRGC claims 3-4 more tankers hit mines (unverified); CENTCOM hit
# Angola-flagged Fogas 12-07; Goldman: Nov Gulf exports 88% of 2025 avg.
# All other directions unchanged.
# 2026-12-11 round (Fri, window unchanged 12-07 ~ 12-18): 7 rows newly
# published (CPI, TSM, Ciena, ERCOT, Colossus 3, 30Y auction, Costco)
# -> moved to DIRECTIONS; 'SpaceX' key renamed to 'SPCX' so the Colossus
# row (event name also contains 'SpaceX') matches exactly one key.
# CPI: headline -0.1% MoM (exp -0.1%), core +0.2% MoM (exp +0.2%, unrounded
# +0.245%), YoY 3.7% / core 2.9% (Sep core 2.6%); in line but core YoY
# accelerated on top of the hawkish Dec hike signal -> S&P -2.91% to
# 7046.57, Nasdaq -3.03%, Dow -3.13%, VIX 26.28, DXY 105.73 -> bearish.
# TSM: Nov rev NT$561.91bn (+63.5% YoY, -4.3% MoM), record November,
# 2nd-highest month ever; Jan-Nov NT$5,047.52bn (+45.3%); Oct+Nov on Q4
# guide midpoint pace -> bullish.
# Ciena: Q4 rev $1.80bn (+33%, cons ~$1.76bn) but adj EPS $1.89 missed
# cons $2.05-2.08; adj GM 41.5% (inventory charge -3.4pp); FY27 guide
# ~$8.6bn raised, backlog record $10.9bn, new $5bn buyback; shares -11.6%
# -> bearish (earnings judged by reaction + guidance, not headline beat).
# 30Y: high yield 5.300% (prev 5.441%, WI 5.288-5.289%, tail ~1.1bp),
# BTC 2.57 (prev 2.36, 12m avg 2.44), indirects 70.8%; small tail, yield
# ticked up to ~5.298% after -> bonds bearish, stocks neutral.
# Costco: Q1 net sales $74.36bn (+12.7%), total rev $75.77bn, diluted EPS
# $5.66 (incl $0.73 one-offs; ex-items ~$4.93 vs cons ~$4.89-4.92);
# comps +11.0% (US +12.2%), ex-gas/FX +7.7%, digital +19.6%; AH +~0.25%
# -> bullish.
# Colossus 3: Cochise P&Z voted 7-2 late Dec 9 to approve the ~$50bn,
# 6GW campus special use permit (13 staff conditions + net-zero water,
# no evaporative spray cooling); still needs Board of Supervisors +
# Arizona Corp Commission; 15-day appeal window -> bullish.
# ERCOT: Batch Zero audit filed 12-10 (PUCT 59142): 234 of 252 loads
# (155,555 MW) eligible, 18 (11,237 MW) disqualified; community report
# ~56,000 data points from 400+ facilities; PUCT reviews 12-17, study
# resumes Jan -> bullish (process moving, most cleared).
# US-Iran 12-11 update: IRGC claims 2 more tankers exploded + 1 mine hit
# (unverified); US pressing owners to accept more risk; Brent ~$89.6-90.1
# (settlement prints differ), WTI ~$81.4-81.9; EIA sees 2027 Brent avg
# ~$85; Hormuz transits ~50% of pre-war (carried).
EXPECTED_DIRECTIONS = [
    ('罗素', [('美股', '中性')]),
    ('PJM 2029/30', [('电力股', '利多'), ('数据中心', '利空')]),
    ('Warren', [('NVDA', '中性'), ('AI股', '中性')]),
    ('PPI', [('美股', '利空'), ('2Y', '利空')]),
    ('Anthropic', [('AI股', '利空'), ('美股', '利空')]),
    ('零售销售', [('美股', '利多'), ('消费股', '利多')]),
    ('LPSC', [('电力股', '利多'), ('数据中心', '利多')]),
    ('欧洲央行', [('欧元', '中性'), ('美股', '中性')]),
    ('新屋开工', [('美股', '中性'), ('住房股', '中性')]),
    ('Lutnick', [('NVDA', '中性'), ('AI股', '中性')]),
    ('耐克', [('NKE', '中性'), ('消费股', '中性')]),
    ('美光', [('MU', '利多'), ('内存股', '利多')]),
    ('日本央行', [('日元', '利多'), ('美股', '利空')]),
    ('四巫日', [('美股', '中性')]),
    ('Oracle', [('ORCL', '中性'), ('AI股', '中性')]),
    ('密歇根', [('美股', '利多'), ('消费股', '利多')]),
    ('美-伊', [('油价', '利多'), ('黄金', '利多')]),
    ('美俄乌', [('油价', '利空'), ('黄金', '利空')]),
]

def norm(s):
    return s.replace(' ', '').replace('　', '')

def dirs_for(c, table):
    hits = [pairs for key, pairs in table if key in c[3]]
    assert len(hits) == 1, f'no unique direction for row: {c[3]}'
    pairs = hits[0]
    assets = [a.strip() for a in c[4].split('、')]
    assert [norm(a) for a, _ in pairs] == [norm(a) for a in assets], \
        f'direction/assets mismatch for {c[3]}: {pairs} vs {assets}'
    return pairs

def direction_line(c):
    return '方向：' + '；'.join(f'{a}{d}' for a, d in dirs_for(c, DIRECTIONS))

def expected_line(c):
    return '预计：' + '；'.join(f'{a}{d}' for a, d in dirs_for(c, EXPECTED_DIRECTIONS))

# columns (no date column; date lives in the group header):
# time | module | event | assets | dot | focus
COLS = [320, 160, 520, 260, 56]
FOCUS_W = CW - sum(COLS) - 12 * 6
FS = 22; LH = 32
HDR_FS = 23

def wl(txt, px):
    return wrap(txt.replace('$', '＄'), px / FS, FS)

UPDATE_MARK = re.compile(r'\d{2}-\d{2} 更新：')

def latest_update_only(text):
    """日期待定/持续行（2026-11-11 用户定版）：图上只留最新一条更新
    （第一个 dated 更新段），完整滚动日志只留在 events.md。"""
    marks = list(UPDATE_MARK.finditer(text))
    if len(marks) > 1:
        return text[:marks[1].start()].rstrip()
    return text

# measure heights per row; focus cell is a list of (line, font, fill)
group_data = []
for gdate, grows in groups.items():
    gd = {'date': gdate, 'rows': []}
    for c in grows:
        is_pub = '实际' in c[6]
        rl = {
            'time': wl(c[1], COLS[0] - 16),
            'event': wl(c[3], COLS[2] - 16),
            'assets': wl(c[4], COLS[3] - 16),
        }
        if is_pub:
            data_lines = wl(c[6], FOCUS_W - 16)
            dir_lines = wl(direction_line(c), FOCUS_W - 16)
            focus_parts = ([(ln, 'cell', TEXT) for ln in data_lines]
                           + [(ln, 'dir', GREEN) for ln in dir_lines])
        else:
            focus_txt = latest_update_only(c[6]) if '待定' in c[0] else c[6]
            focus_parts = ([(ln, 'cell', TEXT) for ln in wl(focus_txt, FOCUS_W - 16)]
                           + [(ln, 'exp', YELLOW) for ln in wl(expected_line(c), FOCUS_W - 16)])
        rl['focus_parts'] = focus_parts
        rh = max(len(rl['time']), len(rl['event']),
                 len(rl['assets']), len(focus_parts)) * LH + 24
        gd['rows'].append((c, rl, rh, is_pub))
    group_data.append(gd)

TITLE_H = 170
HDR_H = 54
GROUP_H = 58
GROUP_GAP = 18
FOOT_H = 80
img_h = (MARGIN + TITLE_H + 24 + HDR_H
     + sum(GROUP_H + sum(r[2] for r in gd['rows']) for gd in group_data)
     + GROUP_GAP * (len(group_data) - 1)
     + 40 + FOOT_H + MARGIN)
H = img_h
base = Image.new('RGBA', (W, H), (0, 0, 0, 255))
_bg = Image.new('RGBA', (1, H))
_bg.putdata([tuple(int(BG_TOP[i] + (BG_BOT[i] - BG_TOP[i]) * y / (H - 1)) for i in range(3)) + (255,)
             for y in range(H)])
base.alpha_composite(_bg.resize((W, H)))
_glow(base, 2100, H - 200, 700, 420, (180, 130, 40), 10)  # 右下暖金光晕保留；顶部冷蓝光晕已去掉（v10 用户不喜欢蓝底）
d = ImageDraw.Draw(base)
hl_lines = []  # 顶部内高光线 (x0, y, x1)，循环后统一画在 overlay 上
f_title = font(54, True); f_sub = font(26); f_hdr = font(HDR_FS, True)
f_cell = font(FS); f_dir = font(FS, True); f_exp = font(FS, True); f_small = font(21); f_group = font(26, True)
FONTS = {'cell': f_cell, 'dir': f_dir, 'exp': f_exp}

y = MARGIN
_glass_card(base, (MARGIN, y, W - MARGIN, y + TITLE_H), 16)
hl_lines.append((MARGIN + 16, y + 1, W - MARGIN - 16))
# 2026-11-07 用户要求：标题栏左侧蓝色竖线去掉（原 MARGIN+14 宽蓝条已删）
d.text((MARGIN + 40, y + 26), '投研终端｜事件日历', font=f_title, fill=TEXT)
d.text((MARGIN + 40, y + 102), '本周一至下周五红色重要事件 · 按天分组  ｜  执行：北京时间 2026-12-11 07:46  ｜  窗口：2026-12-07 ~ 2026-12-18  ｜  日期与时间均为北京时间',
       font=f_sub, fill=MUTED)
y += TITLE_H + 24
# column header band: left edge MARGIN+18, right W-MARGIN-6
_hdr = Image.new('RGBA', (1, HDR_H))
_hdr.putdata([tuple(int(HDR_TOP[i] + (HDR_BOT[i] - HDR_TOP[i]) * yy / max(HDR_H - 1, 1))
                    for i in range(3)) + (255,) for yy in range(HDR_H)])
base.alpha_composite(_hdr.resize((W - MARGIN - 6 - (MARGIN + 18), HDR_H)), (MARGIN + 18, y))
d.line([(MARGIN + 18, y + HDR_H - 1), (W - MARGIN - 6, y + HDR_H - 1)], fill=HDR_SEP, width=1)
x = MARGIN + 18
headers = ['北京时间', '模块', '事件', '涉及资产', '', '关注点 / 预期']
for i, htxt in enumerate(headers):
    wcol = COLS[i] if i < 5 else FOCUS_W
    d.text((x + 8, y + 12), htxt, font=f_hdr, fill=TEXT)
    x += wcol + 12
y += HDR_H
for gi, gd in enumerate(group_data):
    if gi > 0:
        y += GROUP_GAP
    n = len(gd['rows'])
    p = sum(1 for r in gd['rows'] if r[3])
    _band(base, (MARGIN + 18, y, W - MARGIN - 6, y + GROUP_H), top_a=26, bot_a=12)
    hl_lines.append((MARGIN + 18, y + 1, W - MARGIN - 6))
    # 2026-11-11 用户定版：组头先标周几（重点标出，大号加粗），再标日期；
    # 无周几的组（如日期待定/持续）保持原样。已公布项数用绿色标出。
    m_wd = re.search(r'（(周[一二三四五六日])）', gd['date'])
    if m_wd:
        wd = m_wd.group(1)
        rest = f"{gd['date'][:m_wd.start()]} · {n} 项"
        f_wd = font(34, True)
        x0 = MARGIN + 18 + 16
        d.text((x0, y + 7), wd, font=f_wd, fill=TEXT)
        x1 = x0 + d.textlength(wd, font=f_wd) + 16
        d.text((x1, y + 13), rest, font=f_group, fill=TEXT)
        if p:
            x2 = x1 + d.textlength(rest, font=f_group)
            d.text((x2, y + 13), f" · 已公布 {p} 项", font=f_group, fill=GREEN)
    else:
        base_lbl = f"{gd['date']} · {n} 项"
        d.text((MARGIN + 18 + 16, y + 13), base_lbl, font=f_group, fill=TEXT)
        if p:
            x2 = MARGIN + 18 + 16 + d.textlength(base_lbl, font=f_group)
            d.text((x2, y + 13), f" · 已公布 {p} 项", font=f_group, fill=GREEN)
    y += GROUP_H
    for idx, (c, rl, rh, is_pub) in enumerate(gd['rows']):
        accent = RED if c[5] == '🔴' else YELLOW
        # published rows: green glass tint; others keep zebra glass.
        # No per-row left accent bar (user: unnecessary; dot shows importance).
        if is_pub:
            _green_band(base, (MARGIN + 18, y, W - MARGIN - 6, y + rh))
            hl_lines.append((MARGIN + 18, y + 1, W - MARGIN - 6))
        elif idx % 2 == 0:
            _band(base, (MARGIN + 18, y, W - MARGIN - 6, y + rh), top_a=16, bot_a=6)
        else:
            _band(base, (MARGIN + 18, y, W - MARGIN - 6, y + rh), top_a=8, bot_a=3)
        mod = c[2].split()[0]
        mc = MOD.get(mod, MUTED)
        x = MARGIN + 18
        col_vals = [(rl['time'], f_cell, TEXT), (None, None, TEXT),
                    (rl['event'], f_cell, TEXT), (rl['assets'], f_cell, TEXT),
                    (None, None, TEXT), (None, None, TEXT)]
        for i, (lines, fnt, fill) in enumerate(col_vals):
            wcol = COLS[i] if i < 5 else FOCUS_W
            if i == 1:
                d.rounded_rectangle([x + 8, y + 10, x + wcol - 8, y + 44], radius=8, fill=mc)
                d.text((x + 8, y + 11), f' {mod} {MOD_NAME.get(mod, "")}', font=font(21, True), fill=(9, 15, 27))
            elif i == 4:
                d.ellipse([x + 12, y + 12, x + 36, y + 36], fill=accent)
            elif i == 5:
                for j, (ln, fk, lfill) in enumerate(rl['focus_parts']):
                    d.text((x + 8, y + 12 + j * LH), ln, font=FONTS[fk], fill=lfill)
            else:
                for j, ln in enumerate(lines):
                    d.text((x + 8, y + 12 + j * LH), ln, font=fnt, fill=fill)
            x += wcol + 12
        d.line([MARGIN + 18, y + rh, W - MARGIN - 6, y + rh], fill=SEP, width=1)
        y += rh
y += 24
# overlay：标题卡描边 + 组头/已公布行的顶部内高光（半透明须经 overlay 合成）
ov = Image.new('RGBA', (W, H), (0, 0, 0, 0))
od = ImageDraw.Draw(ov)
od.rounded_rectangle([MARGIN, MARGIN, W - MARGIN, MARGIN + TITLE_H], radius=16,
                     outline=(255, 255, 255, 38), width=1)
for (hx0, hy, hx1) in hl_lines:
    od.line([(hx0, hy), (hx1, hy)], fill=(255, 255, 255, 60), width=1)
base.alpha_composite(ov)
img = base.convert('RGB')
d = ImageDraw.Draw(img)
foot_txt = (f'绿色底纹 = 已公布（共 {len(published)} 项），组内已公布排前面；已公布行标实际结果方向，未公布行标预计方向（均按涉及资产一一对应）  ｜  表内只收红色高重要度事件'
            if published else
            '本轮无已公布项；未公布行标预计方向（均按涉及资产一一对应）  ｜  表内只收红色高重要度事件')
d.text((MARGIN + 18, y + 8), foot_txt, font=f_small, fill=MUTED)
img.save(OUT_V); img.save(OUT_C)
print(f'rows={len(rows)} groups={len(group_data)} published={len(published)} size={img.size} -> {OUT_V}')
for gd in group_data:
    order = ['PUB' if r[3] else '   ' for r in gd['rows']]
    print(f"  {gd['date']}: {len(gd['rows'])} rows, published={sum(1 for r in gd['rows'] if r[3])}, order={order}")
    for (c, rl, rh, is_pub) in gd['rows']:
        if is_pub:
            print(f"    PUB {c[3][:18]} -> {direction_line(c)}")
        else:
            print(f"    EXP {c[3][:18]} -> {expected_line(c)}")
