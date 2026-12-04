## ORCH-W3-MERGE

组合根与传输共用 Orca outbox。普通提醒没有事故 ID，收件跟踪直接略过事故查账。第一笔预约若在通道受理之前进入 `mail.stalled`，OA 把排队阶段接到该尝试并按故障开单，重放仍沿用同一通知 ID。

## ORCH-OA-REWIRE-1

`createCubeReminders({ core, state, history, directory, sender, ...options })` 启动后按 OA SQLite 水位补读 Orca outbox。阶段投影、事件去重和水位同事务提交。实时唤醒覆盖进程内连接，重启时直接补读已提交事件。工作和投递待办在会话代次缺证时暂停，同代证据恢复后沿用原期限。

通知以 OA 稳定 ID 写入当前 Dispatch 或协调者 Run 的 Orca 邮箱。事故收到对应地址的收件、开轮或完成凭据后启动确认时钟。确认用 `ack(incidentId, by, { tier, noticeId })`，超时只升一次档。

`cards.add({ id, title, taskPath, owner, runId })` 在 Run 下创建 Task。传入 `taskId` 可关联已有 Task。任务卡以当前派发和 Orca 已结算结果推导状态。`cards.close(id, 'accepted' | 'dropped', owner)` 需要负责人地址，`accepted` 要求当前处于验收。文本和 JSON 开放卡列表每页至多 1 KiB。

| 验证 | 结果 |
| --- | --- |
| `npm test --prefix packages/orch-core` | 12 个上游套件 47 项通过，本地 23 项通过 |
| `npm test --prefix packages/orch-oa` | 22 项通过，邮件阶段通过合成 outbox 事件验证 |
| `node --test scripts/cube-dependencies.test.mjs` | 2 项通过 |
| `./scripts/upstream-follow.sh --test-only` | 其余包通过。旧组合根仍引用已删除的 `onDeliveryEvent` 和 `delivery` OA 参数，待与并行传输卡的组合根合流后复验 |

历史卡片和投递账本按任务卡裁决留档。组合根接线和实传输联测由并行传输卡与合流阶段负责。

---

CUBE-CARDS-1 将任务卡接入同一份 OA 账本，由投递回执推进状态，并复用 OA 督办验收与遗忘。

## CUBE-CARDS-1

用 `createOrchestrator({ cube, history, delivery, oa: { ...options, cards: {} } })` 开启，在 `orch.oa.cards` 调用 `add({ id, title, taskPath, owner })`、`note(id, text)`、`close(id, 'accepted' | 'dropped')`。卡保存在现有待办表，正文由路径引用，备注只保留最新一条，最多 200 个 Unicode 字符。

- `delivery.send({ ...message, card: id })` 通过 Delivery 原有账本和事件队列。受理、开轮或完成的凭据可将卡推进到 `active`。来自当前 worker、沿同一次派发的 `replyTo` 链回到 owner 的 `completed` 事件将卡推进到 `review`。新派发被受理后回到 `active`，旧派发的迟到事件只更新活动时间。
- `list()` 按建卡顺序列开放卡，每页最多十行和 1 KiB。长字段以省略号收束。`list({ json: true, offset })` 返回总数和本页完整 ID。`show(id)` 可查完整字段及闭卡。
- 首次进入 `review` 后默认 1 小时提醒验收，最近活动后默认 24 小时提醒「卡被遗忘」，分别用 `cards.reviewMs` 和 `cards.forgottenMs` 配置毫秒值。两个期限各自起算，由 OA 既有退避、outbox 及可选事故模式处理。

生产胶水 100 行，Orca 裁剪件合计 49 行，按源文件顺序逐字保留 19 行，另保留完整 MIT 许可。计数和取舍见 [PROVENANCE.md](./PROVENANCE.md)。

### 已知缺口

- 结果须有符合地址与 `replyTo` 的完成回执才能进入验收。仅有传输受理的结果，或缺失可关联回执的结果，会留待 OA 督办。通过反向 `replyTo` 回传时，派发应使用卡负责人作为发件地址。
- 保持开启并重启会续接已持久化的卡和事件。显式停用期间消费的投递事件在重新启用时没有补投。
- 本次以本地受控会话验收，真实运行时投递未验证。

### 验收

- Node v25.9.0 下以空 npm 配置和离线缓存运行 `./scripts/upstream-follow.sh --test-only`，921／921 通过。
- 在 `packages/cube` 运行 `./node_modules/.bin/tsc -p tsconfig.json --noEmit --strict --lib esnext --pretty false`，零诊断。
- 组合根用真实 SQLite、Hist 和受控会话验收建卡、带卡派发、重启、结果回送和验收结案。
- 假时钟覆盖返工、迟到事件、重复事件、两项 SLA、关闭后停止督办、十卡输出和默认关闭。

