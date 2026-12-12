#!/usr/bin/env python3
# 规范模板（统一库）：AI Infra 周报用户版信息图生成器。
# 设计语言（2026-12-12 用户选定谷歌版，与市场雷达 gen_v11 同口径）：Google Material 3
# Expressive 深色——surface 底、tonal surfaceContainer 卡片、36 大圆角、模块标题
# tonal pill chip；旧深蓝终端风（蓝底 + 左侧色条 + 主题色描边）作废。
# 用法：每轮复制本文件到本轮归档目录 hidden_files/ai-infra/<YYYY-MM-DD>/gen_infographic.py，替换数据/日期与 BASE/OUT 路径为本轮后运行；
# 不要从上一轮目录复制。模板本身有改动时，同步更新本文件并提交。
"""投研终端 · AI 基础设施周报用户版信息图生成器（中文优先）2026-11-29 期
版式：每个模块独立卡片（tonal 卡片底 + 大圆角 + 标题 tonal pill chip，无描边、无色条）
注意：文案里的半角 $ 一律用全角 ＄（防 mathtext/tofu 坑）"""
from PIL import Image, ImageDraw, ImageFont

W = 1600
# Material 3 tonal 色板（与市场雷达 gen_v11 一致）
BG = (20, 18, 22)            # surface #141216
CARD = (29, 27, 32)          # surfaceContainerLow #1D1B20
CARD2 = (33, 31, 38)         # surfaceContainer #211F26（与 CARD 交替）
INNER = (38, 35, 43)         # surfaceContainerHigh（卡内子卡）
TXT = (230, 225, 229)        # onSurface #E6E1E5
SUB = (202, 196, 208)        # onSurfaceVariant #CAC4D0
ACC = (208, 188, 255)        # primary（深色版）#D0BCFF
AMBER = (255, 184, 119)      # 橙 #FFB877
RED = (242, 184, 181)        # error（深色版）#F2B8B5
GREEN = (168, 218, 181)      # 绿 #A8DAB5
PURPLE = (239, 184, 200)     # tertiary 粉
ORANGE = (255, 171, 145)
TEAL = (166, 217, 200)

# 静态字重（可变字体 NotoSansSC.ttf 在 PIL 下默认 Thin，禁用）
FONT_REG = "/home/hatch/.fonts/static/NotoSansSC-Regular.otf"
FONT_BOLD = "/home/hatch/.fonts/static/NotoSansSC-Bold.otf"
OUT = "/home/hatch/workspace/goals/goal/hidden_files/ai-infra/2026-11-29/infographic.png"

def F(size, bold=0):
    return ImageFont.truetype(FONT_BOLD if bold else FONT_REG, size)

H = 7000
img = Image.new("RGB", (W, H), BG)
real_draw = ImageDraw.Draw(img)

class DummyDraw:
    """测量模式：吞掉所有绘制调用，只保留 textlength/textbbox 用于排版"""
    def __init__(self, real):
        self._r = real
    def textlength(self, *a, **k):
        return self._r.textlength(*a, **k)
    def textbbox(self, *a, **k):
        return self._r.textbbox(*a, **k)
    def __getattr__(self, name):
        return lambda *a, **k: None

MEASURE = False
d = real_draw

def text(x, y, s, size=24, color=TXT, bold=0, anchor="la"):
    # bold>=1 直接用静态 Bold 字重，不再用 stroke_width 描边加粗（会双影）
    f = F(size, bold)
    if not MEASURE:
        d.text((x, y), s, font=f, fill=color, anchor=anchor)
    bb = d.textbbox((x, y), s, font=f, anchor=anchor)
    return bb[3] - bb[1]

def wrap(s, size, max_w):
    # 分词换行：ASCII 字母数字串（含 . , % - / 与 ＄ 前缀）保持不拆散，
    # 防止 "CoreWeave"→"C/oreWeave"、"＄5180"→"＄51/80" 这类拦腰拆行
    import re
    f = F(size)
    toks = re.findall(r'[A-Za-z0-9＄]+(?:[.,\-/%][A-Za-z0-9＄]+)*|.', s)
    lines, cur = [], ""
    for t in toks:
        tt = cur + t
        if d.textlength(tt, font=f) <= max_w:
            cur = tt
        else:
            if cur:
                lines.append(cur)
            cur = t
    if cur: lines.append(cur)
    return lines

def para(x, y, s, size=24, color=TXT, bold=0, max_w=W - 200, lh=1.5):
    for ln in wrap(s, size, max_w):
        h = text(x, y, ln, size, color, bold)
        y += int(h * lh)
    return y

