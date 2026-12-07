# 规范模板（统一库）：EVT 事件日历信息图生成器。来源：hidden_files/events/2026-12-05/gen_infographic.py（最新版）。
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
from PIL import Image, ImageDraw, ImageFont

BASE = Path('/home/hatch/workspace/goals/goal/hidden_files/events/2026-12-05')
SRC = BASE / 'events.md'
OUT_V = BASE / 'infographic_20261205_v2.png'
OUT_C = BASE / 'infographic.png'
FONT = '/home/hatch/.fonts/NotoSansSC.ttf'
W = 2560
MARGIN = 40
CW = W - MARGIN * 2

def font(size, bold=False):
    f = ImageFont.truetype(FONT, size)
    try:
        f.set_variation_by_name('Bold' if bold else 'Medium')
    except Exception:
        pass
    return f

BG = (9, 15, 27); CARD = (21, 33, 55); BORDER = (46, 68, 102)
TEXT = (235, 242, 251); MUTED = (165, 184, 209)
RED = (248, 113, 113); YELLOW = (250, 204, 21)
GREEN = (74, 222, 128)
GREEN_BG = (18, 64, 42)
GROUP_BG = (30, 48, 78)
MOD = {'A': (76, 195, 255), 'B': (45, 212, 191), 'C': (167, 139, 250),
       'D': (245, 185, 66), 'E': (249, 115, 22), 'F': (248, 113, 113),
       'G': (74, 222, 128)}
MOD_NAME = {'A': '央行', 'B': '宏观', 'C': '财报', 'D': '美债',
            'E': '加密', 'F': '地缘', 'G': '交易日历'}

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
]

