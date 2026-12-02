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
- 到队头阈值时同一 SQLite 事务持久化长队头事件和去重标记。OA 首先给目标本人登记待办并排提醒，独立按 `LOOM_MONITOR_ESCALATE_MS`（默认 10 分钟）向同项目另一高级角色及 Super 建立待办。没有在线的受管 Super 时使用现有操作者通知。队头完成、退出或转移后结案，提醒传输失败不会拉长升级时钟。
- RED 提交 `f2abfcb9cd0fdf7a6b6622565d33d6e89e25ec1c`。旧断言保留健康状态的投递和转录确认；新增用例验证无状态仍保留回合、未知和旧 `working` 都告警、只有健康 Stop 能放行、同回合工作报告不能误认成功，以及重启后升级去重。GREEN 将延迟落盘的夹具时间戳固定在确认窗口内，并补测 Stop 之后有新工作时拒绝写入。

原始取证和固定候选验收索引见 `/tmp/agy-delivery-stall-1-handoff.md`。
