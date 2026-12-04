# 来源

Orca 固定提交 [`665ee162a15a52f8238d81194b4689cdb9895ab6`](https://github.com/stablyai/orca/commit/665ee162a15a52f8238d81194b4689cdb9895ab6)。生产原件和用例从该提交的 Git 对象整文件导入，保留原有目录、MIT 许可证和版权。

“原样”表示逐字节匹配固定提交。“裁剪”包括摘除宿主功能以及本地 schema 和事务接线的必要调整。“胶水”表示本仓库新增。

| 本地文件 | 分类 | Orca 路径 | 说明 |
| --- | --- | --- | --- |
| `ORCA-LICENSE` | 原样 | `LICENSE` | 保留 MIT 和 Lovecast Inc. 版权 |
| `upstream/src/main/diagnostics/main-blocking-call-slot.ts` | 原样 | `src/main/diagnostics/main-blocking-call-slot.ts` | — |
| `upstream/src/main/diagnostics/main-sync-calls.ts` | 原样 | `src/main/diagnostics/main-sync-calls.ts` | — |
| `upstream/src/main/runtime/orchestration/addressing/orchestration-caller-identity.ts` | 裁剪 | `src/main/runtime/orchestration/addressing/orchestration-caller-identity.ts` | 保留本地 Run 的协调者匹配规则 |
| `upstream/src/main/runtime/orchestration/db/attach-orchestration-db-methods.ts` | 裁剪 | `src/main/runtime/orchestration/db/attach-orchestration-db-methods.ts` | 只装配本卡的数据读写方法 |
| `upstream/src/main/runtime/orchestration/db/database-file-permissions.ts` | 原样 | `src/main/runtime/orchestration/db/database-file-permissions.ts` | — |
| `upstream/src/main/runtime/orchestration/db/generated-id.ts` | 原样 | `src/main/runtime/orchestration/db/generated-id.ts` | — |
| `upstream/src/main/runtime/orchestration/db/lifecycle-transition.ts` | 裁剪 | `src/main/runtime/orchestration/db/lifecycle-transition.ts` | 删除 Crew、Dock、联邦邮件和通知副作用，保留 SQL 生命周期与事务原语 |
| `upstream/src/main/runtime/orchestration/db/lifecycle-write-transaction-runner.ts` | 裁剪 | `src/main/runtime/orchestration/db/lifecycle-write-transaction-runner.ts` | 在提交前拒绝异步结果 |
| `upstream/src/main/runtime/orchestration/db/orchestration-db-methods.ts` | 裁剪 | `src/main/runtime/orchestration/db/orchestration-db-methods.ts` | 收窄构造器的方法类型 |
| `upstream/src/main/runtime/orchestration/db/orchestration-db-permissions.test.ts` | 裁剪 | `src/main/runtime/orchestration/db/orchestration-db-permissions.test.ts` | 去掉四个无关的副作用导入，保留原用例和断言 |
| `upstream/src/main/runtime/orchestration/db/orchestration-db.ts` | 裁剪 | `src/main/runtime/orchestration/db/orchestration-db.ts` | 保留 SQLite 构造参数和连接设置，接本地迁移、同步事务和关闭；初始化前收紧文件权限 |
| `upstream/src/main/runtime/orchestration/db/orchestration-records.ts` | 裁剪 | `src/main/runtime/orchestration/db/orchestration-records.ts` | 保留本地 Run 与 Task 行类型 |
| `upstream/src/main/runtime/orchestration/db/pane-key-match.ts` | 裁剪 | `src/main/runtime/orchestration/db/pane-key-match.ts` | 保留 Run 的稳定 pane 匹配 |
| `upstream/src/main/runtime/orchestration/db/row-column-lists.ts` | 裁剪 | `src/main/runtime/orchestration/db/row-column-lists.ts` | 保留 Run 与 Task 的显式列投影 |
| `upstream/src/main/runtime/orchestration/db/run-list-cursor.ts` | 原样 | `src/main/runtime/orchestration/db/run-list-cursor.ts` | — |
| `upstream/src/main/runtime/orchestration/db/run-list-page.ts` | 裁剪 | `src/main/runtime/orchestration/db/run-list-page.ts` | 保留 Run 列表页和游标类型 |
| `upstream/src/main/runtime/orchestration/db/runs/run-binding.ts` | 裁剪 | `src/main/runtime/orchestration/db/runs/run-binding.ts` | 保留本地改绑、解绑和代次递增，删除远端、旧账及邮箱通知 |
| `upstream/src/main/runtime/orchestration/db/runs/run-coordinator-orca-session.ts` | 裁剪 | `src/main/runtime/orchestration/db/runs/run-coordinator-orca-session.ts` | 保留代次有效性，删除邮箱地址拼接 |
| `upstream/src/main/runtime/orchestration/db/runs/run-create.ts` | 裁剪 | `src/main/runtime/orchestration/db/runs/run-create.ts` | 保留本地插入，接可嵌套事务，删除邮箱历史与兼容标记 |
| `upstream/src/main/runtime/orchestration/db/runs/run-delivery.ts` | 裁剪 | `src/main/runtime/orchestration/db/runs/run-delivery.ts` | 只保留消费者代次校验 |
| `upstream/src/main/runtime/orchestration/db/runs/run-lookup.ts` | 裁剪 | `src/main/runtime/orchestration/db/runs/run-lookup.ts` | 保留本地 Run 查询，删除 Dock、远端及旧账邮箱查询 |
| `upstream/src/main/runtime/orchestration/db/schema/create-core-tables-sql.ts` | 裁剪 | `src/main/runtime/orchestration/db/schema/create-core-tables-sql.ts` | 保留本地 Run 表和对应索引 |
| `upstream/src/main/runtime/orchestration/db/schema/create-graph-tables-sql.ts` | 裁剪 | `src/main/runtime/orchestration/db/schema/create-graph-tables-sql.ts` | 保留 Task 表，增加显式 Run 外键和按 Run 查询的索引 |
| `upstream/src/main/runtime/orchestration/db/schema/migrate.ts` | 裁剪 | `src/main/runtime/orchestration/db/schema/migrate.ts` | 将原有版本管理收敛到独立本地 schema v1，保留事务提交后版本生效的语义 |
| `upstream/src/main/runtime/orchestration/db/tasks/task-status-transition.ts` | 裁剪 | `src/main/runtime/orchestration/db/tasks/task-status-transition.ts` | 保留状态、结果和依赖推进事务，派发认领与结算留给后续卡 |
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
| `PROVENANCE.md` | 胶水 | — | 固定来源及逐文件记录 |
| `README.md` | 胶水 | — | 内部编排存储入口和验证说明 |
| `build.mjs` | 胶水 | — | 产出纯 Node 模块和声明 |
| `package.json` | 胶水 | — | 包入口与测试脚本 |
| `package-lock.json` | 胶水 | — | 构建与测试依赖锁定 |
| `src/index.ts` | 胶水 | — | 包根导出 |
| `test/consumer.mts` | 胶水 | — | 验证包根 TypeScript 类型入口 |
| `test/orchestration-db.test.mjs` | 胶水 | — | 本地迁移、持久化、代次、事务与 Task 验收 |
| `tsconfig.json` | 胶水 | — | 编译设置 |
