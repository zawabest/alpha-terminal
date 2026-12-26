# 规范模板（统一库）：事件日历信息图生成器（2026-12-12 用户选定谷歌 Material 3 Expressive，
# 旧 v10 纯黑+玻璃罩作废；与市场雷达 gen_v11.py 同一套 M3 tonal 色板）。
# 用法：每轮复制本文件到本轮归档目录 hidden_files/events/<YYYY-MM-DD>/gen_infographic.py，
# 替换数据/日期与 BASE/OUT 路径为本轮后运行；不要从上一轮目录复制。
# 模板本身有改动时，同步更新本文件并提交。
#!/usr/bin/env python3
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
Visual (2026-12-12): Google Material 3 Expressive dark, same tonal palette
as radar gen_v11.py - surface #141216, surfaceContainer bands, 28px card
corners per day group, tonal pill chips for module tags, published rows in
green tonal tint, no glass overlay / glow / gold badge / blue background.
"""
import re
from collections import OrderedDict
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

BASE = Path('/home/hatch/workspace/goals/goal/hidden_files/events/2026-12-26')
SRC = BASE / 'events.md'
OUT_V = BASE / 'infographic_20261226_v26.png'
OUT_C = BASE / 'infographic.png'
REG = '/home/hatch/.fonts/static/NotoSansSC-Regular.otf'
BOLD = '/home/hatch/.fonts/static/NotoSansSC-Bold.otf'
W = 2560
MARGIN = 40
CW = W - MARGIN * 2

def font(size, bold=False):
    return ImageFont.truetype(BOLD if bold else REG, size)

# Material 3 Expressive 深色色板（2026-12-12 定版，与雷达 gen_v11.py 一致）：
# surface 底、surfaceContainer 色带、tonal pill chip；无玻璃罩/光晕/金徽章/蓝底。
BG = (20, 18, 22)                 # surface #141216
TEXT = (230, 225, 229)            # onSurface #E6E1E5
MUTED = (202, 196, 208)           # onSurfaceVariant #CAC4D0
RED = (255, 180, 171)             # error #FFB4AB（重要度红点）
YELLOW = (255, 184, 119)          # 预计行橙 #FFB877
GREEN = (168, 218, 181)           # 方向行绿 #A8DAB5
GREEN_TINT = (22, 54, 38)         # 已公布行绿色 tonal tint（进度标记，一眼可辨）
SURFACE_LOW = (29, 27, 32)        # surfaceContainerLow #1D1B20（偶数行/表头）
SURFACE = (33, 31, 38)            # surfaceContainer #211F26（组头）
SURFACE_ODD = (24, 22, 27)        # 奇数行（介于底色与 Low 之间）
SEP = (73, 69, 79)                # outlineVariant #49454F 行分隔线
# 模块标签 tonal chip：(底, 字)
MOD = {'A': ((74, 68, 88), (234, 221, 255)),    # primaryContainer 系
       'B': ((0, 82, 47), (195, 240, 210)),     # green container
       'C': ((95, 65, 0), (255, 221, 184)),     # orange container
       'D': ((88, 66, 0), (255, 225, 161)),     # yellow container
       'E': ((147, 0, 10), (255, 218, 214)),    # errorContainer 系
       'F': ((115, 36, 62), (255, 217, 227)),   # pink container
       'G': ((55, 74, 60), (211, 232, 216))}    # sage container
MOD_NAME = {'A': '央行', 'B': '宏观', 'C': '财报', 'D': '美债',
            'E': '加密', 'F': '地缘', 'G': '交易日历'}

def _fill(d, box, color, radius=0, corners=None):
    """实色色带/卡片（M3 tonal surface，无渐变罩）。corners 为 PIL 的
    (左上, 右上, 右下, 左下) 布尔组，用于按天分组卡的上下圆角。"""
    if radius:
        d.rounded_rectangle(box, radius=radius, fill=color, corners=corners)
    else:
        d.rectangle(box, fill=color)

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
    ('CPI', [('美股', '利空'), ('2Y', '利空')]),
    ('台积电', [('TSM', '利多'), ('AI股', '利多')]),
    ('Costco', [('COST', '利多'), ('消费股', '利多')]),
    ('Colossus', [('SPCX', '利空'), ('数据中心', '利空')]),
    ('罗素', [('美股', '利多')]),
    ('纳斯达克 100', [('美股', '利多'), ('AI股', '利空')]),
    ('拨款到期', [('美股', '利多'), ('2Y', '利多')]),
    ('Warren', [('NVDA', '利空'), ('AI股', '利空')]),
    ('Oracle', [('ORCL', '利多'), ('AI股', '利多')]),
    ('Cook', [('美股', '利空'), ('2Y', '利空')]),
    ('G20', [('美股', '中性'), ('人民币', '中性')]),
    ('PPI', [('美股', '利空'), ('2Y', '利空')]),
    ('Bowman 参议院', [('美股', '中性'), ('2Y', '中性')]),
    ('Anthropic', [('AI股', '利多'), ('美股', '利多')]),
    ('Williams', [('美股', '利空'), ('2Y', '利空')]),
    ('零售销售', [('美股', '利多'), ('消费股', '利多')]),
    ('Bowman 货币', [('美股', '中性'), ('2Y', '利空')]),
    ('LPSC', [('电力股', '利多'), ('数据中心', '利多')]),
    ('Accenture', [('ACN', '利空'), ('AI股', '中性')]),
    ('英国央行', [('英镑', '利空'), ('美股', '利多')]),
    ('欧洲央行', [('欧元', '利多'), ('美股', '中性')]),
    ('新屋开工', [('美股', '中性'), ('住房股', '利空')]),
    ('Lutnick', [('NVDA', '利多'), ('AI股', '利多')]),
    ('PUCT', [('电力股', '利空'), ('数据中心', '利空')]),
    ('美光', [('MU', '利空'), ('内存股', '利空')]),
    ('耐克', [('NKE', '利空'), ('消费股', '中性')]),
    ('日本央行', [('日元', '利空'), ('美股', '利多')]),
    ('周度期权到期', [('BTC', '利空'), ('ETH', '中性')]),
    ('四巫日', [('美股', '利多')]),
    ('众议院表决', [('NVDA', '利空'), ('AI股', '利空')]),
    ('谘商会', [('美股', '利空'), ('消费股', '利空')]),
    ('20 年期国债拍卖', [('美债', '利多'), ('美股', '中性')]),
    ('PJM 2029/30 容量拍卖结果公布', [('电力股', '利多'), ('数据中心', '利空')]),
    ('Eisenkot 首次会晤', [('油价', '中性'), ('黄金', '中性')]),
    ('PCE', [('美股', '利多'), ('2Y', '利空')]),
    ('中美贸易停火延期', [('美股', '利多'), ('AI股', '利多')]),
    ('圣诞停火', [('油价', '利空'), ('黄金', '利空')]),
    ('提前收盘', [('美股', '利多')]),
    ('季度期权到期', [('BTC', '利多'), ('ETH', '利多')]),
    ('圣诞节休市', [('美股', '中性')]),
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
# 2026-12-12 round (Sat, window unchanged 12-07 ~ 12-18): FTSE Russell
# rebalance effective after 12-11 close (Anthropic into Russell 1000/
# Top 200/Small Cap Completeness, 100% growth, ~$2.5bn passive buying,
# ~$88bn rebalance trade est.; S&P +0.28% to 7066.17, Nasdaq +1.09%,
# Dow -0.31%, VIX ~23.25) -> published, stocks bullish. New rows:
# Nasdaq-100 annual reconstitution list due 12-11 20:00 ET (12-12 09:00
# Beijing; Anthropic confirmed for 12-21, HLT/GM/KMB likely adds,
# CRWV/ODFL deletion risk, forced ANT buying est. $12.7-20.1bn on 12-18);
# federal funding expiry 12-11 23:59 ET (House 344-74 CR to 2027-03-19,
# Senate cloture 85-14 on 12-11, final vote/signing unconfirmed at run
# time -> aversion likely, bullish); White House Cook panel reported
# 12-14 (agenda undisclosed, Fed-independence wildcard -> bearish);
# BoE 12-17 12:00 London (Bank Rate 4.00%, market ~80-90% pricing hike
# to 4.25%, Reuters poll flipped to hike 34/60 -> GBP bullish, stocks
# bearish); Deribit weekly expiry 12-18 08:00 UTC (BTC OI ~$1.34bn max
# pain $52k vs spot ~$46.5k, ETH ~$0.14bn max pain $1520 vs ~$1438 ->
# bullish pin bias). US-Iran 12-12 update: Brent -~5.7% intraday 12-11
# to ~$85.0 (Aug low), WTI ~$77.2 on de-escalation pricing (House war
# powers vote 213-208 on 12-10, Eisenkot government approved 58-50
# ousting Netanyahu, Araghchi mediator proposal incl. Hormuz reopening
# executable in two days) -> expected oil/gold flipped to bearish.
# 2026-12-13 round (Sun, window unchanged 12-07 ~ 12-18; rolls Mon):
# Nasdaq-100 list published 12-11 after close (adds ANT/GM/HLT/KMB/MDLN,
# removes ALNY/CRWV/DXCM/MCHP/ODFL, effective 12-21) -> stocks neutral,
# AI bullish (ANT forced buying, CRWV exit offsets). Funding: Senate
# 82-14 final passage 12-11 evening, Trump signed 12-12, shutdown averted,
# CR to 2027-03-19 -> bullish. New rows: G20 Miami summit 12-14~15 +
# Trump-Xi (trade truce expires 2027-01-10, no joint declaration expected
# -> neutral); Bowman Senate testimony 12-15 10:00 ET + Yale speech
# 12-16 09:00 ET (first post-hike Fed voices -> neutral / 2Y bearish);
# Accenture Q1 FY27 12-17 premarket (cons EPS ~$3.90-3.94, rev ~$19.35bn
# -> neutral). PPI cons -0.1% MoM, retail cons 0.0% added. Iran 12-13:
# Brent settled 12-11 $84.77 (-6%, Aug low; alt print $83.04), WTI
# $77.20; IRGC claims supertanker mine fire in southern Hormuz
# (unverified); FT: Iran widening attacks on Gulf exports; IEA cut 2027
# surplus outlook -> expected oil/gold stays bearish.
# 2026-12-14 round (Mon, window rolls to 12-14 ~ 12-25): prior week
# (12-07~12-12, all published) dropped; no published rows remain.
# Updates: G20 Xi arrived Miami 12-13, Trump-Xi dinner ET 12-15 evening,
# White House downplaying breakthrough; LPSC injunction hearing set for
# the morning of the 12-16 vote + Sierra Club BAAJA motion 12-10.
# New tail rows: PJM bidding close (ET 12-15) + results (ET 12-22 after
# 16:00, cap $337.83, likely 4th cap clearing -> power bullish, data
# center bearish); PUCT reviews ERCOT Batch Zero 12-17; Nasdaq-100 +
# S&P 500 rebalance effective pre-open 12-21 (ANT in, CRWV out, passive
# buying concentrated 12-18 close -> neutral on the day); Starship
# Flight 16 NET ET 12-20, window 12-20~23, unconfirmed -> neutral;
# Conference Board confidence 12-22 (Nov 103.3, +11.4 -> neutral);
# 20Y reopening auction ET 12-22 (size announced 12-17 -> bonds
# bearish); Nov PCE + Q3 GDP third estimate 12-23 (core PCE Oct 3.3%
# YoY, Nov core MoM exp ~+0.2%, GDP 2nd est +4.3% -> hawkish, bearish);
# Christmas Eve early close ET 12-24 13:00 + Christmas closed 12-25;
# Deribit quarterly expiry 12-25 (BTC OI ~$9.8bn Deribit, max pain
# $64k vs spot ~$47.9k; ETH ~$1.2bn, max pain $1900 -> pin bias
# bullish). Iran 12-14: IRGC claims 5 tankers hit mines Sun (3+2,
# unverified), Brent Fri settle $84.77 (-6%) not yet pricing weekend
# claims -> expected oil/gold stays bearish.
# 2026-12-15 round (Tue, window 12-14 ~ 12-25): 3 rows newly published
# (Cook hearing held closed-door 12-14 08:00 ET, Cook/lawyer absent, panel
# acknowledged no active DOJ criminal probe, recommendation pending ->
# bearish both; Huang reply deadline passed with no public reply seen,
# 4 senators instead wrote Lutnick demanding Nvidia licence revocation ->
# NVDA/AI bearish; Oracle Q2 rev $22.09bn +38%, adj EPS $2.04, both above
# guide/consensus, RPO $638bn, FY guide held, AH +4.3% -> bullish both).
# G20 day 1 done but summit/dinner still ahead -> stays expected, focus
# updated. New rows: Williams keynote ET 12-15 13:15 (neutral); Ukraine
# Christmas ceasefire 12-24~26 announced at G20 (oil/gold bearish).
# Starship Flight 16 target confirmed by SpaceX: ET 12-20 16:00 window,
# backups 12-21/22, else stand down to Jan 4. Bowman prepared testimony:
# bank thresholds, no monetary-policy comment. Iran 12-15: Brent settled
# 12-14 $84.78 (+$0.01), WTI $77.52; IRGC/Navy claim 2/6 more tankers hit
# mines (unverified, US denies weekend hits); OPEC Nov Saudi output
# 9.50mb/d -> expected oil/gold stays bearish.
# 2026-12-16 round (Wed, window 12-14 ~ 12-25): 5 rows newly published
# (G20 closed, Doral Declaration silent on Ukraine, AI own-policies, Trump-Xi
# dinner ET 12-15 17:30 under way, no readout yet, truce extension unannounced
# -> neutral both; Nov PPI headline -0.1% MoM/+5.7% YoY but core +0.4% vs
# +0.2% cons, Jan hike ~83%, S&P -1.30% -> bearish both; Bowman testimony
# capital rewrite done, no policy signal -> neutral; Anthropic 303m-share
# unlock absorbed, ANT record $131.84, close +~4.9% -> bullish both;
# Williams: further tightening likely in 2027, 2% only in 2029, AI a
# persistent inflation driver -> bearish both). PJM bidding closed ET 12-15,
# results ET 12-22. Iran 12-16: Brent settled 12-15 $83.17 (-1.9%, 4-mo low),
# WTI $76.08; UKMTO confirms 2 tankers hit off Oman 12-14 incl Nakilat LNG
# Al Kharsaah; Iran claims 8 mined, CENTCOM denies; Rezaei orders strikes on
# US blockade ships coming too close -> expected oil/gold stays bearish.
# 2026-12-17 round (Thu, window 12-14 ~ 12-25): 3 rows newly published
# (Nov retail 0.0% MoM inline, control +0.7% vs +0.4% cons, S&P +1.17%
# -> bullish both; Bowman Yale: backs hike, core PCE tracking 3.4% YoY,
# but gradual/not preset, watch prior 50bp, AI financing risk warning
# -> stocks neutral, 2Y bearish; LPSC 4-1 approves Entergy 7 gas plants
# ~$15bn for Meta Hyperion + Cottonwood -> bullish both). G20 dinner:
# no truce extension / no AI guardrails announced, China readout says
# Trump willing to export more chips -> stays neutral. UK Nov CPI 3.6%
# (cons 3.7%) trims BoE hike pricing to ~74%. Iran 12-17: Brent settle
# $86.18 (+3.6%), IRGC claims 4 tankers ablaze (unverified), UKMTO
# confirms hit off Ras Al Khafji, drones near Basra -> expected oil
# flipped bullish, gold neutral (fell 1.7% on yields). Ukraine: 3404
# prisoner swap under way (500+~501 per side), truce terms discussed.
# 2026-12-18 round (Fri, window 12-14 ~ 12-25): 8 rows newly published
# (ACN rev $19.44bn/EPS $4.06 beat but FY EPS guide cut on FX, stock
# -3.13% -> ACN bearish, AI neutral; BoE surprise hold 4.00% 5-4 vs
# hike priced, GBP ~1.27 Mar-2025 low -> GBP bearish, stocks bullish;
# ECB +25bp deposit 2.75% as unanimously expected, 2027 infl 3.1%
# -> EUR bullish, stocks neutral; Nov housing starts 1.191m -7.1%,
# single-family 786k May-2020 low -> housing bearish; Lutnick hearing
# read as worst-case avoided, NVDA +11.75%, Nasdaq +4.14% -> bullish;
# PUCT heard ERCOT, Batch Zero study pushed to Apr-Oct 2027, report
# 2027-10-08 -> bearish both; MU rev $63.61bn/adj EPS $39.93 above
# guide top, Q2 guide $68bn, but AH -8.7% -> bearish both; NKE rev
# $11.02bn -11%/EPS $0.37 miss, China -32%, AH -1.9% -> NKE bearish).
# Updates: SpaceX FAA licence Rev 11.0 issued 12-14; 20Y reopening
# $13bn announced 12-17. Iran 12-18: Brent settle $89.66 (+4%),
# >=8 tankers hit in 24h, most since Feb -> expected oil stays
# bullish, gold neutral. Ukraine: EU summit shortened to 12-16,
# EUR45bn loan decision pushed to late Jan; Trump says 2,004 freed.
# 2026-12-19 round (Sat, window 12-14 ~ 12-25): 4 rows newly published
# (BoJ +25bp to 1.50% 7-2 as priced, Ueda no preset pace, yen gave back
# gains to ~161.3-161.7 -> JPY bearish, stocks bullish; Deribit weekly
# BTC settled $44,787 vs $50k max pain -> BTC bearish, ETH $1,429 near
# $1,450 -> neutral; Michigan final 56.4 vs 55.7 prelim, infl exp
# unrevised 3.5%/3.2% -> bullish both, already in DIRECTIONS; quad
# witching ~$7.6tn record expiry absorbed, S&P +1.46% -> bullish).
# Updates: Conf Board cons 101.8; Deribit quarterly 12-18 read BTC OI
# ~210k/$9.4bn max pain $62k. Iran 12-19: Brent settle $90.01 (+0.4%),
# weekly +6% -> expected oil stays bullish, gold neutral. Ukraine:
# next Abu Dhabi round possible after New Year, Peskov says truce
# excludes Black Sea.
# 2026-12-21 round (Mon, window rolls to 2026-12-21 ~ 2027-01-01):
# 12-14~12-20 published rows dropped, no published rows remain.
# Starship Flight 16 scrubbed ET 12-20 (ground propellant leak),
# retry ET 12-21 16:00 = BJ 12-22 05:00. New rows: House chip
# export-control vote, Trump-Eisenkot, Cook speech, Colossus 3
# appeal deadline, 2/5/7yr auctions, Ohio HB 176 deadline, FOMC
# minutes BJ 12-31 03:00, New Year ceasefire, year-end session,
# Deribit Jan-1 weekly, New Year closure. Deribit quarterly max
# pain updated $62k. Iran/Ukraine continuous rows updated 12-21.
# 2026-12-23 round (Wed, window 12-21 ~ 2027-01-01): 5 rows newly
# published (Conf Board Dec 92.2 vs cons ~101.8, expectations 73.8 <80
# -> bearish both; 20Y reopening 5.440%, tail +0.1bp, BTC 2.80 ->
# bonds bullish, stocks neutral; Ship 43 caught ET 12-22 14:46, first
# double catch -> SPCX bullish via existing SPCX key; PJM cleared at
# cap $337.83, shortfall 16,313MW -> power bullish, data center
# bearish; Trump-Eisenkot held ET 12-22 17:00 ~75min closed, no strike
# or deal announced -> neutral both). Trump hesitation on S.6088
# ('we'll see', pocket-veto clock) flips signing expected to bullish.
# 2026-12-24 round (Thu, window 12-21 ~ 2027-01-01): PCE/GDP published
# (core PCE y/y 3.4% hot, m/m +0.2% in line, GDP 4.3% held; stocks rose
# +0.82% -> stocks bullish, 2Y bearish as yields climbed); new row
# US-China Busan truce extended 6m to 2027-07-10 -> bullish both.
# 2026-12-25 round (Fri, window 12-21 ~ 2027-01-01): Christmas ceasefire
# day 1 broadly held, no deep strikes, mutual frontline violation claims
# -> oil/gold bearish; Christmas Eve early close S&P +0.71% to 7430.93
# -> stocks bullish; Colossus 3 appeals filed 12-22/23, supervisors'
# hearing within 60 days -> SPCX/data center bearish. Trump 12-24 said
# he will sign S.6088, no veto; chips slipped (SOX -0.90%) -> signing
# expected flipped to NVDA/AI bearish. Deribit quarterly OI ~195k BTC.
# 2026-12-26 round (Sat, window 12-21 ~ 2027-01-01): Deribit quarterly
# settled BTC $49,697.15 (max pain $60k missed by ~17%, calls >=$50k
# worthless; BTC briefly >$50k first since 12-10, ETH $1,572.20) ->
# BTC/ETH bullish on price; Christmas closure, crypto rose (BTC +1.5%
# ~$49,774) -> stocks neutral; Christmas ceasefire ended BJ 12-26
# 05:01 broadly held, mutual violation claims, Russian ballistic
# strike on Kyiv right after expiry. S.6088 still unsigned as of
# ET 12-25, China commerce ministry repeated countermeasure threat.
# Ohio HB 176 presented 12-21, deadline ~01-01 (row moved to 01-01).
# Jan hike pricing ~85%. Deribit Jan-1 OI ~$0.82bn, max pain $47k.
EXPECTED_DIRECTIONS = [
    ('PJM 2029/30 容量拍卖竞价截止', [('电力股', '利多'), ('数据中心', '利空')]),
    ('PJM 2029/30 容量拍卖结果公布', [('电力股', '利多'), ('数据中心', '利空')]),
    ('密歇根', [('美股', '利多'), ('消费股', '利多')]),
    ('美-伊', [('油价', '利多'), ('黄金', '中性')]),
    ('美俄乌', [('油价', '利空'), ('黄金', '利空')]),
    ('谘商会', [('美股', '中性'), ('消费股', '中性')]),
    ('20 年期国债', [('美债', '利空'), ('美股', '中性')]),
    ('PCE', [('美股', '利空'), ('2Y', '利空')]),
    ('提前收盘', [('美股', '中性')]),
    ('Eisenkot', [('油价', '利多'), ('黄金', '中性')]),
    ('Colossus 3', [('SPCX', '利空'), ('数据中心', '利空')]),
    ('2 年期与 5 年期', [('美债', '利空'), ('美股', '中性')]),
    ('7 年期国债', [('美债', '利空'), ('美股', '中性')]),
    ('HB 176', [('电力股', '中性'), ('数据中心', '利空')]),
    ('会议纪要', [('美股', '利空'), ('2Y', '利空')]),
    ('最后交易日', [('美股', '中性')]),
    ('周度期权到期（元旦）', [('BTC', '中性'), ('ETH', '中性')]),
    ('元旦休市', [('美股', '中性')]),
    ('Ship 43 塔架回收', [('SPCX', '利多'), ('美股', '中性')]),
    ('Trump 是否签署', [('NVDA', '利空'), ('AI股', '利空')]),
    ('Cook 免职审查报告', [('美股', '利空'), ('2Y', '利空')]),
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
img = Image.new('RGB', (W, H), BG)  # M3 surface 实色底，无渐变/光晕
d = ImageDraw.Draw(img)
f_title = font(62, True); f_sub = font(26); f_hdr = font(HDR_FS, True)
f_cell = font(FS); f_dir = font(FS, True); f_exp = font(FS, True); f_small = font(21); f_group = font(26, True)
FONTS = {'cell': f_cell, 'dir': f_dir, 'exp': f_exp}

y = MARGIN
# M3 大标题层级：标题直接落在 surface 上，不套面板（与雷达 v11 一致）
d.text((MARGIN + 18, y + 14), '投研终端｜事件日历', font=f_title, fill=TEXT)
d.text((MARGIN + 18, y + 104), '本周一至下周五红色重要事件 · 按天分组  ｜  执行：北京时间 2026-12-26 07:46  ｜  窗口：2026-12-21 ~ 2027-01-01  ｜  日期与时间均为北京时间',
       font=f_sub, fill=MUTED)
y += TITLE_H + 24
# column header band: left edge MARGIN+18, right W-MARGIN-6（色带左右留边，防盖边）
_fill(d, (MARGIN + 18, y, W - MARGIN - 6, y + HDR_H), SURFACE_LOW, radius=28)
d.line([(MARGIN + 18 + 28, y + HDR_H - 1), (W - MARGIN - 6 - 28, y + HDR_H - 1)], fill=SEP, width=1)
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
    # 按天分组卡：组头 surfaceContainer，上圆角 28；末行下圆角收口
    _fill(d, (MARGIN + 18, y, W - MARGIN - 6, y + GROUP_H), SURFACE,
          radius=28, corners=(True, True, False, False))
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
        # published rows: green tonal tint (progress marker); others zebra tonal.
        # No per-row left accent bar (user: unnecessary; dot shows importance).
        last = idx == len(gd['rows']) - 1
        row_fill = GREEN_TINT if is_pub else (SURFACE_LOW if idx % 2 == 0 else SURFACE_ODD)
        _fill(d, (MARGIN + 18, y, W - MARGIN - 6, y + rh), row_fill,
              radius=28 if last else 0,
              corners=(False, False, True, True) if last else None)
        mod = c[2].split()[0]
        mc_bg, mc_fg = MOD.get(mod, ((74, 68, 88), (234, 221, 255)))
        x = MARGIN + 18
        col_vals = [(rl['time'], f_cell, TEXT), (None, None, TEXT),
                    (rl['event'], f_cell, TEXT), (rl['assets'], f_cell, TEXT),
                    (None, None, TEXT), (None, None, TEXT)]
        for i, (lines, fnt, fill) in enumerate(col_vals):
            wcol = COLS[i] if i < 5 else FOCUS_W
            if i == 1:
                # 模块 tonal pill chip（全胶囊）
                d.rounded_rectangle([x + 8, y + 10, x + wcol - 8, y + 44], radius=17, fill=mc_bg)
                d.text((x + wcol / 2, y + 27), f'{mod} {MOD_NAME.get(mod, "")}',
                       font=font(21, True), fill=mc_fg, anchor='mm')
            elif i == 4:
                d.ellipse([x + 12, y + 12, x + 36, y + 36], fill=accent)
            elif i == 5:
                for j, (ln, fk, lfill) in enumerate(rl['focus_parts']):
                    d.text((x + 8, y + 12 + j * LH), ln, font=FONTS[fk], fill=lfill)
            else:
                for j, ln in enumerate(lines):
                    d.text((x + 8, y + 12 + j * LH), ln, font=fnt, fill=fill)
            x += wcol + 12
        if not last:
            d.line([MARGIN + 18 + 28, y + rh, W - MARGIN - 6 - 28, y + rh], fill=SEP, width=1)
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