## CUBE-INCIDENT-1

CUBE-INCIDENT-1 已实现默认关闭的 OA 事故确认、固定升级链和持久去重。

配置 `createOrchestrator({ cube, history, delivery, oa: { ...options, incidents: { escalation, finalNotifier } } })` 启用。`escalation(owner)` 返回负责人之后的会话地址，`finalNotifier` 接收末级通知意图。Loom 的升级链由 App 生成。通过 `orch.oa.incidents.list()` 读取事故、通知 ID 和时限，当前办理人调用 `ack(id, by, { tier, noticeId })` 停止升级，也可调用 `resolve(id, reason)` 人工结案。

- 进程退出即时触发。原生 `error` 或 `blocked` 持续 5 分钟时触发，可用 `healthAfter` 修改门槛，用 `ownerFor` 指定健康事故负责人。投递 `stalled/failed` 和到期未处理的 OA 待办同样触发。
- 每档默认给 1 分钟送达窗口。取得原生观察或回合回执后，按回执时间起算 5 分钟确认窗口。超时推进一档。同一原生故障周期的重复信号合并，明确恢复后的复发和独立进程的退出使用新 ID。
- 事故和各档意图沿用待办 SQLite 事务及 outbox，Cube 会话通知用稳定 ID 查账并经 Delivery 入队。启用事故模式时，事故链负责到期通知，待办继续可查询及结案。

首轮原件和裁剪件均为 103 行，逐字对齐 43 行，接线胶水 100 行。修复后的统计见 [PROVENANCE.md](./PROVENANCE.md)。

### 已知缺口

- 末级为同步 `finalNotifier(intent)` 接口，本卡以 mock 验收。真实适配器需按 `intent.id` 去重，以覆盖外部发送成功与 SQLite 回执提交之间的进程中断。
- 显式确认停止后续升级。Delivery 已持久入队的通知继续由 Delivery 处理。
- State 重启后按最新快照续接。停机期间发生并已恢复的短暂状态保留在 Hist，事故链按当前有证据的状态处理。会话缺证时保留既有事故。
- 原生 `error/blocked` 取自 State 当前识别的 TUI 状态记录。其他运行时的 OAR 进程退出、投递和待办事实同样进入事故链。

### 验收

- 以独立临时目录、空 npm 配置及离线缓存运行 `./scripts/upstream-follow.sh --test-only`，914 项全部通过，退出码 0。
- Node v25.9.0。五个假时钟用例覆盖首报、显式确认、逐档升至用户、仅传输受理、原生收件、重复合并、恢复与人工结案后的复发、以及入队后回执丢失的重启续接。
- 组合根以受控 Session 录入退出事件，从 Hist 经 State 建立事故并在 Delivery 账本登记首报。另验事故模式默认关闭。
- 在 `packages/cube` 运行 `./node_modules/.bin/tsc -p tsconfig.json --noEmit --strict --lib esnext --pretty false`，退出码 0。

## CUBE-INCIDENT-FIX-1

OA 重启回放时，Hist 中的明确恢复可区分当前持续的原生故障与前一周期。相同逻辑会话的退出由 `openId` 区分。在原 SQLite 事务内结案旧单并保留其证据和确认，同时新开事故并写入负责人首报 outbox。重复信号与同一事实重放沿用原事故和通知 ID。

- 从审计原件复制并扩充组合根探针。两例在 `bdbf31a8` 上均失败，修复后均通过。已断言旧单证据、确认人、确认时间和通知记录保留，新单独立首报且超时升至同伴档。持续阻塞跨重启重放仍只有一个首报 ID。增强探针共 9 项。 [探针](/tmp/cube-incident-fix-1-ZDzywe/registry-probe.mjs) · [修复前日志](/tmp/cube-incident-fix-1-ZDzywe/registry-red.log) · [修复后日志](/tmp/cube-incident-fix-1-ZDzywe/registry-green.log)
- 在隔离副本以 Node v25.9.0、空 npm 配置和离线缓存运行 `./scripts/upstream-follow.sh --test-only`，916 项全部通过，退出码 0。在该副本的 `packages/cube` 运行 `./node_modules/.bin/tsc -p tsconfig.json --noEmit --strict --lib esnext --pretty false`，退出码 0，零诊断。 [全量日志](/tmp/cube-incident-fix-1-ZDzywe/suite.log) · [类型检查日志](/tmp/cube-incident-fix-1-ZDzywe/tsc.log)