# Expected (not yet published) direction, one-to-one onto assets, based on
# the consensus / current trajectory stated in the table (see docstring).
# 2026-12-07 round (MONDAY window shift: 12-07 ~ 12-18): 11 published rows
# (12-01..12-06) drop out of the window; 14 rows carried verbatim
# (12-07..12-11); 15 new tail rows added. New rows and their expected
# directions: FERC ruling on PJM-auction halt (by 12-08; base case
# complaint rejected, auction opens on cap -> power bullish, data
# centers bearish, same as PJM); SpaceX Colossus 3 county vote 12-09
# (conditional approval likely -> power + data centers bullish);
# Ciena Q4 12-10 pre-open (optical demand strong -> bullish);
# Huang reply to Warren/Wyden due 12-14 (no new bombshell expected ->
# neutral); PPI Nov 12-15 (Oct core +0.5% still hot -> bearish);
# Anthropic ~303m-share lockup expiry 12-15 (supply overhang -> AI
# stocks / stocks bearish); retail sales Nov 12-16 (resilient
# consumption -> bullish); LPSC vote 12-16 (approval likely ->
# power + data centers bullish); ECB decision 12-17 (hold expected ->
# neutral); housing starts Nov 12-17 (no consensus call -> neutral);
# Lutnick Senate testimony 12-17 (no new bombshell expected ->
# neutral); Micron Q1 12-18 Beijing (HBM boom, guidance strong ->
# bullish); Nike Q2 12-18 Beijing (weak consensus, low bar ->
# neutral); BoJ decision 12-18 (25bp hike near-certain, priced in;
# hike supports yen, carry-unwind risk for US stocks -> yen bullish,
# US stocks bearish); Dec quad witching 12-18 (mechanical expiry ->
# neutral). 23/5 launch row (first overnight session Mon 12-07
# 10:00 Beijing) stays neutral (market-structure event, no price
# call). US-Iran 12-07 update: Houthi missile hit Farasan pier Sun
# (limited damage, no injuries; coalition says Farasan power-station
# attack thwarted, unverified); UKMTO separate anchor incident off
# Fujairah Sat; Brent no Sunday settlement, ~$91-92 (Dec 4 $91.63,
# week ~-4%), WTI ~$83.15; Hormuz flows ~53% of prewar -> oil/gold
# bullish expected (unchanged). Ukraine 12-07 update: Abu Dhabi
# trilateral talks ended without breakthrough; Medinsky reaffirmed
# full territorial claims, proposed bilateral non-aggression pacts
# with select NATO states; Russia struck Ukrainian energy grid
# overnight Dec 5-6 (160+ drones/missiles, hundreds of thousands
# without power in Dnipropetrovsk/Kharkiv); Volker warned against
# letting talks drift from ceasefire to European security
# architecture; next round still undated -> oil/gold bearish
# expected (unchanged). Weekend Dec 5-6: no US releases scheduled;
# Fed blackout in effect to Dec 10. All other directions unchanged.
EXPECTED_DIRECTIONS = [
    ('23/5', [('美股', '中性'), ('ETF', '中性')]),
    ('3 年期国债', [('美债', '利多'), ('美股', '利多')]),
    ('10 年期国债', [('美债', '利多'), ('美股', '利多')]),
    ('FOMC', [('美股', '利空'), ('2Y', '利空')]),
    ('Broadcom', [('AVGO', '利多'), ('AI股', '利多')]),
    ('Adobe', [('ADBE', '利多'), ('软件股', '利多')]),
    ('CPI', [('美股', '利空'), ('2Y', '利空')]),
    ('30 年期国债', [('美债', '利多'), ('美股', '利多')]),
    ('Costco', [('COST', '利多'), ('消费股', '利多')]),
    ('罗素', [('美股', '中性')]),
    ('DRAM', [('MU', '利空'), ('内存股', '利空')]),
    ('PJM 2029/30', [('电力股', '利多'), ('数据中心', '利空')]),
    ('台积电', [('TSM', '利多'), ('AI股', '利多')]),
    ('ERCOT', [('电力股', '中性'), ('数据中心', '中性')]),
    ('FERC', [('电力股', '利多'), ('数据中心', '利空')]),
    ('Colossus', [('电力股', '利多'), ('数据中心', '利多')]),
    ('Ciena', [('CIEN', '利多'), ('光通信股', '利多')]),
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
    return wrap(txt, px / FS, FS)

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
H = (MARGIN + TITLE_H + 24 + HDR_H
     + sum(GROUP_H + sum(r[2] for r in gd['rows']) for gd in group_data)
     + GROUP_GAP * (len(group_data) - 1)
     + 40 + FOOT_H + MARGIN)
img = Image.new('RGB', (W, H), BG)
d = ImageDraw.Draw(img)
f_title = font(54, True); f_sub = font(26); f_hdr = font(HDR_FS, True)
f_cell = font(FS); f_dir = font(FS, True); f_exp = font(FS, True); f_small = font(21); f_group = font(26, True)
FONTS = {'cell': f_cell, 'dir': f_dir, 'exp': f_exp}

y = MARGIN
d.rectangle([MARGIN, y, W - MARGIN, y + TITLE_H], fill=CARD, outline=BORDER, width=2)
# 2026-11-07 用户要求：标题栏左侧蓝色竖线去掉（原 MARGIN+14 宽蓝条已删）
d.text((MARGIN + 40, y + 26), '投研终端｜事件日历', font=f_title, fill=TEXT)
d.text((MARGIN + 40, y + 102), '本周一至下周五红色重要事件 · 按天分组  ｜  执行：北京时间 2026-12-05 07:46  ｜  窗口：2026-11-30 ~ 2026-12-11  ｜  日期与时间均为北京时间',
       font=f_sub, fill=MUTED)
y += TITLE_H + 24
# column header band: left edge MARGIN+18, right W-MARGIN-6
d.rectangle([MARGIN + 18, y, W - MARGIN - 6, y + HDR_H], fill=(30, 48, 78))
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
    label = f"{gd['date']} · {n} 项" + (f" · 已公布 {p} 项" if p else "")
    d.rectangle([MARGIN + 18, y, W - MARGIN - 6, y + GROUP_H], fill=GROUP_BG)
    # 2026-11-11 用户定版：组头先标周几（重点标出，大号加粗），再标日期；
    # 无周几的组（如日期待定/持续）保持原样。
    m_wd = re.search(r'（(周[一二三四五六日])）', gd['date'])
    if m_wd:
        wd = m_wd.group(1)
        rest = f"{gd['date'][:m_wd.start()]} · {n} 项" + (f" · 已公布 {p} 项" if p else "")
        f_wd = font(34, True)
        x0 = MARGIN + 18 + 16
        d.text((x0, y + 7), wd, font=f_wd, fill=TEXT)
        x1 = x0 + d.textlength(wd, font=f_wd) + 16
        d.text((x1, y + 13), rest, font=f_group, fill=TEXT)
    else:
        d.text((MARGIN + 18 + 16, y + 13), label, font=f_group, fill=TEXT)
    y += GROUP_H
    for idx, (c, rl, rh, is_pub) in enumerate(gd['rows']):
        accent = RED if c[5] == '🔴' else YELLOW
        # published rows: green background tint; others keep zebra.
        # No per-row left accent bar (user: unnecessary; dot shows importance).
        band = GREEN_BG if is_pub else ((26, 38, 62) if idx % 2 == 0 else CARD)
        d.rectangle([MARGIN + 18, y, W - MARGIN - 6, y + rh], fill=band)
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
        d.line([MARGIN + 18, y + rh, W - MARGIN - 6, y + rh], fill=BORDER, width=1)
        y += rh
y += 24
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
