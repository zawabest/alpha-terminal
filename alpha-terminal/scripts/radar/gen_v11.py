# -*- coding: utf-8 -*-
# 规范模板（统一库）：市场雷达信息图 v11 生成器（2026-12-12 用户选定谷歌版）。
# 设计语言：Google Material 3 Expressive 深色——tonal surface、36 大圆角、
# 标题 tonal pill chip、error/primary 容器色胶囊；旧 v8/v10 终端风作废。
# 用法：每轮复制本文件到本轮归档目录 hidden_files/radar/<YYYY-MM-DD-HHmm>/gen_v11.py，
# 只替换下面 SESSION_LABEL / POSTERIOR_LABEL / RISK_WORD / SUMMARY / CARDS / OUT 后运行；
# 不要从上一轮目录复制，不要改版式/字体/几何。模板本身有改动时同步更新本文件并提交。
# 本文件文案均为「——」空占位，不含任何具体日期/标的/数值，跑出来是空白格式图，仅供核对版式。
# 字体：静态字重 NotoSansSC-Regular(400)/Bold(700)，不用可变字体（默认 Thin）。
# 文本内半角 $ 一律用全角 ＄；不画 emoji，重要度用颜色区分。
# 每卡 5 行（第 8 卡可 6 行）；行宽由 fit_font 自动缩字号兜底，但文案仍须先数长度，
# 缩到 20 号以下说明文案太长，应改短而不是硬塞。
from PIL import Image, ImageDraw, ImageFont

REG = "/home/hatch/.fonts/static/NotoSansSC-Regular.otf"
BOLD = "/home/hatch/.fonts/static/NotoSansSC-Bold.otf"
def FR(sz): return ImageFont.truetype(REG, sz)
def FB(sz): return ImageFont.truetype(BOLD, sz)

W, H = 1920, 1160
M = 48

# ---- 每轮只替换这一段 ----
SESSION_LABEL = "MM-DD · 盘前场次"          # 或 "MM-DD · 盘后场次"，MM-DD 为美东日期
POSTERIOR_LABEL = "熊 0.0% · 最高后验"      # 最高后验状态与百分比
RISK_WORD = "风险规避"                      # Regime 词，大标题
SUMMARY = ["——", "——"]                     # 市场感受，两行，每行不超过约 42 个汉字
CARDS = [
    ("1 价格", [("——", "t")] * 5),
    ("2 广度", [("——", "t")] * 5),
    ("3 龙头", [("——", "t")] * 5),
    ("4 跨资产", [("——", "t")] * 5),
    ("5 消息反应", [("——", "t")] * 5),
    ("6 矛盾", [("——", "t")] * 5),
    ("7 裁判结论", [("——", "t")] * 5),
    ("8 执行", [("——", "t")] * 6),
    ("9 验证 / 证伪", [("——", "t")] * 5),
]
OUT = "/tmp/infographic.png"
# ---- 替换段结束 ----

# Material 3 tonal 色板（暖中性 seed，深色）
TXT = (230, 225, 229)        # onSurface
SEC = (202, 196, 208)        # onSurfaceVariant
RED = (242, 184, 181)        # error（深色版）
GRN = (168, 218, 181)
ORG = (255, 184, 119)
CMAP = {"t": TXT, "m": SEC, "r": RED, "g": GRN, "a": ORG}
BG = (20, 18, 22)            # surface
SURFACES = [(29, 27, 32), (33, 31, 38), (29, 27, 32)]  # surfaceContainerLow/Container
CHIP_BG = [(74, 68, 88), (74, 68, 88), (0, 82, 47), (95, 65, 0), (147, 0, 10),
           (95, 65, 0), (147, 0, 10), (74, 68, 88), (95, 65, 0)]
CHIP_FG = [(234, 221, 255), (234, 221, 255), (195, 240, 210), (255, 221, 184), (255, 218, 214),
           (255, 221, 184), (255, 218, 214), (234, 221, 255), (255, 221, 184)]

def pill(d, x, y, text, font, fg, bg, pad_x=22, h=48):
    w = d.textlength(text, font=font) + pad_x * 2
    d.rounded_rectangle([x, y, x + w, y + h], radius=h // 2, fill=bg)
    d.text((x + w / 2, y + h / 2), text, font=font, fill=fg, anchor="mm")
    return w

def fit_font(d, text, max_w, size=24):
    while size > 18 and d.textlength(text, font=FR(size)) > max_w:
        size -= 1
    assert size >= 20, f"行太长，改短文案: {text}"
    return FR(size)

def grid_geometry(top=248):
    gap = 16
    cw = (W - M * 2 - gap * 2) // 3
    avail = H - 32 - top
    rh = [(avail - gap * 2) * 31 // 100, (avail - gap * 2) * 31 // 100, 0]
    rh[2] = avail - gap * 2 - rh[0] - rh[1]
    xs = [M, M + cw + gap, M + (cw + gap) * 2]
    ys = [top, top + rh[0] + gap, top + rh[0] + rh[1] + gap * 2]
    return xs, ys, cw, rh

def render(out=OUT):
    img = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(img)
    # 顶部胶囊：场次（primaryContainer）+ 后验（errorContainer）
    pill(d, M, 32, SESSION_LABEL, FB(25), (74, 68, 88), (234, 221, 255))
    w = d.textlength(POSTERIOR_LABEL, font=FB(25)) + 44
    pill(d, W - M - w, 32, POSTERIOR_LABEL, FB(25), (147, 0, 10), (255, 218, 214))
    # 大标题 + 市场感受（不套面板）
    d.text((M, 94), RISK_WORD, font=FB(62), fill=TXT)
    y = 168
    for ln in SUMMARY:
        assert d.textlength(ln, font=FR(27)) <= W - M * 2, f"感受行超宽: {ln}"
        d.text((M, y), ln, font=FR(27), fill=SEC)
        y += 38
    # 九宫格
    xs, ys, cw, rh = grid_geometry()
    for i, (title, lines) in enumerate(CARDS):
        r, c = divmod(i, 3)
        x, yy, h = xs[c], ys[r], rh[r]
        fill = (46, 32, 34) if i == 6 else SURFACES[c]  # 裁判卡 error tint
        d.rounded_rectangle([x, yy, x + cw, yy + h], radius=36, fill=fill)
        num, name = title.split(" ", 1)
        pill(d, x + 24, yy + 20, f"{num}  {name}", FB(26), CHIP_FG[i], CHIP_BG[i],
             pad_x=20, h=44)
        ly = yy + 80
        for ln, k in lines:
            d.text((x + 28, ly), ln, font=fit_font(d, ln, cw - 56), fill=CMAP[k])
            ly += 34
        assert ly - 34 + 28 <= yy + h, f"卡 {title} 行数溢出"
    img.save(out)
    print("saved", out, img.size)

if __name__ == "__main__":
    render()
