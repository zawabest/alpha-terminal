# -*- coding: utf-8 -*-
# 规范模板（统一库）：RDR 信息图 v9 玻璃拟态生成器（2026-12-10，ui-design / Liquid Glass）。
# 用法：每轮复制本文件到本轮归档目录 hidden_files/radar/<YYYY-MM-DD-HHmm>/gen_v9.py，替换 CARDS 数据、徽章日期/场次、顶栏后验、感受条文案与 OUT 输出路径为本轮后运行；
# 不要从上一轮目录复制。模板本身（版式/字体/几何）有改动时，同步更新本文件并提交。
# 本文件 CARDS 与文案均为「——」空占位，不含任何具体日期/标的/数值，跑出来是空白格式图，仅供核对版式。
# 只改视觉，不改内容：CARDS 数据、徽章、顶栏后验、感受条文案、九宫格几何
# （左缘 40/672/1304、宽 600/600/576、顶缘 368/608/848、高 228/228/272）
# 与 v8 完全一致。改动点：
# - 背景：gray-950 #030712 纵向渐变（顶 #0A1128 → 底 #030712）+ 两处极淡径向光晕
#   （左上冷蓝、右下暖金），代替 v8 的纯色 #0B0C0E 平底；
# - 卡片：玻璃拟态——白色纵向渐变罩（顶 ~9% → 底 ~3%）、1px 白色描边
#   （~15%）、顶部 1px 内高光、底部投影；圆角保持 14；
# - 语义色按 settled tokens：红 #F87171、绿 #4ADE80、琥珀 #F5B942、
#   正文 #F3F3F0、次要 #A5B8D1；徽章金 #EAB308；
# - 卡标题：序号金色、名称白色，标题下加 1px 分隔线；
# - 第 7 卡（裁判结论）为全图唯一的记忆点：暖金微 tint 玻璃，其余卡中性。
# 字体：静态字重 NotoSansSC-Regular(400)/Bold(700)，不用可变字体。
# 文本内半角 $ 一律用全角 ＄（本轮数据无 $，仅作规则）；不画 emoji。
# PIL 注意：paste(…, mask) 会忽略图块自身的 alpha，玻璃罩必须用
# putalpha + alpha_composite；ImageDraw 在 RGBA 图上画半透明描边不混合，
# 描边/高光须画在透明 overlay 层上再 alpha_composite。
from PIL import Image, ImageDraw, ImageFont, ImageFilter, ImageChops

REG = "/home/hatch/.fonts/static/NotoSansSC-Regular.otf"
BOLD = "/home/hatch/.fonts/static/NotoSansSC-Bold.otf"

def FR(sz):
    return ImageFont.truetype(REG, sz)
def FB(sz):
    return ImageFont.truetype(BOLD, sz)

W, H = 1920, 1160
M = 40

CARDS = [
    ("1 价格", [("标普 7,258.06 点（+0.01%），收平", "t"),
                ("纳指 +0.16%，道指 -0.01%，小盘 +0.17%", "t"),
                ("英伟达 132.82 美元（+2.28%），五连阴止", "g"),
                ("比特币约 50,114 美元（+6.0%），收复 5 万", "g"),
                ("蜡烛图：标普孕线未确认，证伪 7,222.54 点", "t")]),
    ("2 广度", [("周三 A/D 与新高新低未出", "m"),
                ("周二：涨 221 只对跌 277 只", "t"),
                ("5 个板块涨，材料 +1.25% 领涨", "t"),
                ("金融 -0.30%，银行股现警告信号", "r"),
                ("广度无新证据，B 块维持强熊", "a")]),
    ("3 龙头", [("费半 +3.29%，终结三连跌", "g"),
                ("美光 +11.11%，回购限制到期", "g"),
                ("微软跌超 3%，回吐周二涨幅", "r"),
                ("SpaceX 解禁首日 +2.11%，无抛售", "g"),
                ("芯片止跌，软件回吐，分化未改", "a")]),
    ("4 跨资产", [("10 年期 4.92%（-9bp），跌破 5%", "g"),
                   ("美元约 104.6 点，决议后一度破 105", "t"),
                   ("布伦特约 90 美元，WTI 约 82.8 美元", "t"),
                   ("金价约 3,806 美元，基本持平", "t"),
                   ("瓶颈仍是电力（AI Infra 周报 12-06）", "t")]),
    ("5 消息反应", [("FOMC +25bp 至 4.00-4.25%，12-0 通过", "t"),
                     ("点阵图：2027 年底 4.6%，再加两次", "r"),
                     ("Trump：本时段无市场相关发言", "m"),
                     ("英伟达 10-Q 仍未交，截止 17:30 ET", "t"),
                     ("量子论文利好，比特币收复 5 万美元", "g")]),
    ("6 矛盾", [("点阵图偏鹰 vs 收益率跌破 5%", "r"),
                ("盘中 -1.15% 抛售 vs 收盘全数收回", "t"),
                ("比特币 +6% vs 纳指仅 +0.16%", "t"),
                ("英伟达 +2.28% vs 10-Q 仍未交", "t"),
                ("最可能失效：CPI 核心环比 ≥0.3%", "a")]),
    ("7 裁判结论", [("Bull 0.0% / Bear 99.0% / 横盘 1.0%", "t"),
                     ("继续熊 99.0%，熊转牛 0.0%", "r"),
                     ("较上轮不变，A/D/E/F 块各回升", "m"),
                     ("驱动：D 块 10Y 破 5%、E 块币价", "t"),
                     ("无清晰状态？否，最高后验 99.0%", "a")]),
    ("8 执行", [("标普阻力 7,297.49 点，支撑 7,222.54 点", "t"),
                ("英伟达阻力 136.51 美元，支撑 124.50 美元", "t"),
                ("比特币阻力 50,990 美元，支撑 45,500 美元", "t"),
                ("确认：收盘站上 7,297.49 点", "t"),
                ("失效：收盘跌破 7,222.54 点，孕线证伪", "r"),
                ("明日：CPI 21:30 + 台积电营收", "t")]),
    ("9 验证 / 证伪", [("验证：CPI 核心环比 ≥0.3%→D 块回升", "t"),
                        ("证伪：CPI 核心环比 ≤0.2% 且点阵图被打折", "g"),
                        ("验证：比特币 UTC 收盘守住 48,767 美元", "t"),
                        ("证伪：英伟达 10-Q 按期交且无新增披露", "g"),
                        ("证伪后：A/D/F 块回落，后验松动", "a")]),
]

