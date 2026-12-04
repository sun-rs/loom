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

- 构造参数可用 `:memory:` 或父目录已存在的文件路径。文件库使用 WAL。本地 schema v4 在同一迁移事务中保存 holder 实例字段并恢复旧版已受理的邮件归属。v1 至 v3 的数据库可原地打开。现有文件按版本重开，超出支持范围的版本会报错。POSIX 上数据库和活跃的 WAL、SHM 文件使用 `0600`。
- `db.transaction(fn)` 接受同步回调，返回回调结果。最外层用 `BEGIN IMMEDIATE`，嵌套写入用 savepoint。抛错回滚当前层，外层决定是否提交整个批次。后续存储模块可在回调里通过 `db.db.prepare(sql)` 及 `db.db.exec(sql)` 使用同一连接。迁移按本地 schema 版本递增。
- `createRun` 创建代次为 1 的 Run。`bindRun` 更换或解除绑定时推进代次，重复绑定同一消费者保持当前代次。显式绑定将同一协调者此前占用的其他 Run 解绑。`requireCurrentConsumer(runId, generation)` 用于在同一事务内校验代次，过时代次返回 `consumer_fenced`。调用方负责验证协调者身份。
- `createTask` 要求已有 Run，父 Task 和所有依赖必须属于该 Run。依赖已有且全部完成时，新 Task 为 `ready`。完成 Task 时，同一事务将依赖已满足的待办推进到 `ready`。`listTasks({ runId, status })` 和 `listTasks({ runId, ready: true })` 按 Run 查询。
- Run ID 和 Task ID 在各自表中全库唯一。显式重复创建返回 SQLite 主键冲突。`updateTaskStatus(id, status, result)` 在原 Task 行写入状态和结果，保留创建数据、依赖及 Run 归属。省略结果并重复提交当前状态时，返回当前行。`dispatched` 需要活动派发，活动派发由认领事务建立。已接收的 worker 结果由派发账保留。
- `completed` 是 Task 的终态。公开任务更新与生命周期 API 都拒绝将其转为其他状态，已晋升的依赖仍有效。

## Dispatch

- 将 `createSessionRoster(...)` 返回的名册传给 `new OrchestrationDb(path, roster)`。调度目标传 `{ runtime, nativeId, openId }`，认领时复查目标当前可写，并保存 `openId`、通道和 Hist 水位。宿主用 `dispatchSessionAddress(key)` 编码协调者地址，传给 `createRun` 或 `bindRun` 的 `coordinatorOrcaSessionId`。从会话发起认领时，`creator` 传 `{ kind: 'session', evidence, runGeneration }`。宿主本地调度可用 `{ kind: 'system' }`。
- `createDispatchContext` 认领一个可执行 Task。需跟踪输入受理时用 `createStartingWorkerDispatch`，可同事务建立 Task、Dispatch、worker 和 mutation receipt。重复请求先通过 receipt 读取原受理记录。明确失败由 `failWorkerStart` 结账，超时或开轮证据不明由 `markWorkerStartUnknown` 保留占用并阻塞 Task。随后收到受理证据时可用 `markWorkerDispatchReady` 恢复，有效结果也可直接结算。显式重试的 `retryOf` 必须是该 Task 最新的可重试尝试。
- `settleWorkerReport({ taskId, dispatchId, outcome, result, callerEvidence })` 使用名册认证的会话和派发当前登记的 `openId` 检查归属。认领时有 holder 实例证据的 TUI，经宿主重新准入并核实同一实例后可换用新 `openId`，随后退出也归给同一派发。同一尝试首次有效结果结算 Task 和 worker，并在成功时推进依赖。原样重报幂等，异载荷或异结论返回冲突。已被替换的尝试返回 `stale_dispatch`。
- `listDispatchFailureFacts(after, limit)` 按递增序号读出已提交的 `dispatch.failed` 和 `circuit_broken` 事实。明确启动失败和已证实的运行失败累计至三次时熔断。开轮不明由同一 Dispatch 等待证据。

## 本地 DAG 调度

用同一份 orch-session 名册构造 `OrchestrationDb` 和 `Coordinator` 的运行时端口。将 `roster.candidates` 接到 `candidates`，在 `permitsWorker(runId, target)` 中检查 Run 的 worker 许可。协调者地址用 `dispatchSessionAddress(key)`，派发认领复查当前已绑定的 `openId`。