y = 0
# ---- 标题栏（不装箱，大标题落在 surface 上） ----
y = 34
text(60, y, "投研终端｜AI 基础设施周报", 44, TXT, bold=2); y += 70
text(60, y, "2026-11-29 当周 ｜ 数据截面：北京时间 2026-11-29 ｜ 14 个核实事件（窗口 11-23~11-29）", 22, SUB)
y = 190

sections = []

def S(title, color):
    def deco(fn):
        sections.append((title, color, fn))
        return fn
    return deco

def section(title, color):
    global y
    y += 24
    chip_bg = tuple(int(c * 0.30) for c in color)  # 主题色的深 tonal 容器底
    chip_w = d.textlength(title, font=F(30, bold=1)) + 52
    d.rounded_rectangle([64, y, 64 + chip_w, y + 56], radius=28, fill=chip_bg)
    text(64 + chip_w / 2, y + 28, title, 30, color, bold=1, anchor="mm")
    y += 76

def bar_row(label, score, current=False, up=False):
    global y
    x0 = 80
    text(x0, y, label, 24, TXT if not current else AMBER, bold=1 if current else 0)
    if up:
        text(x0 + 110, y, "↑升级", 20, RED, bold=1)
    bx = 350
    for i in range(10):
        c = RED if current else (ACC if i < score else (54, 50, 60))
        d.rounded_rectangle([bx + i * 92, y + 6, bx + i * 92 + 80, y + 30], radius=8, fill=c)
    text(bx + 940, y, f"{score}/10", 24, SUB)
    if current:
        text(bx + 1050, y, "← 当前瓶颈", 24, AMBER, bold=2)
    y += 48

@S("本周五大事件", AMBER)
def s1():
    global y
    top5 = [
        ("1", "NVIDIA 董事会恢复黄仁勋 CEO 职务：NVDA 11-23 单日 +31.48%", "→ 单日市值增加约 ＄9520 亿，2003 年 5 月以来最大单日涨幅；但随后三日回吐约 9%，11-27 收 ＄150.49；SEC 审查、Bessent 期限、＄1180 亿担保三件事一件未解 ◆"),
        ("2", "Dell 11-24 财报：AI 服务器收入 ＄220 亿（+291%）、积压 ＄1323 亿创新高", "→ 当季新接 AI 订单 ＄602 亿（连续第二季超 ＄600 亿），全年 AI 服务器指引上调至 ＄780 亿；但 DELL 财报后仍跌 -5.36%，市场质疑积压质量与利润率 ◆"),
        ("3", "PCE 与 Q3 GDP 二次估算 11-25 落地偏鹰 + USTR 关税提案同日夹击", "→ 总体 PCE +3.8%、核心 +3.3%、GDP 年化 +4.3%，12 月加息 25bp 概率一度 99.8%；USTR 提议对 14 个经济体加征关税，中国 20%；纳指盘中一度跌 4.6% ◆"),
        ("4", "BIS 远程算力管制进入执行期：NVIDIA 停发东南亚芯片", "→ Dell 与 Supermicro 已通知买家订单停发；二手市场涌现数千片 B300 待售；BIS 把 Megaspeed 及 6 家关联公司列入实体清单（11-23 生效）◆"),
        ("5", "Loudoun 县暂停数据中心审批：全球最大市场冻结 33 项申请 12 个月", "→ 11-17 以 7-1-1 投票，待 2027 年 7 月第二阶段新标准；发射端接力成功：Ariane 6 LE-04（36 颗 Leo）与 Rocket Lab 年度第 22 发 ◆"),
    ]
    for n, t, imp in top5:
        d.ellipse([80, y + 4, 124, y + 48], fill=AMBER)
        text(102, y + 2, n, 24, BG, bold=2, anchor="ma")
        y = para(144, y, t, 24, TXT, bold=1, max_w=W - 260)
        y = para(144, y, imp, 22, SUB, max_w=W - 260)
        y += 14

