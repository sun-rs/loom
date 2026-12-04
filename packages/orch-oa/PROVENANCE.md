# Cube OA 文件来源

## ORCH-V2 终审修复

`sources.mjs` 以 `mail.consumed` 结案对应邮件的投递待办。重开旧账本时，用消息已读状态收起仅有入队事件的遗留监控。

## ORCH-BOUNDARY-1

按追加 112，`index.mjs`、`incidents.mjs` 和公开声明接收通用升级路由和末级通知器。规则和来源投影以字符串识别外部收件人，以会话地址匹配邮件回执。原事故路由及通知 ID 继续从既有账本读取，Loom 的末级标识由 App 配置。

## ORCH-FIX-B

基线 `b24868b1`，沿用 Orca 的 Dispatch 启动预约、Run 邮箱和结构化发送预约。

| 本地文件 | 变更 |
| --- | --- |
| `sources.mjs`、`monitor.mjs`、`index.d.mts` | 用已持久化的启动 inputId、会话地址和当前 openId 归并派发与原生工作监视，沿用换开段前的待办，原生人工回合仍单独计时 |
| `index.mjs` | 无现有路由时按 OA 收件地址建立持久的 Orca Run 邮箱，复用已有通知 ID、重启对账、发送预约和收件凭据 |
| `cards.mjs` | 在同一写事务内撤销未派发 Task 的调度资格并结案，拒绝关闭仍有活动派发的卡；旧放弃记录在启动时按同一约束补齐 |
| `test/reminders.test.mjs`、`test/recovery.test.mjs` | 核对原生回合归并、无预建邮箱的升级和对账、派发与放弃互斥及依赖状态 |

## ORCH-OA-REWIRE-1

基线 `e4027690`。以下为 Cube 本地接线与测试，沿用下文的 Loom 和 Orca 原件追溯。

| 本地文件 | 变更 |
| --- | --- |
| `index.mjs` | 在 OA 事务中处理 Orca 事件和水位，通知以原有稳定意图 ID 入 Orca 邮箱 |
| `index.d.mts` | 声明 core、人工验收和精确事故确认入口 |
| `store.mjs` | 持久化阶段监视和消费水位 |
| `sources.mjs` | 以事件对象和尝试标识投影 SLA、故障和收件 |
| `monitor.mjs` | 保留原生 State／Hist 的请求取证与暂停，使用 Orca 事件关联当前回合 |
| `incidents.mjs` | 以 Orca 入队／收件驱动原事故通知和出站重试 |
| `incident-rules.mjs` | 串接派发和滞留事实，确认绑定事故、档位、通知和收件人 |
| `cards.mjs` | 以 Task 和当前 Dispatch 为底稿，将人工字段存到 OA 的 Task 附属表 |
| `package.json`、`package-lock.json` | OA 本地依赖改接 orch-core |
| `test/reminders.test.mjs` | 使用真实 Orca SQLite 和合成传输 outbox 事件验收新入口 |
| `test/recovery.test.mjs` | Orca 入队提交后 SIGKILL，重启对账验证只入队一次 |

## CUBE-CARDS-1

选 Orca MIT 的任务列表投影和终端字符转义。原件短小，可直接去掉运行域、任务正文和派发详情。以本地 `stablyai/orca@833d887e90db420292bc6613006c615cd7e9e9a1` 为准，整文件复制比对后再裁剪。两份成品保留版权行，完整许可已逐字节核对。 [ORCA-LICENSE](./ORCA-LICENSE)

| 成品 | Orca 路径 | 原件／成品／逐字保留行 | 裁剪 |
| --- | --- | ---: | --- |
| `card-list.mjs` | `src/cli/orchestration/tasks/task-agent-views.ts` | 64／32／4 | 保留任务列表的字段投影，按 Cube 地址生成单行人读呈现，JSON 仅返回分页 ID 和总数。 |
| `card-list-escape.ts` | `src/shared/terminal/output/terminal-control-character-escape.ts` | 15／17／15 | 原函数字节不变，新增来源和许可头。 |

