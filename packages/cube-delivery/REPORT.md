Cube 持久投递和显式回复已接入可选组合根，脚本验证了无重复写入的崩溃恢复、重投围栏和分阶段回执。

## 使用

通过 `cubeRuntimes({ history, delivery: { directory, onEvent } })` 启用，在 `registry.delivery` 调用 `send` 与 `query`。省略 `delivery` 即保持默认行为。组合根用同一个 Hist 先附着再登记 Session，释放 Session 时撤销登记。应用退出时先关闭 `registry.delivery`，再关闭应用管理的 Hist。

`send({ id, from, to, text, replyTo?, expectsReply? })` 持久入队。地址由 `runtime` 和 `nativeId` 组成，一个业务 ID 仅绑定一份信封。同载荷返回原单，变更返回 `delivery_conflict`。B 向 A 发送回复时填入 A→B 原单 ID，`query({ replyTo })` 可查反向投递。宿主也可用 `source: { openId, cursor }` 代替 `text`，从发件会话的已完成根回合冻结文本。调用方负责授权可读、可写的会话地址。

队头写前保存 `inputId`、冻结文本、`openId` 与 Hist 水位。持久队列走 OAR `deliver` 的 `after_turn`，非持久队列等空闲后走 `prompt`，托管 TUI 走 `promptVerified`。回执分为 `input_accepted`、`turn_started` 和 `completed`，另存独立输入观察及结束结果。回调从 SQLite outbox 逐条投递，成功后 ack，消费方可用 `eventId` 去重。

## 复制与接线行数

- 原样 87 物理行，其中 Loom 账本 66 行，Orca MIT 许可 21 行。
- Loom 入口由 701 行裁到 268 行，渠道由 195 行裁到 196 行。裁剪后新增的证据接线主要集中在渠道，原渠道的 HC 与转录代码已删除。按去空行并忽略缩进的顺序匹配，入口与渠道分别保留 81 行及 8 行与原件相同的文本。裁剪后语句调整和迁自 Cube switch 的行另见来源表。
- 四块获批胶水约 200 有效生产行。信封约 28 行，渠道约 23 行，Hist 与阶段约 123 行，宿主约 26 行。统计排除导入、空行、注释、纯类型、括号行、原样复制和既有流程裁剪。测试及夹具单列，见来源表。 [文件来源](./PROVENANCE.md)

## 验证

- 从工作树执行 `./scripts/upstream-follow.sh --test-only`，用离线 npm 缓存和空 npm 配置安装，Node v25.9.0。原 343 项与新增 11 项均通过。
- TypeScript 5.9.3 按 13 个包运行 `--strict --noEmit` 并检查依赖声明。Cube 和 Cube Chat 沿基线的源码检查方式把类型路径指向现有 holder 源码，运行时仍使用现有包导出。
- 逐场景核对底层实际写次数。SIGKILL 夹具在底层第一次写入后终止，重启前的账本仍保存同一尝试。接回新代先报告 `incarnation_replaced`，随后由迟到的精确 ID 回执确认原单。另一条 RED/GREEN 用例验证已有明确拒绝时换代仍可按新 ID 重投。
- `loom card check` 返回该项目无 loomd。按 Super 直派任务卡核对工作树和基线，通过卡面指定的 HC 地址回报。

## 已知缺口

- 已受理或可能已写入的消息遇到回执缺失、Hist 缺口或换代，会保留原尝试等待精确证据。尚未确认开轮的队头会保留该目标的 FIFO。证据不足的 runtime 可停在 `verifying`，已记录的阶段与原因仍可查询。
- 托管 TUI 本期采用 800 字节保守预算，超限记录可查询。来源游标需保留已完成根回合的证据，流式正文需要连续的 Hist 和可归属的 span。
- 本卡新增证据来自脚本 Session、假 app-server 和 holder 夹具。真机 Claude/agy 未启动。
