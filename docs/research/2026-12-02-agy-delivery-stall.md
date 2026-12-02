# 2026-12-02 Antigravity Leader 续接后投递滞留

## 现场与证据

Super 卡面记录两个通过 `--conversation` 接回的 Leader（`t484`、`t485`）。`pilot-cell` 的队头 `f64ca955` 已滞留 137 分钟，`pilot-2` 的队头 `e675d768` 已滞留约 55 分钟。两种输入分别为面板仍是 `live` 但缺失应用状态，以及应用状态停留在 `working`。基线为 `abe35ae7b23700ee5ab748be7e2a8f1624a20dbf`。现场事实引用卡面，取证使用本卡私有夹具，现场投递由 Super 核对处置。

| 链路 | 定位与实证 |
| --- | --- |
| 启动参数与状态来源 | `daemon/tui.mjs` 的 `openTui` 把 `resumeNativeId` 交给 `openNativeTui`。`tui/providers.mjs` 的 Antigravity 启动配置和 `lib/agent-session/lib/lifecycle.mjs` 的 `nativeResumeArgs` 生成 `--conversation <id>` 并将 ID 作为原生 hook 绑定。`adapters/agy/launch.mjs` 让新开和接回复用信任工作区、`queuedMessages`、临时 hook 工作区和自动更新设置。`runtimes/tui/transport.mjs` 给接回会话记录 `resumedAt`，供 `tui/native.mjs` 忽略旧生命周期事件。合成启动参数对比保留了同一 `statusLine` 配置。该配置由账户采集链路传递，OSC 7501 由原生 CLI 发送。 |
| PTY 转发和 OSC | `holder/holder.c` 的 `start` 用 `forkpty` 启动子进程，`collect_tty` 按字节将子 PTY 输出追加到 journal 和待转发队列，`drain_queue` 保留部分写入的余量，事件循环将余量写到外层终端。holder 无 OSC 7501 解析分支。随仓发布的 darwin-arm64 holder 在隔离 PTY 中逐片传递了拆开的标头、JSON、BEL 和 ST，外层字节与发出的字节相同。 |
| 原生版本 | 隔离环境的只读版本输出确认现用二进制为 1.5.22，备份为 1.5.21。两版二进制均含 OSC 7501 的字节前缀、`fullyIdle` 和 `--conversation`。合成快照重现了缺 `status` 和 `working` 不退场两种下游表象。实际登录后的新开与续接发帧对比未取得，生产者何时省略初始 OSC、或哪一层漏掉具体的 `done` 帧仍未证实。现有代码和夹具能定位 Loom 可修复的停滞原因。 |
| 状态导入 | `adapters/hc-status.mjs` 对归属 app、枚举状态、时间戳和 pane 生命周期做校验。生产状态表另经 `lib/agent-state/hc.mjs` 消费快照、增量和 turn。缺失/空状态进入 `clearStatus`，基线的 `Current.apply` 会提前丢弃随后带 turn 却无状态的增量，连回合进展和包序号也丢失。旧 `working` 在无新状态边界时保留。`daemon/agent-status.mjs` 按 pane 地址、创建时间、PID、Loom 地址和 provider 验证归属，无有效报告时展示 `unreported`。 |
| 队列与提醒 | `inbox/engine.mjs` 把这两种等待投影为 `agent-state-unreported` 或 `agent-state-working`，旧管理视图归为 `waiting-writable`。`daemon/delivery-service.mjs` 将原生表行映射到业务投递地址，`lib/agent-delivery/index.mjs` 只有 `idle/done` 才跑普通发送。基线的 `long-queue` 依赖现存的 `working` 时段并按时段只发一次，缺状态永远达不到触发条件；已存在的长队列提醒按发送人/角色路由，缺少这类队头的本人和独立升级时钟。`lib/agent-reminders/monitor.mjs` 的超时监控需要已有投递及同一原生工作回合的证据，接回时未证实投递的队头无法建立该观察。 `daemon/supervisor.mjs` 的 `workingQueues` 是状态视图。 |

## 修复与验收边界

