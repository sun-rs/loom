独立 Unix PTY holder 已在 `cube/pty-host-1` 落地，9 项专项验收通过，模拟 Loom runtime 从 v1 换到 v2 后接回原 PTY 并继续写入。

## 交付与启动

`@loom/pty-holder` 包提供独立的 `dist/service.js`。构建时运行 `npm ci`、`npm run check` 和 `npm run build`。把成品装在固定的发行版本目录，调用方用 `DaemonSpawner` 与 `createOutOfProcessLauncher` 指定该目录的绝对入口和持久状态目录。每个安装保留自己的 Node 依赖。当前分支的装配解析优先使用相邻的 `pty-holder-write` 包，并兼容并行开发时的独立 worktree。打包物运行时加载自己的 `node-pty`，Loom runtime 与 hc 均在进程外。

端点沿用 Orca 的私有 Unix socket 与 v68 hello。hello 的 PID、启动时间和 nonce 用于身份验证，现有 projection 字段及健康 RPC 提供能力证据。协议版本决定端点。同协议复用现有 holder，发现陈旧入口且原 holder 接受 `shutdownIfIdle` 后才替换。旧协议会话通过原协议端点接回，退役由原 holder 核实活会话和待创建任务。PID 记录用于原 Orca 元数据，启动超时只结束等待。

会话使用 Orca 的 `createOrAttach`、`attachOnly`、`detach`、`resize`、`kill` 和原有终端快照。每个客户端独立交付带水位的输出，所丢字节以 v68 `dataGap` 报告。唯一 `OrcaPtyHost` 在同一 attach 边界拿到初始快照与流起点，断线或身份无法确认时交付 gap。写入交给 HOST-2 的 owner 队列。人工输入与尺寸租约在 holder 内，由认证方式和会话 incarnation 约束。

## 追加 57 验收

`loom runtime v1 exits and v2 takes over the same fake TUI without restarting the holder` 用两个先后启动的客户端进程模拟升级。v1 创建 Bash/cat 会话后退出。v2 重开 control/stream，在 `attachOnly` 回执核对同一个 holder PID 和 nonce、同一个 PTY PID 和 incarnation。v2 写入的 `from-v2` 出现在原会话快照。此项验收针对 Loom runtime 重启。物理 holder 更替按协议分代保活。

另将最终成品打包并离线装入独立的 `release-0.1.0` 目录，用该目录内的包启动 holder，核对 hello 的入口和版本，创建、写入并读回 Bash/cat，终止 PTY 后收到空闲退休回执。成品服务 SHA-256 为 `b8bfe1ed3ca43ab3c8027917c20543f2bcb71ca9da53e2734e929895ac93c2d1`。

## 专项结果

macOS、Node v25.9.0。`npm run check` 严格类型检查通过。`npm test` 9 项通过。

| 验收 | 实测 |
| --- | --- |
| 竞争启动与自检 | 两个 launcher 认领同一 nonce，socket/token 权限为 0600，PTY spawn 自检通过。 |
| 死端点接管 | 杀死无会话的测试 holder，原 canonical socket 仍在，新 publisher 接管并报告新 nonce。 |
| 断开、重连与尺寸 | attachOnly 接回同 PID、同 incarnation、同 outputSequence，后续增量连续，尺寸调整生效。 |
| 协议校验 | 用错误版本向现有 v68 端点 hello，收到版本拒绝，原端点继续服务。 |
| 分代与退休 | v67 验收 fixture 与 v68 并存。旧 PTY 留在 v67，旧协议客户端重接，PTY 退出后才可退休。 |
| 同协议陈旧入口 | 用第二安装路径复用有活会话的旧 holder。会话退出后替换，socket 路径保持，nonce 更新。 |
| 客户端升级 | v1 退出，v2 接回原 holder 和 PTY，输入在原会话可见。 |
| PtyHost 状态观察 | 首次状态与 attach snapshot 同切面。切断链路后发 gap，重连提升 connection，退出事件按序交付。 |
| 慢流回补 | 暂停慢客户端流，Bash 输出 240 万字符，慢客户端收到 dataGap 后用新快照恢复到同一 PID 和水位。 |

测试只使用本卡私有状态目录、测试 holder 与 Bash/cat。v67 是切换协议号的验收 fixture。本轮旧协议端到端证据覆盖 v67。

## 来源和缺口

Orca 上游固定为 `833d887e90db420292bc6613006c615cd7e9e9a1`。逐文件比对记录有 1,024 份原样抽取和 53 份裁剪。协议定义保留 v68 线格式，路径迁移不改变字段。按 Super 对追加 58 的批复，删除自写分代发布与 launcher，改用 Orca 原件裁剪。唯一租约表从同批 HOST-3 整文件迁入 owner 侧，host-2 提供写函数。详见 [PROVENANCE.md](PROVENANCE.md)。

默认观察对缺乏原生证据的程序状态返回 `unknown`，可信程序、焦点与原生会话文件仍须由调用侧授权并接入。条件中断能力为 `false`。物理 holder 崩溃恢复与 FD 热交接留在独立验收范围，当前升级路径是协议分代和原 owner 重连。本机验证覆盖 macOS，Linux 和真实 agent CLI 留待后续验证。