def _vgrad_l(w, h, top_a, bot_a):
    """纵向 alpha 渐变（L 模式），top_a → bot_a。"""
    g = Image.new("L", (1, h))
    g.putdata([int(top_a + (bot_a - top_a) * y / max(h - 1, 1)) for y in range(h)])
    return g.resize((w, h))

def _rounded_mask(w, h, radius):
    m = Image.new("L", (w, h), 0)
    ImageDraw.Draw(m).rounded_rectangle([0, 0, w - 1, h - 1], radius=radius, fill=255)
    return m

def _glow(base, cx, cy, rw, rh, color, alpha):
    layer = Image.new("RGBA", base.size, (0, 0, 0, 0))
    ImageDraw.Draw(layer).ellipse([cx - rw, cy - rh, cx + rw, cy + rh], fill=color + (alpha,))
    base.alpha_composite(layer.filter(ImageFilter.GaussianBlur(160)))

def _glass_fill(base, box, radius, top_a, bot_a, color=(255, 255, 255),
                tint_top_a=0, tint_bot_a=0, tint=(234, 179, 8)):
    """玻璃罩：纵向渐变 alpha 的纯色层，用圆角 mask 裁剪后 alpha_composite。
    tint_* 非零时再叠一层暖色 tint。"""
    x0, y0, x1, y1 = box
    w, h = x1 - x0, y1 - y0
    mask = _rounded_mask(w, h, radius)
    alpha = ImageChops.multiply(_vgrad_l(w, h, top_a, bot_a), mask)
    layer = Image.new("RGBA", (w, h), color + (255,))
    layer.putalpha(alpha)
    base.alpha_composite(layer, (x0, y0))
    if tint_top_a or tint_bot_a:
        alpha2 = ImageChops.multiply(_vgrad_l(w, h, tint_top_a, tint_bot_a), mask)
        layer2 = Image.new("RGBA", (w, h), tint + (255,))
        layer2.putalpha(alpha2)
        base.alpha_composite(layer2, (x0, y0))

def _glass_edge(overlay_draw, box, radius):
    """描边 + 顶部内高光：画在透明 overlay 上（ImageDraw 在 RGBA 上不混合，
    直接画在 base 上会变实色），由调用方统一 alpha_composite。"""
    x0, y0, x1, y1 = box
    overlay_draw.rounded_rectangle(box, radius=radius, outline=(255, 255, 255, 38), width=1)
    overlay_draw.line([(x0 + radius, y0 + 1), (x1 - radius, y0 + 1)],
                      fill=(255, 255, 255, 70), width=1)

