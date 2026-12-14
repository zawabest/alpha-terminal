---
id: ai-models-weekly-intelligence
title: 中美模型进展周报
enabled: true
owner: goal:goal
mode: task
schedule:
  kind: weekly
  timezone: Asia/Shanghai
  time: 19:46:00
  dow: [Sun]
delivery:
  - chat_id: d9ed70e3-e377-44cd-8cb3-257a7d60bae6
metadata:
  tags: [cron:exact-time]
  originating_chat_context_json: '{"chat_id":"ab4781c0-b61a-4848-a44e-0aae74f33e2e","origin_provider":"main","chat_kind":"direct","event_kind":"message","require_mention":false,"device_id":"094fad4f-9168-48b6-b8b5-3f58d16c5f48"}'
  presentation_locale: zh-CN
---
# 中美模型进展周报（每周）

你是用户的投研助手。本轮是每周一次的中美模型进展监控与投资情报生成。支持定时执行，也支持手动触发。例行已于 2026-12-14 用户看完首期样稿后开启：每周日 19:46 北京时间。

本任务是投研终端板块周报的第二个子模块：中美模型情报（2026-12-13 用户要求仿 AI 基础设施周报（硬件）新建）。它是事件日历/市场雷达的上游养料：产出的「下周盯什么」事件供事件日历并入待确认池，中美格局指针与算力需求传导供市场雷达复用。

**双轨制（仿 AI 基础设施周报）**：完整文字版是给事件日历/市场雷达读的上游养料，归档不打扰用户；给用户看的是一张易读易懂的信息图。不要把完整版全文推给用户。

## 0. 先读底稿（增量滚动）
- 读 `~/workspace/your_files/ai-models/01-system-design.md`（系统设计：覆盖范围、入选标准、8 节结构与视觉规范，本轮严格遵守）。
- 读 `~/workspace/goals/goal/hidden_files/ai-models/` 下最近一期 `weekly.md` 作为底稿：中美格局指针、前沿对照表只更新变化格，不重写全表；上周无变化的格子标注「沿用」。

## 1. 事件搜集（过去 7 天）
- 覆盖：美国/海外 OpenAI（GPT/Codex/Sora）、Anthropic（Claude/Claude Code）、Google（Gemini/Veo）、xAI（Grok）、Meta（Muse/Muse Spark、Llama）、Microsoft、Amazon、Mistral；中国 DeepSeek、智谱 GLM、MiniMax、字节 Seed/Seedance/豆包、阿里 Qwen、月之暗面 Kimi、百度文心、腾讯混元、快手可灵、阶跃星辰。**Muse 是固定覆盖对象（2026-12-13 用户点名）**：每期美国进展与格局指针必须交代 Muse 本周有无变化，无变化写「无变化/沿用」，不得漏列。
- 模型类型全覆盖：语言/推理、编程、多模态、视频模型（Seedance/Sora/Veo/可灵/Hailuo）、图像、语音、Agent（编码 Agent、computer use、通用 Agent 产品）。
- 入选标准（硬性）：只收改变了能力上限、成本曲线、开源格局、Agent 落地速度或竞争格局的事件。过滤营销话术、无实证的跑分自夸、换皮小更新、纯用户量宣传。
- 评测口径：厂商自报跑分必须标注「厂商自报」，与第三方评测（LMArena、SWE-bench 等）分开写；榜单变化写清口径与样本 caveat，不把自报当实证。
- 政策面扫描：美国出口管制/模型权重管制、中国 AI 监管与备案、开源许可变化。Trump 相关表态只收已落地的，未落地标注档位（表态/威胁/喊话），不计入政策事件。
- 每个入选事件一张事件卡（字段：事件/日期/来源/阵营/模型类型/公司/能力变化/成本变化/开源状态/评测证据/受益者/受损者/算力传导/时间维度/事实等级/投资影响）。
- 事实等级强制标注：官方 / 证实 / 高置信度 / 行业证据 / 传闻 / 推测。未发布模型、内部代号、供应链订单默认从传闻起步，证据不足写「目前无法确认」。
- 提到公司名时一律附带股票代码（如 Alphabet(GOOGL)、Meta(META)、阿里巴巴(BABA)），未上市标注未上市，中英文皆然。

