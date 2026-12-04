# 来源

Orca 固定提交 [`665ee162a15a52f8238d81194b4689cdb9895ab6`](https://github.com/stablyai/orca/commit/665ee162a15a52f8238d81194b4689cdb9895ab6)。生产原件和用例从该提交的 Git 对象整文件导入，保留原有目录、MIT 许可证和版权。

“原样”表示逐字节匹配固定提交。“裁剪”包括摘除宿主功能以及本地 schema 和事务接线的必要调整。“胶水”表示本仓库新增。

| 本地文件 | 分类 | Orca 路径 | 说明 |
| --- | --- | --- | --- |
| `ORCA-LICENSE` | 原样 | `LICENSE` | 保留 MIT 和 Lovecast Inc. 版权 |
| `upstream/src/main/diagnostics/main-blocking-call-slot.ts` | 原样 | `src/main/diagnostics/main-blocking-call-slot.ts` | — |
| `upstream/src/main/diagnostics/main-sync-calls.ts` | 原样 | `src/main/diagnostics/main-sync-calls.ts` | — |
| `upstream/src/main/runtime/orchestration/addressing/orchestration-caller-identity.ts` | 裁剪 | `src/main/runtime/orchestration/addressing/orchestration-caller-identity.ts` | 保留本地 Run 的协调者匹配规则 |
| `upstream/src/main/runtime/orchestration/db/attach-orchestration-db-methods.ts` | 裁剪 | `src/main/runtime/orchestration/db/attach-orchestration-db-methods.ts` | 装配本地 Run、Task、派发、worker、mutation receipts、邮箱、问答和决策门 |
| `upstream/src/main/runtime/orchestration/db/database-file-permissions.ts` | 原样 | `src/main/runtime/orchestration/db/database-file-permissions.ts` | — |
| `upstream/src/main/runtime/orchestration/db/generated-id.ts` | 原样 | `src/main/runtime/orchestration/db/generated-id.ts` | — |
| `upstream/src/main/runtime/orchestration/db/lifecycle-transition.ts` | 裁剪 | `src/main/runtime/orchestration/db/lifecycle-transition.ts` | 删除 Crew、Dock、联邦邮件和通知副作用，保留 SQL 生命周期与事务原语，给公开调用加写事务并锁定 completed 状态 |
| `upstream/src/main/runtime/orchestration/db/lifecycle-write-transaction-runner.ts` | 裁剪 | `src/main/runtime/orchestration/db/lifecycle-write-transaction-runner.ts` | 在提交前拒绝异步结果 |
| `upstream/src/main/runtime/orchestration/db/orchestration-db-methods.ts` | 裁剪 | `src/main/runtime/orchestration/db/orchestration-db-methods.ts` | 声明本地 Run、Task、派发、worker、mutation receipts、邮箱、问答和决策门方法 |
| `upstream/src/main/runtime/orchestration/db/orchestration-db-permissions.test.ts` | 裁剪 | `src/main/runtime/orchestration/db/orchestration-db-permissions.test.ts` | 去掉四个无关的副作用导入，保留原用例和断言 |
| `upstream/src/main/runtime/orchestration/db/orchestration-db.ts` | 裁剪 | `src/main/runtime/orchestration/db/orchestration-db.ts` | 保留 SQLite 连接和事务，凭 orch-session 准入时核实的 holder 实例重绑仍在途的派发观察 |
| `upstream/src/main/runtime/orchestration/db/orchestration-records.ts` | 裁剪 | `src/main/runtime/orchestration/db/orchestration-records.ts` | 保留本地 Run、Task、派发、worker、mutation receipt、消息、问答、批次和决策门类型 |
| `upstream/src/main/runtime/orchestration/db/pane-key-match.ts` | 裁剪 | `src/main/runtime/orchestration/db/pane-key-match.ts` | 保留 Run 的稳定 pane 匹配 |
| `upstream/src/main/runtime/orchestration/db/row-column-lists.ts` | 裁剪 | `src/main/runtime/orchestration/db/row-column-lists.ts` | 保留 Run、Task、worker、mutation receipt、消息和批次的显式列投影 |
| `upstream/src/main/runtime/orchestration/db/run-list-cursor.ts` | 原样 | `src/main/runtime/orchestration/db/run-list-cursor.ts` | — |
| `upstream/src/main/runtime/orchestration/db/run-list-page.ts` | 原样 | `src/main/runtime/orchestration/db/run-list-page.ts` | Run 列表页和游标类型 |
| `upstream/src/main/runtime/orchestration/db/runs/run-binding.ts` | 裁剪 | `src/main/runtime/orchestration/db/runs/run-binding.ts` | 保留本地改绑及推进代次，事务内隔离旧批次并唤醒问答及传输 |
| `upstream/src/main/runtime/orchestration/db/runs/run-coordinator-orca-session.ts` | 裁剪 | `src/main/runtime/orchestration/db/runs/run-coordinator-orca-session.ts` | 保留代次有效性，邮箱与调度共用 handle 或当前结构化地址的归属判定 |
| `upstream/src/main/runtime/orchestration/db/runs/run-create.ts` | 裁剪 | `src/main/runtime/orchestration/db/runs/run-create.ts` | 保留本地插入，接可嵌套事务，删除邮箱历史与兼容标记 |
| `upstream/src/main/runtime/orchestration/db/runs/run-delivery.ts` | 裁剪 | `src/main/runtime/orchestration/db/runs/run-delivery.ts` | 只保留消费者代次校验 |
| `upstream/src/main/runtime/orchestration/db/runs/run-lookup.ts` | 裁剪 | `src/main/runtime/orchestration/db/runs/run-lookup.ts` | 保留本地 Run 查询，删除 Dock、远端及旧账邮箱查询 |
| `upstream/src/main/runtime/orchestration/db/schema/create-core-tables-sql.ts` | 裁剪 | `src/main/runtime/orchestration/db/schema/create-core-tables-sql.ts` | 保留本地 Run 表和对应索引 |
| `upstream/src/main/runtime/orchestration/db/schema/create-graph-tables-sql.ts` | 裁剪 | `src/main/runtime/orchestration/db/schema/create-graph-tables-sql.ts` | 保留 Task 表，增加显式 Run 外键和按 Run 查询的索引 |
| `upstream/src/main/runtime/orchestration/db/schema/migrate.ts` | 裁剪 | `src/main/runtime/orchestration/db/schema/migrate.ts` | 本地 v1 初始化，v2 安装派发、邮箱、问答和决策门，v3 安装共用 outbox 和传输预约字段，v4 为派发增加可空的 holder 实例证据并恢复旧版已受理邮件的预约归属 |
| `upstream/src/main/runtime/orchestration/db/tasks/task-status-transition.ts` | 裁剪 | `src/main/runtime/orchestration/db/tasks/task-status-transition.ts` | 保留状态、结果和依赖推进事务，按本地 Dispatch 状态约束任务更新，拒绝撤销 completed |
| `upstream/src/main/runtime/orchestration/db/tasks/task-store.ts` | 裁剪 | `src/main/runtime/orchestration/db/tasks/task-store.ts` | 保留本地创建、查询和依赖推进，删除派发投影，将校验和创建包进事务 |
| `upstream/src/main/runtime/orchestration/db/utc-timestamp.ts` | 裁剪 | `src/main/runtime/orchestration/db/utc-timestamp.ts` | 保留 Run、消息、问答和批次的 UTC 时间戳格式 |
| `upstream/src/main/runtime/orchestration/orchestration-error.ts` | 原样 | `src/main/runtime/orchestration/orchestration-error.ts` | — |
| `upstream/src/main/sqlite/harden-database-files.ts` | 原样 | `src/main/sqlite/harden-database-files.ts` | — |
| `upstream/src/main/sqlite/node-sqlite-reader-api.ts` | 原样 | `src/main/sqlite/node-sqlite-reader-api.ts` | — |
| `upstream/src/main/sqlite/node-sqlite-statement-iterate.test.ts` | 原样 | `src/main/sqlite/node-sqlite-statement-iterate.test.ts` | — |
| `upstream/src/main/sqlite/node-sqlite-statement.ts` | 原样 | `src/main/sqlite/node-sqlite-statement.ts` | — |
| `upstream/src/main/sqlite/sqlite-integer-reader.ts` | 原样 | `src/main/sqlite/sqlite-integer-reader.ts` | — |
| `upstream/src/main/sqlite/sqlite-read-failure.ts` | 原样 | `src/main/sqlite/sqlite-read-failure.ts` | — |
| `upstream/src/main/sqlite/sqlite-statement.ts` | 原样 | `src/main/sqlite/sqlite-statement.ts` | — |
| `upstream/src/main/sqlite/sync-database-portability.test.ts` | 原样 | `src/main/sqlite/sync-database-portability.test.ts` | — |
| `upstream/src/main/sqlite/sync-database.ts` | 原样 | `src/main/sqlite/sync-database.ts` | — |
| `upstream/src/shared/markdown/markdown-plain-line.ts` | 原样 | `src/shared/markdown/markdown-plain-line.ts` | — |
| `upstream/src/shared/orchestration/orchestration-run-pagination.ts` | 原样 | `src/shared/orchestration/orchestration-run-pagination.ts` | — |
| `upstream/src/shared/orchestration/orchestration-task-display.test.ts` | 原样 | `src/shared/orchestration/orchestration-task-display.test.ts` | — |
| `upstream/src/shared/orchestration/orchestration-task-display.ts` | 原样 | `src/shared/orchestration/orchestration-task-display.ts` | — |
| `upstream/src/shared/workspace-layout/stable-pane-id.ts` | 原样 | `src/shared/workspace-layout/stable-pane-id.ts` | — |
| `test/dispatch.test.mjs` | 胶水 | — | 用本地数据库、真实名册和假会话验证包根 Dispatch 入口及与邮箱问答组合 |
| `test/orca-original/run.sh` | 胶水 | — | 比对原测文件并通过固定实验夹具运行 |
| `test/orca-original/src/main/runtime/orchestration/db/dispatch-context/db-task-dispatch-invariant.test.ts` | 原样 | `src/main/runtime/orchestration/db/dispatch-context/db-task-dispatch-invariant.test.ts` | 在固定 Orca 实验夹具运行 |
| `test/orca-original/src/main/runtime/orchestration/db/dispatch-context/db-task-dispatch-races.test.ts` | 原样 | `src/main/runtime/orchestration/db/dispatch-context/db-task-dispatch-races.test.ts` | 在固定 Orca 实验夹具运行 |
| `test/orca-original/src/main/runtime/orchestration/workers/turn-stops/worker-turn-stop-report.test.ts` | 原样 | `src/main/runtime/orchestration/workers/turn-stops/worker-turn-stop-report.test.ts` | 在固定 Orca 实验夹具运行 |
| `upstream/src/main/runtime/orchestration/coordinator/dispatch/task-dispatch-refusal.ts` | 裁剪 | `src/main/runtime/orchestration/coordinator/dispatch/task-dispatch-refusal.ts` | 保留 Task 拒绝原因和结构，去掉 Orca 注入 CLI |
| `upstream/src/main/runtime/orchestration/db/dispatch-context/attempt-task-settlement.ts` | 裁剪 | `src/main/runtime/orchestration/db/dispatch-context/attempt-task-settlement.ts` | 保留本地结果事务和依赖推进 |
| `upstream/src/main/runtime/orchestration/db/dispatch-context/db-task-dispatch-invariant.test.ts` | 裁剪 | `src/main/runtime/orchestration/db/dispatch-context/db-task-dispatch-invariant.test.ts` | 使用显式本地 Run 与会话，裁去联邦用例和邮箱准备 |
| `upstream/src/main/runtime/orchestration/db/dispatch-context/db-task-dispatch-races.test.ts` | 裁剪 | `src/main/runtime/orchestration/db/dispatch-context/db-task-dispatch-races.test.ts` | 使用本地 Run、会话认领及两个 SQLite 连接 |
| `upstream/src/main/runtime/orchestration/db/dispatch-context/dispatch-circuit-breaker.ts` | 原样 | `src/main/runtime/orchestration/db/dispatch-context/dispatch-circuit-breaker.ts` | — |
| `upstream/src/main/runtime/orchestration/db/dispatch-context/dispatch-completion.ts` | 裁剪 | `src/main/runtime/orchestration/db/dispatch-context/dispatch-completion.ts` | 保留本地派发失败、重排和熔断，写入失败事实，裁去邮箱/Dock 通知 |
| `upstream/src/main/runtime/orchestration/db/dispatch-context/dispatch-context-store.ts` | 裁剪 | `src/main/runtime/orchestration/db/dispatch-context/dispatch-context-store.ts` | 保留条件认领事务，使用 Cube 会话身份，去掉远端和展示投影 |
| `upstream/src/main/runtime/orchestration/db/dispatch-context/dispatch-progress.ts` | 裁剪 | `src/main/runtime/orchestration/db/dispatch-context/dispatch-progress.ts` | 移除 Dock 和界面通知，保留本地进度写入 |
| `upstream/src/main/runtime/orchestration/db/dispatch-context/dispatch-schema.ts` | 裁剪 | `src/main/runtime/orchestration/db/schema/create-graph-tables-sql.ts` | 取 Dispatch DDL，同时搬入 create-core-tables-sql.ts 的 worker 和 receipt DDL，追加唯一索引和失败事实 |
| `upstream/src/main/runtime/orchestration/db/dispatch-context/dispatch-session-port.ts` | 胶水 | — | orch-session 名册端口，接入认领与重新准入的 holder 实例证据 |
| `upstream/src/main/runtime/orchestration/db/dispatch-context/task-dispatch-reconciliation.ts` | 裁剪 | `src/main/runtime/orchestration/db/dispatch-context/task-dispatch-reconciliation.ts` | 保留活动尝试、未知开轮恢复和已证实的丢失 |
| `upstream/src/main/runtime/orchestration/db/dispatch-context/worker-report-settlement.ts` | 裁剪 | `src/main/runtime/orchestration/db/dispatch-context/worker-report-settlement.ts` | 保留本地结算事务，接会话归属、精确重放及失败事实 |
| `upstream/src/main/runtime/orchestration/db/dispatch-depth.ts` | 裁剪 | `src/main/runtime/orchestration/db/dispatch-depth.ts` | 保留创建者层级和尝试关联，使用会话端口与 Run 代次 |
| `upstream/src/main/runtime/orchestration/db/dispatch-row-writer.ts` | 裁剪 | `src/main/runtime/orchestration/db/dispatch-row-writer.ts` | 保留条件 INSERT 和深度检查，认领时随观察实例保存已核实的 holder 证据 |
| `upstream/src/main/runtime/orchestration/db/mutation-receipts/mutation-receipt-capacity.ts` | 原样 | `src/main/runtime/orchestration/db/mutation-receipts/mutation-receipt-capacity.ts` | — |
| `upstream/src/main/runtime/orchestration/db/mutation-receipts/mutation-receipt-store.ts` | 裁剪 | `src/main/runtime/orchestration/db/mutation-receipts/mutation-receipt-store.ts` | 保留本地回执、嵌套事务及精确重放，裁去邮箱发送发布记录 |
| `upstream/src/main/runtime/orchestration/db/mutation-receipts/replay-only-request.ts` | 裁剪 | `src/main/runtime/orchestration/db/mutation-receipts/replay-only-request.ts` | 保留缺少回执的拒绝，裁去远端合约版本入口 |
| `upstream/src/main/runtime/orchestration/db/root-dispatch-test-fixture.ts` | 裁剪 | `src/main/runtime/orchestration/db/root-dispatch-test-fixture.ts` | 替换本地名册夹具并移除邮箱接线 |
| `upstream/src/main/runtime/orchestration/db/tasks/task-start-claim.ts` | 裁剪 | `src/main/runtime/orchestration/db/tasks/task-start-claim.ts` | 保留本地最新尝试校验，裁去远端预约 |
| `upstream/src/main/runtime/orchestration/db/worker-dispatch/worker-dispatch-outcome.ts` | 裁剪 | `src/main/runtime/orchestration/db/worker-dispatch/worker-dispatch-outcome.ts` | 保留本地受理、明确失败和未知开轮，接失败事实 |
| `upstream/src/main/runtime/orchestration/db/worker-dispatch/worker-dispatch-settlement.ts` | 原样 | `src/main/runtime/orchestration/db/worker-dispatch/worker-dispatch-settlement.ts` | — |
| `upstream/src/main/runtime/orchestration/db/worker-dispatch/worker-dispatch-start.ts` | 裁剪 | `src/main/runtime/orchestration/db/worker-dispatch/worker-dispatch-start.ts` | 保留创建、重试和回执事务，复用条件认领和会话端口 |
| `upstream/src/main/runtime/orchestration/db/worker-dispatch/worker-dispatch-state.ts` | 原样 | `src/main/runtime/orchestration/db/worker-dispatch/worker-dispatch-state.ts` | — |
| `upstream/src/main/runtime/orchestration/workers/reports/worker-failure-escalation.ts` | 裁剪 | `src/main/runtime/orchestration/workers/reports/worker-failure-escalation.ts` | 把报告归属接入本地事务事实，供 OA 读取 |
| `upstream/src/main/runtime/orchestration/workers/reports/worker-report-admission.ts` | 裁剪 | `src/main/runtime/orchestration/workers/reports/worker-report-admission.ts` | 保留报告身份和开轮不明状态，裁去终端宿主纠正路径 |
| `upstream/src/shared/orchestration/orchestration-dispatch-refusal-contract.ts` | 裁剪 | `src/shared/orchestration/orchestration-dispatch-refusal-contract.ts` | 保留本地 Task 拒绝契约，裁去 Orca CLI 和注入探测 |
| `upstream/src/main/runtime/orchestration/db/decision-gates/decision-gate-resolution.test.ts` | 裁剪 | `src/main/runtime/orchestration/db/decision-gates/decision-gate-resolution.test.ts` | 保留原用例与断言，使用本地 Run |
| `upstream/src/main/runtime/orchestration/db/decision-gates/decision-gate-store.ts` | 裁剪 | `src/main/runtime/orchestration/db/decision-gates/decision-gate-store.ts` | 恢复 Orca 对活动受监督 worker 的保护和普通派发的事务结算，使用本地 Run 消费者授权、待答门检查及依赖推进 |
| `upstream/src/main/runtime/orchestration/db/messages/create-mailbox-tables-sql.ts` | 裁剪 | `src/main/runtime/orchestration/db/schema/create-core-tables-sql.ts` | 抽取本地 DDL。另取 db/schema/create-graph-tables-sql.ts、migrate-v2-v12.ts、migrate-v41.ts、migrate-v50.ts 的门禁、问答及批次定义 |
| `upstream/src/main/runtime/orchestration/db/messages/mail-taker.ts` | 裁剪 | `src/main/runtime/orchestration/db/messages/mail-taker.ts` | 保留首位接收者戳记，使用调用方提供的本地会话身份 |
| `upstream/src/main/runtime/orchestration/db/messages/mailbox-consumer.ts` | 裁剪 | `src/main/runtime/orchestration/db/messages/mailbox-consumer.ts` | 保留本地 Run 和 Dispatch 消费者检查，移除远端附件 |
| `upstream/src/main/runtime/orchestration/db/messages/mailbox-delivery-finalization.ts` | 裁剪 | `src/main/runtime/orchestration/db/messages/mailbox-delivery-finalization.ts` | 保留原批子集校验，最终冻结及显式确认在原写锁内复查结构化发送预约，同事务记录手工取件的消费事件 |
| `upstream/src/main/runtime/orchestration/db/messages/mailbox-routing-page.ts` | 原样 | `src/main/runtime/orchestration/db/messages/mailbox-routing-page.ts` | 邮箱路由类型和消费批上限 |
| `upstream/src/main/runtime/orchestration/db/messages/message-batch-atomicity.test.ts` | 裁剪 | `src/main/runtime/orchestration/db/messages/message-batch-atomicity.test.ts` | 真实 SQLite 用例与断言，改用显式本地 Run |
| `upstream/src/main/runtime/orchestration/db/messages/message-inbox.ts` | 裁剪 | `src/main/runtime/orchestration/db/messages/message-inbox.ts` | 保留查询和成批读写，移除 PTY、远端及桌面副作用 |
| `upstream/src/main/runtime/orchestration/db/messages/message-insert.ts` | 裁剪 | `src/main/runtime/orchestration/db/messages/message-insert.ts` | 保留顺序、回复关联和批写事务，接本地 Run，按稳定 ID 校验重试载荷 |
| `upstream/src/main/runtime/orchestration/db/messages/message-read-mailboxes.ts` | 裁剪 | `src/main/runtime/orchestration/db/messages/message-read-mailboxes.ts` | 保留上游批处理大小 |
| `upstream/src/main/runtime/orchestration/db/messages/question-edges.ts` | 裁剪 | `src/main/runtime/orchestration/db/messages/question-edges.ts` | 按本地数据库连接通知，移除远端可达事件 |
| `upstream/src/main/runtime/orchestration/db/messages/role-mailbox-delivery.ts` | 裁剪 | `src/main/runtime/orchestration/db/messages/role-mailbox-delivery.ts` | 本地 take 复用 `src/main/runtime/rpc/methods/orchestration/messaging/check-mail-reconciliation.ts` 的原批子集与最终写事务核对预约逻辑，稳定操作 ID 重放冻结成员 |
| `upstream/src/main/runtime/orchestration/db/messages/role-mailbox-filtered-selection.ts` | 裁剪 | `src/main/runtime/orchestration/db/messages/role-mailbox-filtered-selection.ts` | 保留单邮箱和固定顺序，初选、冻结和确认共用预约排除条件 |
| `upstream/src/main/runtime/orchestration/db/messages/structured-mail-send-store.ts` | 裁剪 | `src/main/runtime/orchestration/db/messages/structured-mail-send-store.ts` | 保留预约和条件结算，移除卡片重组，冻结 Cube 代次、水位与发送正文 |
| `upstream/src/main/runtime/orchestration/db/messages/undelivered-inbox-query.ts` | 裁剪 | `src/main/runtime/orchestration/db/messages/undelivered-inbox-query.ts` | 复用按邮箱和成员排除结构化发送预约的 SQL |
| `upstream/src/main/runtime/orchestration/db/questions/question-threads.test.ts` | 胶水 | — | 补接收者身份、错误代次、同答重放和异答冲突 |
| `upstream/src/main/runtime/orchestration/db/questions/question-threads.ts` | 裁剪 | `src/main/runtime/orchestration/db/questions/question-threads.ts` | 保留问答的读写事务和回答重放，接本地身份、代次和关联派发，支持调用方指定稳定消息 ID |
| `upstream/src/main/runtime/orchestration/db/questions/readerless-run-questions.ts` | 裁剪 | `src/main/runtime/orchestration/db/questions/readerless-run-questions.ts` | 保留无人接收的本地 Run 问题标记 |
| `upstream/src/main/runtime/orchestration/mailbox/notifications/restored-mail-redrive.test.ts` | 裁剪 | `src/main/runtime/orchestration/mailbox/notifications/restored-mail-redrive.test.ts` | 保留恢复调度原用例，移除宿主注册表用例 |
| `upstream/src/main/runtime/orchestration/mailbox/notifications/restored-mail-redrive.ts` | 裁剪 | `src/main/runtime/orchestration/mailbox/notifications/restored-mail-redrive.ts` | 保留本地限流和恢复调度，移除桌面宿主适配 |
| `upstream/src/main/runtime/orchestration/mailbox/notifications/structured-mail-transport.ts` | 胶水 | — | Orca 邮箱选取、发送预约和 Cube 证据回写，保留尚未读的已投递预约，证实零写时按 Orca custody 规则释放 |
| `upstream/src/main/runtime/orchestration/mailbox/questions/local-dispatch.test-fixture.ts` | 胶水 | — | 按并行派发卡的 schema 组织测试事实 |
| `upstream/src/main/runtime/orchestration/mailbox/questions/question-answer-delivery.ts` | 裁剪 | `src/main/runtime/orchestration/mailbox/questions/question-answer-delivery.ts` | 保留答复等待、超时和过代保护，接本地等待通知端口，在取到答复的写事务内记录消费事件 |
| `upstream/src/main/runtime/orchestration/mailbox/questions/question-party-facts.ts` | 裁剪 | `src/main/runtime/orchestration/mailbox/questions/question-party-facts.ts` | 保留会话事实读取，接本地会话和派发记录 |
| `upstream/src/main/runtime/orchestration/mailbox/questions/question-reconcile-invariant.test-fixture.ts` | 原样 | `src/main/runtime/orchestration/mailbox/questions/question-reconcile-invariant.test-fixture.ts` | 保留事件生成器和缩减器 |
| `upstream/src/main/runtime/orchestration/mailbox/questions/question-reconcile.invariant.test.ts` | 裁剪 | `src/main/runtime/orchestration/mailbox/questions/question-reconcile.invariant.test.ts` | 保留随机调度、模型断言和重开，使用本地 Dispatch 事实及点对点问答替代 Bot RPC |
| `upstream/src/main/runtime/orchestration/mailbox/questions/question-reconcile.ts` | 裁剪 | `src/main/runtime/orchestration/mailbox/questions/question-reconcile.ts` | 保留本地问答待处理、关联派发及事务内通知，接正文信封 |
| `upstream/src/main/runtime/orchestration/mailbox/questions/question-reconciler.ts` | 裁剪 | `src/main/runtime/orchestration/mailbox/questions/question-reconciler.ts` | 保留事件对账和重开扫描，接本地端口及默认持久通知 |
| `upstream/src/main/runtime/orchestration/mailbox/routing/local-dispatch-mail.ts` | 胶水 | — | 从派发数据库读取邮箱需要的最小身份和状态 |
| `upstream/src/main/runtime/orchestration/mailbox/terminal-pointer/orchestration-mailbox-crash-recovery.test.ts` | 裁剪 | `src/main/runtime/orchestration/mailbox/terminal-pointer/orchestration-mailbox-crash-recovery.test.ts` | 保留崩溃恢复场景，验证持久预约和批次以及证实零写后再交接 |
| `PROVENANCE.md` | 胶水 | — | 固定来源及逐文件记录 |
| `README.md` | 胶水 | — | 内部编排存储入口和验证说明 |
| `build.mjs` | 胶水 | — | 产出纯 Node 模块和声明 |
| `package.json` | 胶水 | — | 包入口与测试脚本 |
| `package-lock.json` | 胶水 | — | 构建与测试依赖锁定 |
| `src/index.ts` | 胶水 | — | 包根导出，包含独立的 Task 调度撤销 API |
| `src/task-scheduling-revocation.ts` | 胶水 | — | 复用 Orca 的写事务、活动派发查询和生命周期迁移，持久化撤销并约束后续迁移 |
| `test/mailbox.test.mjs` | 胶水 | — | 包根验收，覆盖换手、重放、跨连接预约与确认、超时和门禁恢复 |
| `test/consumer.mts` | 胶水 | — | 验证包根 TypeScript 类型入口和 Coordinator 端口 |
| `test/orca-original/src/main/runtime/orchestration/db/messages/message-batch-atomicity.test.ts` | 原样 | `src/main/runtime/orchestration/db/messages/message-batch-atomicity.test.ts` | 固定提交基线用例，由实验隔离运行器复验 |
| `test/orca-original/src/main/runtime/orchestration/db/decision-gates/decision-gate-resolution.test.ts` | 原样 | `src/main/runtime/orchestration/db/decision-gates/decision-gate-resolution.test.ts` | 固定提交基线用例，由实验隔离运行器复验 |
| `test/orca-original/src/main/runtime/orchestration/mailbox/questions/question-reconcile.invariant.test.ts` | 原样 | `src/main/runtime/orchestration/mailbox/questions/question-reconcile.invariant.test.ts` | 固定提交基线用例，由实验隔离运行器复验 |
| `test/orca-original/src/main/runtime/orchestration/mailbox/terminal-pointer/orchestration-mailbox-crash-recovery.test.ts` | 原样 | `src/main/runtime/orchestration/mailbox/terminal-pointer/orchestration-mailbox-crash-recovery.test.ts` | 固定提交基线用例，由实验隔离运行器复验 |
| `test/orca-original/run-mail.sh` | 胶水 | — | 比对原件后运行实验目录中的上游邮箱用例 |
| `test/orchestration-db.test.mjs` | 胶水 | — | 本地迁移、持久化、代次、事务、Task 与终态守卫验收 |
| `tsconfig.json` | 胶水 | — | 编译设置 |
| `upstream/src/main/runtime/orchestration/db/orchestration-events.ts` | 胶水 | — | 与 OA 卡共用的事务 outbox 和订阅接口 |
| `upstream/src/main/runtime/orchestration/db/schema/orchestration-events-sql.ts` | 胶水 | — | 与 OA 卡共用的事件表和业务触发器 |
| `upstream/src/main/runtime/orchestration/db/schema/mail-transport-sql.ts` | 胶水 | — | 冻结发送预约字段及邮件入队事件 |
| `test/orca-original/src/main/runtime/orchestration/mailbox/structured-pointer/structured-mail-one-turn.test.ts` | 原样 | `src/main/runtime/orchestration/mailbox/structured-pointer/structured-mail-one-turn.test.ts` | 固定提交基线用例，由实验隔离运行器复验 |

## 本地 DAG 调度

| 本地文件 | 分类 | Orca 路径 | 说明 |
| --- | --- | --- | --- |
| `upstream/src/main/runtime/orchestration/coordinator/coordinator.ts` | 裁剪 | `src/main/runtime/orchestration/coordinator/coordinator.ts` | 保留显式任务调度、并发上限、单次创建和收敛，按 Run 认领并接退出回收端口。只有待答门阻塞新派发，认领事务保存 OAR 输入 UUID |
| `upstream/src/main/runtime/orchestration/coordinator/coordinator-runtime-contract.ts` | 裁剪 | `src/main/runtime/orchestration/coordinator/coordinator-runtime-contract.ts` | 将终端宿主契约换为 Cube 会话候选、创建、冻结输入 ID、受理、退出证据和回收端口 |
| `upstream/src/main/runtime/orchestration/coordinator/coordinator-dag-convergence.ts` | 裁剪 | `src/main/runtime/orchestration/coordinator/coordinator-dag-convergence.ts` | 保留收敛判断，以 Run 范围读取状态计数 |
| `upstream/src/main/runtime/orchestration/coordinator/dispatch/coordinator-task-dispatch.ts` | 裁剪 | `src/main/runtime/orchestration/coordinator/dispatch/coordinator-task-dispatch.ts` | 接真实会话和三态受理，候选共用邮箱归属判断排除协调者 |
| `upstream/src/main/runtime/orchestration/db/tasks/task-status-queries.ts` | 裁剪 | `src/main/runtime/orchestration/db/tasks/task-status-queries.ts` | 保留聚合状态计数，按 Run 过滤 |
| `test/coordinator.test.mjs` | 胶水 | — | 用名册及 SQLite 覆盖协调者换手、依赖、门禁、在途限制、退出回收和熔断 |
| `test/orca-original/src/main/runtime/orchestration/db/orchestration-db-perf-contracts.performance.test.ts` | 原样 | `src/main/runtime/orchestration/db/orchestration-db-perf-contracts.performance.test.ts` | 保留含 DAG 收敛用例的完整上游套件 |
| `test/orca-original/run-dag.sh` | 胶水 | — | 校验基线并在本卡隔离目录复验完整原测 |

## ORCH-OA-REWIRE-1

| 本地文件 | 分类 | 说明 |
| --- | --- | --- |
| `src/index.ts` | 胶水 | 导出统一事件类型 |
| `upstream/src/main/runtime/orchestration/db/orchestration-events.ts` | 胶水 | 统一追加、按序补读、活动时间和同进程唤醒 |
| `upstream/src/main/runtime/orchestration/db/schema/orchestration-events-sql.ts` | 胶水 | 在业务行变更所在事务追加派发、问答和门禁事实 |
| `test/dispatch.test.mjs` | 本地测试 | 验证派发结算、问答及熔断事件 |
| `test/orchestration-db.test.mjs` | 本地测试 | 验证回滚、跨连接唤醒、分页水位与重开 |

传输端在自己的事务调用 `db.events.append(event)`。邮件对象 ID 是 Orca message ID，尝试 ID 是冻结的 input ID。事件携带业务阶段时间 `at`，已知代次、`openId`、收件人及证据游标随事件落库。`mail.accepted` 表示通道受理，`mail.received`、`turn.started` 或 `turn.completed` 提供有效收件证据。消费方按 `sequence` 补读，以 `eventId` 幂等。
