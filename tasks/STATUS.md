# 任务卡状态（草稿）

盘点基线为 `main@d77269e7`，当前队列以 `.project/rulings.md` 的 R60–R65 和 R64/C55 收口记录为准。覆盖 `tasks/` 中的任务目录、独立子卡、仅有结果的记录，以及裁决和 [小项清单](BACKLOG-small.md) 中涉及本次收口的事项。夹具、阶段报告和同编号的续作说明随所属卡归档。

## 进行中 · B 级批次待合

| 卡 | 进展与交付 |
| --- | --- |
| `RESUME-CCP-2` | 已有 RED `0e0ffca1`。补齐 Claude 的 CCP resume 桥，复用 `spawn --resume-session` 路径并清理过期恢复提示（R63–R65）。 |
| `FIX-BATCH-1` | 合并处理 `DLV-SUPPRESS-1`、`ROT-LOOP-1`、`WORKER-SOCK-1`、`MEM-AUDITOR-1`、`upgrade.test` 偶发失败，并核验 `TODO-SLA-1` 中的 `SUPER-INBOX-1`（R63、R65）。 |
| [ROLE-TEXT-1](ROLE-TEXT-1/TASK.md) | 收口记录确认实现 `0a9ef0d6` 已交付，待批次集成及按 CLI 做小样本对照（R57、R63、R65）。 |

## 待做

| 卡或事项 | 排期与范围 |
| --- | --- |
| [ROLE-RULES-1](ROLE-RULES-1/TASK.md) | A 级。B 级批次合入后推进角色规则的机械检查与按需查询（R54、R63）。 |
| [STATE-GATE-1](STATE-GATE-1/TASK.md) | A 级。紧随 `ROLE-RULES-1`，优先做独立签核，含 `LEADER-FF-1` 的受控快进与窄取证入口（R63）。 |
| 换班／重启恢复演练 | C 级。接在 `STATE-GATE-1` 之后（R63）。 |
| [HOLDER-HARDEN-1](HOLDER-HARDEN-1/TASK.md) | 仅见卡面 `080b1497`，待排期。范围为 sanitizer、模糊测试、长跑、故障注入和独立复核。 |
| [换班单超长提示](BACKLOG-small.md) | 待排期。超过 60 行仍报通用 `rotation-note-required`，具体行数仍未显示。 |
| [recover 过滤正常停止会话](BACKLOG-small.md) | 待排期。已关闭 Worker 有过滤，正常停止但未结算的历史会话仍需按小项清单区分。 |
| [CLI 旧别名退场](../docs/research/2026-11-28-cli-surface.md) | 第 2 批待双 pilot 连续 7 天零使用且角色均完成换班后隐藏旧别名，第 3 批待连续两个发布零使用后删除。 |

## 已被取代／作废

| 卡 | 接替项与原因 |
| --- | --- |
| [LIFECYCLE-E2E-1](LIFECYCLE-E2E-1/TASK.md) | `TODO-SLA-1`、`ROLE-RULES-1`、`STATE-GATE-1` 接替暂停的旧方案（`5b3c2b26`）。换班／重启恢复演练按 R63 另排。 |
| [SKILL-COMPLY-1](SKILL-COMPLY-1/TASK.md) | 用户批准的新设计由 `TODO-SLA-1`、`ROLE-RULES-1`、`STATE-GATE-1` 落地，旧卡停止派发（`5b3c2b26`）。 |

## 已合入 main

SHA 指向 `main` 可达的交付提交、集成提交或历史成果归档。标为归档的条目按实际入库的材料记录。两轮 EXP-STATS 原报告均已在实验目录交付，主仓库保留卡面与 `COST-REQ-0` 的两轮汇总。