@S("瓶颈强度", RED)
def s2():
    global y
    for label, score, cur, up in [("算力", 9, False, False), ("HBM", 10, False, False),
        ("先进封装", 7, False, False), ("网络", 7, False, False), ("光通信", 10, False, False),
        ("存储", 7, False, False), ("电力", 10, True, False), ("散热", 9, False, False),
        ("数据中心", 9, False, False), ("发射", 3, False, False)]:
        bar_row(label, score, cur, up)
    y = para(80, y + 6, "解读：本周十分制无变动。电力维持 10 分（Loudoun 县暂停数据中心审批最长 12 个月，33 项申请冻结；BAAJA 待众议院表决）；光通信维持 10 分（FCC 禁令本周无新动作）；HBM 维持 10 分（TrendForce 预测 HBM4 明年涨价 1.5–2.7 倍）；算力维持 9 分（NVDA 复职解了治理一重，但 SEC 审查、Bessent 期限、担保敞口未解，BIS 执行收紧接棒）。", 22, SUB, max_w=W - 260)
    y += 6

@S("供应链动向", ACC)
def s3():
    global y
    y = para(80, y, "算力 ↑↑ ｜ HBM ↑↑↑ ｜ 光通信 ↑↑↑ ｜ 存储 ↑ ｜ 电力 ↑↑↑", 24, TXT, bold=1, max_w=W - 200)
    y = para(80, y, "散热 ↑（沿用） ｜ 数据中心 ↑↑（Loudoun 暂停 vs Dell 积压 ＄1323 亿） ｜ AI 云 ↑（Anthropic 反弹）", 24, TXT, bold=1, max_w=W - 200)
    y = para(80, y, "太空算力 → ｜ 发射 ↑（Ariane 6 成功 + Rocket Lab 年度纪录）", 24, TXT, bold=1, max_w=W - 200)
    y += 6

@S("关键公司", PURPLE)
def s4():
    global y
    def pc(s):
        return GREEN if s.startswith("+") else (RED if s.startswith("-") else TXT)
    direct = [("NVDA", "-8.82%"), ("DELL", "-5.36%"), ("AMD", "-6.38%"),
              ("MU", "-8.58%"), ("AVGO", "-0.39%"), ("SK Hynix", "+2.30%")]
    second = [("META", "+5.25%"), ("AMZN", "-0.50%"), ("COHR", "+3.70%"),
              ("LITE", "-5.46%"), ("RKLB", "+2.52%"), ("NRGV", "+23.26%")]
    cols = [
        ("直接受益", GREEN, [(f"{t} {p}", pc(p)) for t, p in direct]),
        ("二阶受益", ACC, [(f"{t} {p}", pc(p)) for t, p in second]),
        ("潜在受损", RED, [("NVDA -8.82%（SEC/期限未解）", RED), ("CRWV -8.65%（贷款未定价）", RED),
                           ("NBIS -8.53%（neocloud 跟跌）", RED), ("IREN -7.04%（跟跌）", RED),
                           ("SMCI -3.14%（订单停发）", RED), ("Loudoun 新增开发商（审批冻结）", RED)]),
    ]
    cw = (W - 200) // 3
    maxrows = max(len(r[2]) for r in cols)
    for i, (t, c, rows) in enumerate(cols):
        x = 80 + i * cw
        nh = 52 + len(rows) * 34 + 16
        d.rounded_rectangle([x, y, x + cw - 24, y + nh], radius=24, fill=INNER)
        text(x + 20, y + 12, t, 24, c, bold=2)
        yy = y + 52
        for r, rc in rows:
            text(x + 20, yy, r, 22, rc); yy += 34
    y += 52 + maxrows * 34 + 16
    y = para(80, y + 8, "注：涨跌幅为 11-23 收盘→11-27 收盘（Yahoo Finance 日线，11-26 感恩节休市）；三星 +0.90%、SK Hynix +2.30%（韩股）。「受益/受损」指产业链逻辑方向。本周分化反弹：55 个标的中 23 涨 32 跌；标普 +0.83%（较 11-20 低点 +5.60%）、纳指 +0.17%、VIX 26.62→23.81。NVDA 复职日 +31.48% 后三日回吐约 9%，Dell 财报 beat 后仍跌——定价的是治理、担保、会计、出口管制与地方审批，不是需求。", 20, SUB, max_w=W - 200)
    y += 6

