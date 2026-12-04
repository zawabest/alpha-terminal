# 投研终端｜统一项目清单

> 目的：把整套「投研终端」当成一个完整统一的项目管理，用一个 git 库管；
> 目标是以后迁移到小程序 / 独立原生 App / Web 应用都方便。
> 库根：`/home/hatch`。本文件：`~/alpha-terminal/README.md`。
> 基线：2026-12-04 15:41 现状（统一库基线提交哈希见下「回滚方法」）。
> 红线：不重建空间、不动 UI、不动分析逻辑、不停用在用 hook、不删在用文件、不动线上数据。
> 空间构建只走 artifact 工具，不在空间目录里 `bun run build`，不手改 `.space-build/`。

## 适用范围

本文件不依赖任何特定 AI 产品、账号或工具名。任何满足以下三条的 AI / Agent 都能按它还原：

- 能读 git 仓库（克隆、看提交历史、看 diff）；
- 能读写文件、运行命令行；
- 能调用所在平台的能力重建空间、旁聊、定时任务与轮询脚本。

术语对照（本文件说法 → 通用概念）：

| 本文件说法 | 通用概念 |
|---|---|
| 空间（space） | 带前后端的托管 Web 应用：前端代码 + 服务端代码 + 内嵌数据库 |
| 旁聊 | 带固定 id 的持久对话线程，消息只发进该线程 |
| cron | 定时任务：按时刻触发，执行一段定义好的提示词/指令 |
| hook | 轮询脚本：按固定间隔运行，命中条件时产出提醒或写回数据 |
| artifact 构建 | 平台构建流程：把空间源码打包发布成可访问的应用 |
| 干跑（dry-run） | 不产生真实副作用的试运行，只验证逻辑与引用 |
| worker | 执行某次任务的 Agent 实例 |

还原时只认“达到什么状态”，不认具体工具名；某个平台能力缺失时，按「已知缺口」处理，不要自行改口径。

## 旧库溯源（已合并删除）

| 旧库 | 末提交 | 状态 |
|---|---|---|
| `~/workspace/ts-spaces/.git` | `195e247b935eb559e96642ad21ae5d05d25b4488`（短 195e247） | 基线 2026-12-04 15:41，工作区干净。**误含 927 个 audits/ 文件与 488 个构建产物文件**（`.bun-cache/`、`.space-build-cvm/`、`client/dist-cvm/`、`server/dist/`），统一库已排除 |
| `~/hooks/.git` | `ca9cd6dda49282b3f4d3785245ebaf17c4be7fe3`（短 ca9cd6d） | 基线 2026-12-04 15:41。合并时有 3 个未提交改动：`runtime/poll-schedule/{fusion-watch,fusion-ronghe-watch,fusion-ronghe-trade-watch}.json`，属运行态，不入统一库 |

整包备份：`~/workspace/backup/2026-12-04-pre-rebuild/spaces-hooks-fusion-20261204.tgz`
（65M，SHA256 `283147b3f23edc251853bf3947e0f95115ef3573ab8294a57cc2e8a38d417a06`，
含四个空间源码＋数据库、hook 脚本＋定义、fusion 数据；同目录有 `README.md` 与 `SHA256SUMS`）。

## 项目范围

投研终端 = 两个空间（控制台、言论监控）+ 三个旁聊（市场雷达、事件日历、控制台）+
定时信息图（RDR 盘前/盘后、EVT 事件日历）、每周 AI Infra 分析、全部 hook。
复用链：事件日历 → 市场雷达。
音乐播放器与薅羊毛不属投研终端（其源码只在重构前备份里，不在统一项目范围、不在库里；还原时不动）。

## 目录结构（库内收录范围）