宿主在 Task、决策门或会话证据变化后调用 `coordinator.tick(runId)`。每次只处理该 Run 的 ready Task 和在途 Dispatch，并在同一写事务内检查依赖、决策门和在途上限后认领。默认每个 Run 最多四个在途派发，提交受理不明的派发也占用名额。状态 `empty` 表示无 Task，`all-done` 表示 Task 均已终结，可通过 Task 状态读取各自结果。

有空位且暂时没有适用的会话时，每次推进最多调用一次可选的 `createWorker`，随后重新查询名册。`startWorker` 使用稳定的 Dispatch ID 提交，端口可使用最近已解门禁的决定。明确零写的拒绝会重新排队，提交不明会持久化等待证据并暂停同一派发。已有受理证据时，宿主可用 `markWorkerDispatchReady(id, undefined, 'start_unknown')` 继续。

观察暂时缺失时保留原派发及其占用。`workerExitReason` 仅在 State 或 Hist 证明该 Dispatch 所记的观察实例已退出时返回原因。`releaseWorker` 幂等释放这个已退出实例的资源，随后由现有派发事务记失败并推进重试或熔断。已结束任务的活跃会话仍可供后续任务使用。

## 邮箱、问答与决策门

- `insertMessage` 将消息写入指定 Run，按 `sequence` 排序。`id` 可由调用方稳定提供。同 ID 和同载荷返回原消息，异载荷返回 `idempotency_conflict`。`replyTo` 必须指向同一 Run 的消息。
- `getOrCreateMailboxDelivery` 预留有序批次。`acknowledgeMailboxDelivery` 按批次 ID 确认，重复确认返回原结果和 `duplicate: true`。`takeMailboxDelivery` 在一个事务内选批、记录首位问答接收者并确认。结构化发送预约占有的成员从选批、最终冻结和显式确认中排除。提供 `operationId` 后，包括空批在内的结果均可按原 ID 重放。Run 和 Dispatch 邮箱在写事务内校验各自的消费者代次。
- 每封邮件同一时刻只有一个消费者。`takeMailboxDelivery`、`waitForQuestionAnswer` 和 `connectStructuredMail` 通过同一个 SQLite 写锁竞争。手工先取时，自动通道零写。自动预约在先时，手工批次跳过该信，答复等待只返回 `deliveryStatus` 等交付信息。只有连续 Hist 中与原尝试匹配、没有收件或开轮证据的原生最终退回，或明确零写，才可用原 `operationId` 原子解除预约，由下一位消费者取一次。部分写入、超时和历史缺口保留预约。
- `connectStructuredMail` 按 Run 或 Dispatch 邮箱选信。每次预约在调用 Cube 前冻结 UUID、正文、`openId`、Hist 水位和消费者代次。入队、传输受理、消费、开轮、完成和滞留与各自的邮箱状态在同一个事务写入 `db.events`。OA 个人通知从首次入队起使用人员会话地址对应的稳定邮箱，跨 Dispatch 结算和重开沿用同一通知 ID。
- `createQuestion` 校验发问者绑定和 Dispatch 代次。`answerQuestion` 允许当前收件方提交答复。相同答案重放同一回复，异答返回 `answer_conflict`。`QuestionReconciler` 可根据会话事实补写未答通知，并在启动时重查持久化的待对账记录。`waitForQuestionAnswer` 的超时结束这次等待，问题可继续接受迟到的有效答复。
- `createGate` 将 Task 置为 `blocked`。`resolveGate` 接受首个答案，并在门禁全部解决后按依赖状态推进至 `pending` 或 `ready`。`timeoutGate` 记录超时并保持阻塞。活动派发结束后可以建立门禁。传入 `consumer` 时，创建和解门均校验 Run 归属及代次。

包根的数据库写入方法供可信的 orch 层使用。调用方先从会话授权层取得身份、代次和地址，再调用邮箱方法。派发事实由派发卡的存储提供。运行时在派发状态或会话事实变化时通知 `QuestionReconciler`，并可通过 `RestoredMailRedrive` 调用恢复传输的端口。

## 验证

```sh
npm ci --prefix packages/orch-core
npm test --prefix packages/orch-core
./scripts/upstream-follow.sh --test-only
```

包测试构建 Node 入口与声明，编译 TypeScript 消费者，运行本地移植用例，并验证包根入口和 orch-session 名册。以下脚本比对固定提交的原测文件，并在隔离运行器中复验。

```sh
experiment=/Users/sun/Code/exp-relay/orca-orch-spike/experiment
packages/orch-core/test/orca-original/run.sh "$experiment"
packages/orch-core/test/orca-original/run-mail.sh "$experiment"
packages/orch-core/test/orca-original/run-dag.sh "$experiment"
```

[逐文件来源](PROVENANCE.md)
