# CELL-SCHED-1 模块化设计

## 模块与依赖

- `lib/cell/scheduler.mjs` 负责选账号，纯函数，无 I/O。 `lib/cell/queue.mjs` 负责持久队列与一次性定时器，使用既有原子写入工具 `daemon/io.mjs`。两模块互不依赖。
- `daemon/accounts.mjs` 保留采集入库与公开快照，并提供内部调度投影。`account-refresh.mjs` 保留按需刷新。B 卡负责把刷新与被动证据接到生产调度链路。调度器只消费投影，由 supervisor 传入。公开的 accounts JSON 仍不暴露内部账号引用。
- supervisor 负责项目编排，sessions 保留派发校验、持久 job 和生命周期。已有启动层把选中的目录传给 provider 子进程。OAR 的内部入口为 `openOar(row, project, resume, { account } = {})`，其中 account 是私有绑定。CLI 依旧负责解析 policy 和展示状态，离线时可读取队列公开投影。依赖方向为 supervisor → 参数解析、内部账号投影、调度、队列、sessions，CLI 状态 → 队列只读投影。

## Policy 与输入投影

```json
{
  "accounts": {
    "warningPercent": 85,
    "scheduling": { "maxUsedPercent": 85, "nearResetMs": 300000 },
    "profiles": [
      { "cli": "codex", "accountRef": "c1", "configDir": "/profiles/c1", "models": ["gpt-5"] },
      { "cli": "codex", "accountRef": "c2", "configDir": "/profiles/c2", "models": ["gpt-5"] }
    ]
  }
}
```

`readPolicy(project, options?)` 原样返回验证后的 policy。`readAccountScheduling(project)` 返回 `{ profiles, maxUsedPercent, nearResetMs }`，默认值为 `[]`、85、300000。保留独立的 `warningPercent`。校验 CLI、引用（字母或数字开头，后接字母数字与 `_.:-`，总长最多 128）、绝对目录、同 CLI 引用及规范目录唯一、模型列表非空且无重复、合法阈值 `0..100` 和非负安全整数窗口。读取 policy 只做词法校验。启动前由接线核对配置目录存在及真实路径冲突，仅读目录元数据。解析错误为 `invalid-policy`，错误文本只显示字段。

`createAccountStore(project, options?).readScheduling()` 返回 `{ snapshots, incidents }`。每个快照为 `{ cli, accountRef, windows: [{ model, usedPercent, resetsAt, observedAt, stale }] }`，每个事件为 `{ cli, accountRef, status, observedAt, resetsAt }`。时间统一为 epoch 毫秒或 null。按 `cli/account_ref` 聚合已按现有优先级归并的快照，忽略缺 account_ref 的记录。事件来自持久 incidents，保留所有未清除的 `quota-wait` / `auth-expired`（包括已到期的 quota，供调用方按时钟裁决）。不投影邮箱、目录或密钥。运行时额度错误以账号为封锁单位，多个活动事故中取最迟可解封时间，任一无时间事故则等待明确恢复。

## 选择

`selectAccount({ cli, model, profiles, snapshots, incidents, now, maxUsedPercent = 85, nearResetMs = 300000 })` 返回以下决策。

- `{ kind: 'select', account }`，account 为 policy 的 profile。
- `{ kind: 'queue', reason, resetsAt, notifySuper: true }`，存在可计算的恢复时间时。
- `{ kind: 'notify-super', reason, resetsAt: null, notifySuper: true }`，需要人工处置或等待明确恢复时。

只考虑 CLI 完全一致且 models 含精确模型的账号。适用的额度窗口为通用窗口及目标模型窗口。先应用未清除实时事故，再排除任意可用读数超过阈值、达到 100%，或进入临近重置窗口 `0 < resetsAt - now <= nearResetMs` 的账号。额度读数过期或重置已过时仅用于失效判断，不能形成当期分数。剩余分数取适用窗口最小的 `100 - usedPercent`，按降序排列；没有当期额度的已配置账号排在有读数的合规账号之后，同分按 accountRef 字符串码点升序。允许未知账号作为末选，使新账号和刚重置的账号可用，继续以 CLI 实时结果为准。通知原因采用 `quota-wait`、`auth-expired`、`threshold`、`reset-near` 或 `no-account`。同账号多个时间约束取最晚的可用时间，不同账号取最早的可用时间。有限时间优先，无时间时实时认证失败、实时额度耗尽、阈值、无账号依次优先。未配置目标 CLI 时沿用旧派发路径。已有该 CLI 的配置但无匹配模型时进入明确阻塞决策。

## 持久排队与恢复

`createScheduleQueue(project, { now, setTimer, clearTimer, resume, onError })` 返回 `{ enqueue, list, wake, close }`。时钟用 epoch 毫秒。定时器签名为 `setTimer(callback, delayMs)`、`clearTimer(handle)`，callback 可等待。构造时恢复已持久化状态并设置最近的单次定时器。

