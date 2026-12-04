# 投研终端｜统一项目

> **本文件的作用（2026-12-04 用户定版）：让一个新的 AI / Agent（记忆清空后）能从 GitHub 拉下这个库，
> 把下面五个东西完整还原回来。作用跟打包备份一样。**
>
> 完整清单（含目录结构、hook 表、cron 表、数据位置、回滚方法）在
> `alpha-terminal/README.md`；本文件只写“怎么从零还原”，不重复清单细节。
> 本文件不依赖任何特定 AI 产品、账号或工具名；术语对照见清单里的「适用范围」。

## 要还原的五个东西

| # | 东西 | 标识 | 还原后必须长这样 |
|---|---|---|---|
| 1 | 控制台空间 | slug `tou-yan-zhong-duan-kai-cang-fu-zhu-rong-he-ban`，名「投研终端｜控制台」 | 空间能打开；正在监控 / 盯盘数据与还原前一致 |
| 2 | 言论监控空间 | slug `yan-lun-jian-kong-zong-lan`，名「投研终端｜言论监控」 | 空间能打开；提醒时间线与还原前一致 |
| 3 | 市场雷达旁聊 | chat_id `26efa77b-c40d-4e81-bc6a-efa3b5a215fa`，名「投研终端｜市场雷达」 | 同一个旁聊（不是新建的同名聊），盘前盘后共用，永久保留 |
| 4 | 事件日历旁聊 | chat_id `10cc8dfb-b74c-4be3-89ca-f9596d297562`，名「投研终端｜事件日历」 | 同一个旁聊（不是新建的同名聊），永久保留 |
| 5 | 控制台旁聊 | chat_id `a90c30af-596f-4463-a125-ab2048f6e263`，名「投研终端｜控制台」 | 同一个旁聊（不是新建的同名聊） |

主聊天 chat_id `d9ed70e3-e377-44cd-8cb3-257a7d60bae6`（川普发帖提醒发主聊天，不走旁聊）。

范围（2026-12-04 用户定版）：投研终端 = 上面 2 个空间 + 3 个旁聊 + 定时信息图、事件日历、
每周分析、hook。**音乐播放器与薅羊毛不属投研终端**，不在本还原指南范围内
（其源码只在重构前备份 tarball 里，不在库里，还原时不用动它们）。

## 先分清三类东西：什么在 git 里、什么只在机器上、什么只在平台上

| 类别 | 内容 | 还原方式 |
|---|---|---|
| **在 git 里**（GitHub 拉下来就有） | 控制台与言论监控两个空间的源码（`workspace/ts-spaces/<slug>/`）、全部 hook 脚本与定义（`hooks/scripts/`、`hooks/definitions/`，含定义里的 prompt）、规范模板脚本（`alpha-terminal/scripts/`）、7 个在用 cron 的定义副本（`workspace/goals/goal/crons/` 下 daily/hourly/weekly，runonce 历史件不入 git）、项目文档（`workspace/goals/goal/files/`）、本文件与 `alpha-terminal/README.md` | `git clone` 后按下面步骤重建 |
| **只在机器上**（不在 git 里；同一台机器上记忆清空也不丢，换机器就没了） | 4 个空间的线上数据库（`workspace/ts-spaces/*/app.db*`）、全部逐轮归档与线上数据（`workspace/goals/goal/hidden_files/`：events/radar/ai-infra 归档、fusion-ronghe/monitors.json、trades.json、日历同步队列）、整包备份 tarball（`~/workspace/backup/2026-12-04-pre-rebuild/spaces-hooks-fusion-20261204.tgz`，65M，SHA256 见下） | 同一台机器：直接用现成文件，不用还原；换机器：先从 tarball 恢复空间数据库与 hook 数据，逐轮归档无法从 tarball 恢复（见“已知缺口”） |
| **只在平台上**（不在 git、也不在机器上） | 5 个旁聊本身、两个空间的已发布构建、cron 与 hook 的运行时注册状态 | 旁聊：按 chat_id/name 查到就复用，找不到才重建（见下）；空间：用 artifact 工具从源码重新构建发布；cron/hook：按定义文件重新注册 |

## 还原步骤

### 0. 拉库与核对基线

```bash
git clone <本库 GitHub 地址> && cd <库目录>
git log --oneline -5        # 应看到第二阶段提交（规范模板脚本入库、trump-monitor 路径）
git status --short          # 应干净
```

整包备份 tarball（同一台机器上才有；换机器先把它拷过来）：
`~/workspace/backup/2026-12-04-pre-rebuild/spaces-hooks-fusion-20261204.tgz`，
SHA256 必须是 `283147b3f23edc251853bf3947e0f95115ef3573ab8294a57cc2e8a38d417a06`。
对不上就不要用，先问用户。