@S("新兴技术", TEAL)
def s5():
    global y
    techs = [
        ("HBM4 高带宽内存", "GPU 专用高速显存，Rubin 首发搭载，决定 AI 芯片内存带宽", "早期商用", "↑", "TrendForce：明年 ＄3–5.5/Gb，涨 1.5–2.7 倍 ◆"),
        ("1.6T 光模块", "机架内/机架间高速互联，AI 集群规模越大需求越强", "早期商用", "→", "沿用（FCC 禁令本周无投票日期）"),
        ("800VDC 供电", "机柜级直流供电，功率密度翻倍，配套电源/液冷价值量提升", "早期商用", "→", "沿用（中兴 11-23 发布为 11-16 公告重复报道）"),
        ("液冷", "140kW 机架风冷压不住，冷板 + CDU 成数据中心散热标配", "早期商用", "→", "沿用（本周无新进展）"),
        ("AI 以太网", "开放标准的 AI 组网方案，替代 NVIDIA InfiniBand", "试点", "→", "沿用（本周无新进展）"),
        ("CPO 共封装光学", "光引擎与交换芯片封在一起，降功耗、降延迟", "试点", "→", "沿用（本周无新进展）"),
        ("Blacklift 可复用火箭", "AST 自研 20 吨级火箭，每发带 5 颗直连手机卫星", "原型", "→", "沿用（本周无新进展）"),
        ("HBM4E 下一代内存", "HBM4 的下一代，带宽与堆叠再上一档", "试点", "→", "沿用（洽谈价超 ＄5/Gb）"),
        ("DSX POD 集装箱式 AI 工厂", "把 7 台 NVL72 装进标准集装箱，工厂预装线缆与液冷，现场 14 天上线", "试点", "→", "沿用"),
        ("固态机架储能", "把固态锂金属电池做成机架级储能，支撑 800VDC 供电", "原型", "→", "沿用"),
        ("太空算力", "把 AI 推理搬到轨道卫星上跑", "原型", "→", "本周无新在轨进展"),
        ("SMR 数据中心共址", "小型模块化核反应堆直接给数据中心供电，绕开电网排队", "试点", "↑", "ONE Nuclear：爱荷华州 1000MW SMR 选址（意向）◆"),
        ("激光通信", "卫星间/天地间高速数据传输，替代射频链路", "试点", "→", "沿用"),
    ]
    for name, desc, stage, dire, note in techs:
        text(80, y, name, 24, TXT, bold=1)
        text(560, y, stage, 22, SUB)
        text(900, y, dire, 26, GREEN if "↑" in dire else SUB, bold=1)
        text(1000, y, note, 22, SUB)
        y += 36
        text(110, y, "└ " + desc, 22, SUB)
        y += 46
    y += 6

@S("瓶颈迁移", RED)
def s6():
    global y
    y = para(80, y, "电力（当前）⇒ Loudoun 县暂停数据中心审批最长 12 个月（33 项申请冻结） ⇒ BAAJA 众议院表决预计 11-30 当周 ⇒ 约束面从「立法把付钱写进法律」扩到「县级直接冻结审批」 ⇒ 受益：GEV · ETN · VST · CEG（电力设备与发电）；NRGV（储能离网，本周 +23.26%）；三星 · SK Hynix · MU（内存侧并行顶格）；LITE · COHR · FN（光学侧并行顶格）；能按时交付带电容量的开发商", 24, TXT, bold=1, max_w=W - 200)
    y += 6

@S("投资三问", AMBER)
def s7():
    global y
    qa = [
        ("本周变了什么？", "NVIDIA 董事会恢复黄仁勋，NVDA 11-23 单日 +31.48%（单日市值 +约 ＄9520 亿），随后三日回吐约 9%；Dell 财报 AI 积压 ＄1323 亿创新高，但 DELL 仍跌 -5.36%；PCE（+3.8%/核心 +3.3%）与 GDP（+4.3%）偏鹰落地，12 月加息基本定价；USTR 关税提案（中国 20%）；BIS 管制进入执行期（NVIDIA 停发东南亚芯片、二手市场涌现数千片 B300）；Loudoun 县暂停审批 12 个月；美股自低点反弹（标普 +5.6%、VIX 35.89→23.81）；Ariane 6 成功、Rocket Lab 年度纪录。"),
        ("市场可能低估了什么？", "复职解决的是治理，不是担保（＄1180 亿敞口）、会计（SEC 审查）与 Bessent 期限（已过、无公开回复）三件事；Dell 积压 ＄1323 亿但股价跌——市场质疑积压质量，COO 称「没有客户改期」，积压能不能按时变成带电交付的收入才是定价关键；Anthropic 11-25 盘中 ＄73.85 后反弹至 ＄91.88，纳斯达克 100 快速纳入（约 12 月中旬、被动需求约 ＄190 亿）是下一个催化剂；BIS 执行期才刚开始，二手 B300 涌现说明管制套利正在发生；Loudoun 暂停是地方政治阻力的升级版，约束主体从联邦立法下沉到县级许可。"),
        ("下周盯什么？", "11-30 当周 BAAJA 众议院表决；12-01 Marvell 财报（指引营收 ＄31.5 亿 ±5%）+ 黄仁勋众议院闭门访谈；12-03 亚利桑那社区会议；12-07 DRAM 诉讼被告答辩截止；12-09 SpaceX 园区表决 + PJM 2029/30 容量拍卖开幕；12-10 ERCOT 最终报告 + 台积电 11 月营收；12 月 Entergy LPSC 投票；CoreWeave 贷款是否定价。"),
    ]
    for q, a in qa:
        y = para(80, y, "问：" + q, 24, AMBER, bold=1, max_w=W - 260)
        y = para(80, y, "答：" + a, 23, TXT, max_w=W - 260)
        y += 12

