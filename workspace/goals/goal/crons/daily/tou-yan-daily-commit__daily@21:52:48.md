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
  originating_chat_context_json: '{"chat_id":"a90c30af-596f-4463-a125-ab2048f6e263","origin_provider":"main","chat_kind":"direct","event_kind":"message","require_mention":false,"device_id":"094fad4f-9168-48b6-b8b5-3f58d16c5f48"}'
  presentation_locale: zh-CN
---
投研终端统一项目日常维护（/home/hatch，公开 GitHub 库 zawabest/alpha-terminal）。每天检查一次工作区：
1. `cd /home/hatch && git status --short`，看有没有未提交改动。
2. 没有改动：什么都不做，保持静默，不要发空提交、不要汇报。
3. 有改动：先看 `git status` 与 `git diff`，只暂存属于项目的改动（空间源码、hook 脚本与定义、cron 定义、README 与项目文档）；绝不暂存运行态数据（app.db、blobs、node_modules、构建产物、hooks/state、hooks/logs、hooks/runtime、hidden_files、备份 tarball）与任何密钥凭证文件，.gitignore 已拦截这些，暂存前用 `git status` 复核。写一条说清改了什么的提交信息，提交到本地。
4. 提交后用 GitHub 快照推送把改动推到 zawabest/alpha-terminal 的 main 分支（本地无 remote，不走 git push origin）。严格按 /opt/hatch/connectors/github/references/snapshot-push.md 执行：用 `git ls-files --cached --others --exclude-standard -z` 生成清单（排除同步记录文件）；同步记录在 /home/hatch.muse-github-snapshot-sync.json，丢了就按 GitHub list_commits + git ls-files 重建，绝不直接替换或把当前分支头当作缺失的同步历史；先核对远端分支头与各路径的同步基线，有分歧先停下对齐或等用户明确覆盖意图；再用 `github push-files` 推送；成功后把确认的完整 commit SHA 与提交路径追加进同步记录。
5. 绝不自行建库、改 remote、force-push、重写历史（Asendia 旧 key 仍在历史里，绝不重写）。快照推送失败或分歧无法对齐时，把缺口如实汇报到本聊天，等用户处理。
6. 常规成功或无改动时保持静默，不要发例行汇报；只有失败或缺口才汇报。