| 对照源码 | 借用语义 |
| --- | --- |
| Orca `db/schema/create-graph-tables-sql.ts`、`db/tasks/task-status-queries.ts`、`db/dispatch-row-writer.ts`、`db/dispatch-context/worker-report-settlement.ts` | 当前派发约束结果归属，列表只取所需字段。认领、异地附件和 worker 结算事务留在上游模型。 |
| Multica `11861145` 的 `001_init.up.sql` 与 `issue_trigger.go` | `in_review` 表达交付待验收，issue 与执行队列各有自己的状态。许可为 Apache-2.0 正文加 Multica 条款。 |
| Raft `da842d09` 的 `packages/shared/src/index.ts` 与 `taskConversationService.ts` | Task v2 的状态与上下文关联。FSL-1.1-ALv2，仅作语义参考。 |
| Paseo `8c2c5d51` 的 `packages/server/src/tasks/{types,task-document}.ts` | Apache-2.0。任务元数据与文档正文可分别读取。 |
| Orbital `d004ffc3` 的 `agent_os/api/routes/workbench.py` 与 `web/src/vendor/project-page/model.ts` | GPL-3.0。工作台以项目和会话定位已发出的任务，项目页直接投影已存事实。 |

复用 Cube 既有 `todos`、`seen`、`openEpisode`、到期 outbox 和 Delivery 日志。每张卡只保存一份状态。`card-review`、`card-forgotten` 是 OA 按期生成的通知事项。派发次序引用已有 Delivery 业务顺序，卡与事件去重在同一 OA 事务提交。

胶水计新增或改写的有效生产行，排除逐字复制、类型、导入、注释、空白、独立标点及测试。列表裁剪后的改写仍计入胶水。

| 接线 | 有效行 |
| --- | ---: |
| `cards.mjs` 卡记录、读写与投递事件推导 | 47 |
| `cards.mjs` 两类 SLA 的到期和撤销 | 16 |
| `card-list.mjs` 分页、地址呈现和 UTF-8 字节限制 | 21 |
| `index.mjs` OA 配置、事件事务、公开 API 和旧待办查询 | 12 |
| `../orch-delivery/contract.ts` 信封、校验、持久载荷与冲突 | 4 |
| `../orch/src/index.ts` 沿用提醒配置透传 | 0 |
| **合计** | **100** |

## CUBE-INCIDENT-FIX-1

以 `bdbf31a8` 为基线，按审计阻断收紧原生事故的周期合并。规则将旧周期的结案变更、新周期的开单变更和首报意图同批返回。裁剪件现为 114 行，与 103 行原件按顺序逐字对齐 43 行。 [审计原件](/Users/sun/Code/exp-relay/gates/CUBE-INCIDENT-1-AUDIT.md)

本轮新增或改写 12 行有效生产接线。`incidents.mjs` 占 11 行，读取旧事故证据和当前故障起点之间的 Hist 根会话记录。`index.mjs` 占 1 行，透传已有 Hist 读取器。规则裁剪件新增或改写 13 行有效逻辑，连同接线共 25 行。沿用原事务、事故表和 outbox。

## CUBE-INCIDENT-1

从任务卡指定的 Loom 首片 `/Users/sun/Code/exp-relay/slice1-oar/c/rules.mjs` 整文件复制后运行 `cmp` 核对，再裁剪为 [incident-rules.mjs](./incident-rules.mjs)。原件 SHA-256 为 `ee55f0e3ad88d960bdb91b332add6768cb76ad4f1898358ab09fcba2b5acb19f`。原件 103 行，成品 103 行，按文件顺序逐字对齐 43 行。保留 `proposals/confirm`、事故与通知意图同批产生、按档收件与确认时钟、超时推进和当前办理人确认。把单卡、单 Worker 和 Leader/Auditor 角色替换为 Cube 实信号、会话地址及持久升级链。复用待办底座基线 `38d40a6d`，第三方新增复制件为零。