### 1. 控制台空间（slug `tou-yan-zhong-duan-kai-cang-fu-zhu-rong-he-ban`）

1. 源码在 `workspace/ts-spaces/tou-yan-zhong-duan-kai-cang-fu-zhu-rong-he-ban/`（git 里有）。
   用 artifact 工具从源码重新构建发布。**红线：不重建空间、不动 UI、不动分析代码；
   构建只走 artifact 工具，不在空间目录里 `bun run build`，不手改 `.space-build/`。**
   光晕小图标（`App.tsx` 的 `GlowGlyph`＋`theme.css` 的 `icon-glow` 1.8s 呼吸动画）是
   2026-12-03 用户定版冻结项，拆分前后必须逐字节一致。
2. 线上数据库 `app.db`（不在 git 里）：
   - 同一台机器：文件还在原地就什么都不用做。核对表里有 7 笔监控 / 8 条判定 / 6 笔盯盘
     （2026-12-04 15:32 核实数；数字会随运行变，以 `fusion-ronghe/monitors.json` 为准）。
   - 换机器：从 tarball 解出当时的 `app.db` 恢复（2026-12-04 15:41 快照）。
     恢复后监控数以 tarball 内为准，不必强求与上面数字一致。
   - tarball 也没有：空间空库启动，监控需重新布防（用户在空间里重新布防，不用找助手）。
3. 配套文件（只在机器上）：`workspace/goals/goal/hidden_files/fusion-ronghe/monitors.json`
   与 `trades.json`——同一台机器直接用；换机器从 tarball 恢复。

### 2. 言论监控空间（slug `yan-lun-jian-kong-zong-lan`）

1. 源码在 `workspace/ts-spaces/yan-lun-jian-kong-zong-lan/`（git 里有），同上用 artifact 工具重建。
2. `app.db` 不在 git 里：同一台机器直接用原地文件；换机器从 tarball 恢复。
3. 空间按文件名模式读 `hidden_files/` 里的 `trump_monitor_asset_sentiment_v<N>.py` 与
   `gov_monitor_statement_v<N>.py` 的 ROWS 入库提醒——**版本化 .py 文件一个都不许搬、不许删**，
   它们是提醒历史本身。规范模板在 `alpha-terminal/scripts/`（git 里有），见第 6 节。

### 3. 市场雷达旁聊（「投研终端｜市场雷达」）

1. 先用 chat.list 按名字找 `26efa77b-c40d-4e81-bc6a-efa3b5a215fa`：
   找到就直接复用，**不要新建、不要换聊**。本旁聊永久保留，不适用“只留最新一天”清理。
2. 找不到（用户手动删了）：用 chat.create 重建一个同名 side chat（context_mode=fresh，
   message 注明这是盘前+盘后 radar 报告的共用讨论会话），拿到新 chat_id 后，
   **必须同步更新两个 RDR cron 正文里的 chat_id**
  （`execution-radar-morning`、`execution-radar-evening` 正文第 3 步），否则下轮报告发不出去。
3. 盘前盘后共用这一个旁聊，不再另建“盘后”旁聊。

### 4. 事件日历旁聊（「投研终端｜事件日历」）

1. 先用 chat.list 按名字找 `10cc8dfb-b74c-4be3-89ca-f9596d297562`，找到直接复用，永久保留。
2. 找不到才重建同名旁聊，拿到新 chat_id 后同步更新 `daily-events-calendar` 正文第 3 步里的 chat_id。
3. 例行交付是每天 07:46 一条纯链接，不贴图、不发附件、不另发第二条。

### 5. 控制台旁聊（「投研终端｜控制台」）

1. 先用 chat.list 按名字找 `a90c30af-596f-4463-a125-ab2048f6e263`，找到直接复用。
2. 找不到才重建同名旁聊；融合通知、盯盘提醒都发这里，不发主聊天。
   （川普发帖提醒是例外：发主聊天，见 `trump-monitor` hook 定义。）

### 6. Hook（5 个在用，定义与脚本都在 git 里）

| hook | poll | 脚本（git 内） | 状态 |
|---|---|---|---|
| `trump-monitor` | 300s | `hooks/scripts/trump_monitor.sh` | 在用；模板走规范版 `alpha-terminal/scripts/trump_monitor_asset_sentiment_template.py` |
| `evt-calendar-sync-flush` | 1800s | `hooks/scripts/evt_calendar_sync_flush.sh` | 在用；30 分钟轮询、3 小时退避 |
| `fusion-ronghe-watch` | 60s | `hooks/scripts/fusion-ronghe-watch.sh` | 在用；控制台融合监控 |
| `fusion-ronghe-trade-watch` | 60s | `hooks/scripts/fusion-ronghe-trade-watch.sh` | 在用；控制台盯盘 |

