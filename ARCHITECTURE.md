# Agent Cube 分层与模块边界（Super，2026-12-03，用户要求：模块化、分层、不写成一坨）

```
L5  App 策略与角色
    packages/app-roles       Loom 角色、事故升级策略与 App 组合入口
    packages/app-memory      Hist 与 Orca 邮件回链、提取、授权查阅与启动召回
    packages/app-cli         Loom 命令清单、参数解析与帮助渲染

L4  Orch 协作机制
    packages/orch            编排组合入口，通过 Cube 公开接口挂载会话
    packages/orch-core       Orca 本地 SQLite 内核：Run、Task、Dispatch、DAG、决策门、问答、邮箱与事务 outbox
    packages/orch-session    Cube 会话名册、打开段准入与 worker 调度端口
    packages/orch-delivery   无头与 TUI 写入通道、Hist 回执和最终答复取证
    packages/orch-oa         Task/Dispatch 任务卡投影、待办、阶段 SLA 与事故确认

L3  Cube 的 OAR 注册表 cubeRuntimes()：OAR 内置 runtime + codex-hosted + tui
    packages/cube-hist       记录 Session 事件，提供历史查询及订阅
    packages/cube-state      从 Hist 投影会话状态
    packages/cube-switch    同聊天分段及文本交接
    packages/cube-chat      使用 Cube 公开接口的聊天 CLI
L2  runtime 适配
    packages/codex-hosted      Codex：loom 托管 app-server + OAR codexRuntime 复用（只加接入）
    packages/tui-runtime       TUI 通用会话：标记↔原生根输入归属、回合边界、OAR 投影（不含写入实现）
    packages/tui-runtime-agy   agy profile（Orca agy 规则）   ← profile 只做解码/判定，不碰 PTY
    (claude profile 位于 tui-runtime/src/claude-profile.ts，后续可独立成包)
L1  PTY holder（独立进程，与 loom 解耦，loom 升级不影响）
    packages/pty-holder-protocol 共享契约：Orca v68 协议/端点客户端/类型的复制件（唯一一份，holder 与 mirror 都依赖它；不含实现）
    packages/pty-holder         服务、端点、会话、快照/重连、分代、统一 send RPC、唯一人工输入租约、PtyHost 适配（唯一一份）
    packages/pty-holder-write   宿主内写入路径：画面/草稿、串行队列、两段写围栏、持久回执
    packages/pty-holder-mirror  镜像客户端（通用终端，不依赖 hc）
L0  上游：Orca 复制件、OAR 0.143.0、node-pty、@xterm/headless
```

L0–L3 构成可独立使用的 Cube agent CLI 库。L4 的 Orch 通过公开接口调用 Cube，L5 的 App 通过公开接口组合两者。Cube 和 Orch 各包的源码与包清单由边界测试约束。
单一职责的唯一实现：PtyHost 适配、人工输入租约、send、回执账本各只有一处。
ACP 路径归 OAR；本仓只做 TUI 路径与 Codex 接入。

## L1 内部组合（2026-12-03 补）
- 写端口接口（WritePort：inspectDraft/paste/submit/releaseWrite/lookupReceipt 等的类型）放在 pty-holder-protocol。
- pty-holder 的核心模块只依赖 WritePort 接口；pty-holder-write 实现 WritePort，只依赖 pty-holder-protocol。
- 唯一组合根：pty-holder 的服务入口（service.ts）同时 import pty-holder 与 pty-holder-write，把写实现注入。除组合根外，两包互不 import。

## 信息流与状态（2026-12-03 补，用户裁定追加 88）
```
L3 packages/cube-hist   唯一写者：订阅 cubeRuntimes 打开的每个 OAR Session 的 records/events，只追加存盘；提供查询接口
L3 packages/cube-state  从 cube-hist 的流（回放+实时尾随）在内存维护每个会话的状态；不直接读 Session，不另存事实
```
共同契约（cube-hist 导出，cube-state 只依赖它）：
- `SessionKey = { runtime: string; nativeId: string; openId?: string }`；每条存盘记录 `HistEntry = { key, cursor: number /*每会话单调*/, at: string, source: 'oar-record'|'oar-event'|'native-pointer', body: unknown /*OAR 原样*/ }`
- `hist.append(entry)` 仅内部写者调用；`hist.read({key, from?, to?, limit?})`；`hist.subscribe({key|all, fromCursor?}) → AsyncIterable<HistEntry>`（先回放后尾随，断点续读无缺口，有缺口发显式 gap）；`hist.sessions()` 列会话及最新游标。
- 状态归约优先复用 OAR observe（reduceStatus / observeConversation / observeSessionView），cube-state 只做多会话索引与订阅分发。
契约补充（Super，2026-12-03）：
- `HistEntry` 增加判别字段 `type: 'entry'`；缺口 `HistGap = { type: 'gap'; key: SessionKey; from: number; to: number; reason: 'retention'|'corrupt'|'unknown' }`；`subscribe` 产出 `HistEntry | HistGap`。
- `sessions(): Array<{ key: SessionKey; firstCursor: number; lastCursor: number; lastAt: string; segments: number }>`。
- `read` 与 `subscribe` 的参数都接受 `signal?: AbortSignal`；中止后迭代结束、释放资源。

