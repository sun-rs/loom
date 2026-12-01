# 投递与 OA 组装设计

投递原件已入库。以下是待验收的接线设计。当前分支的生产入口仍使用基线实现。

## 调用点

| 当前入口 | 计划接入点 |
| --- | --- |
| `cli/loom.mjs:send`、`cli/send.mjs:send`、`inbox/cli.mjs:main` | 保留 CLI 参数、权限、错误码和 ID 语义。由 `daemon/supervisor.mjs:handle('send')` 在业务门禁后调用宿主投递入口。CLI 等待原生回复时通过守护进程按 ID 查询。 |
| `daemon/supervisor.mjs:saved` | 同一入口承接角色间消息、交接、审核、异常和继续执行的投递。保留原有确定性 ID，重复请求复用相同目标和已经冻结的正文。外部 Super 没有原生地址时由现有用户办理通道记账。 |
| `inbox/engine.mjs:route`、`daemon/supervisor.mjs:continuations` | 基于已绑定的 `reply` 事件保存卡片完成信息。反向消息借用现有三行回执解析，用来源投递 ID 和收件角色派生单一 ID。 |
| `relay/project.mjs:relay`、`daemon/supervisor.mjs:stepRelay` | wave/stream 仍聚合结果。Leader 和 Auditor 各有稳定收件 ID，每个收件人一条独立记录。聚合 outbox 在新入口持久接收后才确认。收件角色暂不可用时保留 outbox。 |
| `daemon/supervisor.mjs:handle('todo')`、`cli/loom.mjs:todo`、`cli/status.mjs` | add、done、list、show 委托给 reminders。显示按角色查找，存放经过验证的实际状态地址。默认取列表计数和最多 8 条 48 字符摘要。 |
| `daemon/supervisor.mjs:todoAppendix`、`daemon/notifications.mjs:push` | OA 提醒从独立的 reminders outbox 发送。只保留非 OA 的事件记录、审计和授权通知。放弃、长排队、阻塞、结果滞留作为自动来源。Worker 阻塞交 Leader；Leader 层交 Super。 |
| `inbox/admin.mjs:checkUpgradeQueue` | 运行中由守护进程通过新投递查询提供 R59 只读结果。合并历史隔离记录和同一代 agent-state 的最新观测。保持 30 分钟窗口、空闲超 5 分钟规则和零外发。 |

先做权限、轮转、切号、角色身份和中断保护，再交给模块。保留 `[loom:<ID>]` 信封和旧 ID 的解析，使用末尾 `[agent-delivery:<inputId>]` 绑定原生记录。启动注入正文预算以 R54 四角色夹具确认。旧的批次附件、棘手的三行回执和 gate 验证保持原协议。

## 关闭与热升级

`daemon/main.mjs:canDispatch` 当前等 handoff 提交后启用业务投递，`daemon/upgrade.mjs:handoff` 已在拉起下一代前确认上一代进程死亡。计划由上一代先停止接收、等待现有业务串行任务、关闭提醒，然后等待投递 `close()` 和 agent-state 退订，最后交回项目锁。下一代在项目锁、会话挂接和 handoff 提交之后才打开投递及 SQLite 提醒写入器。两个实例共享同一底层 agent-state。回调重放用原事件 ID 对账，聚合、业务回复和 OA 提醒保留确定性 outbox ID。

候选挂接失败时，旧守护进程只有在候选死亡后恢复。旧版回滚仍能读取其老账本，因此迁移之前须定义旧版如何看见已转移或隔离的旧记录，并用夹具证明回滚不会重发。对活动队列的热升级和 SIGKILL 分别验收。复核待确认记录、隔离记录、旧队列尾部和新提醒 outbox，比较每个 ID 的最终去向和实际外发次数。

## 在途迁移

- 排队且无尝试的记录按原队列顺序交新模块，保留 ID、创建时钟、角色和业务元数据。迁移断点写在源记录旁，通过新模块查询 ID 幂等恢复。
- 已发送待确认的记录先只读核对原 ID、目标绑定和完整原生输入。确认成功移入已送达历史，确认缺失后才同 ID 入队。仍不确定的项进入人工隔离，持续对账。原件的公开接口缺少导入原尝试和确认字段的能力，接线前需确定模块如何实现这一点。
- `upgrade-held`、已经人工撤销或确认、冻结组合中的各成员以及未完成 `delivery check` 保留顺序、操作回执和证据。只有经授权释放的队首符合新入口接收条件。
- 旧待办保持未办人、期限、进度和结案状态。先清点通知、当前待办及已结历史，保存旧新 ID 映射和逾期数。建议直接使用新的待办导入接口保留原字段，或把已结历史留在只读归档。迁移历史摘要据旧类型、时长与任务 ID 生成。原投递指令正文仍保存在权限受限的账本。
- 候选夹具至少使用仓内 T215 历史队列回放、TODO-SLA-2 历史形态回放和提供的现场台账副本。现有仓内回放不包含完整的现场台账副本。两个 pilot 的在线状态按本任务红线隔离。

