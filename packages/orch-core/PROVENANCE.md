# 来源

Orca 固定提交 [`665ee162a15a52f8238d81194b4689cdb9895ab6`](https://github.com/stablyai/orca/commit/665ee162a15a52f8238d81194b4689cdb9895ab6)。生产原件和用例从该提交的 Git 对象整文件导入，保留原有目录、MIT 许可证和版权。

“原样”表示逐字节匹配固定提交。“裁剪”包括摘除宿主功能以及本地 schema 和事务接线的必要调整。“胶水”表示本仓库新增。

| 本地文件 | 分类 | Orca 路径 | 说明 |
| --- | --- | --- | --- |
| `ORCA-LICENSE` | 原样 | `LICENSE` | 保留 MIT 和 Lovecast Inc. 版权 |
| `upstream/src/main/diagnostics/main-blocking-call-slot.ts` | 原样 | `src/main/diagnostics/main-blocking-call-slot.ts` | — |
| `upstream/src/main/diagnostics/main-sync-calls.ts` | 原样 | `src/main/diagnostics/main-sync-calls.ts` | — |
| `upstream/src/main/runtime/orchestration/addressing/orchestration-caller-identity.ts` | 裁剪 | `src/main/runtime/orchestration/addressing/orchestration-caller-identity.ts` | 保留本地 Run 的协调者匹配规则 |
| `upstream/src/main/runtime/orchestration/db/attach-orchestration-db-methods.ts` | 裁剪 | `src/main/runtime/orchestration/db/attach-orchestration-db-methods.ts` | 装配本地 Run、Task、Dispatch、worker 和 mutation receipts |
| `upstream/src/main/runtime/orchestration/db/database-file-permissions.ts` | 原样 | `src/main/runtime/orchestration/db/database-file-permissions.ts` | — |
| `upstream/src/main/runtime/orchestration/db/generated-id.ts` | 原样 | `src/main/runtime/orchestration/db/generated-id.ts` | — |
| `upstream/src/main/runtime/orchestration/db/lifecycle-transition.ts` | 裁剪 | `src/main/runtime/orchestration/db/lifecycle-transition.ts` | 删除 Crew、Dock、联邦邮件和通知副作用，保留 SQL 生命周期与事务原语 |
| `upstream/src/main/runtime/orchestration/db/lifecycle-write-transaction-runner.ts` | 裁剪 | `src/main/runtime/orchestration/db/lifecycle-write-transaction-runner.ts` | 在提交前拒绝异步结果 |
| `upstream/src/main/runtime/orchestration/db/orchestration-db-methods.ts` | 裁剪 | `src/main/runtime/orchestration/db/orchestration-db-methods.ts` | 装配本地存储方法的类型 |
| `upstream/src/main/runtime/orchestration/db/orchestration-db-permissions.test.ts` | 裁剪 | `src/main/runtime/orchestration/db/orchestration-db-permissions.test.ts` | 去掉四个无关的副作用导入，保留原用例和断言 |
| `upstream/src/main/runtime/orchestration/db/orchestration-db.ts` | 裁剪 | `src/main/runtime/orchestration/db/orchestration-db.ts` | 保留 SQLite 构造参数和连接设置，接本地迁移、同步事务和关闭；初始化前收紧文件权限，注入 orch-session 存储端口 |
| `upstream/src/main/runtime/orchestration/db/orchestration-records.ts` | 裁剪 | `src/main/runtime/orchestration/db/orchestration-records.ts` | 保留本地 Run、Task、Dispatch、worker 和 mutation receipt 行类型 |
| `upstream/src/main/runtime/orchestration/db/pane-key-match.ts` | 裁剪 | `src/main/runtime/orchestration/db/pane-key-match.ts` | 保留 Run 的稳定 pane 匹配 |
| `upstream/src/main/runtime/orchestration/db/row-column-lists.ts` | 裁剪 | `src/main/runtime/orchestration/db/row-column-lists.ts` | 保留 Run、Task、worker 和 mutation receipt 的显式列投影 |
| `upstream/src/main/runtime/orchestration/db/run-list-cursor.ts` | 原样 | `src/main/runtime/orchestration/db/run-list-cursor.ts` | — |
| `upstream/src/main/runtime/orchestration/db/run-list-page.ts` | 裁剪 | `src/main/runtime/orchestration/db/run-list-page.ts` | 保留 Run 列表页和游标类型 |
| `upstream/src/main/runtime/orchestration/db/runs/run-binding.ts` | 裁剪 | `src/main/runtime/orchestration/db/runs/run-binding.ts` | 保留本地改绑、解绑和代次递增，删除远端、旧账及邮箱通知 |
| `upstream/src/main/runtime/orchestration/db/runs/run-coordinator-orca-session.ts` | 裁剪 | `src/main/runtime/orchestration/db/runs/run-coordinator-orca-session.ts` | 保留代次有效性，删除邮箱地址拼接 |
| `upstream/src/main/runtime/orchestration/db/runs/run-create.ts` | 裁剪 | `src/main/runtime/orchestration/db/runs/run-create.ts` | 保留本地插入，接可嵌套事务，删除邮箱历史与兼容标记 |
| `upstream/src/main/runtime/orchestration/db/runs/run-delivery.ts` | 裁剪 | `src/main/runtime/orchestration/db/runs/run-delivery.ts` | 只保留消费者代次校验 |
| `upstream/src/main/runtime/orchestration/db/runs/run-lookup.ts` | 裁剪 | `src/main/runtime/orchestration/db/runs/run-lookup.ts` | 保留本地 Run 查询，删除 Dock、远端及旧账邮箱查询 |
| `upstream/src/main/runtime/orchestration/db/schema/create-core-tables-sql.ts` | 裁剪 | `src/main/runtime/orchestration/db/schema/create-core-tables-sql.ts` | 保留本地 Run 表和对应索引 |
| `upstream/src/main/runtime/orchestration/db/schema/create-graph-tables-sql.ts` | 裁剪 | `src/main/runtime/orchestration/db/schema/create-graph-tables-sql.ts` | 保留 Task 表，增加显式 Run 外键和按 Run 查询的索引 |
| `upstream/src/main/runtime/orchestration/db/schema/migrate.ts` | 裁剪 | `src/main/runtime/orchestration/db/schema/migrate.ts` | 将原有版本管理收敛到独立本地 schema，v2 加入 Dispatch 存储，保留事务提交后版本生效的语义 |
| `upstream/src/main/runtime/orchestration/db/tasks/task-status-transition.ts` | 裁剪 | `src/main/runtime/orchestration/db/tasks/task-status-transition.ts` | 保留状态、结果和依赖推进事务，按本地 Dispatch 状态约束任务更新 |
| `upstream/src/main/runtime/orchestration/db/tasks/task-store.ts` | 裁剪 | `src/main/runtime/orchestration/db/tasks/task-store.ts` | 保留本地创建、查询和依赖推进，删除派发投影，将校验和创建包进事务 |
| `upstream/src/main/runtime/orchestration/db/utc-timestamp.ts` | 裁剪 | `src/main/runtime/orchestration/db/utc-timestamp.ts` | 保留 Run 时间戳格式 |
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
| `test/dispatch.test.mjs` | 胶水 | — | 用本地数据库、真实名册和假会话验证包根 Dispatch 入口 |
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
| `upstream/src/main/runtime/orchestration/db/dispatch-context/dispatch-session-port.ts` | 胶水 | — | 限定实际用到的 orch-session 名册方法 |
| `upstream/src/main/runtime/orchestration/db/dispatch-context/task-dispatch-reconciliation.ts` | 裁剪 | `src/main/runtime/orchestration/db/dispatch-context/task-dispatch-reconciliation.ts` | 保留活动尝试、未知开轮恢复和已证实的丢失 |
| `upstream/src/main/runtime/orchestration/db/dispatch-context/worker-report-settlement.ts` | 裁剪 | `src/main/runtime/orchestration/db/dispatch-context/worker-report-settlement.ts` | 保留本地结算事务，接会话归属、精确重放及失败事实 |
| `upstream/src/main/runtime/orchestration/db/dispatch-depth.ts` | 裁剪 | `src/main/runtime/orchestration/db/dispatch-depth.ts` | 保留创建者层级和尝试关联，使用会话端口与 Run 代次 |
| `upstream/src/main/runtime/orchestration/db/dispatch-row-writer.ts` | 裁剪 | `src/main/runtime/orchestration/db/dispatch-row-writer.ts` | 保留条件 INSERT 和深度检查，统一同一 Task 或会话的本地认领 |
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
| `PROVENANCE.md` | 胶水 | — | 固定来源及逐文件记录 |
| `README.md` | 胶水 | — | 内部编排存储入口和验证说明 |
| `build.mjs` | 胶水 | — | 产出纯 Node 模块和声明 |
| `package.json` | 胶水 | — | 包入口与测试脚本 |
| `package-lock.json` | 胶水 | — | 构建与测试依赖锁定 |
| `src/index.ts` | 胶水 | — | 包根导出 |
| `test/consumer.mts` | 胶水 | — | 验证包根 TypeScript 类型入口 |
| `test/orchestration-db.test.mjs` | 胶水 | — | 本地迁移、持久化、代次、事务与 Task 验收 |
| `tsconfig.json` | 胶水 | — | 编译设置 |
