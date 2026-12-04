# 来源

Orca 固定提交 [`665ee162a15a52f8238d81194b4689cdb9895ab6`](https://github.com/stablyai/orca/commit/665ee162a15a52f8238d81194b4689cdb9895ab6)。生产原件和用例从该提交的 Git 对象整文件导入，保留原有目录、MIT 许可证和版权。

“原样”表示逐字节匹配固定提交。“裁剪”包括摘除宿主功能以及本地 schema 和事务接线的必要调整。“胶水”表示本仓库新增。

| 本地文件 | 分类 | Orca 路径 | 说明 |
| --- | --- | --- | --- |
| `ORCA-LICENSE` | 原样 | `LICENSE` | 保留 MIT 和 Lovecast Inc. 版权 |
| `upstream/src/main/diagnostics/main-blocking-call-slot.ts` | 原样 | `src/main/diagnostics/main-blocking-call-slot.ts` | — |
| `upstream/src/main/diagnostics/main-sync-calls.ts` | 原样 | `src/main/diagnostics/main-sync-calls.ts` | — |
| `upstream/src/main/runtime/orchestration/addressing/orchestration-caller-identity.ts` | 裁剪 | `src/main/runtime/orchestration/addressing/orchestration-caller-identity.ts` | 保留本地 Run 的协调者匹配规则 |
| `upstream/src/main/runtime/orchestration/db/attach-orchestration-db-methods.ts` | 裁剪 | `src/main/runtime/orchestration/db/attach-orchestration-db-methods.ts` | 装配本地 Run、Task、邮箱、问答和门禁 |
| `upstream/src/main/runtime/orchestration/db/database-file-permissions.ts` | 原样 | `src/main/runtime/orchestration/db/database-file-permissions.ts` | — |
| `upstream/src/main/runtime/orchestration/db/generated-id.ts` | 原样 | `src/main/runtime/orchestration/db/generated-id.ts` | — |
| `upstream/src/main/runtime/orchestration/db/lifecycle-transition.ts` | 裁剪 | `src/main/runtime/orchestration/db/lifecycle-transition.ts` | 删除 Crew、Dock、联邦邮件和通知副作用，保留 SQL 生命周期与事务原语 |
| `upstream/src/main/runtime/orchestration/db/lifecycle-write-transaction-runner.ts` | 裁剪 | `src/main/runtime/orchestration/db/lifecycle-write-transaction-runner.ts` | 在提交前拒绝异步结果 |
| `upstream/src/main/runtime/orchestration/db/orchestration-db-methods.ts` | 裁剪 | `src/main/runtime/orchestration/db/orchestration-db-methods.ts` | 声明本地 Run、Task、邮箱、问答和门禁方法 |
| `upstream/src/main/runtime/orchestration/db/orchestration-db-permissions.test.ts` | 裁剪 | `src/main/runtime/orchestration/db/orchestration-db-permissions.test.ts` | 去掉四个无关的副作用导入，保留原用例和断言 |
| `upstream/src/main/runtime/orchestration/db/orchestration-db.ts` | 裁剪 | `src/main/runtime/orchestration/db/orchestration-db.ts` | 保留 SQLite 构造参数和连接设置，接本地迁移、同步事务和关闭；初始化前收紧文件权限 |
| `upstream/src/main/runtime/orchestration/db/orchestration-records.ts` | 裁剪 | `src/main/runtime/orchestration/db/orchestration-records.ts` | 保留本地 Run、Task、消息、问答、批次及门禁类型 |
| `upstream/src/main/runtime/orchestration/db/pane-key-match.ts` | 裁剪 | `src/main/runtime/orchestration/db/pane-key-match.ts` | 保留 Run 的稳定 pane 匹配 |
| `upstream/src/main/runtime/orchestration/db/row-column-lists.ts` | 裁剪 | `src/main/runtime/orchestration/db/row-column-lists.ts` | 保留本地 Run、Task、消息和批次的显式列投影 |
| `upstream/src/main/runtime/orchestration/db/run-list-cursor.ts` | 原样 | `src/main/runtime/orchestration/db/run-list-cursor.ts` | — |
| `upstream/src/main/runtime/orchestration/db/run-list-page.ts` | 裁剪 | `src/main/runtime/orchestration/db/run-list-page.ts` | 保留 Run 列表页和游标类型 |
| `upstream/src/main/runtime/orchestration/db/runs/run-binding.ts` | 裁剪 | `src/main/runtime/orchestration/db/runs/run-binding.ts` | 保留本地改绑及推进代次，事务内隔离旧批次并通知本地问答 |
| `upstream/src/main/runtime/orchestration/db/runs/run-coordinator-orca-session.ts` | 裁剪 | `src/main/runtime/orchestration/db/runs/run-coordinator-orca-session.ts` | 保留代次有效性，删除邮箱地址拼接 |
| `upstream/src/main/runtime/orchestration/db/runs/run-create.ts` | 裁剪 | `src/main/runtime/orchestration/db/runs/run-create.ts` | 保留本地插入，接可嵌套事务，删除邮箱历史与兼容标记 |
| `upstream/src/main/runtime/orchestration/db/runs/run-delivery.ts` | 裁剪 | `src/main/runtime/orchestration/db/runs/run-delivery.ts` | 只保留消费者代次校验 |
| `upstream/src/main/runtime/orchestration/db/runs/run-lookup.ts` | 裁剪 | `src/main/runtime/orchestration/db/runs/run-lookup.ts` | 保留本地 Run 查询，删除 Dock、远端及旧账邮箱查询 |
| `upstream/src/main/runtime/orchestration/db/schema/create-core-tables-sql.ts` | 裁剪 | `src/main/runtime/orchestration/db/schema/create-core-tables-sql.ts` | 保留本地 Run 表和对应索引 |
| `upstream/src/main/runtime/orchestration/db/schema/create-graph-tables-sql.ts` | 裁剪 | `src/main/runtime/orchestration/db/schema/create-graph-tables-sql.ts` | 保留 Task 表，增加显式 Run 外键和按 Run 查询的索引 |
| `upstream/src/main/runtime/orchestration/db/schema/migrate.ts` | 裁剪 | `src/main/runtime/orchestration/db/schema/migrate.ts` | 本地 schema v1 初始化及 v2 邮箱表升级原子提交 |
| `upstream/src/main/runtime/orchestration/db/tasks/task-status-transition.ts` | 裁剪 | `src/main/runtime/orchestration/db/tasks/task-status-transition.ts` | 保留状态、结果和依赖推进事务，派发认领与结算留给后续卡 |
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
| `upstream/src/main/runtime/orchestration/db/decision-gates/decision-gate-resolution.test.ts` | 裁剪 | `src/main/runtime/orchestration/db/decision-gates/decision-gate-resolution.test.ts` | 保留原用例与断言，使用本地 Run |
| `upstream/src/main/runtime/orchestration/db/decision-gates/decision-gate-store.ts` | 裁剪 | `src/main/runtime/orchestration/db/decision-gates/decision-gate-store.ts` | 保留门禁首答与超时状态，按本地任务依赖解阻 |
| `upstream/src/main/runtime/orchestration/db/messages/create-mailbox-tables-sql.ts` | 裁剪 | `src/main/runtime/orchestration/db/schema/create-core-tables-sql.ts` | 抽取本地 DDL。另取 db/schema/create-graph-tables-sql.ts、migrate-v2-v12.ts、migrate-v41.ts、migrate-v50.ts 的门禁、问答及批次定义 |
| `upstream/src/main/runtime/orchestration/db/messages/mail-taker.ts` | 裁剪 | `src/main/runtime/orchestration/db/messages/mail-taker.ts` | 保留首位接收者戳记，使用调用方提供的本地会话身份 |
| `upstream/src/main/runtime/orchestration/db/messages/mailbox-consumer.ts` | 裁剪 | `src/main/runtime/orchestration/db/messages/mailbox-consumer.ts` | 保留本地 Run 和 Dispatch 消费者检查，移除远端附件 |
| `upstream/src/main/runtime/orchestration/db/messages/mailbox-delivery-finalization.ts` | 裁剪 | `src/main/runtime/orchestration/db/messages/mailbox-delivery-finalization.ts` | 保留原批子集校验及事务确认，收窄本地响应 |
| `upstream/src/main/runtime/orchestration/db/messages/mailbox-routing-page.ts` | 裁剪 | `src/main/runtime/orchestration/db/messages/mailbox-routing-page.ts` | 保留本地消费批上限 |
| `upstream/src/main/runtime/orchestration/db/messages/message-batch-atomicity.test.ts` | 裁剪 | `src/main/runtime/orchestration/db/messages/message-batch-atomicity.test.ts` | 真实 SQLite 用例与断言，改用显式本地 Run |
| `upstream/src/main/runtime/orchestration/db/messages/message-inbox.ts` | 裁剪 | `src/main/runtime/orchestration/db/messages/message-inbox.ts` | 保留查询和成批读写，移除 PTY、远端及桌面副作用 |
| `upstream/src/main/runtime/orchestration/db/messages/message-insert.ts` | 裁剪 | `src/main/runtime/orchestration/db/messages/message-insert.ts` | 保留顺序、回复关联和批写事务，接本地 Run，按稳定 ID 校验重试载荷 |
| `upstream/src/main/runtime/orchestration/db/messages/message-read-mailboxes.ts` | 裁剪 | `src/main/runtime/orchestration/db/messages/message-read-mailboxes.ts` | 保留上游批处理大小 |
| `upstream/src/main/runtime/orchestration/db/messages/question-edges.ts` | 裁剪 | `src/main/runtime/orchestration/db/messages/question-edges.ts` | 按本地数据库连接通知，移除远端可达事件 |
| `upstream/src/main/runtime/orchestration/db/messages/role-mailbox-delivery.ts` | 裁剪 | `src/main/runtime/orchestration/db/messages/role-mailbox-delivery.ts` | 保留认领、消费、确认及换手围栏，增加 take 的稳定操作 ID |
| `upstream/src/main/runtime/orchestration/db/messages/role-mailbox-filtered-selection.ts` | 裁剪 | `src/main/runtime/orchestration/db/messages/role-mailbox-filtered-selection.ts` | 保留单邮箱选择和固定顺序装载 |
| `upstream/src/main/runtime/orchestration/db/messages/structured-mail-send-store.ts` | 裁剪 | `src/main/runtime/orchestration/db/messages/structured-mail-send-store.ts` | 保留预约和条件结算，移除卡片重组，区分预约与传输受理 |
| `upstream/src/main/runtime/orchestration/db/messages/undelivered-inbox-query.ts` | 裁剪 | `src/main/runtime/orchestration/db/messages/undelivered-inbox-query.ts` | 保留待发筛选，使用结构化预约排除已在途邮件 |
| `upstream/src/main/runtime/orchestration/db/questions/question-threads.test.ts` | 胶水 | — | 补接收者身份、错误代次、同答重放和异答冲突 |
| `upstream/src/main/runtime/orchestration/db/questions/question-threads.ts` | 裁剪 | `src/main/runtime/orchestration/db/questions/question-threads.ts` | 保留问答的读写事务和回答重放，接本地身份、代次和关联派发 |
| `upstream/src/main/runtime/orchestration/db/questions/readerless-run-questions.ts` | 裁剪 | `src/main/runtime/orchestration/db/questions/readerless-run-questions.ts` | 保留无人接收的本地 Run 问题标记 |
| `upstream/src/main/runtime/orchestration/mailbox/notifications/restored-mail-redrive.test.ts` | 裁剪 | `src/main/runtime/orchestration/mailbox/notifications/restored-mail-redrive.test.ts` | 保留恢复调度原用例，移除宿主注册表用例 |
| `upstream/src/main/runtime/orchestration/mailbox/notifications/restored-mail-redrive.ts` | 裁剪 | `src/main/runtime/orchestration/mailbox/notifications/restored-mail-redrive.ts` | 保留本地限流和恢复调度，移除桌面宿主适配 |
| `upstream/src/main/runtime/orchestration/mailbox/notifications/structured-mail-transport.ts` | 胶水 | — | 后续传输卡使用的异步发送端口 |
| `upstream/src/main/runtime/orchestration/mailbox/questions/local-dispatch.test-fixture.ts` | 胶水 | — | 按并行派发卡的 schema 组织测试事实 |
| `upstream/src/main/runtime/orchestration/mailbox/questions/question-answer-delivery.ts` | 裁剪 | `src/main/runtime/orchestration/mailbox/questions/question-answer-delivery.ts` | 保留答复等待、超时和过代保护，接本地等待通知端口 |
| `upstream/src/main/runtime/orchestration/mailbox/questions/question-party-facts.ts` | 裁剪 | `src/main/runtime/orchestration/mailbox/questions/question-party-facts.ts` | 保留会话事实读取，接本地会话和派发记录 |
| `upstream/src/main/runtime/orchestration/mailbox/questions/question-reconcile-invariant.test-fixture.ts` | 原样 | `src/main/runtime/orchestration/mailbox/questions/question-reconcile-invariant.test-fixture.ts` | 保留事件生成器和缩减器 |
| `upstream/src/main/runtime/orchestration/mailbox/questions/question-reconcile.invariant.test.ts` | 裁剪 | `src/main/runtime/orchestration/mailbox/questions/question-reconcile.invariant.test.ts` | 保留随机调度、模型断言和重开，使用本地 Dispatch 事实及点对点问答替代 Bot RPC |
| `upstream/src/main/runtime/orchestration/mailbox/questions/question-reconcile.ts` | 裁剪 | `src/main/runtime/orchestration/mailbox/questions/question-reconcile.ts` | 保留本地问答待处理、关联派发及事务内通知，接正文信封 |
| `upstream/src/main/runtime/orchestration/mailbox/questions/question-reconciler.ts` | 裁剪 | `src/main/runtime/orchestration/mailbox/questions/question-reconciler.ts` | 保留事件对账和重开扫描，接本地端口及默认持久通知 |
| `upstream/src/main/runtime/orchestration/mailbox/routing/local-dispatch-mail.ts` | 胶水 | — | 从派发数据库读取邮箱需要的最小身份和状态 |
| `upstream/src/main/runtime/orchestration/mailbox/terminal-pointer/orchestration-mailbox-crash-recovery.test.ts` | 裁剪 | `src/main/runtime/orchestration/mailbox/terminal-pointer/orchestration-mailbox-crash-recovery.test.ts` | 保留崩溃后显式读信的场景，改用结构化预约与持久 SQLite 批次，裁剪 PTY 场景 |
| `PROVENANCE.md` | 胶水 | — | 固定来源及逐文件记录 |
| `README.md` | 胶水 | — | 内部编排存储入口和验证说明 |
| `build.mjs` | 胶水 | — | 产出纯 Node 模块和声明 |
| `package.json` | 胶水 | — | 包入口与测试脚本 |
| `package-lock.json` | 胶水 | — | 构建与测试依赖锁定 |
| `src/index.ts` | 胶水 | — | 包根导出 |
| `test/mailbox.test.mjs` | 胶水 | — | 包根验收，覆盖换手、重放、预约、超时与门禁恢复 |
| `test/consumer.mts` | 胶水 | — | 验证包根 TypeScript 类型入口 |
| `test/orca-original/src/main/runtime/orchestration/db/messages/message-batch-atomicity.test.ts` | 原样 | `src/main/runtime/orchestration/db/messages/message-batch-atomicity.test.ts` | 固定提交基线用例，由实验隔离运行器复验 |
| `test/orca-original/src/main/runtime/orchestration/db/decision-gates/decision-gate-resolution.test.ts` | 原样 | `src/main/runtime/orchestration/db/decision-gates/decision-gate-resolution.test.ts` | 固定提交基线用例，由实验隔离运行器复验 |
| `test/orca-original/src/main/runtime/orchestration/mailbox/questions/question-reconcile.invariant.test.ts` | 原样 | `src/main/runtime/orchestration/mailbox/questions/question-reconcile.invariant.test.ts` | 固定提交基线用例，由实验隔离运行器复验 |
| `test/orca-original/src/main/runtime/orchestration/mailbox/terminal-pointer/orchestration-mailbox-crash-recovery.test.ts` | 原样 | `src/main/runtime/orchestration/mailbox/terminal-pointer/orchestration-mailbox-crash-recovery.test.ts` | 固定提交基线用例，由实验隔离运行器复验 |
| `test/orca-original/run-mail.sh` | 胶水 | — | 比对原件后运行实验目录中的上游邮箱用例 |
| `test/orchestration-db.test.mjs` | 胶水 | — | 本地迁移、持久化、代次、事务与 Task 验收 |
| `tsconfig.json` | 胶水 | — | 编译设置 |
