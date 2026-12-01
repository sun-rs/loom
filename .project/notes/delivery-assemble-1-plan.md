# 投递与 OA 组装设计

投递、结果聚合和 OA 已接线。此文保留宿主设计、续接保留项与验收映射。实际用例、提交及遗留以 REPORT.md 为准。

## 调用点

| 当前入口 | 接入点 |
| --- | --- |
| `cli/loom.mjs:send`、`cli/send.mjs:send` | 保留 CLI 参数、权限、错误码和 ID 语义。由 `daemon/supervisor.mjs:handle('send')` 在业务门禁后调用宿主投递入口。CLI 等待原生回复时通过守护进程按 ID 查询。 |
| `daemon/supervisor.mjs:saved` | 同一入口承接角色间消息、交接、审核、异常和继续执行的投递。保留原有确定性 ID，重复请求复用相同目标和已经冻结的正文。外部 Super 没有原生地址时由现有用户办理通道记账。 |
| `inbox/engine.mjs:route`、`daemon/supervisor.mjs:continuations` | 基于已绑定的 `reply` 事件保存卡片完成信息。反向消息借用现有三行回执解析，用来源投递 ID 和收件角色派生单一 ID。 |
| `relay/project.mjs:relay`、`daemon/supervisor.mjs:stepRelay` | wave/stream 仍聚合结果。Leader 和 Auditor 各有稳定收件 ID，每个收件人一条独立记录。聚合 outbox 在新入口持久接收后才确认。收件角色暂不可用时保留 outbox。 |
| `daemon/supervisor.mjs:handle('todo')`、`cli/loom.mjs:todo`、`cli/status.mjs` | add、done、list、show 委托给 reminders。显示按角色查找，存放经过验证的实际状态地址。默认取列表计数和最多 8 条 48 字符摘要。 |
| `daemon/reminder-service.mjs:submit`、`daemon/notifications.mjs:push` | OA 提醒从独立的 reminders outbox 发送。只保留非 OA 的事件记录、审计和授权通知。放弃、长排队、阻塞、结果滞留作为自动来源。Worker 阻塞交 Leader；Leader 层交 Super。 |
| `inbox/admin.mjs:checkUpgradeQueue` | 运行中由守护进程通过新投递查询提供 R59 只读结果。合并历史隔离记录和同一代 agent-state 的最新观测。保持 30 分钟窗口、空闲超 5 分钟规则和零外发。 |

先做权限、轮转、切号、角色身份和中断保护，再交给模块。保留 `[loom:<ID>]` 信封和旧 ID 的解析，使用末尾 `[agent-delivery:<inputId>]` 绑定原生记录。启动注入正文预算以 R54 四角色夹具确认。旧的批次附件、棘手的三行回执和 gate 验证保持原协议。

## 关闭与热升级

`daemon/main.mjs:canDispatch` 当前等 handoff 提交后启用业务投递，`daemon/upgrade.mjs:handoff` 已在拉起下一代前确认上一代进程死亡。上一代先停止接收、等待现有业务串行任务、关闭提醒，然后等待投递 `close()` 和 agent-state 退订，最后交回项目锁。下一代在项目锁、会话挂接和 handoff 提交之后才打开投递及 SQLite 提醒写入器。两个实例共享同一底层 agent-state。回调重放用原事件 ID 对账，聚合、业务回复和 OA 提醒保留确定性 outbox ID。

候选挂接失败时，旧守护进程只有在候选死亡后恢复。已接管的记录保留原 ID 和业务阶段。旧写入缺少确定证据时保持隔离，原版本回退夹具核对同一 ID 的写入次数。对活动队列的热升级和 SIGKILL 分别验收。复核待确认记录、隔离记录、旧队列尾部和新提醒 outbox，比较每个 ID 的最终去向和实际外发次数。

## 在途迁移