## L4 Orch 协作机制

`createOrchestrator({ cube, history, delivery?, oa? })` 接收已创建的 Cube 注册表和同一个 Hist 写者。Orch 通过 `cube.onSession(history, listener)` 获取已附着 Hist 的 Session、会话打开段和附着前游标，在会话释放时撤销绑定。

编排状态保存在 `orch-core` 的 Orca SQLite 中。调度在 Run 内检查依赖、门和在途数量，从已绑定的 Cube 会话名册认领 worker。每次认领持久化与 OAR 相容的 `inputId`，邮件则由邮箱在发送前预约另一稳定输入 ID。投递适配器调用会话或 holder 一次，并按 Hist 确认受理、消费、开始与完成。确定零写时可以重排，可能已写时等证据，换代迟回执归回原尝试。

Orca 的业务事务同时写 outbox。OA 分页续读并在一次 OA SQLite 提交中存储处理结果、去重记录与水位。待办和事故同时参考 Cube State 的原生证据，通知经当前 Orca 邮箱送达。任务卡在 Orca Task 上附加路径、备注、负责人和验收结果，阶段由当前 Dispatch 与 Task 结算投影。

## orch/app 边界契约

以替换整套角色体系后能否原样复用为判据。Orch 提供协作机制和注入端口，App 决定组织规则、角色权限和通知对象。Orch 允许 Orca 机制词 `coordinator`、`worker`、`dispatch`、`run`、`task`。源码与包清单禁止 Loom 角色词 `Super`、`Leader`、`Auditor`，应用词 `skill`、`ruling`、`charter`、`LOOM_*`、`skills/loom`，以及对 `app-*` 包的引用。

| 策略钩子 | App 的接入方式 |
| --- | --- |
| 升级路由 | OA 先通知负责人，再按 `escalation(owner)` 返回的会话地址逐级通知。Loom App 注入同项目另一高级和 Super 的地址。 |
| 末级通知器 | App 配置 `finalRecipient` 和 `finalNotifier(intent)`。Loom App 的末级是用户，沿用 `user` 通知标识。 |
| SLA 阈值 | App 可通过 OA 参数注入阻塞、排队、工作、事故送达与确认等阶段阈值。 |
| 审批规则 | App 决定谁能准入 worker、处理批准请求和作出决策。通过 `delivery.scheduling.permitsWorker`、OA 负责人钩子及公开决策门接入。记忆访问和审批由 `app-memory` 根据 App 提供的角色绑定裁定。 |

`@loom/app-roles/orchestrator` 的 `createAppOrchestrator({ cube, history, delivery?, oa?, memory? })` 组合 Orch 和记忆。记忆用同一 Hist 读取已完成的根轮，经 Orch 公开的 `core.events.read` 与 `getMessageById` 将 `turn.completed` 关联到 `taskId/messageId`，保留打开段与游标回链。读取、提取与事件重放均在本地完成。详见 [Cube v2](CUBE-V2.md)。

同一入口的 `createLoomApp` 每个实例受一个项目配置约束。可信宿主用 `roles.start` 打开指定角色槽位，使用同一 Cube 注册表的会话事件确认本次 `openId`。Orch 在角色绑定后启用邮件投递和 OA 监控。App 把核心附在每个原生会话的首个业务输入，并按事件附送至多两个情境模块。CLI 处理器应从可信宿主取得 `roles.start` 返回的会话凭据。`roles.show` 中的会话位置、代次和命令参数仅用于展示和定位。

`roles.authorize` 分别校验 Super 裁决、Auditor 复核、Leader 派发和 Worker 汇报。Leader 与 Worker 绑定到 Run，Worker 回执同时校验当前 Task、Dispatch 和派发会话。`roles.dispatch` 和 `roles.report` 在调用 Orch 前检查这些权限。角色绑定只在当前宿主进程有效，重开时从同一库回放业务事件，重新取得身份。`app.close()` 关闭 Orch 和受管会话，Hist 由提供它的宿主关闭。

启用 `oa.cards` 后，`app.cards(callerEvidence)` 为 CLI 提供受管卡命令。协调 Leader 的地址由宿主用 `coordinatorOrcaSessionId` 绑定到 Run。开卡在同一事务登记 Task 和 OA 卡，`coordinator.tick(runId, taskId)` 仅尝试该 Task 的首派。受理不明保留当前 Dispatch，并在查询和重试时显示待核实。

Worker 首检使用宿主 `workerCheckout(binding)` 观测当前会话的 cwd 和实际写授权，再核对 Git 工作树根和提交 SHA。通过证据、交接和三行回执沿 Dispatch ID 记账。`BLOCKED` 保留在途，`DONE`、`FAILED` 由 Orch 结算，OA 卡由原负责人验收。CLI 接线见 [卡命令](packages/app-cli/README.md#命令接线)。
