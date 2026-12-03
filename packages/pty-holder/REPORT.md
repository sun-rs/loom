独立 Unix PTY holder 已在 `cube/pty-host-1` 落地，13 项专项通过，覆盖 runtime 升级接管、v68 分代与跨进程两段发送。

## 交付与启动

`@loom/pty-holder` 包提供独立的 `dist/service.js`。构建时运行 `npm ci`、`npm run check` 和 `npm run build`。把成品装在固定的发行版本目录，调用方用 `DaemonSpawner` 与 `createOutOfProcessLauncher` 指定该目录的绝对入口和持久状态目录。每个安装保留自己的 Node 依赖。构建用到相邻的 `pty-holder-protocol` 与 `pty-holder-write`。本分支的组装允许在开发时从 HOST-2 的独立 worktree 解析写包，本次实测写侧提交为 `8b8833a0`。打包物运行时加载自己的 `node-pty`，Loom runtime 与 hc 均在进程外。

端点沿用 Orca 的私有 Unix socket 与 v68 hello。hello 的 PID、启动时间和 nonce 用于身份验证，现有 projection 字段及健康 RPC 提供能力证据。协议版本决定端点。同协议复用现有 holder，发现陈旧入口且原 holder 接受 `shutdownIfIdle` 后才替换。旧协议会话通过原协议端点接回，退役由原 holder 核实活会话和待创建任务。PID 记录用于原 Orca 元数据，启动超时只结束等待。

会话使用 Orca 的 `createOrAttach`、`attachOnly`、`detach`、`resize`、`kill` 和原有终端快照。每个客户端独立交付带水位的输出，所丢字节以 v68 `dataGap` 报告。唯一 `OrcaPtyHost` 在同一 attach 边界拿到初始快照与流起点，断线或身份无法确认时交付 gap。写入交给 HOST-2 的 owner 队列。人工输入与尺寸租约在 holder 内，由认证方式和会话 incarnation 约束。

## 追加 57 验收

`loom runtime v1 exits and v2 takes over the same fake TUI without restarting the holder` 用两个先后启动的客户端进程模拟升级。v1 创建 Bash/cat 会话后退出。v2 重开 control/stream，在 `attachOnly` 回执核对同一个 holder PID 和 nonce、同一个 PTY PID 和 incarnation。v2 写入的 `from-v2` 出现在原会话快照。此项验收针对 Loom runtime 重启。物理 holder 更替按协议分代保活。

初审候选 `82796694` 曾打包并离线装入独立的 `release-0.1.0` 目录，用该目录内的包启动 holder，核对 hello 的入口和版本，创建、写入并读回 Bash/cat，终止 PTY 后收到空闲退休回执，holder 以状态 0 退出。默认 CLI 对缺少可信状态的自动发送返回可回查的 `zero`。成品服务 SHA-256 为 `f5a4bab161b9263f238e7d0ec0fbccd96e8e4aef5d255289056226007e6f15a0`。

## 追加 63 统一发送

`OrcaPtyHost.send(sessionId, actionId, text, expect)` 调用认证后的 `terminal.send`。只有 owner 控制连接会在现有 v68 hello 收到 `terminalSendReceipts` 能力。原有 RPC、事件及快照沿用 v68。holder 对同一 PTY 会话串行受理发送，复核后粘贴，在已追平的画面中确认草稿再决定是否 Enter。结果带 `actionId`、`paste`、`submit` 及汇总 `outcome`（`zero`、`pasted`、`submitted`、`unknown`）。使用 `getSendReceipt(sessionId, actionId)` 或 `terminal.sendReceipt` 可从新连接查询。拒绝写入和扣住 Enter 的零字节结果由 HOST-2 账本持久化。

默认 CLI 缺少可信程序状态与焦点证据，自动发送返回 `zero`。正向测试由 holder 入口注入独立的可信证据回调，绑定到原 Session 对象。生产组装须接入对应的 `readAuthority` 来源。`expect` 只参与围栏比对。人工写入按原 owner 门禁工作。

## 追加 64 依赖边界

[共享协议包](../pty-holder-protocol/PROVENANCE.md) 迁出 Orca v68 线协议和客户端、端点发现、PtyHost/WritePort 与回执类型，迁移提交为 `545ed6e9`。检查了 holder 到写包的导入路径，只有 `service.ts` 作为组合根创建账本、实例化写工厂并注入 `WritePort`。唯一 PtyHost 适配、人工租约及统一 send 在 holder，唯一持久回执账本在写包。镜像与写包通过共享契约消费接口。

## 统一审计返工

复审候选通过 v68 流程与三包联合脚本，`dist/service.js` 的 SHA-256 为 `130af704b9b0e582d8d43cefba8f3015d2b62e3ae437b12017ca19a885f42f10`。联合使用 HOST-2 `8b8833a0` 和镜像 `7dcb953f`。独立 v1 退出后，镜像与 v2 接回同一 holder/PTY；镜像看到 30 字节粘贴和一次 Enter，退出后 PTY 保持活跃，新客户端查得同一结算。真实 SQLite 的未完成意图经 send 与回查都保持 `unknown/write_completion_unrecorded`。