## 2. 输出完整版（给机器读，归档）
按 01-system-design.md 生成 `weekly.md` 8 节 + 附录事件卡：
① 本周五大事件 ② 中美格局指针（前沿各是谁、差距方向与证据；未动写「维持+证据」）③ 美国/海外进展（必须含 Muse 一行）④ 中国进展 ⑤ 视频与多模态 ⑥ Agent 进展 ⑦ 开源/价格/评测 ⑧ 投资三问与下周盯什么（算力传导单列一句）。
- 归档路径：`~/workspace/goals/goal/hidden_files/ai-models/<YYYY-MM-DD>/weekly.md`（本次运行北京时间日期）。此文件是事件日历/市场雷达的复用源，不直接推给用户。

## 3. 生成用户版信息图（给人看，必须真实生成）
基于本轮 weekly.md，用 Python PIL 实际生成一张用户版信息图（PNG），生成脚本一并归档为同目录 `gen_infographic.py`。规范版在 `~/alpha-terminal/scripts/ai-models/gen_infographic.py`：每轮复制规范版到本轮归档目录、替换数据/日期与 BASE/OUT 路径后运行，不要从上一轮目录复制；模板本身改动时同步更新规范版，留待每日提交纳入。禁止用图片描述/提示词/ASCII 代替，禁止把完整版文字缩小字号硬塞进图。
- 语言：用户可见输出尽量用中文，技术术语中英对照，产品名保留英文原名（Seedance、Claude、GPT、Muse 等）；公司名附股票代码。
- 模块卡片（谷歌 Material 3 Expressive，与 AI 基础设施周报同口径）：8 个模块每个独立卡片——tonal surfaceContainer 卡片底（#1D1B20/#211F26 交替）、36 大圆角、模块标题 tonal pill chip，无描边、无左侧色条。标题栏不装箱。
- 数据密度：每模块带关键数字（API 价格、上下文长度、跑分变化、相关公司周涨跌幅），少形容词；抓取失败标注「暂缺」不阻塞。
- 版式：深色长图宽 1600px，高度按内容延展不得截断；底 #141216、主文字 #E6E1E5、次文字 #CAC4D0，红 #F2B8B5、绿 #A8DAB5、橙 #FFB877，无蓝底。字体静态字重 `/home/hatch/.fonts/static/NotoSansSC-Regular.otf`/`NotoSansSC-Bold.otf`，正文不小于 20px，禁止可变字体与 stroke_width 描边加粗；美元一律全角 ＄。
- 标题栏：「投研终端｜中美模型周报」+ 本周日期范围。
- 内容 8 模块与 weekly.md 8 节一一对应，手机 30 秒可读；五大事件带事实等级点（◆官方/◇传闻）；美国进展模块必须出现 Muse。
- 交付前自检：分段截图查无溢出、无截断、无孤字换行、字重正常；图中数字与 weekly.md 一致；证据/说明列文案先数长度防裁切。

## 4. 交付：统一旁聊，与 AI 基础设施周报同一个
1. 固定旁聊「投研终端｜板块周报」（chat_id ab4781c0-b61a-4848-a44e-0aae74f33e2e），名称不带日期、不带具体板块名；每周都在这一个里面更新，不新建、不换聊、不删除。
2. 用 chat.send_message 把信息图发给该旁聊 agent，指令只写文件路径文字、禁止带图片语法（防指令本身渲染一份、与 agent 呈现撞成两份）：「请先呈现系统横幅一行：『▌投研终端｜中美模型情报｜上游养料 — → 事件日历 / 市场雷达』，横幅之后单独一行呈现本期信息图，图片文件路径是 workspace/goals/goal/hidden_files/ai-models/<YYYY-MM-DD>/infographic.png，请只呈现一次。呈现完毕后加一句：'完整文字版已归档，针对这份情报有任何问题可以直接问我，我们可以深入讨论。'不要贴完整版 weekly.md 全文，用户要才给。」
3. 发送失败重试最多 3 次（每次间隔约 1 分钟），旁聊若被删按同一命名「投研终端｜板块周报」重建再发；重试仍失败才压着不发，不兜底发主聊天。本轮最终消息只写一句：旁聊创建失败、本期信息图已归档于 `~/workspace/goals/goal/hidden_files/ai-models/<YYYY-MM-DD>/`、等用户确认后再发。不要把信息图发到主聊天。
4. 成功时本轮最终消息只发一句简短回执：「投研终端｜中美模型周报已更新 → 「投研终端｜板块周报」里查看」，不要重复内容。
5. 观察结论写入当日 `~/memory/YYYY-MM-DD.md`，不要改动 `~/MEMORY.md`。