| 路径 | 内容 | 是否入 git |
|---|---|---|
| `alpha-terminal/` | 本清单 | 是 |
| `alpha-terminal/scripts/` | 规范模板脚本（gov/trump/RDR/EVT/AI Infra 生成器），每轮由 cron worker 复制到归档目录后替换数据运行（第二阶段，2026-12-04） | 是 |
| `workspace/ts-spaces/<slug>/` | 四个空间源码（`client/src`、`server/src`、drizzle 迁移、`space.json`、`icon.webp`、`.xmds-icon`） | 是（除下行排除项） |
| `workspace/ts-spaces/*/node_modules/`、`.space-build*/`、`.bun-cache/`、`client/dist*/`、`server/dist/`、`.harness/`、`audits/`、`blobs/`、`app.db*` | 依赖、构建产物、诊断、线上数据、审计 | 否 |
| `hooks/scripts/` | hook 轮询脚本与分析运行器 | 是 |
| `hooks/definitions/` | hook 定义（`script_path`、`enabled`、`poll_interval_secs`、prompt） | 是 |
| `hooks/runtime/`、`hooks/state/`、`hooks/logs/` | 运行态（poll-schedule、运行日志） | 否 |
| `workspace/goals/goal/files/` | 项目文档（贝叶斯框架等） | 是 |
| `workspace/goals/goal/hidden_files/` | 线上数据与按轮次生成的脚本（见下「数据文件位置」） | 否（只在清单里登记位置） |

## 四个空间

| 空间 | slug | 路径 | runtime | platformVersion |
|---|---|---|---|---|
| 投研终端｜控制台 | `tou-yan-zhong-duan-kai-cang-fu-zhu-rong-he-ban` | `workspace/ts-spaces/tou-yan-zhong-duan-kai-cang-fu-zhu-rong-he-ban/` | typescript | 31 |
| 投研终端｜言论监控 | `yan-lun-jian-kong-zong-lan` | `workspace/ts-spaces/yan-lun-jian-kong-zong-lan/` | typescript | 31 |

## 旁聊

| 旁聊 | chat_id | 备注 |
|---|---|---|
| 投研终端｜控制台 | `a90c30af-596f-4463-a125-ab2048f6e263` | 永久保留 |
| 投研终端｜市场雷达（RDR） | `26efa77b-c40d-4e81-bc6a-efa3b5a215fa` | 盘前盘后共用，永久保留 |
| 投研终端｜事件日历（EVT） | `10cc8dfb-b74c-4be3-89ca-f9596d297562` | 永久保留 |
| 信号监控（空间已删、旁聊保留） | `74aef1e0-8a12-49d4-9e63-d3e5b8c9e272` | 只读保留，不发新内容 |

## cron（只列名与时刻；定义在运行时，不在文件里，不改动）

| cron | 时刻 |
|---|---|
| `daily-events-calendar` | 每日 07:46 北京时间 |
| `execution-radar-morning` | 每日 09:00 ET |
| `execution-radar-evening` | 每日 16:30 ET |
| `ai-infra-weekly-intelligence` | 每周日约 20:46 |
| `gov-x-statement-scan` | 每 4 小时 |
| `yan-lun-jian-kong-zong-lan-daily-sync` | 每日 08:46（空间 managedCronJob，见言论监控 `space.json`） |
| 事件快照（超短线） | 每日 08:46（cron id 未在文件里核实，待核） |

## hook（以 `hooks/definitions/*.json` 为准，2026-12-04 15:41 核实）

| hook | enabled | poll | 脚本 | 状态 |
|---|---|---|---|---|
| `fusion-ronghe-watch` | true | 60s | `fusion-ronghe-watch.sh` | 在用（控制台融合监控） |
| `fusion-ronghe-trade-watch` | true | 60s | `fusion-ronghe-trade-watch.sh` | 在用（控制台盯盘） |
| `evt-calendar-sync-flush` | true | 1800s | `evt_calendar_sync_flush.sh` | 在用（日历同步队列 flush，30 分钟轮询、3 小时退避） |
| `trump-monitor` | true | 300s | `trump_monitor.sh` | 在用（Truth Social 原帖，5 分钟轮询） |

分析运行器：`fusion-ronghe-analyze.ts` 是活的（`fusion-ronghe-watch.json` 引用）。

## 数据文件位置（线上数据，不入 git、不动）

| 数据 | 位置 |
|---|---|
| 控制台数据库 | `workspace/ts-spaces/tou-yan-zhong-duan-kai-cang-fu-zhu-rong-he-ban/app.db`（`fusion_monitors` / `fusion_checks` / `fusion_watches` / `app_state`；2026-12-04 15:32 核实：7 监控 / 8 判定 / 6 盯盘） |
| 融合监控/盯盘文件 | `workspace/goals/goal/hidden_files/fusion-ronghe/monitors.json`、`trades.json` |
| 日历同步队列 | `workspace/goals/goal/hidden_files/events/calendar_sync_queue.json` |
| 事件归档 | `workspace/goals/goal/hidden_files/events/<YYYY-MM-DD>/events.md` |
| 雷达归档 | `workspace/goals/goal/hidden_files/radar/<YYYY-MM-DD-HHMM>/`（`report.md`、`debate.md`、`infographic.png`、`gen_*.py`） |
| AI Infra 周报 | `workspace/goals/goal/hidden_files/ai-infra/` |
| 旧 hook 数据（已停用，留存不动） | `hidden_files/fusion-watch/`、`trade-watch/`、`rebound-watch/` |
| 项目文档 | `workspace/goals/goal/files/bayesian-regime-framework.md` 等（入 git） |

