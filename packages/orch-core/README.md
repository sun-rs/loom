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

- 构造参数可用 `:memory:` 或父目录已存在的文件路径。文件库使用 WAL。本地 schema v2 的 DDL 和 `PRAGMA user_version` 一起提交。现有文件按版本重开，超出支持范围的版本会报错。POSIX 上数据库和活跃的 WAL、SHM 文件使用 `0600`。
- `db.transaction(fn)` 接受同步回调，返回回调结果。最外层用 `BEGIN IMMEDIATE`，嵌套写入用 savepoint。抛错回滚当前层，外层决定是否提交整个批次。后续存储模块可在回调里通过 `db.db.prepare(sql)` 及 `db.db.exec(sql)` 使用同一连接。迁移按本地 schema 版本递增。
- `createRun` 创建代次为 1 的 Run。`bindRun` 更换或解除绑定时推进代次，重复绑定同一消费者保持当前代次。显式绑定将同一协调者此前占用的其他 Run 解绑。`requireCurrentConsumer(runId, generation)` 用于在同一事务内校验代次，过时代次返回 `consumer_fenced`。调用方负责验证协调者身份。
- `createTask` 要求已有 Run，父 Task 和所有依赖必须属于该 Run。依赖已有且全部完成时，新 Task 为 `ready`。完成 Task 时，同一事务将依赖已满足的待办推进到 `ready`。`listTasks({ runId, status })` 和 `listTasks({ runId, ready: true })` 按 Run 查询。
- Run ID 和 Task ID 在各自表中全库唯一。显式重复创建返回 SQLite 主键冲突。`updateTaskStatus(id, status, result)` 在原 Task 行写入状态和结果，保留创建数据、依赖及 Run 归属。省略结果并重复提交当前状态时，返回当前行。`dispatched` 需要活动派发，普通任务更新会拒绝该状态。

## 邮箱、问答与决策门

- `insertMessage` 将消息写入指定 Run，按 `sequence` 排序。`id` 可由调用方稳定提供。同 ID 和同载荷返回原消息，异载荷返回 `idempotency_conflict`。`replyTo` 必须指向同一 Run 的消息。
- `getOrCreateMailboxDelivery` 预留有序批次。`acknowledgeMailboxDelivery` 按批次 ID 确认，重复确认返回原结果和 `duplicate: true`。`takeMailboxDelivery` 在一个事务内选批、记录首位问答接收者并确认。提供 `operationId` 后，包括空批在内的结果均可按原 ID 重放。Run 和 Dispatch 邮箱在写事务内校验各自的消费者代次。
- `reserveStructuredMailSend` 在调用传输前保存消息、会话和操作 ID。后续按原预约释放或结算。替换后，旧尝试的迟到结算不会修改新预约。`StructuredMailTransport` 的 `accepted` 表示传输入队受理，读确认由独立的消费操作记账。
- `createQuestion` 校验发问者绑定和 Dispatch 代次。`answerQuestion` 允许当前收件方提交答复。相同答案重放同一回复，异答返回 `answer_conflict`。`QuestionReconciler` 可根据会话事实补写未答通知，并在启动时重查持久化的待对账记录。`waitForQuestionAnswer` 的超时结束这次等待，问题可继续接受迟到的有效答复。
- `createGate` 将 Task 置为 `blocked`。`resolveGate` 接受首个答案，并在门禁全部解决后按依赖状态推进至 `pending` 或 `ready`。`timeoutGate` 记录超时并保持阻塞。活动派发结束后可以建立门禁。传入 `consumer` 时，创建和解门均校验 Run 归属及代次。

包根的数据库写入方法供可信的 orch 层使用。调用方先从会话授权层取得身份、代次和地址，再调用邮箱方法。派发事实由派发卡的存储提供。运行时在派发状态或会话事实变化时通知 `QuestionReconciler`，并可通过 `RestoredMailRedrive` 调用恢复传输的端口。

## 验证

```sh
npm ci --prefix packages/orch-core
npm test --prefix packages/orch-core
./scripts/upstream-follow.sh --test-only
```

包测试构建 Node 入口与声明，编译 TypeScript 消费者，运行 Orca 上游用例，并通过包根入口验证本地数据库行为。[逐文件来源](PROVENANCE.md)

`test/orca-original/run-mail.sh <experiment>` 对照固定提交的四份测试，在 Orca 实验目录的隔离运行器中复验原件。