## CUBE-REMINDERS-1 FIX-2

Cube OA 修复了同一请求 ID 复用后旧获答或撤回误结新待办，以及回复监视在首报前断线、重启后误发通知的问题。

配置 `createOrchestrator({ cube, history, delivery, oa })` 启用。两者各接收账本目录，提醒配置还接收 `sender: { runtime, nativeId }`。通过 `orch.oa` 使用 `add/done/list/show/history`，组合根统一由 `orch.delivery.close()` 关闭。审批、提问和工作可通过 `ownerFor` 指定处理人或负责人，默认使用目标会话。工作可设置一个 `escalateTo`。通知 IDs 落在 `show(id).notificationIds`，用这些 ID 调用 `orch.delivery.query({ id })` 可看投递状态和原因。

| 规则 | 默认首报 | 结案依据 |
| --- | --- | --- |
| 排队或受理后未开始 | 自入队 10 分钟，发件人 | 对应回合已开始、明确消费、取消或转为投递失败。 |
| 审批或提问 | 自对应请求 5 分钟，处理人 | 获答或撤回回溯到该次请求起始记录，或会话明确结案。 |
| 工作停滞 | 自对应回合 20 分钟，负责人。可在首报后 10 分钟升级一次 | 同一工作回合结束。审批、提问期间暂停工作提醒。 |
| 等待显式回复 | 标记 `expectsReply` 且关联回合结束后 15 分钟，发件人 | 反向身份和 `replyTo` 均匹配，且有消费或回合回执。 |
| 投递失败或滞留 | 立即，发件人 | 后续有效回执、明确撤销或人工处置。 |

普通待办沿用 10／30／90 分钟退避和次数上限。审批和提问重挂后沿用原待办 ID、期限和通知记录。同 ID 的获答和撤回按起始记录归属，新请求可跨 Hist 缺口独立开单。回复监视在断线时保存暂停原因，涵盖首报前和已开单的阶段。重启后等当前挂接取得有效证据，再按原回合期限续办。从未尝试投递的离线排队仍在第 10 分钟报给发件人。两库恢复先查持久通知 ID，实际落地由投递账本证明。

复制件含原样 77 行及三个裁剪件 628 行，裁剪件中 324 行和原件逐字对齐。FIX-2 有效业务胶水增加或改写 23 行，移去 8 行，净增 15 行。 [PROVENANCE.md](./PROVENANCE.md)

## 已知缺口

- 运行时无法提供审批、提问或回合归属时，只保留已有待办和可见原因。仅有 `input_handled` 的消费回执可以结束排队，等待回复须有回合结束证据。
- 通知停在入队事务前时沿用持久 outbox 重试，异常经 `onError` 报出。通知持久入队后的失败和滞留可查投递账本。
- 投递事件和定时回调会扫描本地投递账本及未结待办。当前范围是单宿主、单写者。OA UI、自动唤醒或重启、配额告警和多级升级链均在本卡范围之外。

## 验收

- 在独立目录以 Node v25.9.0、空 npm 配置和离线缓存连续运行两次 `./scripts/upstream-follow.sh --test-only`，均退出 0，每轮 908／908 通过。`pty-holder-protocol` 无独立测试脚本。
- 从 `packages/cube` 运行 `./node_modules/.bin/tsc -p tsconfig.json --noEmit --strict --lib esnext --pretty false`，退出码 0。
- 复用复审探针 `reopen-second-instance.mjs`、`restart-before-first.mjs` 和 `reply-default-clock.mjs`，在 `0bc93544` 上三项均失败，修复后三项通过。第二单回放旧答复后保持开放。首报前断线的回复监视重启后在第 15、25、55、145 分钟均为零通知。
- 本包 14 项测试覆盖五类 SLA、断线和缺口恢复、通知失败查询、事件重放和两个 SQLite 账本之间的 SIGKILL。新用例覆盖同毫秒复用 ID 的旧撤回、重挂取得当前证据后按原回合期限发送首报。组合根用例验证第二单重挂保留原 ID、期限、提醒次数和通知 ID，收到自身答复后只结案一次。
- 用 `9113b93c` 和 `0bc93544` 生成的旧账本复验原单续接和结案。复跑缺口后的撤回与明确退出，以及五阶段假时钟探针。从未尝试投递的离线队列在第 10 分钟向发件人入队首报。
- `cmp` 确认 `store.mjs` 与指定原件逐字节一致。`git diff --check` 通过。