## 从零还原步骤

目标状态：两个空间可访问且数据一致；三个旁聊可发消息；hook 与 cron 全部按表运行；线上数据恢复到备份时点。

1. 克隆仓库：`git clone <仓库地址>`，确认工作区干净、HEAD 在基线或之后。
2. 重建两个空间：用库内 `workspace/ts-spaces/<slug>/` 源码，按所在平台的构建流程发布。
   控制台 `tou-yan-zhong-duan-kai-cang-fu-zhu-rong-he-ban`，言论监控 `yan-lun-jian-kong-zong-lan`。
   构建只走平台流程，不在源码目录里手动打包。
   ⚠️ 须人工确认：空间侧边栏图标在创建时定下，事后改不回来；创建时按清单选好图标。
3. 重建三个旁聊：按「旁聊」表建三个持久对话线程，名称与表一致。
   ⚠️ 须人工确认：重建的旁聊会得到新 chat_id；拿到新 id 后，同步改 cron 正文与 hook 定义里引用的 chat_id。旧 chat_id 只作对照，不可复用。
4. 恢复 hook：按 `hooks/definitions/*.json` 逐项启用，`enabled=true` 的 4 个在用 hook 全部跑起来；脚本路径以定义文件为准。
5. 恢复 cron：按「cron」表逐项重建，时刻与原表一致；定义副本在库内（见「第二阶段」）。
6. 恢复线上数据：先核对整包备份的 SHA256 再解包：
   `~/workspace/backup/2026-12-04-pre-rebuild/spaces-hooks-fusion-20261204.tgz`，
   SHA256 `283147b3f23edc251853bf3947e0f95115ef3573ab8294a57cc2e8a38d417a06`。
   数据库与 monitors.json / trades.json 恢复到备份时点（7 监控 / 8 判定 / 6 盯盘）。
7. 逐项验证，全部通过才算还原完成：
   - 两个空间能打开，控制台监控、判定、盯盘数量与备份一致；
   - 三个旁聊在位，名称与更新后的 chat_id 一致；
   - 4 个在用 hook 干跑全部 silent、exit 0（见「干跑验证」）；
   - cron 时刻与表一致；
   - 冻结项未动：光晕小图标逐字节一致、分析代码逻辑未改。

已知缺口（还原时接受，不自行改口径）：逐轮归档不在 git 里也不在 tarball 里，换机器丢历史归档；
旁聊重建换 chat_id 须同步改 cron 正文；空间图标创建时定、事后改不回来。

## 回滚方法

```bash
# 看历史
git -C /home/hatch log --oneline
# 整个项目回退到某提交（代码回到该时刻；线上数据 app.db/monitors.json 不受影响）
git -C /home/hatch reset --hard <commit>
# 只还原单个文件
git -C /home/hatch checkout <commit> -- <path>
# 查某提交改了什么
git -C /home/hatch show --stat <commit>
```

- 统一库基线提交：`05436492d2ee5bfd0cdf397d7f0071652fc5cc5d`（短 0543649）
- 整包还原（回到 2026-12-04 15:41 现状，含线上数据快照）：
  `tar xzf ~/workspace/backup/2026-12-04-pre-rebuild/spaces-hooks-fusion-20261204.tgz -C /home/hatch`

## 死代码清理（2026-12-04 用户定版：运行时数据不进项目）

已停用的 hook 定义与脚本（`fusion-watch`、`trade-watch`、`rebound-watch` 及其 `.bak` 备份）已从项目中删除，不在库里。旧内容在本地整包备份 `workspace/backup/2026-12-04-pre-rebuild/spaces-hooks-fusion-20261204.tgz` 里可取回。
- 活的不要碰：`fusion-ronghe-analyze.ts`、`fusion-ronghe-watch.sh`、`fusion-ronghe-trade-watch.sh`、
  `evt_calendar_sync_flush.sh`、`trump_monitor.sh`。
