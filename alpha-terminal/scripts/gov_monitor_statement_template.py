import re
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont
# 州长言论监控信息图模板（仿 Trump 监控深色风格）。
# 每次扫描出新内容时，复制本文件为 gov_monitor_statement_v<N>.py，
# 把 ROWS 换成本轮新发现的条目（只列新发现的，不重复旧条），
# 把 OUT 改成本轮新文件名（严禁覆盖旧图），运行生成 PNG。
# 无新发现时不生成图、不发消息。
OUT = Path('/home/hatch/workspace/goals/goal/hidden_files/gov_monitor_statement_template.png')
FONT = '/home/hatch/.fonts/NotoSansSC.ttf'
W = 1800; MARGIN = 40
def font(size, bold=False):
    f = ImageFont.truetype(FONT, size)
    try:
        f.set_variation_by_name('Bold' if bold else 'Medium')
    except Exception:
        pass
    return f
BG = (9, 15, 27); CARD = (21, 33, 55); BORDER = (46, 68, 102)
TEXT = (235, 242, 251)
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
COLS = [200, 210, 720, 530]
FS = 26; LH = 38
rows = [
    ("11-05", "佐治亚 Bottoms", "对 CBS 说将签署行政令暂停新建数据中心，审查激励协议", "暂停令在途：待签署"),
    ("11-04", "得州 Hinojosa", "胜选声明：不分党派服务全体得州人", "暂停承诺未变：上任后发暂停令"),
    ("10-26", "俄亥俄 Acton", "批 Ramaswamy 借数据中心热潮谋利，称 Ohio deserves better", "有条件冻结：未落地"),
    ("10-17", "得州 Hinojosa", "要求 Abbott 立即发暂停令并召集议会特别会议", "暂停承诺：竞选表态"),
    ("10-15", "新墨西哥 Haaland", "称若她是州长就不会有 Project Jupiter，上任首日签暂停令", "暂停承诺：首日签令"),
]
row_lines = [[wrap(r[0], (COLS[0]-16)/FS), wrap(r[1], (COLS[1]-16)/FS), wrap(r[2], (COLS[2]-16)/FS), wrap(r[3], (COLS[3]-16)/FS)] for r in rows]
row_h = [max(len(c) for c in rl) * LH + 24 for rl in row_lines]
TITLE_H = 96; HDR_H = 54
H = MARGIN + TITLE_H + 24 + HDR_H + sum(row_h) + MARGIN
img = Image.new('RGB', (W, H), BG)
d = ImageDraw.Draw(img)
f_title = font(48, True); f_hdr = font(24, True); f_cell = font(FS)
y = MARGIN
d.rectangle([MARGIN, y, W-MARGIN, y+TITLE_H], fill=CARD, outline=BORDER, width=2)
d.text((MARGIN+40, y+22), '投研终端｜言论监控', font=f_title, fill=TEXT)
y += TITLE_H + 24
d.rectangle([MARGIN+18, y, W-MARGIN-6, y+HDR_H], fill=(30, 48, 78))
x = MARGIN+18
for i, htxt in enumerate(['时间', '州长', '核心意思', '政策信号']):
    d.text((x+8, y+12), htxt, font=f_hdr, fill=TEXT)
    x += COLS[i] + 12
y += HDR_H
for idx, rl in enumerate(row_lines):
    rh = row_h[idx]
    band = (26, 38, 62) if idx % 2 == 0 else CARD
    d.rectangle([MARGIN+18, y, W-MARGIN-6, y+rh], fill=band)
    x = MARGIN+18
    for i, lines in enumerate(rl):
        for j, ln in enumerate(lines):
            d.text((x+8, y+12+j*LH), ln, font=f_cell, fill=TEXT)
        x += COLS[i] + 12
    d.line([MARGIN+18, y+rh, W-MARGIN-6, y+rh], fill=BORDER, width=1)
    y += rh
OUT.parent.mkdir(parents=True, exist_ok=True)
img.save(OUT)
print(f'size={img.size} -> {OUT}')