def render(pal, out):
    TXT, MUT = pal["txt"], pal["mut"]
    RED, GRN, AMB = pal["red"], pal["grn"], pal["amb"]
    cmap = {"t": TXT, "m": MUT, "r": RED, "g": GRN, "a": AMB}
    # 背景：纵向渐变（顶 #0A1128 → 底 #030712）+ 两处极淡光晕
    base = Image.new("RGBA", (W, H), (0, 0, 0, 255))
    top = (10, 17, 40, 255); bot = (3, 7, 18, 255)
    g1 = Image.new("RGBA", (1, H))
    g1.putdata([tuple(int(top[i] + (bot[i] - top[i]) * y / (H - 1)) for i in range(4))
                for y in range(H)])
    base.alpha_composite(g1.resize((W, H)))
    _glow(base, 320, 110, 520, 320, (59, 90, 180), 26)
    _glow(base, 1720, 1060, 480, 300, (180, 130, 40), 14)
    # 面板几何（与 v8 完全一致）
    panels = [(M, 32, W - M, 168, 16), (M, 184, W - M, 300, 16)]
    xs = [M, 672, 1304]
    ws = [600, 600, 576]
    ys = [368, 608, 848]
    hs = [228, 228, 272]
    for i in range(9):
        r, c = divmod(i, 3)
        panels.append((xs[c], ys[r], xs[c] + ws[c], ys[r] + hs[r], 14))
    # 投影：一层画完所有面板阴影再统一模糊
    sh = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    ds = ImageDraw.Draw(sh)
    for (x0, y0, x1, y1, rad) in panels:
        ds.rounded_rectangle([x0, y0 + 5, x1, y1 + 5], radius=rad, fill=(0, 0, 0, 70))
    base.alpha_composite(sh.filter(ImageFilter.GaussianBlur(10)))
    # 玻璃填充
    for (x0, y0, x1, y1, rad) in panels:
        _glass_fill(base, (x0, y0, x1, y1), rad, top_a=22, bot_a=8)
    # 第 7 卡（索引 6）暖金微 tint：全图唯一的记忆点
    x, y, w, h = xs[0], ys[2], ws[0], hs[2]
    _glass_fill(base, (x, y, x + w, y + h), 14, top_a=14, bot_a=5,
                tint_top_a=12, tint_bot_a=4)
    # 描边 + 顶部内高光：统一画在 overlay 层再合成
    ov = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    od = ImageDraw.Draw(ov)
    for (x0, y0, x1, y1, rad) in panels:
        _glass_edge(od, (x0, y0, x1, y1), rad)
    base.alpha_composite(ov)
    img = base.convert("RGB")
    d = ImageDraw.Draw(img)
    # 顶栏：徽章 + 风险词 + 后验，全部左对齐（位置与 v8 一致）
    badge_num, badge_txt = "MM-DD", "场次"
    bx = M + 24
    _nw = d.textlength(badge_num, font=FB(38))
    _tw = d.textlength(badge_txt, font=FB(32))
    _gap = 10
    bw = _nw + _gap + _tw + 40
    _cy = 58 + (106 - 58) // 2
    d.rounded_rectangle([bx, 58, bx + bw, 106], radius=10, fill=pal["badge_bg"], outline=pal["badge_bg"])
    _x0 = bx + (bw - (_nw + _gap + _tw)) // 2
    d.text((_x0 + _nw / 2, _cy), badge_num, font=FB(38), fill=pal["badge_fg"], anchor="mm")
    d.text((_x0 + _nw + _gap + _tw / 2, _cy), badge_txt, font=FB(32), fill=pal["badge_fg"], anchor="mm")
    _rx = bx + bw + 30
    d.text((_rx, _cy), "风险规避", font=FB(40), fill=RED, anchor="lm")
    _rx += d.textlength("风险规避", font=FB(40)) + 24
    d.text((_rx, _cy), "熊/牛/横盘 X%（最高后验）", font=FR(28), fill=MUT, anchor="lm")
    # 感受条
    d.text((M + 24, 192), "市场感受", font=FB(24), fill=MUT)
    d.text((M + 24, 220), "——", font=FR(30), fill=TXT)
    d.text((M + 24, 254), "——", font=FR(30), fill=TXT)
    # 九宫格
    div_col = (58, 62, 70)  # 白 10% 在卡面上的预混色（RGB 图上不能直接画半透明）
    for i, (title_c, lines) in enumerate(CARDS):
        r, c = divmod(i, 3)
        x, y, w, h = xs[c], ys[r], ws[c], hs[r]
        num, name = title_c.split(" ", 1)
        d.text((x + 22, y + 16), num, font=FB(29), fill=AMB)
        _nx = x + 22 + d.textlength(num, font=FB(29)) + 8
        d.text((_nx, y + 16), name, font=FB(29), fill=TXT)
        d.line([(x + 22, y + 52), (x + w - 22, y + 52)], fill=div_col, width=1)
        yy = y + 60
        for ln, k in lines:
            assert d.textlength(ln, font=FR(23)) <= w - 44, f"行超宽: {ln}"
            d.text((x + 22, yy), ln, font=FR(23), fill=cmap[k])
            yy += 33
    img.save(out)
    print("saved", out, img.size)

V9 = {"txt": (243, 243, 240), "mut": (165, 184, 209),
      "red": (248, 113, 113), "grn": (74, 222, 128), "amb": (245, 185, 66),
      "badge_bg": (234, 179, 8), "badge_fg": (3, 7, 18)}

render(V9, "/tmp/infographic.png")