- 状态未知仍不可写。状态表保留缺状态时已收到的原生 turn 和序号，拒绝旧帧，并为连续 `working` 下的新回合重新计算工作起点。
- `LOOM_LONG_QUEUE_MS` 控制这类队头的等待阈值，默认 10 分钟。长时间 `working` 的兜底还要求当前原生回合达到该阈值。兜底复核在线 pane 的创建时间、PID、回合和会话，要求同一 holder 生命周期内最新的原生状态来自显式 `fullyIdle: true` 的健康 Stop，且晚于 pane 和当前回合的证据边界。经过安静的空编辑器、人类输入、前置未确认写入及 holder 帧守卫后，才提交一个队头。写入前和提交 Enter 前再次核对。缺证据或仍繁忙时继续等待，由待办升级。
- 兜底预先持久化输入 ID 和尝试，只接受同一会话的原生转录中与完整原文、输入标记、时间窗吻合的证据。状态仍是 `working` 不确认送达。一次可能已写入的兜底不会自动重发。明确的前置拒绝沿用现有有限重试。
- 守护进程按每次入队时间计时。超过 10 分钟仍未送达即为 T0，同轮为发件人、同项目另一高级角色及 Super 建立待办。批量回报为每个贡献 Worker 单独建待办。待办和去重标记在同一 SQLite 事务中保存，角色重合时合并。没有在线的受管 Super 时走操作者通知。投递处理、重投或目标退出后结案。
- Super 可对未终结的投递执行 `mark-delivered`、`cancel` 或 `release`。处置记录原投递 ID、操作者、原因和旧尝试。已尝试过的投递重投须提供 `--reason`。投递日志保留旧尝试直至原生收件被确认，或明确拒写、完整转录证实未收件。证实未收件后，仅为选中的投递生成新原生输入 ID。非队头的单独重投仍经过原有状态和发送守卫。
- 迁移隔离的旧尝试可能没有投递日志。`release` 先用原尝试身份核对原生收件，迟到的匹配回执用原输入 ID 结案。agy 转录的唯一完整输入可在无 OSC 或回复时证明收件。旧通道证据不明时保留隔离，已绑定的原生丢弃事件可放行重投。
- 变基前的 RED 提交为 `f2abfcb9cd0fdf7a6b6622565d33d6e89e25ec1c`。回归用例验证缺状态时保留回合、健康 Stop 放行、Stop 后有新工作时继续等待、同回合 `working` 不会误认送达，以及 T0 待办重启后去重。159 分钟合成夹具覆盖三种 Super 处置，另有重启后只执行一次重投的测试。

原始取证和固定候选验收索引见 `/tmp/agy-delivery-stall-1-handoff.md`。

## 再次进入同一会话的路径

同一投递 ID 及原输入覆盖的合并成员 ID 一旦确认送达，后续处置和派发沿用该回执。正文相同但独立创建的投递各自拥有 ID。

后台对账、Super `release` 和最终写入共用按输入 ID 检查历史尝试的逻辑。新一轮手动重投重新计算重试额度，并保留旧尝试。明确拒写只覆盖对应输入。任何历史输入有原生收件证据时，按那次输入及其成员结案。其余情况须逐项核实未收件才可再次派发。

| 路径 | 核对位置 |
| --- | --- |
| 收件箱合并成员和冻结的载荷 | `inbox/engine.mjs` 的合并结算、入队和派发守卫。成员通过实际包含它的主输入继承回执。 |
| 旧投递迁移 | 旧写入转为隔离前后都保留尝试和合并关系，使用绑定的原生回执结案。 |
| Super `release` | 清除旧尝试或解除合并前统一核对选中 ID、主输入及 journal。证据不明时继续保留原尝试。 |
| journal 普通与批量重试 | `lib/agent-delivery/index.mjs` 的确认、重排队和发送。一次原生批次的回执覆盖该次尝试中列出的成员。 |
| 续接和恢复重试 | `replayForResume` 先消费原会话的收件证据。普通写入、steer 和 agy 兜底在同一个 journal 写入入口检查。 |
| 升级隔离及放行 | 在重新隔离或放行之前核对原回执，已确认的成员结案。先前持久化的处置在重启恢复时同样通过发送守卫。 |

agy 原生转录保存完整输入。回执核对只在记录边界识别 agy 外层和可选的 HC 发件人包装，再与该次尝试的完整输入、标记和时间窗精确比对。正文引用的 `<USER_REQUEST>` 和 `<hc>` 字样按原文保留。已绑定标记但正文有差异时等待核实。回归覆盖原文与 agy 外层、带或不带 HC 发件人包装，以及旧投递放行。