还原：按 `hooks/definitions/<id>.json` 重新注册（`script_path`、`poll_interval_secs`、
`prompt`、`delivery` 都以文件为准），然后逐个 `dry_run`，全部应为 silent。
已停用的 hook（`trade-watch`、`rebound-watch`、`fusion-watch` 等）已从项目中删除
（定义与脚本均不在库里），不要重新启用。

提示词也是项目资源（2026-12-04 用户定版）：hook 定义里的 prompt 与脚本里嵌的 prompt
都随定义/脚本在 git 里原样迁移，不当死代码。融合分析 prompt（约 1.1 万字，在
`fusion-ronghe-watch.json` 内）在原地未动。已停用的 hook 定义与脚本已从项目中删除，不在库里。

### 7. Cron（5 个在用，定义副本在 git 里）

| cron | 时刻 | 定义副本（git 内） |
|---|---|---|
| `daily-events-calendar` | 每日 07:46 北京时间 | `workspace/goals/goal/crons/daily/daily-events-calendar__daily@07:46:00.md` |
| `execution-radar-morning` | 每日 09:00 ET | `workspace/goals/goal/crons/daily/execution-radar-morning__daily@09:00:00.md` |
| `execution-radar-evening` | 每日 16:30 ET | `workspace/goals/goal/crons/daily/execution-radar-evening__daily@16:30:00.md` |
| `gov-x-statement-scan` | 每 4 小时 | `workspace/goals/goal/crons/hourly/gov-x-statement-scan__interval@4h.md` |
| `ai-infra-weekly-intelligence` | 每周日 20:46 | `workspace/goals/goal/crons/weekly/ai-infra-weekly-intelligence__weekly@Sun-20:46:00_user_current.md` |

还原：按每个 .md 的 frontmatter（id、schedule、title、enabled、owner、mode、retry）与
正文重建 cron（`cron.add`，body 用 .md 正文全文）。另外一个定时任务是空间内建的
managedCronJob，不用单独建：言论监控每日 08:46，
定义在该空间的 `space.json` 里（git 里有），随空间重建自动恢复。
**不许 `cron.run` 做验证**（会触发真实运行、重复发提醒/报告）；验证只看定义存在与下次运行时间对不对。

### 8. 规范模板脚本（git 里，`alpha-terminal/scripts/`）

| 规范模板 | 来源 | 谁用 |
|---|---|---|
| `gov_monitor_statement_template.py` | 原 hidden_files 模板，原地已删，此为唯一源 | `gov-x-statement-scan` 每轮复制为 `gov_monitor_statement_v<N>.py` |
| `trump_monitor_asset_sentiment_template.py` | 源自 `trump_monitor_asset_sentiment_v43.py` | `trump-monitor` 每轮复制为 `trump_monitor_asset_sentiment_v<N>.py` |
| `radar/gen_v8.py` | 源自 `radar/2026-12-03-1630/gen_v8.py` | RDR 盘前/盘后每轮复制到本轮归档目录 |
| `events/gen_infographic.py` | 源自 `events/2026-12-04/gen_infographic.py` | EVT 每轮复制到本轮归档目录 |
| `ai-infra/gen_infographic.py` | 源自 `ai-infra/2026-11-29/gen_infographic.py` | AI Infra 每周复制到本轮归档目录 |

每轮都是“复制规范版到本轮归档目录、替换数据与输出路径后运行”，不要从上一轮目录复制。
模板本身改动时同步更新规范版并提交。`hidden_files/` 里的逐轮/版本化脚本是归档记录，
还原时不需要、也不许动。

## 还原后验证清单（干跑验证：只查不改，不触发真实运行）

```bash
# 1. 库里该有的都在
git ls-files workspace/ts-spaces/ hooks/ alpha-terminal/scripts/ workspace/goals/goal/crons/ workspace/goals/goal/files/ | wc -l
# 2. 5 个规范脚本语法通过
python3 -m py_compile alpha-terminal/scripts/gov_monitor_statement_template.py \
  alpha-terminal/scripts/trump_monitor_asset_sentiment_template.py \
  alpha-terminal/scripts/radar/gen_v8.py \
  alpha-terminal/scripts/events/gen_infographic.py \
  alpha-terminal/scripts/ai-infra/gen_infographic.py && echo OK
# 3. tarball 哈希对得上（同一台机器）
sha256sum ~/workspace/backup/2026-12-04-pre-rebuild/spaces-hooks-fusion-20261204.tgz
#    必须是 283147b3f23edc251853bf3947e0f95115ef3573ab8294a57cc2e8a38d417a06
# 4. 4 个在用 hook 逐个 dry_run，全部应为 silent（不唤醒、不发消息）
#    fusion-ronghe-watch 应报 monitors 7 / no_trigger
#    fusion-ronghe-trade-watch 应报 no_active_trade
#    evt-calendar-sync-flush 应报 queue empty / due 0（队列空是正常态）
#    trump-monitor 应报 no new market posts
# 5. 7 个 cron 都在列表里、下次运行时间与第 7 节的时刻表一致
# 6. 3 个旁聊按 chat_id/name 能找到（找不到才重建，见第 3/4/5 节）
# 7. 两个空间能打开，控制台 7 监控 / 8 判定 / 6 盯盘（数字随运行变，以 monitors.json 为准）
```

