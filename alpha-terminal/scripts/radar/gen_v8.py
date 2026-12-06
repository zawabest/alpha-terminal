# -*- coding: utf-8 -*-
# 规范模板（统一库）：RDR 信息图 v8 深色生成器。
# 用法：每轮复制本文件到本轮归档目录 hidden_files/radar/<YYYY-MM-DD-HHmm>/gen_v8.py，替换 CARDS 数据、徽章日期/场次、顶栏后验、感受条文案与 OUT 输出路径为本轮后运行；
# 不要从上一轮目录复制。模板本身（版式/字体/几何）有改动时，同步更新本文件并提交。
# 本文件 CARDS 与文案均为「——」空占位，不含任何具体日期/标的/数值，跑出来是空白格式图，仅供核对版式。
from PIL import Image, ImageDraw, ImageFont

REG = "/home/hatch/.fonts/static/NotoSansSC-Regular.otf"
BOLD = "/home/hatch/.fonts/static/NotoSansSC-Bold.otf"

def FR(sz):
    return ImageFont.truetype(REG, sz)
def FB(sz):
    return ImageFont.truetype(BOLD, sz)

W, H = 1920, 1160
M = 40

CARDS = [
    ("1 价格", [("——", "t"), ("——", "t"),
                ("——", "r"), ("——", "r"),
                ("——", "t")]),
    ("2 广度", [("——", "m"), ("——", "t"),
                ("——", "r"), ("——", "g"),
                ("——", "a")]),
    ("3 龙头", [("——", "t"), ("——", "r"),
                ("——", "g"), ("——", "t"),
                ("——", "a")]),
    ("4 跨资产", [("——", "r"), ("——", "r"),
                   ("——", "t"), ("——", "t"),
                   ("——", "r")]),
    ("5 消息反应", [("——", "t"), ("——", "t"),
                     ("——", "g"), ("——", "t"),
                     ("——", "r")]),
    ("6 矛盾", [("——", "r"), ("——", "t"),
                ("——", "t"), ("——", "t"),
                ("——", "a")]),
    ("7 裁判结论", [("——", "t"), ("——", "r"),
                     ("——", "m"), ("——", "t"),
                     ("——", "a")]),
    ("8 执行", [("——", "t"), ("——", "t"),
                ("——", "t"), ("——", "t"),
                ("——", "r"), ("——", "t")]),
    ("9 验证 / 证伪", [("——", "g"), ("——", "t"),
                        ("——", "t"), ("——", "t"),
                        ("——", "a")]),
]

def render(pal, out):
    BG, CARD, LINE = pal["bg"], pal["card"], pal["line"]
    TXT, MUT = pal["txt"], pal["mut"]
    RED, GRN, AMB = pal["red"], pal["grn"], pal["amb"]
    cmap = {"t": TXT, "m": MUT, "r": RED, "g": GRN, "a": AMB}
    img = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(img)
    # 顶栏：徽章 + 风险词 + 后验，全部左对齐
    d.rounded_rectangle([M, 32, W-M, 168], radius=16, fill=CARD, outline=LINE, width=1)
    badge_num, badge_txt = "MM-DD", "场次"
    bx = M + 24
    _nw = d.textlength(badge_num, font=FB(38))
    _tw = d.textlength(badge_txt, font=FB(32))
    _gap = 10
    bw = _nw + _gap + _tw + 40
    _cy = 58 + (106 - 58) // 2
    d.rounded_rectangle([bx, 58, bx+bw, 106], radius=10, fill=pal["badge_bg"], outline=pal["badge_bg"])
    _x0 = bx + (bw - (_nw + _gap + _tw)) // 2
    d.text((_x0 + _nw / 2, _cy), badge_num, font=FB(38), fill=pal["badge_fg"], anchor="mm")
    d.text((_x0 + _nw + _gap + _tw / 2, _cy), badge_txt, font=FB(32), fill=pal["badge_fg"], anchor="mm")
    _rx = bx + bw + 30
    d.text((_rx, _cy), "风险规避", font=FB(40), fill=RED, anchor="lm")
    _rx += d.textlength("风险规避", font=FB(40)) + 24
    d.text((_rx, _cy), "熊/牛/横盘 X%（最高后验）", font=FR(28), fill=MUT, anchor="lm")
    # 感受条
    d.rounded_rectangle([M, 184, W-M, 300], radius=16, fill=CARD, outline=LINE, width=1)
    d.text((M+24, 192), "市场感受", font=FB(24), fill=MUT)
    d.text((M+24, 220), "——", font=FR(30), fill=TXT)
    d.text((M+24, 254), "——", font=FR(30), fill=TXT)
    # 九宫格
    xs = [M, 672, 1304]
    ws = [600, 600, 576]
    ys = [368, 608, 848]
    hs = [228, 228, 272]
    for i, (title_c, lines) in enumerate(CARDS):
        r, c = divmod(i, 3)
        x, y, w, h = xs[c], ys[r], ws[c], hs[r]
        d.rounded_rectangle([x, y, x+w, y+h], radius=14, fill=CARD, outline=LINE, width=1)
        d.text((x+22, y+16), title_c, font=FB(29), fill=TXT)
        yy = y + 60
        for ln, k in lines:
            assert d.textlength(ln, font=FR(23)) <= w - 44, f"行超宽: {ln}"
            d.text((x+22, yy), ln, font=FR(23), fill=cmap[k])
            yy += 33
    img.save(out)
    print("saved", out, img.size)

DARK = {"bg": (11, 12, 14), "card": (22, 24, 29), "line": (40, 43, 51),
        "txt": (243, 243, 240), "mut": (155, 158, 167), "red": (232, 93, 94),
        "grn": (74, 168, 92), "amb": (217, 164, 65),
        "badge_bg": (217, 164, 65), "badge_fg": (11, 12, 14)}

render(DARK, "/tmp/infographic.png")
