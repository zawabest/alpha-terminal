---
id: tou-yan-daily-commit
title: 投研终端每日提交
enabled: true
owner: goal:goal
mode: task
schedule:
  kind: daily
  timezone: Asia/Shanghai
  time: 21:52:48
delivery:
  - chat_id: a90c30af-596f-4463-a125-ab2048f6e263
metadata:
  tags: [cron:timing-window:3600s]
  originating_chat_context_json: '{"chat_id":"a90c30af-596f-4463-a125-ab2048f6e263","origin_provider":"main","original_reply_target_id":"a90c30af-596f-4463-a125-ab2048f6e263","chat_kind":"direct","conversation_id":"a90c30af-596f-4463-a125-ab2048f6e263","parent_conversation_id":"d9ed70e3-e377-44cd-8cb3-257a7d60bae6","provider":"main","delivery_target_id":"a90c30af-596f-4463-a125-ab2048f6e263","event_kind":"message","require_mention":false,"device":"app-audio","device_id":"094fad4f-9168-48b6-b8b5-3f58d16c5f48","voice_call_id":"85F810BC-357A-4948-9FC9-EED2D9017210"}'
  presentation_locale: zh-CN
---
投研终端统一项目日常维护（/home/hatch，私有 GitHub 库）。每天检查一次工作区：
1. `cd /home/hatch && git status --short`，看有没有未提交改动。
2. 没有改动：什么都不做，保持静默，不要发空提交、不要汇报。
3. 有改动：先看 `git status` 与 `git diff`，只暂存属于项目的改动（空间源码、hook 脚本与定义、cron 定义、README 与项目文档）；绝不暂存运行态数据（app.db、blobs、node_modules、构建产物、hooks/state、hooks/logs、hooks/runtime、hidden_files、备份 tarball）与任何密钥凭证文件，.gitignore 已拦截这些，暂存前用 `git status` 复核。写一条说清改了什么的提交信息，提交后推送到私有库 origin。
4. 若 remote 未配置、或推送认证缺失、或推送失败：不要自行建库、不要改 remote、不要 force-push、不要重写历史（Asendia 旧 key 仍在历史里，绝不重写）；把缺口如实汇报到本聊天，等用户处理。
5. 常规成功或无改动时保持静默，不要发例行汇报；只有失败或缺口才汇报。