- `render_signal_alert.py`：活 hook 不用它；文件留在 `hooks/scripts/`，未删。

## 散落脚本盘点（步骤 5，2026-12-04 已核实完成）

全量盘点：项目脚本共 249 个（`hooks/scripts/` 9 个＋`hidden_files/` 240 个），另有非项目脚本见末行。

- `hooks/scripts/`：清理后剩 6 个（在用 hook 脚本 4 个：`fusion-ronghe-watch.sh`、`fusion-ronghe-trade-watch.sh`、
  `evt_calendar_sync_flush.sh`、`trump_monitor.sh`；分析运行器 1 个：`fusion-ronghe-analyze.ts`；
  `render_signal_alert.py` 1 个）。
  全部由 hook 定义按绝对路径引用（`~/hooks/scripts/...`），是本轮唯一被引用的脚本位置。
- `hidden_files/`：240 个，按轮次生成、多为历史迭代，**本轮零物理搬动**：
  - `radar/<日期>/gen_*.py` 109 个（`gen_infographic.py` 99＋`gen_v8.py` 6＋旧版 v5/v6/v7 各 1）；当前版 `gen_v8.py`，最新在 `2026-12-03-1630`。
  - `events/<日期>/*.py` 68 个（每日 `gen_infographic.py`＋`add_to_calendar.py` 等）。
  - `ai-infra/<周>/gen_infographic.py` 9 个（每周一份）。
  - 顶层 `*.py` 53 个（`trump_monitor_asset_sentiment_v1–v43`、`gov_monitor_statement_v1–v4`、`gen_chart.py`、`gen_equity_png.py` 等）。
  - `rebound-watch/backtest_20261130.py` 1 个。
  - 其余子目录（`fonts/`、`fusion-ronghe/`、`fusion-watch/`、`gov_scan/`、`learning/`、`nvda-treasury-verdict/`、
    `paper/`、`politicians/`、`prep/`、`trade-watch/`）0 个脚本；`paper/` 只剩 1 张 92K 旧图（已删模拟盘残留）。
- 引用核实（grep 全库）：没有任何 hook 定义或空间代码直接执行 `hidden_files/` 里的 `.py`；
  言论监控空间只读它们生成的 PNG（`schema.ts` 记 source filename  pattern），`.py` 本身由各 cron worker 每轮复制执行。
  因此本轮一个都不搬：搬动会打断 cron worker“每轮在新日期目录写一份”的口径。
- 第二阶段（2026-12-04 用户语音批准「你搬呀」，已完成，见下节「第二阶段（搬脚本进库）」）：
  规范模板入 `alpha-terminal/scripts/`，cron/hook 定义已同步改路径；
  逐轮/版本化脚本仍留在 `hidden_files/` 原地（归档记录＋空间按模式读），只登记、不入 git。
- 不属于本项目、不收拢：`workspace/imagine_media/*.py`（HDR 视频/图片制作）、`workspace/email/gmail/cleanup_inbox.py`（邮箱清理）、
  `workspace/fix_v*.py`（媒体修复）。

## 第二阶段（搬脚本进库，2026-12-04 用户批准执行）

做法：不物理搬走逐轮/版本化脚本（那是归档记录与空间读取对象），而是把**规范模板**入 git，
cron/hook 定义改指规范路径；每轮 worker 从规范模板复制到本轮归档目录、替换数据与输出路径后运行，
不再从上一轮目录复制。模板本身（版式/字体/几何）有改动时，同步更新规范副本并提交。

| 规范模板（库内） | 来源（hidden_files 原件，仍在原地） | 引用方改动 |
|---|---|---|
| `alpha-terminal/scripts/gov_monitor_statement_template.py` | 同名原文件（原地删除，原件已是模板、内容逐字节一致，md5 `1d6efea7437353b1d7e2c512a3c76135`） | cron `gov-x-statement-scan` 正文模板路径一处替换 |
| `alpha-terminal/scripts/trump_monitor_asset_sentiment_template.py` | `trump_monitor_asset_sentiment_v43.py`（2026-12-04 最新版；diff 仅头注释＋OUT 改 template png，渲染代码逐字节一致） | hook `trump-monitor` prompt 模板路径一处替换 |
| `alpha-terminal/scripts/radar/gen_v8.py` | `radar/2026-12-03-1630/gen_v8.py`（diff 仅头注释，渲染代码一致） | RDR 盘前/盘后 cron 正文各加一行规范来源说明 |
| `alpha-terminal/scripts/events/gen_infographic.py` | `events/2026-12-04/gen_infographic.py`（diff 仅头注释） | EVT cron 正文加一行规范来源说明 |
| `alpha-terminal/scripts/ai-infra/gen_infographic.py` | `ai-infra/2026-11-29/gen_infographic.py`（diff 仅头注释） | AI Infra cron 正文加一行规范来源说明 |