**已跑过的验证**：2026-12-04 晚从干净克隆（`/tmp/restore-dryrun`，HEAD `bcdc8d9`）按本指南重走一遍，
55 项全过（5 脚本编译、11 定义＋脚本存在、7 cron、两空间、提示词字数、chat_id 引用、tarball 哈希、
密钥扫描），克隆内无密钥。克隆验证后已删除该临时目录。

## 已知缺口（还原不完整的地方，如实写）

- **逐轮归档不在 git 里**：`hidden_files/events/`、`radar/`、`ai-infra/` 的按日/按轮归档
  （events.md、report.md、debate.md、infographic.png、gen_*.py）只在机器上有，
  tarball 里也没有。同一台机器还原不受影响；换机器则历史归档丢失，
  只能从最新一轮重新开始滚动。需要补一个定期归档备份时再议，不要现在硬塞进 git。
- **旁聊重建会换 chat_id**：平台上的旁聊删了就没了，重建得到新 chat_id，
  必须同步改两个 RDR cron 与 EVT cron 正文里的 chat_id（第 3/4 节已写）。
- **空间图标**：侧边栏小图标由服务端创建时记录决定，工作区文件改不动；
  重建空间时创建那一刻就要选定图标，事后改不回来（2026-12-04 实测结论）。
  重建前先问用户要哪个图标，见 `~/workspace/icon-options.md`。

## 敏感信息说明（GitHub 前必读）

- 库里**当前 HEAD 没有**密钥、token、密码、钱包私钥、API key：全库 95 个跟踪文件已扫描
  （密钥模式＋高熵字符串＋`token/secret/password` 关键词复核，误报均为 `TOKEN` 分词正则、
  “烧 token” prose）。
- `.gitignore` 已全局拦截密钥与凭证文件名（`**/.env*`、`**/*.pem`、`**/*.key`、`**/*.p12`、
  `**/*.pfx`、`**/*credentials*`、`**/id_rsa*`），allowlist 目录里也进不来；
  运行时数据（`app.db`、`blobs/`、`node_modules/`、构建产物、`hooks/state/`、`hooks/logs/`、
  `hooks/runtime/`、`hidden_files/`、整包备份 tarball、`crons/runonce/`）全部在忽略列表里，
  逐项 `git check-ignore` 验证过。
- 库里**有**还原必需的非凭证标识符：3 个旁聊 chat_id、主聊天 chat_id、iCloud 日历 id
  （`17D20641-ABC2-464D-A7F4-44B3B6BAAB47`）、备份收件邮箱（yonky.doon@gmail.com）、
  以及 cron 定义副本 frontmatter 里运行时刻自动带的设备/会话 UUID
  （`originating_chat_context_json` 里的 device_id、voice_call_id）。
  这些标识符本身打不开任何账号，但属于个人信息；放 GitHub 前用户自己定公开还是私有库。
- 整包备份 tarball 不进 git（65M，含线上数据库）。

## 需要用户手动做的事（还原与公开前，助手做不了）

1. **GitHub 库（已完成，2026-12-04）**：库已建好（`zawabest/alpha-terminal`，公开），首次快照提交 `6ea85dc`
   已推上去。以后有改动按提交规则同步；push 前按“敏感信息说明”复核一遍。
2. **新机器还原时的授权**：平台账号登录、旁聊与空间都在账号下，换机器用同一账号登录即可；
   iPhone 日历同步的授权跟着账号/设备走，新机器上首次同步失败时按手机提示重新确认。
4. **空间图标**：重建空间时创建那一刻就要选定图标（见“已知缺口”），重建前先定好。

## 回滚

```bash
git -C /home/hatch log --oneline
git -C /home/hatch reset --hard 0543649   # 回到 2026-12-04 15:41 统一库基线（只动代码）
# 整包还原（含线上数据快照）：
tar xzf ~/workspace/backup/2026-12-04-pre-rebuild/spaces-hooks-fusion-20261204.tgz -C /home/hatch
```