@S("政策风向", ORANGE)
def s8():
    global y
    pols = [
        ("BAAJA 许可改革法案（S.5653）", "◆ 参议院通过（62–33）、待众议院表决", "众议院表决预计 11-30 当周（感恩节休会期间无动作）；数据中心须承担全部增量成本、FERC 90 天内启动修法"),
        ("BIS 远程算力接入管制（临时最终规则）", "◆ 已发布（11-17）、已生效（11-20）、执行期", "NVIDIA 已停止向东南亚发运 AI 芯片，Dell 与 Supermicro 已通知买家订单停发；二手市场涌现数千片 B300；60 天评议期至 2027-01-19"),
        ("BIS 实体清单新增（Megaspeed 等 7 家）", "◆ 已生效（11-23）", "新加坡 3、马来西亚 3、泰国 1 家公司列入实体清单；该规则未点名 NVIDIA；与远程算力管制同属转运通道收紧"),
        ("USTR 301 关税提案（14 个经济体）", "◇ 提议中（11-25 公布）", "中国 20%（叠加首任期约 25%，若贸易休战到期则升至 40%）、印度 25%、越南 35%；2027-01-25 公开听证，预计 2027 年 1 月生效"),
        ("FCC 中国光收发器进口禁令（拟议中）", "◇ 推进中", "沿用：政府顶住游说继续推进；门槛拟为 3.2T（2028 年放量、2029 年广泛安装），不涉及当前 800G/1.6T 部署；本周无投票日期"),
        ("FERC 六大区大负载合规文件", "◆ 五区已提交、待裁决", "沿用：PJM 方案意见征集截止 2027-01-15；本周无裁决"),
        ("PJM 2029/30 容量拍卖（12-09~15）", "◇ 推迟呼声中", "沿用：七州致函要求推迟，要求不晚于 11-23 书面答复；截至 11-29 PJM 董事会未见书面答复、拍卖未改期"),
        ("Loudoun 县暂停数据中心审批", "◆ 已落地（11-17，7-1-1 投票）", "暂停立法类数据中心与变电站申请的听证与表决最长 12 个月（追溯至 9-15），33 项在审申请冻结，待 2027 年 7 月第二阶段新标准"),
        ("Trump：本周无新 AI 基建行政令", "— 无新动作", "本周无关于 AI/芯片/数据中心/电力的新行政令或签署文件；已落地动作为 USTR 11-25 关税提案与 BIS 规则执行"),
    ]
    for name, status, imp in pols:
        y = para(80, y, name + " ｜ " + status, 24, TXT, bold=1, max_w=W - 260)
        y = para(80, y, "→ " + imp, 22, SUB, max_w=W - 260)
        y += 10

Y0 = y
# ---- 第一遍：测量每个模块的高度 ----
MEASURE = True
d = DummyDraw(real_draw)
y = Y0
boxes = []
for title, color, fn in sections:
    y_start = y
    section(title, color)
    fn()
    boxes.append((y_start, y, color))
    y += 26

# ---- 画卡片（在内容之下） ----
MEASURE = False
d = real_draw
for i, (y_start, y_end, color) in enumerate(boxes):
    d.rounded_rectangle([40, y_start - 10, W - 40, y_end + 18], radius=36,
                        fill=CARD if i % 2 == 0 else CARD2)

# ---- 第二遍：真实绘制内容 ----
y = Y0
for title, color, fn in sections:
    section(title, color)
    fn()
    y += 26

# ---- 页脚 ----
y += 20
text(60, y + 18, "◆ 官方/证实 ｜ ◇ 传闻/推测 ｜ 完整文字版已归档，供事件日历 / 市场雷达 / 模拟盘复用", 20, SUB)
text(60, y + 50, "投研终端 · 每周日约 20:46 自动生成", 20, SUB)
y += 90

img = img.crop((0, 0, W, y))
img.save(OUT)
print("saved:", img.size, OUT)