- 5 个规范脚本全部 `py_compile` 通过；敏感信息扫描通过（无密钥/token/钱包材料；命中均为换行分词的 `TOKEN` 正则变量名）。
- 4 个在用 hook dry_run 验证（见下「干跑验证」新增行）。
- 故意留在原地没搬的项：
  - 全部 240 个 `hidden_files/` 逐轮/版本化脚本：言论监控空间按文件名模式读 v<N>.py 的 rows（搬走会打断空间同步）；
    逐轮 gen_*.py 是每轮归档记录，worker 仍按轮次在新日期目录写一份。
  - `hooks/scripts/` 与 hook 定义：已在第一阶段入 git，无需搬动。
  - 无引用的历史一次性脚本（`gen_chart.py`、`gen_equity_png.py`、`equity_chart_*.py`、`trump_monitor_example*.py`、
    `trump_monitor_sentiment.py` 等）：孤儿，不搬、不删。
  - 备份文档与 recsys 状态文件：不是脚本。
  - 08:46 事件快照 cron：在 cron.list 里不存在，无定义可改。
  - `trump_monitor.sh` 不引用 hidden_files；`render_signal_alert.py` 仅被已停用 hook 引用。
- GitHub 方向（2026-12-04 16:51 用户补充）：后期可能把统一项目放 GitHub；库里不进敏感信息，搬脚本时已顺手把关（见上扫描结果）。
- 还原指南（2026-12-04 16:56 用户定版，见上「从零还原步骤」）：任何 Agent 从 GitHub 拉库后
  还原五个东西（控制台/言论监控空间、市场雷达/事件日历/控制台旁聊）的步骤、验证清单、
  已知缺口与敏感信息说明。5 个在用 cron 定义副本已入库（runonce 历史件不入 git）。
  干跑验证（2026-12-04，全部通过）：库内引用路径 29 项全在 git 里；5 个规范脚本 py_compile 通过；
  tarball SHA256 与记录值一致；4 个在用 hook 定义在 git 里且 enabled=true、脚本存在；
  5 个 cron frontmatter 时刻与指南表一致；RDR/EVT/控制台三 chat_id 在定义文件里引用一致；
  融合分析 prompt 11461 字；
  线上数据库与 monitors.json（7 笔）在原地。4 个在用 hook dry_run 全部 silent（见下）。
  3 个旁聊 + 主聊天经 chat.list 核实均在位（chat_id 与名称与指南一致）。
  已知缺口已如实写入指南：逐轮归档不在 git 里也不在 tarball 里（换机器丢历史归档）；
  旁聊重建换 chat_id 须同步改 cron 正文；空间图标创建时定、事后改不回来。
- 提示词也是项目资源（2026-12-04 用户定版）：hook 定义里的 prompt、脚本里嵌的 prompt
  都属项目必需，原样迁移、不当死代码；4 个 hook 定义文件已在库里、prompt 在内。
- 提示词迁移情况（2026-12-04 补核，逐字比对）：
  - hook 定义 prompt：4 个定义文件全在库里，prompt 逐字在内（fusion-ronghe-watch 11461 字、fusion-ronghe-trade-watch 2062 字、trump-monitor 1167 字、evt-calendar-sync-flush 926 字）。本轮唯一改动是 trump-monitor.json 步骤 4 的模板路径，`git diff` 证明除此一行与 `updated_at_ms` 外 prompt 其余逐字一致；其余 3 个自基线起未动。
  - cron 正文 prompt：5 个在用 cron 的 `.md` 全在库里；本轮更新的 5 个已逐字节核验（运行时回写正文＝staged 正文）。
  - 脚本内嵌 prompt：hidden_files 全部 `.py` 无「你是」式 LLM 提示词（宽泛 grep 命中的是 CARDS 报告文本数据，不是提示词）；live 分析运行器 fusion-ronghe-analyze.ts（318 行）零中文指令串，提示词只在定义文件里。
  - 看着没人用、实际可能是 prompt 的未决文件：**本次盘点为零**。孤儿脚本（gen_chart.py、gen_equity_png.py、trump_monitor_sentiment.py、trump_monitor_example*.py、render_signal_alert.py）prompt 标记均为 0，留在原地未动、未删。唯一接近的例外是超短线备份包 `workspace/backup/chao-duan-xian-jiao-yi-fu-zhu-bei-fen-bao.md`（2350 行提示词快照，每周邮件发用户），按 2026-12-02 定版先不管、等空间定下来自然并，不进 git；其源提示词（空间 engine.ts＋定义＋cron 正文）已在库里。