- 排队且无尝试的记录按原队列顺序交新模块，保留 ID、创建时钟、角色和业务元数据。迁移断点写在源记录旁，通过新模块查询 ID 幂等恢复。
- 老版本已尝试的记录只读核对原 ID、目标绑定和原生输入。匹配原生输入 ID 或原文证明时记录历史回执。其余进入 `legacy-write-uncertain` 隔离，由 Super 核对和处置。新模块只对自身已建档、且完整转录确认未写入的尝试按上限重投。
- `upgrade-held`、已经人工撤销或确认、冻结组合中的各成员以及未完成 `delivery check` 保留顺序、操作回执和证据。只有经授权释放的队首符合新入口接收条件。
- 旧待办保持未办人、期限、进度和结案状态。先清点通知、当前待办及已结历史，保存旧新 ID 映射和逾期数。开放行按原公开 ID 幂等导入，关闭行和历史通知继续留档。治理状态在 `obligations.json` 记录，供门禁、交接、授权续签和升级隔离查询。迁移历史摘要据旧类型、时长与任务 ID 生成。原投递指令正文仍保存在权限受限的账本。
- 候选夹具核对 T215 历史队列。现场台账经授权只读复制并脱敏，分别复跑热升级保护与冷接管迁移，结果见 REPORT.md。

## 转录绑定

`daemon/sessions.mjs` 现有作业绑定提供角色、HC 地址、PID 与创建时间，原生会话 ID 与转录路径由各 provider 的既有定位与校验逻辑确认。模块入口保存本次尝试的会话键，`resolveTranscript` 再按该键返回同一会话的可信路径。resume、切号和重用 pane 时旧键保留至对账完成。OpenCode 同时校验导出的 JSON 和其中的会话 ID。路径缺失、会话更换、部分写入时允许等待证据。实际 OAR Session 直接使用原生请求和帧。Codex pipe v3 当前仅有 `runtime.control` 和带输入 ID 的事件 journal，需适配成真实 Session 证据而不是把控制响应当作送达。由原生输入或 agent-state 推进产生送达证明，steer 只按原生输入的原文与时间窗确认。

## 删除范围与续接保留

| 删除位置 | 处置 |
| --- | --- |
| `inbox/engine.mjs:reconcile/legacyAgyBatchDigests/legacyAgySkillDigests/needsIntegrity` | 删除旧确认器、历史 digest 特判和重复扫描。一次性账本迁移只消费可核对的原生证据。 |
| `inbox/engine.mjs:ready/send/recoverAttempt/retryMissingTurn/sweep` 和 `processTarget` 旧兼容分支 | 删除旧可写轮询、原生写入、固定 SLA、补发及绕行。保留业务门禁、聚合、升级持有和 guarded interrupt。 |
| `inbox/cli.mjs:main`、`inbox/tui.mjs:send/retryMissingTurn`、`daemon/sessions.mjs:transport.send/retryMissingTurn` | 删除独立 CLI 和宿主旧写入方法。宿主保留目标绑定、原生证据读取、输入快照和中断控制。 |
| `daemon/todos.mjs:activePause/usesDirectClock/slaClocks/limits/bypassesTodoOwner/projectTodos.step/add` | 删除旧时钟、暂停、路由、手工新增及 SLA 层级。保留只记治理证据的账本和用于读旧配置的字段校验。 |
| `daemon/supervisor.mjs:stepTodos/todoAppendix/todoSummaries` 和工作中积压的旧通知生成器 | 删除旧定时机与业务提示词里的催办摘要。OA 期限与提醒由 agent-reminders 执行，既有非 OA 事项继续作治理记录。 |
| `inbox/agent-delivery.test.mjs`、`inbox/inbox.test.mjs` 旧投递夹具，`daemon/idle-alarm.test.mjs`、`daemon/supervisor.test.mjs` 旧 SLA 夹具 | 删除仅覆盖旧机制的用例。保留和重接 T215、门禁生命周期、提醒迁移与独立发送断言；holder 夹具直接覆盖原生提交约束。 |
| `relay/sources.mjs:withClaudeTranscriptStops`、`daemon/sessions.mjs:resume/replayForResume`、`daemon/recover.mjs` 的旧 journal 读取 | 续接模块使用，阶段④随续接模块重做。 |
| `adapters/agy/capture-hook.mjs` 的 journal、`inbox/engine.mjs:replayForResume` 的 `barrier` 清理 | 续接模块使用，阶段④随续接模块重做。 |
| `adapters/codex/launch.mjs` 输入 hook 与 `hook-capture.mjs`、`tui/native.mjs` Claude 无 hook 续接检查和 `daemon/claude-recovery.mjs` 引用的 transcript 闭合函数 | 续接模块使用，阶段④随续接模块重做。 |