- `enqueue({ id, task, wave, cli, model, reason, resetsAt, detail?, request, previousAddr? })` 按 id 幂等返回公开队列项。顺序由持久化插入顺序确定。请求保存规范化派发字段（含父级、工作目录、原始启动提示、交付配置），不得持久化环境、凭据或 CLI 原始报错。
- `list()` 和 `readScheduleQueue(project)` 返回按插入顺序排列的公开队列项。项包含 `id/task/wave/cli/model/reason/resetsAt` 和可选已打码 `detail`。接线传入队列前复用现有邮箱打码函数。缺文件返回空数组。私有请求和账号目录无公开入口。项目运行目录下的 `schedule-queue.json` 原子写入 `{ version: 1, pending: [entry, ...], completed: [id, ...] }`，权限 0600。`pending` 保留私有 `request` 和可选的 `previousAddr`（待停原 worker 地址）。`completed` 保留已完成 ID 作为墓碑。损坏文件不得覆盖。
- 到点回调按插入顺序处理到期条目。 `resume(entry)` 返回 `{ kind: 'dispatched' }` 或 `{ kind: 'deferred', reason, resetsAt }`。只有 resume 确认接收后，队列才持久化完成。回调失败保留条目并报错，不空转。未知恢复时间不设 timer。 `wake()` 用于明确状态变化（额度新证据、配置重载或容量释放）触发重评无定时条目及已到期条目。 `close()` 取消 timer，并等待在途回调。超长延时拆成平台支持的单次延时。正常工作只保留最早一只 timer，回调和 wake 串行，禁止轮询。
- 派发端将 queue ID 按 `scheduleQueueId` 写入私有 durable job，在续派重放时先对账 job/session/mail，以原地址继续未完成启动或认领已启动项。队列出队和 job 持久化之间允许重放，禁止创建第二个 worker。原 worker 停止前先持久化带 `previousAddr` 的队列项。若停机发生在中间，恢复时先对账，在任何续派开始前确认原 worker 已停止。没有启动证据的当次失败保留条目，等待下一次明确事件。
- 首次派发先走原参数、权限、工作树及 profile 校验，再调度，最后注册/打开会话。无账号时返回 `{ queued: entry }` receipt，CLI 可正常消费。运行中收到已绑定 worker 的原生额度错误时，必须先将该卡按出错账号重置时间入队，等待到点后重新选择同 CLI+模型，不能拿健康备选立即重跑正在中断的旧卡。没有明确的重置时间时等待明确恢复。认证错误阻止新派，队列不得拿旧用量解除认证状态。
- `createSupervisor(project, { now, schedulingOptions, ... })` 的 `schedulingOptions` 接受 `{ readConfig?, setTimer?, clearTimer? }`，生产默认调用 policy 和 Node 定时器。内部绕开注入的入口不得接受用户提供的目录或 queue id。定时派发与普通 spawn、session 生命周期走同一串行通道，升级及 shutdown 先停止调度，接管后恢复。
- 记录选中 `{ accountRef, configDir }` 于私有 job，宿主重连使用同一绑定。测试的 `sessionOptions.open(row, project, resume, { env })` 收到实际的 provider 环境覆盖。生产沿用当前环境构造，在覆盖链最后设置 Codex `CODEX_HOME`、Claude `CLAUDE_CONFIG_DIR`、agy `ANTIGRAVITY_APP_DATA_DIR` 或 OpenCode 的独立 XDG 目录（config/data/cache/state）。保持 worker 隔离与安全边界，Claude 座席沙箱只接纳原有规则允许的目标目录，Codex 工具 shell 仍用隔离 HOME。账号绑定只影响子进程，绝不修改全局配置、复制认证文件或切换当前登录账号。
- B 卡必须在生产默认路径把 policy 的 `accounts.profiles` 交给 `--refresh`，由现有刷新模块按每条 profile 的 `accountRef` 和独立 `configDir` 采集并归账。未配置 profiles 时沿用既有刷新默认值。B 卡也必须从持久 job 取当前会话的选中 `accountRef`，将绑定会话的被动读数和实时事故按该引用入库。重连后继续用原绑定，两条来源都更新同一个调度投影。
- 首次派发、实时额度事故及续派决策发现无账号时，发布 `account-scheduling-unavailable` 到现有 Super 通知通道。项目+CLI+模型同一连续阻塞期只产生一条通知，重复派卡或重启复用去重键，成功选中账号后结束阻塞期。通知文字仅包含已打码的公开字段。

## 状态与波次验收

Supervisor 的 `status`、`board` RPC 返回 `scheduleQueue`，文本 `projectStatus(project, { rpc = request } = {})` 和 TUI 消费同一投影，离线展示用 `readScheduleQueue`。两者逐项展示任务 ID、原因、当地日期和 24 小时制 `HH:mm`，无确定时间显示等待恢复。渲染时再次打码文本，缺字段按空队列兼容旧 daemon。现有账号概要和 liveness 仍显示原状态。

B 卡须将排队卡计为所属 wave/barrier 的待处理成员。队列等待期间该成员不能触发 barrier 完成或超时结算，原 worker 的额度失败也不计作卡片的最终结果。续派承接原有成员身份和封存的 barrier，待续派结果与其余成员结果齐备后仅交付一次完整汇总。

Wave 1 保留测试期望与接口。Wave 3 A、B、C 按卡内互斥路径实施，B/C 可在各自工作树先用夹具验证本地入口，固定候选集成时统一运行全部新增红测和既有离线账号测试。任何额外文件归属先由 Leader 协调，保留全部 Wave 1 断言。