## 转录绑定

`daemon/sessions.mjs` 现有作业绑定提供角色、HC 地址、PID 与创建时间，原生会话 ID 与转录路径由各 provider 的既有定位与校验逻辑确认。模块入口保存本次尝试的会话键，`resolveTranscript` 再按该键返回同一会话的可信路径。resume、切号和重用 pane 时旧键保留至对账完成。OpenCode 同时校验导出的 JSON 和其中的会话 ID。路径缺失、会话更换、部分写入时允许等待证据。实际 OAR Session 直接使用原生请求和帧。Codex pipe v3 当前仅有 `runtime.control` 和带输入 ID 的事件 journal，需适配成真实 Session 证据而不是把控制响应当作送达。由原生输入或 agent-state 推进产生送达证明，steer 只按原生输入的原文与时间窗确认。

## 删除范围与续接保留

| 旧位置 | 计划 |
| --- | --- |
| `inbox/engine.mjs:step/processTarget/send/reconcile/recoverAttempt/retryMissingTurn/sweep` | 删除旧传输、重发、SLA、批量冻结和旧送达判定。现有业务投递元数据、回执解析和升级隔离语义按上表接线。 |
| `inbox/cli.mjs:main`、`inbox/store.mjs:publish/openStore` | 删除独立旧入口和旧写队列。迁移只读入口有单独生命周期。 |
| `inbox/tui.mjs:nativeDelivery/send/retryMissingTurn`、`daemon/sessions.mjs:transport` | 删除只为旧投递发送及确认服务的路径，保留有活跃调用的挂接、恢复和有回合保护的 interrupt 控制。 |
| `relay/project.mjs:relay` 的旧 `call('send')` | 移除旁路投递，保留聚合、证据和 outbox。 |
| `daemon/todos.mjs`、`daemon/supervisor.mjs:messageTodos/todoSources/todoAppendix`、`daemon/notifications.mjs` 中的 OA 提醒逻辑 | 替换成 reminders 接线。保留仍供审计、角色生命周期、账号观察和授权使用的通知。 |
| `relay/sources.mjs:withClaudeTranscriptStops`、`daemon/sessions.mjs:resume/replayForResume`、`daemon/recover.mjs` 的旧 journal 读取 | 续接模块使用，阶段④随续接模块重做。 |
| `adapters/agy/capture-hook.mjs` 的 journal、`inbox/engine.mjs:replayForResume` 的 `barrier` 清理 | 续接模块使用，阶段④随续接模块重做。 |
| `adapters/codex/launch.mjs` 输入 hook 与 `hook-capture.mjs`、`tui/native.mjs` Claude 无 hook 续接检查和 `daemon/claude-recovery.mjs` 引用的 transcript 闭合函数 | 续接模块使用，阶段④随续接模块重做。 |

## T215 冻结断言映射

下表列出计划的等价断言。当前仍由原测试覆盖。没有把这些断言替换为已通过的组装测试。

| 原用例 | 计划的等价测试 |
| --- | --- |
| inbox 的 T215 R2 保护 stalled 和 waiting 队首 | 写入来源与跟随项并升级，检查队首和跟随项按原序持有。只有 release 许可后才发送同 ID，一次外发。 |
| supervisor 的 T215 持久化和 Super 处置 | 对历史冻结 ID 执行 mark-delivered、cancel、release。模拟重启和相同请求重试，核对说明、原正文摘要、其它冻结项和每个实际发送 ID。 |
| supervisor 的 T215 R59 egress | 在第 5 分钟、5 分钟后一刻、30 分钟后的三个边界调用 admin check。只标空闲目标，检查模块 journal 字节与记录数在读前读后相同，且无实际外发。 |
| inbox 投递重试和 gate 单次外发 | 用相同 ID 并行入队并重启，在原生输入已出现时确认，不进行重投。重复回复事件只创建一条确定性反向消息。 |
| supervisor 的外部 Super 幂等 | 没有 Super pane 时只创建一张用户待办，重试与重启沿用记录，不触发额外原生请求。 |

## 原件验收阻塞

原件只开放 send、query、close。普通 `pending` 初次检查原生记录要等确认窗口结束，读取回复依赖已记录的完成状态。RED 夹具在没有推进帧时写入匹配的原生输入和最终正文，1 秒内仍为 pending。另一个夹具在发出原生输入前 SIGKILL，提供完整绑定转录并确认缺失，原件保留 `transport: started`，既不补送也不推进同一目标的下一项。

要修正这两处，模块需要及时检查待确认记录的原生输入，并在有可靠匹配和最终输出时直接保存送达及回复。崩溃恢复需要把已对账且可以证明无在途写入的尝试分出，安全重试同一业务 ID。缺少这类确证时仍保留未决，避免双发。移植中的既有尝试、隔离和人工处置也需要接口契约或经过验收的排空方案。