## T215 冻结断言映射

下表列出等价断言。冻结的 T215 测试保留，新增的旧账本迁移夹具和隔离热升级补充新路径证据。

| 原用例 | 等价测试 |
| --- | --- |
| inbox 的 T215 R2 保护 stalled 和 waiting 队首 | 写入来源与跟随项并升级，检查队首和跟随项按原序持有。只有 release 许可后才发送同 ID，一次外发。 |
| supervisor 的 T215 持久化和 Super 处置 | 对历史冻结 ID 执行 mark-delivered、cancel、release。模拟重启和相同请求重试，核对说明、原正文摘要、其它冻结项和每个实际发送 ID。 |
| supervisor 的 T215 R59 egress | 在第 5 分钟、5 分钟后一刻、30 分钟后的三个边界调用 admin check。只标空闲目标，检查模块 journal 字节与记录数在读前读后相同，且无实际外发。 |
| inbox 投递重试和 gate 单次外发 | 用相同 ID 并行入队并重启，在原生输入已出现时确认，不进行重投。重复回复事件只创建一条确定性反向消息。 |
| supervisor 的外部 Super 幂等 | 没有 Super pane 时只创建一张用户待办，重试与重启沿用记录，不触发额外原生请求。 |

## 原件修复与宿主接口

普通投递在确认窗口内持续核对同会话、同输入的原生记录。原生最终回复先到时可独立确认并绑定回复。写入前崩溃时先过确认窗口，再核对由宿主认证为完整的同一原生记录。仅证明缺失的尝试可以按上限补送。无头 steer 在缺原生事件标记时，可按所属会话转录核对完整原文、标记和时间窗。

宿主通过项目锁建立两个 SQLite 的单写入条件，通过可调度回调延续升级隔离、会话边界和中断保护。真实投递由 agent-delivery 发出。遗留待确认数据优先走只读核对；缺证据的旧记录继续等待人工处置。旧账本仍承担业务元数据、历史视图和续接兼容。现场副本复跑分别覆盖升级保护和无旧尝试的原 ID 入队。

## 追加 21

宿主先完成授权、目标绑定、升级持有检查和普通信封入队，再开放原生提交。agent-delivery 在目标可写时按队顺序合并，实际输入标有全部业务 ID，SQLite 原子保存共享输入尝试与每个 ID 的独立回执。交接、门禁、续作批次、携带受限记忆及提醒保留单独的原生范围。手动释放的旧隔离记录单独投递。只有外部用户或 Super 显式使用 `loom send --mode steer --urgent` 才尝试 steer。已送达后的处理失败走 OA，原投递不因此重发。

OA 监控以同项目、同会话、同原生工作回合为边界。短 error 和短回合无回复路由另一位高级角色，额度或 auth 同时抄送 Super，两位高级角色同时异常或识别到项目内同 provider 停摆时通知 Super。没有受管 Super 会话时使用现有操作者通知。长 working 的第一条提醒排给本人，再由独立时钟升级。配置项为 `LOOM_MONITOR_SHORT_MS`、`LOOM_MONITOR_REPLY_WAIT_MS`、`LOOM_MONITOR_WORKING_MS`、`LOOM_MONITOR_ESCALATE_MS`。结果滞留沿用接收方活动结案。