| 卡 | main SHA | 交付 |
| --- | --- | --- |
| [ACCT-4O-R2-FIX](ACCT-4O-R2-FIX/RESULT.md) | `4488a5d9` | 恢复 Supervisor 测试覆盖并停止会计费的用量探测。 |
| [ADAPT-agy](ADAPT-agy/RESULT.md) | `7c55ebde` | 接入 agy TUI 适配器、屏幕与原生事件归一化。 |
| [ADAPT-claude](ADAPT-claude/RESULT.md) | `7c55ebde` | 接入 Claude TUI 适配器、交互状态和 transcript 解析。 |
| [ADAPT-codex](ADAPT-codex/RESULT.md) | `7c55ebde` | 接入 Codex TUI 适配器、rollout 解析与输入计划。 |
| [ADOPT-1](ADOPT-1/RESULT.md) | `52219963` | 落地 Paseo 审计采纳项，收紧原生拒绝、清理和重试行为。 |
| [AGY-HOST-1](AGY-HOST-1/RESULT.md) | `50581163` | 修复 agy、Claude、Codex 宿主机档启动与授权领取。 |
| [AUDITOR-LEAN-1](AUDITOR-LEAN-1/RESULT.md) | `29d29288` | 精简 Auditor 取证和工具调用，补充按角色消耗观测。 |
| [CACHE-TTL-0](CACHE-TTL-0/RESULT.md) | `4fe28b25` | 归档缓存过期与唤醒成本实测，结论为默认关闭 keep-alive。 |
| [CCP-ROUTE-1](CCP-ROUTE-1/RESULT.md) | `1d1872a1` | Claude 统一走 CCP 并改从 transcript 取证，角色恢复桥后续见 `RESUME-CCP-2`。 |
| [CELL-ACCT-1](CELL-ACCT-1/RESULT.md) | `5c7369f8` | 交付只读账号快照、按需刷新、状态展示与告警。 |
| [CELL-ACCT-1-A](CELL-ACCT-1/CELL-ACCT-1-A.md) | `5c7369f8` | 接入原生会话与状态行的被动用量采集。 |
| [CELL-ACCT-1-B](CELL-ACCT-1/CELL-ACCT-1-B.md) | `5c7369f8` | 接入各 CLI 的只读按需刷新，限制超时和输出。 |
| [CELL-ACCT-1-C](CELL-ACCT-1/CELL-ACCT-1-C.md) | `5c7369f8` | 接入快照存储、RPC、通知和 CLI/TUI 展示。 |
| [ACCT-4J-CLAUDE-RETRY-DIAG（CELL-ACCT-4）](CELL-ACCT-4/RETRY-TIME-DIAG.md) | `2272ed06` | 修复 Claude 限额重置时间解析，保留相同画面的时区。 |
| [CELL-SCHED-1](CELL-SCHED-1/DESIGN.md) | `18c20e50` | 交付配额调度与恢复，随后由 `b0c0b28e` 将调度设为默认关闭。 |
| [CELL-SCHED-1-A](CELL-SCHED-1/CELL-SCHED-1-A.md) | `91d4ab2c` | 实现调度策略、额度耗尽队列与快照投影。 |
| [CELL-SCHED-1-B](CELL-SCHED-1/CELL-SCHED-1-B.md) | `18c20e50` | 接入 loomd、provider 启动与配额恢复。 |
| [CELL-SCHED-1-C](CELL-SCHED-1/CELL-SCHED-1-C.md) | `91d4ab2c` | 接入 policy 配置及状态展示。 |
| [CELL-SYNC-1](CELL-SYNC-1/RESULT.md) | `a70ca693` | 归档 `main@5dd8b2d6` 同步至 pilot-cell 的集成结果。 |
| [CELL-SYNC-MAIN-304A5C00](CELL-SYNC-MAIN-304A5C00/RESULT.md) | `84d516a0` | 归档 Codex 换号分支同步 main、调用者身份修复与验证。 |
| [CLAUDE-TUI-RT-0](CLAUDE-TUI-RT-0/RESULT.md) | `4fe28b25` | 归档 Claude TUI 自定义 runtime 原型与原生轮次记录实测。 |
| [CLEAN-0](CLEAN-0/RESULT.md) | `4fe28b25` | 归档解析逻辑收敛、旧目录清理和 skill 更名结果。 |
| [CLI-CONSOLIDATE-1](CLI-CONSOLIDATE-1/TASK.md) | `abdd8784` | 命令体系第 0、1 批合入，保留迁移别名并约束提示词预算（R60）。 |
| [CODEMODE-AB-1](CODEMODE-AB-1/RESULT.md) | `60e21e6c` | 归档同题 A/B 实验，记录脚本模式对输入量和调用次数的不同影响。 |
| [CODEX-GOAL5-R1-FIX](CODEX-GOAL5-R1-FIX/RESULT.md) | `593e4541` | 修复 Codex 换号首轮发现，验证见 `304a5c00`。 |
| [CODEX-PRIMITIVES-1](CODEX-PRIMITIVES-1/RESULT.md) | `9ff30554` | 落地并收紧 C52 手动 Codex 账号原语。 |
| [COST-REQ-0](COST-REQ-0/RESULT.md) | `4fe28b25` | 归档模型请求量、缓存与 token 开销的实测分析。 |
| [DELIVERY-SLA-1](DELIVERY-SLA-1/RESULT.md) | `36b40f46` | 原生回执超时进入停滞状态，通知并按证据有限重试。 |
| [DLV-AGY-1](DLV-AGY-1/RESULT.md) | `24147c64` | 保留 agy 粘贴分隔符并核验旧回执。 |
| [DLV-CCP-1](DLV-CCP-1/RESULT.md) | `8d3d296f` | 识别 CCP 恢复后 Claude 的上下文保存页脚，解除可写误判。 |
| [DRAFT-HOLD-2](DRAFT-HOLD-2/RESULT.md) | `e17e06c3` | 证明 agy 滚屏草稿内容，允许清除并重发已确认归 Loom 的草稿。 |
| [DRV-CLAUDE-0](DRV-CLAUDE-0/RESULT.md) | `4fe28b25` | 归档 Claude 无头驱动原型与实测清单。 |
| [DRV-CODEX-0](DRV-CODEX-0/RESULT.md) | `4fe28b25` | 归档 Codex app-server 驱动原型与断线续接证据。 |
| [EVID-0](EVID-0/RESULT.md) | `b8477c8f` | 交付以 Git 事实核对 Worker 回报的机械证据卡。 |
| [EXP-PREP-1](EXP-PREP-1/RESULT.md) | `4fe28b25` | 归档三臂对照实验的样本、基线和离线准备结果。 |
| [EXP-STATS-1](EXP-STATS-1/TASK.md) | `4fe28b25` | 第 1 轮报告在实验目录交付，main 归档卡面及两轮汇总。 |
| [EXP-STATS-2](EXP-STATS-2/TASK.md) | `4fe28b25` | 第 2 轮及两轮对比在实验目录交付，main 归档卡面及汇总。 |
| [FIX-2A](FIX-2A/RESULT.md) | `4fe28b25` | 归档协议、daemon、CLI 和 skill 前辈复审修复。 |
| [FIX-2B](FIX-2B/RESULT.md) | `4fe28b25` | 归档机械 Git 事实、L1 活动摘要和三行 Worker 回报。 |
| [GATE-NOTIFY-1](GATE-NOTIFY-1/RESULT.md) | `6239687c` | 持久化并投递门禁通知，补按轮取证和去重。 |
| [GRANT-SELF-1](GRANT-SELF-1/TASK.md) | `d77269e7` | 常设宿主机授权及集成 Worker 只读升级预检已上线双 pilot（R65）。 |
| [GUARD-ARGV-1](GUARD-ARGV-1/RESULT.md) | `c99d1a90` | pre-tool 守卫仅检查原生 CLI 的可执行位置。 |
| [HANDOVER-0](HANDOVER-0/RESULT.md) | `b8477c8f` | 交付高级角色的历史留存与机械交接简报。 |
| [HARDEN-PS-1](HARDEN-PS-1/RESULT.md) | `ea7f6626` | 处理进程表不确定性和会话恢复，隔离测试。 |
| [HEADLESS-UNIFY-1](HEADLESS-UNIFY-1/RESULT.md) | `a9cc688a` | 无头 Worker 统一使用 OAR session-host 并兼容存量会话。 |
| [HERDR-LAYOUT-1](HERDR-LAYOUT-1/RESULT.md) | `629e49e0` | 项目关联独立 Herdr 空间及 Leader、Auditor、Status 标签页。 |
| [HERDR-LAYOUT-2](HERDR-LAYOUT-2/RESULT.md) | `48bec90d` | 使布局认领幂等并清理事务失败后的占位资源。 |
| [HIST-0](HIST-0/RESULT.md) | `b8477c8f` | 交付会话索引与 `loom hist` 查阅入口。 |
| [HIST-FIX-1](HIST-FIX-1/RESULT.md) | `407f94c4` | 按审计修正原生轮归属、后台状态与测试证据提取。 |
| [HOOK-CWD-1](HOOK-CWD-1/RESULT.md) | `20200c3f` | Hook 捕获按原生会话标识过滤，缺 Stop 时用 transcript 核对轮末。 |
| [HOST-UNCONFINED-1](HOST-UNCONFINED-1/RESULT.md) | `4a90b18d` | Super 显式授权的宿主机卡可跳过外层 Seatbelt。 |
| [HOTSWAP-0](HOTSWAP-0/RESULT.md) | `4fe28b25` | 归档热升级与投递不变量的原型证据。 |
| [HOTSWAP-1](HOTSWAP-1/RESULT.md) | `1e93ae87` | 落地独立 session-host、loomd 重附和热升级，实证归档见结果。 |
| [HOTSWAP-2](HOTSWAP-2/RESULT.md) | `4fff8611` | Phase A 验证原 PID 交接及网格重建，实现由 `HOTSWAP-3/4` 承接。 |
| [HOTSWAP-3](HOTSWAP-3/RESULT.md) | `22b96cca` | 交付 TUI holder v3、原生日志与同 PID 换版。 |
| [HOTSWAP-4](HOTSWAP-4/RESULT.md) | `fbd5a9e8` | 合入 `fdda9941` 的 Codex 无头管道 holder 与重放；其余无头厂商沿用 OAR。 |
| [IDLE-ALARM-1](IDLE-ALARM-1/RESULT.md) | `849161dd` | 项目停滞告警及跨项目健康视图。 |
| [INBOX-0](INBOX-0/RESULT.md) | `1e93ae87` | 交付持久收件箱与按目标串行的空闲投递。 |
| [INTEG-1](INTEG-1/RESULT.md) | `b5338fe4` | 集成状态页、进程判定、会话认证、换班与 Worker 自动释放。 |
| [INTEG-2](INTEG-2/RESULT.md) | `f733e616` | 集成 `ROT-SELF-2`、`SKILL-VERIFY-1`、`WORKER-TIER-1` 并记录升级验证。 |
| [INTEG-3](INTEG-3/RESULT.md) | `7d5e4dcf` | 集成 `ROT-TUNE-2` 和 `TOOLGUARD-2`，验证切换与回滚。 |
| [L1-EVAL-0](L1-EVAL-0/RESULT.md) | `4fe28b25` | 归档三家 CLI 的 L1/L2 与事实行评审样本。 |
| [LEADER-ROT-1](LEADER-ROT-1/RESULT.md) | `1ea5d04b` | 交付角色分工、Leader 换班提醒及分级工具守卫。 |
| [LINUX-SRT-1](LINUX-SRT-1/RESULT.md) | `81790e73` | 归档 x86 Linux 常驻多 Cell 隔离实测与运行条件。 |
| [LIVENESS-1](LIVENESS-1/RESULT.md) | `f2955b89` | 增加交叉活性、额度和授权状态、进程退出及人机交互告警。 |
| [LOOM-CLI-0](LOOM-CLI-0/RESULT.md) | `b8477c8f` | 统一 Loom 启动、投递、历史、交接和 daemon 操作入口。 |
| [LOOM-UX-1](LOOM-UX-1/RESULT.md) | `4fe28b25` | 归档早期 CLI、hist 和 skill 的复审修订。 |
| [MEMORY-0](MEMORY-0/RESULT.md) | `1f529eca` | 归档记忆写入、索引和检索的设计调研。 |
| [MEMORY-1](MEMORY-1/RESULT.md) | `2bcf5da8` | 交付记忆 v1 设计与测试计划，生产收官见 `MERGE-MEM-1`。 |
| [MERGE-ACCT-1](MERGE-ACCT-1/RESULT.md) | `f10db71d` | 合入模块化账号采集、快照、刷新、告警和展示。 |
| [MERGE-MEM-1](MERGE-MEM-1/RESULT.md) | `f17cdf64` | 候选自 `a7bd0c27` 起，记忆 v1 经目标 9 收官合入生产。 |
| [MERGE-PILOT-1](MERGE-PILOT-1/RESULT.md) | `08b24c1b` | 合入 pilot-1 的记忆 v0、双厂商示例策略与 OpenCode TUI。 |
| [NODE-LTS-1](NODE-LTS-1/RESULT.md) | `d40de207` | 固定热升级运行时为 Node 26 LTS。 |
| [OAR-INTEG-0](OAR-INTEG-0/RESULT.md) | `be6eb9ed` | 接入 OAR 无头 runtime，TUI／无头对照随结果归档。 |
| [ORCA-EVAL-0](ORCA-EVAL-0/RESULT.md) | `4fe28b25` | 归档 Orca 平台、组件复用和上游接入评估。 |
| [ORG-1A](ORG-1A/RESULT.md) | `718623e7` | 将组织方案落实为 Auditor 对接、流式结算与角色问责。 |
| [ORG-1B](ORG-1B/RESULT.md) | `718623e7` | 更新角色 skill、派卡模板及章程和裁决模板。 |
| [PILOT-FIX-1](PILOT-FIX-1/RESULT.md) | `fd2b6290` | 修复现场信任、agy 遮挡、草稿提交和发布路径。 |
| [PILOT-FIX-2](PILOT-FIX-2/RESULT.md) | `73a498c1` | 对账外部回合接管、识别 Claude 折叠粘贴并补 Super 通知。 |
| [PILOT-FIX-3](PILOT-FIX-3/RESULT.md) | `456706b3` | 修复 agy 长草稿、软换行与分段粘贴核验。 |
| [PILOT-FIX-4](PILOT-FIX-4/RESULT.md) | `c0a6413f` | 推广跨 CLI 草稿核验，补 Worker 窄权限和原生回合归属。 |
| [PILOT-FIX-5](PILOT-FIX-5/RESULT.md) | `8f4ef4e5` | 保持无头原生登录，引入更窄授权并减少事实核对误报。 |
| [PILOT-MEMORY-0](PILOT-MEMORY-0/RESULT.md) | `65d3edcf` | 交付项目记忆 v0、查询和高级角色首轮注入。 |
| [PILOT-MEMORY-0-FIX1](PILOT-MEMORY-0/FIX-1.md) | `1bf07249` | 补记忆字段说明并在首轮注入时重建索引。 |
| [PILOT-MEMORY-0-FIX2](PILOT-MEMORY-0/FIX-2.md) | `d2eb95d7` | 将 memory 纳入发布摘要，补字段规则和 CLI 测试。 |
| [PILOT-OPENCODE-TUI-1](PILOT-OPENCODE-TUI-1/RESULT.md) | `cac28bcb` | 实测 OpenCode TUI 路径并修复适配与导出。 |
| [PILOT-OPENCODE-TUI-1-FIX1](PILOT-OPENCODE-TUI-1/FIX-1.md) | `26682899` | 用候选 loomd 验证忙态排队投递。 |
| [PILOT-POLICY-1](PILOT-POLICY-1/RESULT.md) | `b2fdaffb` | 修订 pilot 示例策略中的 Claude 可用性和厂商回退。 |
| [PILOT-POLICY-1-FIX1](PILOT-POLICY-1/FIX-1.md) | `4ce76a83` | 按当时 R10 补齐双厂商断言，Reviewer 角色后来依 R26/R29 移除。 |
| [PILOT2-FIX-1](PILOT2-FIX-1/RESULT.md) | `d29515e7` | 修复 Claude 在 holder v3 路径的重绘空白导致草稿误判。 |
| [PILOT2-FIX-2](PILOT2-FIX-2/RESULT.md) | `fbd5a9e8` | 合入 `9603c9c1` 的 UTF-8 分片、短写续传、升级接管和原生摘要核验。 |
| [PILOT2-TOOLS-1](PILOT2-TOOLS-1/RESULT.md) | `9e1096ac` | 修复事实核对循环、Auditor 通知、agy 回执和超长回复。 |
| [POLICY-1](POLICY-1/RESULT.md) | `4fe28b25` | 归档角色配置、并发上限和默认关闭 keep-alive 的策略交付。 |
| [PROMPT-STATE-1](PROMPT-STATE-1/RESULT.md) | `46c7e0ab` | 归一化审批与选择状态，并在等待人类时挂起投递。 |
| [PROTO-0](PROTO-0/RESULT.md) | `4fe28b25` | 归档 Loom 顶层协议 v0 的初始设计。 |
| [PROTO-1](PROTO-1/RESULT.md) | `4fe28b25` | 归档协议收窄及旧类型删减说明。 |
| [PROTO-2](PROTO-2/RESULT.md) | `9dc78044` | 以 OAR 类型作为协议 v2 的底座。 |
| [PROTO-HARDEN-0](PROTO-HARDEN-0/RESULT.md) | `4fe28b25` | 归档投递协议保证、崩溃故障注入与回滚验证。 |
| [PTY-INTEG-0](PTY-INTEG-0/RESULT.md) | `be6eb9ed` | 将 hc 与 loom-pty 接入顶层角色的 TUI 路径。 |
| [PYRAMID-2](PYRAMID-2/RESULT.md) | `762b702a` | 补门禁包、阶段完成通知、失效投递和 session-host 退出处理。 |
| [RELAY-0](RELAY-0/RESULT.md) | `4fe28b25` | 归档基于 hc 的无模型结果转寄原型。 |
| [RELAY-1](RELAY-1/RESULT.md) | `4fe28b25` | 归档按波次结算、减少唤醒及命令行注入 hook 的实验交付。 |
| [RELAY-GATE-1](RELAY-GATE-1/RESULT.md) | `955874e5` | 保留门禁与明确期待回复的结论，回执记录抑制原因。 |
| [REQ-0](REQ-0/RESULT.md) | `9dc78044` | 将前辈访谈和实验结果整理为仓库需求清单。 |
| [RESEARCH-ORCH-0](RESEARCH-ORCH-0/RESULT.md) | `4fe28b25` | 归档多角色编排与 Worker 寿命的前例调研。 |
| [RESUME-1](RESUME-1/RESULT.md) | `68f90a91` | 交付项目启动、全局注册、恢复盘点与续接入口。 |
| [ROLE-BUDGET-1](ROLE-BUDGET-1/RESULT.md) | `8a88b9ad` | 交付按角色用量、上下文预算和层级用量倒挂提醒。 |
| [ROT-AGY-1](ROT-AGY-1/RESULT.md) | `5dd8b2d6` | 识别 agy 欢迎页输入框，避免首条换班投递卡住。 |
| [ROT-AGY-2](ROT-AGY-2/RESULT.md) | `373ea98a` | 修复 agy 空状态行导致继任首投误判为已有草稿。 |
| [ROT-PASTE-1](ROT-PASTE-1/RESULT.md) | `a885b8c0` | 修复 holder 短写续传并验证折叠草稿。 |
| [ROT-SELF-1](ROT-SELF-1/RESULT.md) | `a885b8c0` | 交付自助换班、交班单校验和在途投递续接。 |
| [ROT-SELF-2](ROT-SELF-2/RESULT.md) | `17369a7d` | 要求继任者接续明确待办并核验其首轮动作。 |
| [ROT-TUNE-1](ROT-TUNE-1/RESULT.md) | `ad3f7499` | 引入基于实际上下文窗口的换班策略和指标。 |
| [ROT-TUNE-2](ROT-TUNE-2/RESULT.md) | `d7f86d5e` | 增加换班核验、错峰约束和异常探查能力。 |
| [ROUTING-1](ROUTING-1/RESULT.md) | `726e799f` | 限定 Auditor 唤醒来源，Worker 信号先归 Leader。 |
| [SKILL-LOOM-0](SKILL-LOOM-0/RESULT.md) | `f790efcb` | 交付组织角色的 Loom skill 初版及配套示例。 |
| [SKILL-SPLIT-1](SKILL-SPLIT-1/MERGE-RESULT.md) | `b497efd0` | 合入短角色核心、按事件附模块与三阶段评估。 |
| [SKILL-VERIFY-1](SKILL-VERIFY-1/RESULT.md) | `09f93b22` | 交付机械验证、lint 与漏判记录。 |
| [SOCK-AUTH-1](SOCK-AUTH-1/RESULT.md) | `4e39219a` | 对 socket 调用者认证并接管存量会话角色。 |
| [STUCK-0](STUCK-0/RESULT.md) | `1e93ae87` | 交付卡死巡检、单边沿告警与恢复通知。 |
| [TESTHARNESS-INTEG-1](TESTHARNESS-INTEG-1/RESULT.md) | `e230bbd0` | 使全量测试在 integration Worker 沙箱内可运行。 |
| [TODO-SLA-1](TODO-SLA-1/TASK.md) | `a2f9d7b5` | 统一待办、SLA 提醒和实时状态（R61）。 |
| `TODO-SLA-2` | `acbc9b0c` | 补迁移对账、门禁确认后机械办结及卡片负责人归属（R62）。 |
| [TOOLGUARD-2](TOOLGUARD-2/RESULT.md) | `dce38d82` | 接入按回执单次重试与历史分页。 |
| [TUI-HOOKS-0](TUI-HOOKS-0/RESULT.md) | `4fe28b25` | 归档 agy、Codex 的观察型 TUI hook 接入证据。 |
| [TUI-HOST-0](TUI-HOST-0/RESULT.md) | `4fe28b25` | 归档 hc 与 Orca 对照及 hc＋loom-pty 原型选型。 |
| [TUI-ORCA-1](TUI-ORCA-1/RESULT.md) | `4fe28b25` | 归档 Orca 终端编排审计和多 CLI 投递可靠性实测。 |
| [TUI-REL-0](TUI-REL-0/RESULT.md) | `4fe28b25` | 归档可靠性审计与夹具，原收件箱端到端验收标为 BLOCKED。 |
| [TUI-STATUS-2](TUI-STATUS-2/RESULT.md) | `b23fd139` | 与 v2 一起合入状态 TUI，v1 交付见 `cf865965`。 |
| [TUI-STATUS-3](TUI-STATUS-3/RESULT.md) | `b23fd139` | 合入支持鼠标、注意事项、在线优先排序及门禁表的状态 v2。 |
| [UPG-PIN-1](UPG-PIN-1/RESULT.md) | `cb2f748b` | 保留 Node 固定版本前的 release digest，修复跨版本升级预检。 |
| [UPGRADE-FAIL-1](UPGRADE-FAIL-1/RESULT.md) | `92fa7690` | 升级预检只读，候选失败恢复旧发布并缩短 TUI 日志重放。 |
| [WORKER-REAP-1](WORKER-REAP-1/RESULT.md) | `e2e45228` | 按持久 TTL 释放已结束 Worker，保留短期续作能力。 |
| [WORKER-REAP-2](WORKER-REAP-2/RESULT.md) | `e97556ae` | 为 BLOCKED 或未确认回报启动留存计时，热升级补齐并告警。 |
| [WORKER-TIER-1](WORKER-TIER-1/RESULT.md) | `0b31a7cf` | 交付 sandbox、integration、host 三档和经认证的按卡授权。 |
