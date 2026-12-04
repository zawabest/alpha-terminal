---
id: gov-x-statement-scan
title: 州长言论监控定时扫描
enabled: true
owner: goal:goal
mode: task
schedule:
  kind: interval
  timezone: Asia/Shanghai
  at: 2026-11-06T11:45:18
  every: 4h
delivery: []
metadata:
  tags: [cron:automatic-interval-anchor]
  originating_chat_context_json: '{"chat_id":"a90c30af-596f-4463-a125-ab2048f6e263","origin_provider":"main","original_reply_target_id":"a90c30af-596f-4463-a125-ab2048f6e263","chat_kind":"direct","conversation_id":"a90c30af-596f-4463-a125-ab2048f6e263","parent_conversation_id":"d9ed70e3-e377-44cd-8cb3-257a7d60bae6","provider":"main","delivery_target_id":"a90c30af-596f-4463-a125-ab2048f6e263","event_kind":"message","require_mention":false,"device":"app-audio","device_id":"094fad4f-9168-48b6-b8b5-3f58d16c5f48","voice_call_id":"5D3F9C21-0743-4805-AC22-61C08221B149"}'
  presentation_locale: zh-CN
---
州长言论监控定时扫描（每 4 小时一轮）

监控对象（5 位民主党州长，关于 AI 与数据中心的言论）：
- 得州 Gina Hinojosa — X @GinaHinojosaTX
- 佐治亚 Keisha Lance Bottoms — X @KeishaBottoms（竞选号 @KeishaForGA）
- 俄亥俄 Amy Acton — X @amyactonoh
- 密歇根 Jocelyn Benson — X @JocelynBenson
- 新墨西哥 Deb Haaland — X @DebHaalandNM

每轮步骤：
1. 读去重状态文件 ~/workspace/goals/goal/hidden_files/gov_scan/state.json（seen 列表 + last_scan）。
2. 用 browser.search（news 垂类）按每人一条查询，搜自 last_scan 以来的新内容，关键词：人名 + data center / AI / moratorium / 暂停 / 数据中心。X 原帖优先；X 上没有时，采访、官方声明、竞选视频也算，但必须标注来源类型。
3. 只收与 AI/数据中心直接相关的内容（暂停令、许可、补贴、电费与水、立法、行政令）；与数据中心无关的帖子（胜选致谢、日常政务）不报。
4. 与 seen 逐条比对（按 URL 或标志性原文去重）：只有新发现的才报；已见过的不重复报。
5. 无新发现：只把 last_scan 更新为本轮时间，不发任何消息。

有新发现时：
- 复制模板 ~/alpha-terminal/scripts/gov_monitor_statement_template.py 为 gov_monitor_statement_v<N>.py（N 取当前最大版本号 +1），把 ROWS 换成本轮新发现的条目（时间/州长/核心意思/政策信号四列），OUT 改为同名新 PNG，运行生成信息图。严禁覆盖旧图。
- 同步进言论监控总览空间（slug yan-lun-jian-kong-zong-lan），不再向任何旁聊或主聊天发提醒：生成信息图后调用空间的 refreshMonitors 动作，让空间重读状态文件与 .py 源文件入库；再用 getoverview 核对本轮新发现已出现在空间提醒列表里；若未入库，用 ingestsync 直接写入（alertKey 为新 .py 文件名，entries 按 .py 的 ROWS 原样填，version 为新版本号，occurredAt 为表态时间）。多条新发现合并进同一张信息图、同一条空间记录。同步失败要在本轮汇报里明说，不要静默。
- 把新条目追加进 state.json 的 seen（id 用 governor-YYYY-MM-DD-来源-关键词），并更新 last_scan。

对照表同步（2026-11-09 新增，用户已确认）：
- 对照表文档是投研目标文件区的《五州数据中心暂停对照表》（artifact slug：five-state-data-center-moratorium-table），雷达引用以它为准。
- 只有当新发现改变了某位州长的承诺状态或已生效状态时（新承诺、新行政令、已签署措施、暂停生效/延长/取消、就任后首次表态等），才更新对照表：先核对来源与生效状态（原帖、官方声明优先；媒体转述写「据报道」；来源矛盾或无法确认的，表里标「未确认」并写明矛盾点，不猜结论），再用 artifact.edit 更新该州长的行；改完在主聊天用一两句话告诉用户变化内容。
- 新表态只确认旧承诺未变、无状态变化的，不改表、不打扰用户。
- 每次更新后，把表头的「最后核对」日期改为当天。

输出纪律（照 Trump 监控的规矩）：
- 只做发帖/表态当时的字面内容，不预测价格与方向，不加市场反应、历史相关性或宏观推导链，不跨州长推导。
- 只列该表态直接涉及的政策信号（暂停令在途/已签署/有条件冻结/承诺未变等）。
- 媒体转述无原话的，写「据报道」；来源存疑的，标明冲突点，不当真。
- 中文输出，公司名附股票代码（如有）。
