Cube OA 已接入统一待办、五类分阶段 SLA 与可对账通知，组合根默认关闭。

配置 `cubeRuntimes({ delivery, reminders })` 启用。两者各接收账本目录，提醒配置还接收 `sender: { runtime, nativeId }`。通过 `registry.reminders` 使用 `add/done/list/show/history`，组合根统一由 `registry.delivery.close()` 关闭。审批、提问和工作可通过 `ownerFor` 指定处理人或负责人，默认使用目标会话。工作可设置一个 `escalateTo`。通知 IDs 落在 `show(id).notificationIds`，用这些 ID 调用 `registry.delivery.query({ id })` 可看投递状态和原因。

| 规则 | 默认首报 | 结案依据 |
| --- | --- | --- |
| 排队或受理后未开始 | 自入队 10 分钟，发件人 | 对应回合已开始、明确消费、取消或转为投递失败。 |
| 审批或提问 | 自对应请求 5 分钟，处理人 | 同一请求解除或会话明确结案。 |
| 工作停滞 | 自对应回合 20 分钟，负责人。可在首报后 10 分钟升级一次 | 同一工作回合结束。审批、提问期间暂停工作提醒。 |
| 等待显式回复 | 标记 `expectsReply` 且关联回合结束后 15 分钟，发件人 | 反向身份和 `replyTo` 均匹配，且有消费或回合回执。 |
| 投递失败或滞留 | 立即，发件人 | 后续有效回执、明确撤销或人工处置。 |

普通待办沿用 10／30／90 分钟退避和次数上限。缺口或断开保留待办、暂停原因和原时钟，需要当前会话证据才恢复结案。初始离线且从未尝试的投递仍按排队时限报给发件人。投递事件、阶段实例和通知批次分别去重。两库恢复先查持久通知 ID，实际落地由投递账本证明。

复制件含原样 77 行及三个裁剪件 581 行，裁剪件中 324 行和原件逐字对齐。新增或重写的有效业务胶水估算为 150 行，逐项见 [PROVENANCE.md](./PROVENANCE.md)。

## 已知缺口

- 运行时无法提供审批、提问或回合归属时，只保留已有待办和可见原因。仅有 `input_handled` 的消费回执可以结束排队，等待回复须有回合结束证据。
- 通知停在入队事务前时沿用持久 outbox 重试，异常经 `onError` 报出。通知持久入队后的失败和滞留可查投递账本。
- 投递事件和定时回调会扫描本地投递账本及未结待办。当前范围是单宿主、单写者。OA UI、自动唤醒或重启、配额告警和多级升级链均在本卡范围之外。

## 验收

- 从任务工作树运行 `./scripts/upstream-follow.sh --test-only`，退出码 0，904／904 通过。`pty-holder-protocol` 无独立测试脚本。
- `npm run check --prefix packages/cube` 和 `npm run check --prefix packages/cube-delivery` 均通过严格 TypeScript 检查。
- 本包 11 项测试覆盖五类 SLA、状态恢复、通知失败查询、事件重放和两个 SQLite 账本之间的 SIGKILL。组合根用脚本 Session 验证回合开始、结束及通知入队。
- `cmp` 确认 `store.mjs` 与指定原件逐字节一致。`git diff --cached --check` 通过。