| 门禁 | 先复现 | 修复后 |
| --- | --- | --- |
| R1 | 将 A 暂停在粘贴后，同 ID 和 B 均提前返回。 | 同一在途动作和公开回查等待同一终态，后续不同 ID 用 Orca 原 per-PTY/incarnation tail 排队。排队中的 C 失去附件时持久结算两段 zero；重复请求保持回执，已有未完成意图保持 unknown。 |
| R2 | 公开查询进入不可打开的 SQLite 路径，收到裸 `EISDIR`。 | 返回原 actionId、两段 `unknown/receipt_store_unavailable`，字节数均为 null。同连接移除故障后回查为 `receipt_missing`，读路径没有建立两阶段写意图。 |
| R4 | 比对 Orca 原件中的陈旧分支、提示 guard 和方法定义，旧候选缺失。 | 保留原 idle-only 分支、提示前检查/粘贴/submit guard 及 `defineMethod` 和原字节限制。接线按批复与源码范围列在 [PROVENANCE.md](PROVENANCE.md)。 |
| R5 | 断线期间只让另一个连接送出一次 17 字节，旧等水位断言在 46 对 29 时失败。 | 截断 cat 的终端回显并用启动标记确认 raw 模式。静止场景同水位；断线输出场景快照水位精确前移 17 字节，后续事件以新水位校验。两个场景各连续复跑 8 次，通过 16/16。 |

## 专项结果

macOS、Node v25.9.0。holder 和共享入口通过 `tsc -p tsconfig.json --strict --skipLibCheck false`，`npm test` 13 项通过。

| 验收 | 实测 |
| --- | --- |
| 竞争启动与自检 | 两个 launcher 认领同一 nonce，socket/token 权限为 0600，PTY spawn 自检通过。 |
| 死端点接管 | 杀死无会话的测试 holder，原 canonical socket 仍在，新 publisher 接管并报告新 nonce。 |
| 静止重连及尺寸 | raw cat 静止后 detach，attachOnly 保持 PID、incarnation 与精确水位，尺寸调整生效。 |
| 断线期间有输出 | 同 PID、同 incarnation。快照包含断线期间的确切增量，新事件从重连快照水位续接。 |
| 协议校验 | 用错误版本向现有 v68 端点 hello，收到版本拒绝，原端点继续服务。 |
| 分代与退休 | v67 验收 fixture 与 v68 并存。旧 PTY 留在 v67，旧协议客户端重接，PTY 退出后才可退休，退役进程退出状态为 0。 |
| 同协议陈旧入口 | 用第二安装路径复用有活会话的旧 holder。会话退出后替换，socket 路径保持，nonce 更新。 |
| 客户端升级 | v1 退出，v2 接回原 holder 和 PTY，输入在原会话可见。 |
| PtyHost 状态观察 | 首次状态与 attach snapshot 同切面。切断链路后发 gap，重连提升 connection，退出事件按序交付。 |
| 慢流回补 | 暂停慢客户端流，Bash 输出 240 万字符，慢客户端收到 dataGap 后用新快照恢复到同一 PID 和水位。 |
| 并发与回查故障 | 同 ID 与在途查询共享结算，不同 ID FIFO，失效动作持久记零；真实 SQLite 打开错误的公开回查退化为两段 unknown。 |
| 跨进程正常发送 | 外部客户端调用统一 send，假 CLI 收到粘贴并只执行一次 Enter。新进程重查与同 actionId 重投返回同一结算。观察角色不获发送能力。 |
| 跨进程扣 Enter | 假 CLI 在粘贴后弹窗，只有 paste 全写，submit 持久记零。失焦时两段均记零，新进程回查一致。 |

测试只使用本卡私有状态目录、测试 holder、Bash/cat 与从 HOST-2 复制的假 composer。v67 是切换协议号的验收 fixture。本轮旧协议端到端证据覆盖 v67。

## 来源和缺口

Orca 上游固定为 `833d887e90db420292bc6613006c615cd7e9e9a1`。逐文件比对记录中，holder 的 Orca 文件有 906 份原样抽取和 54 份裁剪（含返工新增的五份 Orca 源文件），共享包另有 114 份原样和 15 份裁剪。协议定义保留 v68 线格式，路径迁移不改变字段。按 Super 对追加 58 的批复，删除自写分代发布与 launcher，改用 Orca 原件裁剪。唯一租约表从同批 HOST-3 整文件迁入 owner 侧，HOST-2 通过共享端口提供写函数。详见 [PROVENANCE.md](PROVENANCE.md)。

默认观察对缺乏原生证据的程序状态返回 `unknown`。自动发送的生产授权见追加 63，原生会话文件仍待接入。条件中断能力为 `false`。物理 holder 崩溃恢复与 FD 热交接留在独立验收范围，当前升级路径是协议分代和原 owner 重连。本机验证覆盖 macOS，Linux 和真实 agent CLI 留待后续验证。