胶水统计为生产接线新增或改写的有效行，含配置校验，排除规则裁剪件、类型声明、导入、空白、独立括号和测试。

| 接线 | 有效行 | 必要性 |
| --- | ---: | --- |
| `incidents.mjs` 的升级链绑定 | 10 | 把角色槽位绑定到 Cube 地址，校验并按身份去重，链随首开事故固化。 |
| `incidents.mjs` 的事实、收件及规则变更 | 15 | 读取 State、待办和 Delivery 现有视图，沿用待办的回执补查方式读静默落盘的原生收件，把规则变更与通知意图同事务写入。 |
| `incidents.mjs` 的出站与用户接口 | 26 | 发起前核当前档，复用待办的稳定 ID 查账、入队和失败退避。用户档传递稳定意图 ID，把可信送达与 outbox 清除同事务落盘。 |
| `incidents.mjs` 的公开操作 | 14 | 复用 store 事务应用确认和人工结案，成功后唤醒原定时器。 |
| `index.mjs` 的模式接线 | 23 | 校验可选配置，等 State 回放就绪，复用定时器和两类 outbox 分支，事故模式下由事故链负责到期通知。 |
| `store.mjs` 的事故表 | 4 | 沿用现有 SQLite 事务和通用 JSON 表读写，将事故与待办同库持久化。 |
| `../cube-state/src/project.ts` 的真实信号 | 8 | 从已提交 OAR 事件提取退出及原生故障，保留重复信号的周期标识，覆盖不明后重新计连续故障时间。 |
| `../orch/src/index.ts` 的组合根 | 0 | 沿用现有 `oa` 配置透传、State 和 Delivery 生命周期，以及 registry API。 |
| 合计 | **100** | 含 State、outbox 对账和用户档接口。 |

## CUBE-REMINDERS-1

Loom 原件取自任务卡指定的 `/Users/sun/Code/exp-relay/agent-reminders`，五个文件逐字节对应 Loom 提交 `6391f649629c43b54abd3252fa8d33b6138c154f` 的 `lib/agent-reminders/`。`index.mjs` 和 `store.mjs` 以卡面原件实际字节为准，SHA-256 分别为 `c1ab580d5e8549e4790f725205373aa7505ee36952b13ec01fdcc8530247ec37` 和 `f5113fd10f06932622bdd3c264c8b4998e4100a9b01ba23f83f80af998b40af5`。Cube 接线基线为 `610dce2e`，投递信封、阶段回执和显式回复见 [orch-delivery](../orch-delivery/PROVENANCE.md)。

| 移植文件 | 原件／成品／逐字保留行 | 沿用与裁剪 |
| --- | ---: | --- |
| `store.mjs` | 77／77／77 | 原样复制。独占 SQLite、待办、去重、两类 watch 和 outbox。 |
| `index.mjs` | 406／373／284 | 保留待办 API、单定时器、到期合并、退避、次数上限、一级升级、outbox 先入投递再确认。把地址和发送信封换成 Cube 契约，剪额度和 Loom 角色映射。 |
| `sources.mjs` | 180／115／21 | 保留投递事件开单、持久结果 watch、到期扫描和按证据结案。剪额度分支及正文和数字 turn 关联。审批、提问的 State watch 并入 `monitor.mjs`，复用同一份当前代次检查。 |
| `monitor.mjs` | 244／140／19 | 保留持久 watch、工作回合时钟、无状态保留及恢复后结案。剪短回合推测、Loom 角色联席、provider 告警和自动恢复。 |
| `test/reminders.test.mjs` | 508／468／166 | 保留到期合并、退避上限、重启续接、跨库对账和分页用例。工作升级用单目标，阶段用 Cube State、投递回执及假时钟。 |
| `test/recovery.test.mjs` | — | 取 Loom 二库对账用例的入队与确认边界，改为实 SQLite 上的本地子进程中断。 |

