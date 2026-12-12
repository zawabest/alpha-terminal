# 规范模板（统一库）：TRUMP 言论监控信息图生成器
# （2026-12-12 用户选定谷歌 Material 3 Expressive 风格，与市场雷达 gen_v11 同款色板：
# tonal surface、大圆角、表头 tonal pill chip、无蓝底）。
# 用法：复制本文件为 hidden_files/trump_monitor_asset_sentiment_v<N>.py（N 取当前最大版本号 +1），
# 把 ROWS 换成本轮新发现的条目（只列新发现的，不重复旧条），把 OUT 改成本轮新文件名（严禁覆盖旧图），运行生成 PNG。
# 不要直接运行本文件生成正式图。
import re
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont
OUT = Path('/home/hatch/workspace/goals/goal/hidden_files/trump_monitor_asset_sentiment_template.png')
FONT_REG = '/home/hatch/.fonts/static/NotoSansSC-Regular.otf'
FONT_BOLD = '/home/hatch/.fonts/static/NotoSansSC-Bold.otf'
W = 1800; MARGIN = 40
def font(size, bold=False):
    return ImageFont.truetype(FONT_BOLD if bold else FONT_REG, size)
# Material 3 tonal 色板（与 radar/gen_v11.py 一致）
BG = (20, 18, 22)            # surface #141216
CARD = (29, 27, 32)          # surfaceContainerLow #1D1B20
CARD2 = (33, 31, 38)         # surfaceContainer #211F26
BORDER = (73, 69, 79)        # outlineVariant
TEXT = (230, 225, 229)       # onSurface #E6E1E5
SEC = (202, 196, 208)        # onSurfaceVariant #CAC4D0
RED = (242, 184, 181)        # error #F2B8B5
GRN = (168, 218, 181)        # #A8DAB5
PILL_BG = (234, 221, 255)    # primaryContainer #EADDFF
PILL_FG = (74, 68, 88)       # onPrimaryContainer #4A4458
TOKEN = re.compile(r'[A-Za-z0-9]+(?:[.,\-/%][A-Za-z0-9]+)*')
def tokens(s):
    out, i = [], 0
    for m in TOKEN.finditer(s):
        for ch in s[i:m.start()]:
            out.append(ch)
        out.append(m.group(0)); i = m.end()
    for ch in s[i:]:
        out.append(ch)
    return out
def unit(tok):
    return sum(1.0 if ord(ch) > 0x2E7F else 0.55 for ch in tok)
def wrap(text, max_units):
    lines, cur, cur_u = [], '', 0.0
    for tok in tokens(text):
        tu = unit(tok)
        if cur and cur_u + tu > max_units:
            lines.append(cur); cur, cur_u = '', 0.0
        cur += tok; cur_u += tu
    if cur:
        lines.append(cur)
    return lines or ['']
COLS = [240, 620, 840]
FS = 26; LH = 38
rows = [
    ("12-04 07:06", "首封美国历史上“80 星信”（二十位四星上将／海军上将）；美军所有领导人一致认为需要立即把国防拨款拉到最高", "美股：正面"),
]
row_lines = [[wrap(r[0], (COLS[0]-16)/FS), wrap(r[1], (COLS[1]-16)/FS), wrap(r[2], (COLS[2]-16)/FS)] for r in rows]
row_h = [max(len(c) for c in rl) * LH + 24 for rl in row_lines]
TITLE_H = 96; HDR_H = 54; GAP = 8; PAD = 18
TABLE_H = PAD + HDR_H + GAP + sum(row_h) + GAP * (len(rows) - 1) + PAD
H = MARGIN + TITLE_H + 24 + TABLE_H + MARGIN
img = Image.new('RGB', (W, H), BG)
d = ImageDraw.Draw(img)
f_title = font(48, True); f_hdr = font(24, True); f_cell = font(FS)
y = MARGIN
# 标题卡：大圆角 tonal 卡 + primaryContainer 色条
d.rounded_rectangle([MARGIN, y, W-MARGIN, y+TITLE_H], radius=36, fill=CARD, outline=BORDER, width=1)
d.rounded_rectangle([MARGIN+36, y+26, MARGIN+50, y+TITLE_H-26], radius=7, fill=PILL_BG)
d.text((MARGIN+72, y+22), '投研终端｜言论监控', font=f_title, fill=TEXT)
y += TITLE_H + 24
# 表格外卡
d.rounded_rectangle([MARGIN, y, W-MARGIN, y+TABLE_H], radius=36, fill=CARD, outline=BORDER, width=1)
y += PAD
# 表头：tonal pill chip
x = MARGIN + PAD
for i, htxt in enumerate(['时间', '核心意思', '对标的的影响']):
    tw = d.textlength(htxt, font=f_hdr)
    d.rounded_rectangle([x+8, y+5, x+8+tw+36, y+5+44], radius=22, fill=PILL_BG)
    d.text((x+8+(tw+36)/2, y+5+22), htxt, font=f_hdr, fill=PILL_FG, anchor='mm')
    x += COLS[i] + 8
y += HDR_H + GAP
for idx, rl in enumerate(row_lines):
    rh = row_h[idx]
    band = CARD2 if idx % 2 == 0 else CARD
    d.rounded_rectangle([MARGIN+PAD, y, W-MARGIN-PAD, y+rh], radius=24, fill=band)
    x = MARGIN + PAD
    for i, lines in enumerate(rl):
        if i == 0:
            col = SEC
        elif i == 2 and '正面' in rows[idx][2]:
            col = GRN
        elif i == 2 and '负面' in rows[idx][2]:
            col = RED
        else:
            col = TEXT
        for j, ln in enumerate(lines):
            d.text((x+8, y+12+j*LH), ln, font=f_cell, fill=col)
        x += COLS[i] + 8
    y += rh + GAP
OUT.parent.mkdir(parents=True, exist_ok=True)
img.save(OUT)
print(f'size={img.size} -> {OUT}')