- GitHub 公开前检查（2026-12-04 补核）：
  - 全库 95 个跟踪文件扫描通过（密钥模式＋高熵字符串＋`token/secret/password` 关键词复核，误报均为 `TOKEN` 分词正则、“烧 token” prose）。
  - `.gitignore` 补了 7 条全局密钥规则（提交 `f153dc1`）：此前 `/*` 只挡库根，allowlist 目录里的 `.env/.pem/.key` 仍可被 `git add`，现 `**/.env*`、`**/*.pem`、`**/*.key`、`**/*.p12`、`**/*.pfx`、`**/*credentials*`、`**/id_rsa*` 全局拦截，逐项 `git check-ignore` 验证过。
  - 运行时数据（`app.db`、`blobs/`、`node_modules/`、构建产物、`hooks/state/`、`hooks/logs/`、`hooks/runtime/`、`hidden_files/`、整包备份 tarball、`crons/runonce/`）全部在忽略列表里，逐项验证过。
  - 库里现有的非凭证标识符（还原必需，公开前用户定公开还是私有）：3 个旁聊 chat_id、主聊天 chat_id、iCloud 日历 id、`yonky.doon@gmail.com`、cron frontmatter 里自动带的设备/会话 UUID。另：库目前无 remote，什么都没推上 GitHub。

## 干跑验证（步骤 6，2026-12-04 清理后）

`HATCH_HOOK_DRY_RUN=1 HATCH_HOOK_RUNTIME=~/hooks/runtime/hatch_hook_runtime.sh bash <脚本>`，4 个在用 hook 全部 silent、exit 0：

| hook | 结果 |
|---|---|
| `fusion-ronghe-watch.sh` | silent，`no_trigger`，monitors 7（与 `monitors.json` 7 笔一致） |
| `fusion-ronghe-trade-watch.sh` | silent，`no_active_trade`（`trades.json` 为空） |
| `evt_calendar_sync_flush.sh` | silent，`queue empty or nothing due`，due 0（队列 `{"ops": []}`，BAAJA 回填 op 已 flush） |
| `trump_monitor.sh` | silent，`no new market posts` |

结论：清理未造成任何引用断裂；线上数据未动（`trades.json` 空、`monitors.json` 7 笔、同步队列空）。

## 关键冻结项（重构不动）

- 光晕小图标：`App.tsx` 的 `GlowGlyph`（约 1587 行起）＋`theme.css` 的 `icon-glow`（1.8s 呼吸动画），
  2026-12-03 用户定版冻结；拆分前后必须逐字节一致（`git diff` 核对）。
- 分析代码（`full-engine.ts` 等）只挪文件、不改逻辑；`App.tsx` 拆分验收：类型检查通过、离线用例通过、
  `git diff` 证明除 import/export 外无逻辑改动；任一项不通过就 `git checkout` 还原拆分、如实报告未完成。
- 2026-12-04 拆分已完成并通过验收（提交见 `git log`）：`App.tsx` 3523→1534 行，新建 13 个模块文件（最大 374 行）；
  类型检查通过（协调员独立重跑，exit 0）；GlowGlyph/TrendIcon/SignalIcon 逐字节一致（独立逐段核对）；
  `App()` 函数体逐字节一致；`App.tsx` 新增 40 行全为 import；`theme.css` 零改动（sha256 不变）。
  `App()` 本体 1474 行为单个函数、无法再拆，故 `App.tsx` 比约 1500 行目标多 34 行；唯一非逻辑改动是一处
  注释块在 `checks.tsx` 内换了位置（“未通知记录”节注释，原文逐字未变）。
