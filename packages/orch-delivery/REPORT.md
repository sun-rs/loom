Cube 持久投递和显式回复已接入可选组合根，脚本验证了无重复写入的崩溃恢复、重投围栏和分阶段回执。

## 使用

通过 `createOrchestrator({ cube, history, delivery: { directory, onEvent } })` 启用，在 `orch.delivery` 调用 `send` 与 `query`。省略 `delivery` 即保持默认行为。组合根用同一个 Hist 先附着再登记 Session，释放 Session 时撤销登记。应用退出时先关闭 `orch.delivery`，再关闭应用管理的 Hist。

`send({ id, from, to, text, replyTo?, expectsReply? })` 持久入队。地址由 `runtime` 和 `nativeId` 组成，一个业务 ID 仅绑定一份信封。同载荷返回原单，变更返回 `delivery_conflict`。B 向 A 发送回复时填入 A→B 原单 ID，`query({ replyTo })` 可查反向投递。宿主也可用 `source: { openId, cursor }` 代替 `text`，从发件会话的已完成根回合冻结文本。调用方负责授权可读、可写的会话地址。

队头写前保存 `inputId`、冻结文本、`openId` 与 Hist 水位。持久队列走 OAR `deliver` 的 `after_turn`，非持久队列等空闲后走 `prompt`，托管 TUI 走 `promptVerified`。回执分为 `input_accepted`、`turn_started` 和 `completed`，另存独立输入观察及结束结果。回调从 SQLite outbox 逐条投递，成功后 ack，消费方可用 `eventId` 去重。

尚未确认开轮的队头在确认期限到达后进入 `stalled`，保留核验原因，并将升级事件和状态同事务入账。宿主通过 `onEvent` 将升级交给发件人或指定处理人。队尾可通过 `query` 查 `blockedBy` 单号，在自身排队期限到达后也会产生 `long-queue` 事件。

宿主可调用 `applyDisposition(id, { action, inputId, reason })` 对当前核验中的尝试执行 `cancel` 或 `close`。成功时业务单进入 `cancelled` 或 `closed`，保存办理依据和时间，并唤醒队列。随后次封按目标运行时的空闲门禁投递。人工结果与迟到回执都保留原尝试，已人工处置的单保持其办理结果。真实开轮和送达仍由精确回执确认。

## 复制与接线行数

- 原样 87 物理行，其中 Loom 账本 66 行，Orca MIT 许可 21 行。
- 首版将 Loom 入口由 701 行裁到 268 行、渠道由 195 行裁到 196 行。修复一从 Loom 入口裁回人工处置并补上队列升级，入口净增 34 行，渠道删除 4 行，另增 16 行公开声明。账本和其事务接口沿用原件。 [文件来源](./PROVENANCE.md)

## 验证

- 从工作树执行 `./scripts/upstream-follow.sh --test-only`，用离线 npm 缓存和空 npm 配置安装，Node v25.9.0。门禁共 356 项通过，失败、取消和跳过均为 0。
- 修复一用 TUI runtime 与 `MockPtyHost` 通过正式投递入口验证正向、反向各 8 KiB 的多行中文，逐字节核对正文，每封一个 `inputId`、一次提交。超过 64 KiB 时查询可见 runtime 拒绝原因，写入计数保持原值。
- 重开账本后重放同一未确认的 `stalled` 事件。另核对队尾自己的期限、取消和结案放行次封、迟到的精确回执及原单写入计数。
- TypeScript 5.9.3 的独立 NodeNext 调用方使用 `--strict --noEmit` 通过，并验证手工处置接口的类型。Cube 和 Cube Chat 沿用基线 holder 源码映射，以默认 `allowJs` 通过严格检查。
- 逐场景核对底层实际写次数。SIGKILL 夹具在底层第一次写入后终止，重启前的账本仍保存同一尝试。接回新代先报告 `incarnation_replaced`，随后由迟到的精确 ID 回执确认原单。另一条 RED/GREEN 用例验证已有明确拒绝时换代仍可按新 ID 重投。
- `loom card check` 返回该项目无 loomd。按 Super 直派任务卡核对工作树和基线，通过卡面指定的 HC 地址回报。

## 已知缺口

- 已受理或可能已写入的信封在证据不足时保留尝试。等待精确回执或人工处置期间，未确认开轮的队头继续占用该目标的 FIFO。
- 来源游标需保留已完成根回合的证据，流式正文需要连续的 Hist 和可归属的 span。
- 本卡新增证据来自脚本 Session、假 app-server 和 holder 夹具。真机 Claude/agy 未启动。
