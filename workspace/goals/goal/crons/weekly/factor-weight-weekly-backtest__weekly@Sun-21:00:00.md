---
id: factor-weight-weekly-backtest
title: 因子权重每周回测
enabled: true
owner: goal:goal
mode: task
schedule:
  kind: weekly
  timezone: Asia/Shanghai
  time: 21:00:00
  dow: [Sun]
timeout_secs: 1800
delivery:
  - chat_id: a90c30af-596f-4463-a125-ab2048f6e263
metadata:
  tags: [cron:exact-time]
  originating_chat_context_json: '{"chat_id":"d9ed70e3-e377-44cd-8cb3-257a7d60bae6","origin_provider":"main","chat_kind":"direct","event_kind":"message","require_mention":false,"device":"app-audio","device_id":"094fad4f-9168-48b6-b8b5-3f58d16c5f48","voice_call_id":"CF050067-E103-4864-A0AC-2E250676E972"}'
  presentation_locale: zh-CN
---
每周日 21:00 跑一次控制台概率因子权重回测校准（10 个因子全保留，只调权重；首轮干跑 2026-12-06 已上线，Brier 0.1812→0.1761）。

空间 slug：tou-yan-zhong-duan-kai-cang-fu-zhu-rong-he-ban。回测脚本：~/workspace/goals/goal/hidden_files/fusion-ronghe/backtest/weekly-backtest.py。报告目录：同一 backtest 目录。

按顺序做：
1. 调 exportChecks（artifact.invoke_action，slug 如上），把返回的完整 JSON 原样存到 /tmp/factor-backtest-state-YYYY-MM-DD.json（YYYY-MM-DD 为本次北京时间日期；不要只存摘要——脚本要读全部 anaJson）。
2. 跑：python3 ~/workspace/goals/goal/hidden_files/fusion-ronghe/backtest/weekly-backtest.py /tmp/factor-backtest-state-YYYY-MM-DD.json YYYY-MM-DD。脚本只读、不写线上；输出 weekly-YYYY-MM-DD.json、weekly-YYYY-MM-DD.md 与 latest-proposal.json。脚本内部已含全部口径：单因子命中率、权重更新 w_new = 1 + (命中率−0.5)、单周变化相对旧权重钳制 ±10%、权重域 [0.25, 2.0]、n<8 不调、全局 Brier 守门（变差减半、仍差全部 revert）。不要另改口径。
3. 读 latest-proposal.json；调 setFactorWeights（artifact.invoke_action），weights 照抄 proposal.weights（不要手改任何数字），runId 用 YYYY-MM-DD，reason 写 Brier 旧→新与守门结论。若新权重与旧权重逐项相同，跳过写入，在简报里写“本周权重不变”。
4. 核验：调 getState 读回 factorWeights，与 proposal 逐项对上才算写进去了。若 setFactorWeights 返回 fileSynced=false，把返回的合并权重 JSON 直接写到 ~/workspace/goals/goal/hidden_files/fusion-ronghe/factor_weights.json（与 app_state 逐值一致），再读回核对。注意：invoke 通道一律不执行特权契约，fileSynced=false 是预期内的常态，不是失败；文件补写后即算同步完成。自动分析运行器（~/hooks/scripts/fusion-ronghe-analyze.ts）每次分析前现读这个文件。
5. 本次运行的最终消息就是每周简报正文（中文、简短，只写简报，不写内部流水）：本周覆盖（判定条数/已分胜负/止损-保本）、平均预测被止损概率 vs 实际止损率、Brier 旧→新、每因子一行（命中率、权重旧→新）、值得注意的发现（只写本周数据支持的，如盘口流动性方向、信号因子拖累）。内部细节（文件路径、动作名、fileSynced）写进 weekly-YYYY-MM-DD.md，不放进最终消息。
6. 简报只发控制台旁聊「投研终端｜控制台」（本次运行的投递目标），绝不发主聊天。不要声称已投递——投递由定时投递走。

铁律：只调权重，不动 base 先验（模型系统性低估止损风险是 base 水平偏差，权重修不了，本任务不动 base）、不改任何因子公式与含义；概率上下限 1%/85% 不变。exportChecks 或脚本失败时不写权重，最终消息只写一句未完成的原因，不编数字、不报完成。

用户定版（2026-12-06）：权重每次被修改时都要做一份简报——包括每周回测改权重，也包括回测之外手动改权重。简报发控制台旁聊，不发主聊天。简报分两部分：① 运行过程——这轮怎么跑的（拉了多少条判定、每因子样本数、哪些因子因样本不足没调、守门怎么判的、权重写进去后有没有读回核对上）；② 结果——Brier 旧→新、每因子权重旧→新、本周值得注意的发现。权重没变时也照发，写明“本周权重不变”及原因。