逐字行按原文件顺序对齐统计，含空白与括号。下表记录 `9113b93c` 的原开发估算。审计对同一版按逐行口径估算为 168 行。逐字复制、保留原行为的裁剪、导入、类型、注释、空白、独立括号、测试和配置另计。

| 业务胶水 | 有效行 | 必要性 |
| --- | ---: | --- |
| `sources.mjs` 的投递与结果阶段映射 | 50 | 把去重从旧投递类别和正文匹配换成投递 ID、尝试及显式 `replyTo`。消费受理、开工、结束、失败和人工处置凭据。识别受理后独立写入的观测回执，保留缺口原因。 |
| `monitor.mjs` 的 State 与阶段 watch | 49 | 用会话绑定、水位及 `openId` 判定当前证据，取 Hist 中请求或回合开端，区分同会话多个请求。缺口或断开保留 watch 和待办，满足恢复条件后才继续。 |
| `index.mjs` 的输入与通知对账 | 26 | 串起 State 快照、订阅和投递事件事务，暂停缺证待办。已入队通知 ID 回写待办，入队后结案的事项也可追溯。 |
| `../orch/src/index.ts` 的组合根 | 25 | 可选建立 State，OA 事务提交后再返回投递事件回调，沿用 Hist 附着入口和 Session 生命周期，关闭时回收服务。 |
| 合计 | 150 | 以业务逻辑计。 |

## FIX-1 增量

沿用 Loom `monitor.mjs` 的持久 watch 与 `store.find` 取原单结案流程，以及 `sources.mjs` 的持久结果 watch 对账。审批和提问用逻辑会话、请求来源及 `requestId` 对回原 watch，兼容 `9113b93c` 已落盘的未结事项。事项键用原请求时间区分运行时重用 ID 的不同实例。Hist 补读仍以当前 `openId` 和 Hist 游标为界。断线时用现有待办字段落盘暂停原因，恢复时从同一字段取值。

相对 `9113b93c`，三处生产文件的有效业务行净增 29 行。按 diff 统计增加或改写 64 行、移去 35 行，排除导入、注释、空白、独立括号及测试。

| 文件 | 增加或改写 | 移去 | 净增 |
| --- | ---: | ---: | ---: |
| `monitor.mjs` | 48 | 27 | 21 |
| `sources.mjs` | 9 | 6 | 3 |
| `index.mjs` | 7 | 2 | 5 |

## FIX-2 增量

沿用当前 `openId` 的 Hist 取证和原 watch 的结案流程。获答或撤回按 Hist 顺序回溯到同一来源、同一 ID 的上一条 `toApp` 请求起始记录，再以起始时间和已持久化的 OAR `seq` 匹配原 watch。既有 watch 可用起始时间续接，同毫秒复用 ID 时后续实例的事项键附带 `seq`。回复监视把暂停原因存入原有 `result_watches`，首报前断线也可恢复，等当前挂接有有效证据后沿用原回合期限。既有已首报待办仍可提供暂停原因。

相对 `0bc93544`，沿用 FIX-1 的有效业务行口径，增加或改写 23 行，移去 8 行，净增 15 行。

| 文件 | 增加或改写 | 移去 | 净增 |
| --- | ---: | ---: | ---: |
| `monitor.mjs` | 17 | 6 | 11 |
| `sources.mjs` | 6 | 2 | 4 |

`index.d.mts` 复用 Cube State、Hist 和 Delivery 类型，公开统一待办 API。`package.json` 与锁文件沿用 Cube 的私有 Node ESM 包约定。组合根的公开声明由 `../orch/build-types.mjs` 生成。组合根测试复用 `../orch-delivery/test/scripted.ts` 的显式输入和回合证据。
