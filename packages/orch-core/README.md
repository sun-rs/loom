# @loom/orch-core

Orch 编排层内部的 Node 24 SQLite 库。包根导出的 `OrchestrationDb`、`OrchestrationError` 和记录类型供后续 orch 包使用。

## 打开和写入

```ts
import { OrchestrationDb } from '@loom/orch-core'

const db = new OrchestrationDb(':memory:')
try {
  const run = db.transaction(() => {
    const run = db.createRun({ objective: '准备发布' })
    const build = db.createTask({ runId: run.id, id: 'build', spec: '构建制品' })
    db.createTask({ runId: run.id, spec: '校验制品', deps: [build.id] })
    db.updateTaskStatus(build.id, 'completed', '构建成功')
    return run
  })
  const ready = db.listTasks({ runId: run.id, ready: true })
} finally {
  db.close()
}
```

- 构造参数可用 `:memory:` 或父目录已存在的文件路径。文件库使用 WAL。本地 schema v1 的 DDL 和 `PRAGMA user_version` 一起提交。现有文件按版本重开，超出支持范围的版本会报错。POSIX 上数据库和活跃的 WAL、SHM 文件使用 `0600`。
- `db.transaction(fn)` 接受同步回调，返回回调结果。最外层用 `BEGIN IMMEDIATE`，嵌套写入用 savepoint。抛错回滚当前层，外层决定是否提交整个批次。后续存储模块可在回调里通过 `db.db.prepare(sql)` 及 `db.db.exec(sql)` 使用同一连接。迁移按本地 schema 版本递增。
- `createRun` 创建代次为 1 的 Run。`bindRun` 更换或解除绑定时推进代次，重复绑定同一消费者保持当前代次。显式绑定将同一协调者此前占用的其他 Run 解绑。`requireCurrentConsumer(runId, generation)` 用于在同一事务内校验代次，过时代次返回 `consumer_fenced`。调用方负责验证协调者身份。
- `createTask` 要求已有 Run，父 Task 和所有依赖必须属于该 Run。依赖已有且全部完成时，新 Task 为 `ready`。完成 Task 时，同一事务将依赖已满足的待办推进到 `ready`。`listTasks({ runId, status })` 和 `listTasks({ runId, ready: true })` 按 Run 查询。
- Run ID 和 Task ID 在各自表中全库唯一。显式重复创建返回 SQLite 主键冲突。`updateTaskStatus(id, status, result)` 在原 Task 行写入状态和结果，保留创建数据、依赖及 Run 归属。省略结果并重复提交当前状态时，返回当前行。`dispatched` 需要活动派发，普通任务更新会拒绝该状态。

## 验证

```sh
npm ci --prefix packages/orch-core
npm test --prefix packages/orch-core
./scripts/upstream-follow.sh --test-only
```

包测试构建 Node 入口与声明，编译 TypeScript 消费者，运行 Orca 上游用例，并通过包根入口验证本地数据库行为。[逐文件来源](PROVENANCE.md)
