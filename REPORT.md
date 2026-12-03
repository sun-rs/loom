UPSTREAM-FOLLOW-1 通过。OAR 升到 0.143.0，Orca 跟进到 `60f0d458`，六个包的 289 项测试全部通过。

## OAR 版本与 API

- `codex-hosted`、`tui-runtime` 和 `tui-runtime-agy` 从 `0.130.1` 升到 npm 查得的最新版本 `0.143.0`。清单使用 `^0.143.0`，三个 lockfile 均解析为 `0.143.0`。后续跟进时显式更新范围和 lockfile，包测试用 lockfile 重现。
- 对比发布包声明，OAR 新增 Bottega、建议版本查询和用户问答入口。Codex runtime 的声明改用公开的 `DefinedRuntime`，可拒绝会话选项新增 fallback 等成员。会话输入来源可传给支持 `InputOrigin` 的 runtime。现有 `codexRuntime.session`、kernel、observe 和 prompt/control 调用通过包测试，本次无需修改适配代码。

## Orca 复制件

Fetch 后 `origin/main` 为 `60f0d45851bd1ec1c630dc151082478f205988b6`，已超过卡面记录的 `fe0c8914`。以 `833d887e` 为旧基线核对七个包的 1,307 份已有复制件，发现 15 份对应上游 blob 有变动。按原裁剪规则同步，并从 Orca 补入 2 份新的本地依赖。七个包的 PROVENANCE 已更新基线，原件未变的复制件保留原文件头。

| 包 | 有变化的包内路径 |
| --- | --- |
| `pty-holder`（`upstream/src/` 下） | `main/pty/shell-startup/build-mode-env.ts`、`main/runtime/rpc/core.ts`、`shared/agent-launch/catalog/tui-agent-display-names.ts`、`shared/agent-launch/catalog/tui-agent-selection.ts`、`shared/agent-status/presentation/agent-type-label.ts`、`shared/bots/bot-automation-result-note.ts`、`shared/file-access/cross-platform-path.ts`、`shared/git/remotes/git-fork-sync.ts`、`shared/telemetry/schemas/telemetry-property-schemas.ts` |
| `pty-holder-mirror`（`vendor/src/` 下） | `shared/file-access/cross-platform-path.ts` |
| `pty-holder-protocol`（`upstream/src/` 下） | `shared/agent-launch/catalog/tui-agent-config.ts`、`shared/agent-launch/catalog/tui-agent.ts`、`shared/agent-status/process/agent-headless-command.ts` |
| `pty-holder-write`（`upstream/src/` 下） | `shared/agent-launch/catalog/tui-agent-config.ts`、`shared/agent-launch/catalog/tui-agent.ts` |

`pty-holder` 补入 `upstream/src/shared/workspace-layout/layout-owner-startup.ts` 的环境变量键名定义，供 Orca 的 shell 启动逻辑清理继承变量。`pty-holder-protocol` 补入 `upstream/src/shared/agent-status/process/reasonix-headless-command.ts` 原件。Orca 的 `rpc/core.ts` 新增桌面布局写入字段，超出 holder 原裁剪范围，该复制件仅刷新出处。

## 测试

| 包 | 通过 |
| --- | ---: |
| `codex-hosted` | 12/12 |
| `pty-holder` | 13/13 |
| `pty-holder-mirror` | 7/7 |
| `pty-holder-write` | 22/22 |
| `tui-runtime` | 117/117 |
| `tui-runtime-agy` | 118/118 |
| 合计 | 289/289 |

`pty-holder-protocol` 没有独立测试入口，由下游包测试覆盖。按卡面只执行包测试，真机与线上验证未执行。

## 下次跟进

运行 `scripts/upstream-follow.sh`。脚本查询 npm 最新版，fetch Orca，按各包 PROVENANCE 的基线列出复制件对应的上游差异，并用 lockfile 安装后运行各包的标准测试。可用 `ORCA_UPSTREAM` 指定 Orca checkout，用 `ORCA_BASE=833d887e` 重放本轮比较。同步按差异清单逐文件进行。

## CUBE-INTEGRATE-1

`packages/cube` 导出 `cubeRuntimes()`，将 OAR 默认 runtime、托管 Codex 和 Claude／agy TUI 接入同一个注册表。TUI 通过 owner token 向独立 holder 发送原有 v68 请求。holder 以本次启动的根会话、工作目录、原生 ID 和转录路径建立授权。Claude 经 `/Users/sun/.local/bin/claude` 指定 `--session-id`。agy 的 transcript 路径使用 Orca 的 brain 目录解析。已授权的新会话若尚无转录，holder 独占创建空文件，供首笔输入冻结水位。 [Claude Code hooks](https://code.claude.com/docs/en/hooks) · [Antigravity hooks](https://antigravity.google/docs/hooks)

可信 idle 和已同步的 PTY 读屏进入现有写入准入。人工租约、两段写、回执及物理按键仍由 holder 负责。注册表模拟测试在独立 daemon 进程中实际执行启动、粘贴、Enter、原生收件与结案、Esc，以及通过同一原生 ID 和 PID 脱离并接回。Codex 的模拟 app-server 通过同一注册表运行 prompt、steer 和中断。

agy 缺少 `continuationActive` 的普通 Stop 能结案。后台托盘与静默屏幕证明前台已完成时，状态显示「本轮已结束·等待后台」。模拟用例使用缺字段的 Stop 和原生形状托盘。 [整合来源](packages/cube/PROVENANCE.md) · [逐文件 Orca 复制来源](packages/pty-holder/PROVENANCE.md#cube-integrate-1-orca-复制件)

根目录 `UPSTREAM.json` 与 `upstreamVersions()` 读取 OAR 锁定版本 0.143.0、Orca 完整提交和各包来源路径。跟进脚本安装后、跑测试前刷新摘要，用已应用的 PROVENANCE 基线记录 Orca。 [版本记录](UPSTREAM.json)

### 验证

| 包 | 通过 |
| --- | ---: |
| `cube` | 4/4 |
| `pty-holder` | 13/13 |
| `pty-holder-write` | 22/22 |
| `tui-runtime` | 117/117 |
| `tui-runtime-agy` | 118/118 |
| `codex-hosted` | 12/12 |
| 合计 | 286/286 |

上述六包的严格 TypeScript 检查通过。TUI 两份共享 `pty-host.ts` 和 `profile.ts` 分别逐字节一致。跟进脚本通过 Bash 语法检查，并在固定的 Orca 基线上验证了复制件扫描与摘要生成。

初始整合的六包回归使用模拟程序。Claude 与 agy 真机按任务要求留待后续。Codex 真机补验见下节。

### 已知缺口

| 范围 | 当前边界 |
| --- | --- |
| Claude／agy 原生 TUI | 已验证托管启动和存活 PTY 的重接。真机首启、认证或工作目录信任提示、真实 composer 版式和 hook 落盘时序仍待实测。当前托管状态依赖可信的 SessionStart 和 Stop，OSC 终态兜底、自动复醒生命周期及同 holder 长会话的历史压缩尚未接入。 |
| agy 与 TUI 归属 | 混合时间精度歧义、缺父链、丢 Stop、转录重写或不合规额外记录会使当轮停在 verifying。无法由可靠证据复原的旧轮保持待核实。后台等待展示前台结果，后续发送仍走可信 idle 准入。 [TUI FIX-7／8](packages/tui-runtime/REPORT.md#fix-7) · [agy 包报告](packages/tui-runtime-agy/REPORT.md) |
| Holder 与写路径 | 已验证同一存活 holder 重连。物理 holder 崩溃、FD 热交接与跨代回执串联，以及 Linux 真 PTY 未验收。窄屏折叠或屏幕无法还原完整草稿时会拒绝发 Enter。 [Holder](packages/pty-holder/REPORT.md#来源和缺口) · [写入](packages/pty-holder-write/REPORT.md#验证与缺口) |
| 镜像 | 保留既有滚屏的终端可能在覆盖重绘时重复附加部分历史。只读窗口由外层终端换行，专有控制帧按现有镜像规则过滤，扩展属性取决于 owner 证据。 [镜像](packages/pty-holder-mirror/REPORT.md#集成边界) |
| Codex hosted | 不确定被强杀宿主的后端归属时保守拒绝接管活进程。后端崩溃期间的活跃回合续接、多客户端审批和跨版本原生 WebSocket 仍待验证。输入来源记账有界，较早或缺失的来源不能从客户端标识推断。 [Codex](packages/codex-hosted/REPORT.md#luna-守卫与边界) |

### Codex 真机冒烟

2026-12-04 CST，在整合提交 `5b4b5495` 上执行一次。Codex 0.173.0、OAR 0.143.0、hc 0.1.23，原生 app-server 确认默认 ChatGPT Pro 账号和 `gpt-6.2-sol`。使用只读沙盒和低推理强度，关闭 hooks、plugins 和 web search。冒烟问题是 `12 × 8`，附纯文本数列以留出中断窗口。

- 从 `packages/cube` 的 `cubeRuntimes().require('codex-hosted')` 打开预命名线程 `01a23cf6-57b7-79e1-88b4-22d5cb1021b2`。原生 TUI 用 `codex resume --remote unix://… -m gpt-6.2-sol` 接入同一线程。
- OAR `prompt()` 和 `steer()` 均返回 `accepted`。steer 的原生输入回波与 prompt 属于同一 turn `01a23cf6-62ef-7fc0-8024-dccbfad32369`。远端 TUI 实际显示助手答案 `96`。
- OAR `abort()` 后，同一 turn 收到原生 `interrupted`。释放 OAR 会话后，从新注册表重开并确认同一原生线程、同一 socket、同一后端 PID。原 TUI 持续连接并显示 `Conversation interrupted`。
- 验收脚本退出 0。原生日志中 4 条 WebSocket 模型请求、2 条 `inference_started` 均为 `gpt-6.2-sol`。原生 trace 对上本轮 ID，守卫未观测到改路。临时 TUI 与宿主进程已回收，默认账号保留该线程的普通历史。

执行证据位于本机 `/tmp/cube-codex-probe.ntQjuA/live-evidence.log`，仅包含账号类型、模型、会话标识和结果。命令为 `node /tmp/cube-codex-probe.ntQjuA/smoke.ts --default-pro`。

### 跟进脚本在干净副本的验证

按 `pty-holder-protocol → pty-holder → pty-holder-write → pty-holder-mirror → 其余包` 执行。protocol 当前没有独立测试入口。holder 的标准测试先构建 `dist`，随后 mirror 才运行。

以 `git archive 5b4b5495` 解包，确认测试前不存在 `packages/pty-holder/dist`。在副本运行新版脚本的离线安装、版本摘要生成和测试阶段，退出 0。七包 293/293，其中 holder 13/13、写包 22/22、mirror 7/7。脚本另通过 `bash -n`。

### CUBE-INTEGRATE-1 FIX-1

先在 `a0fba40d` 上加入独立 Node 客户端的接管测试。修前 Claude 和 agy 的同一 `inputId` 均产生两条原生输入，Claude 接管正在执行的回合时返回 `no stable active root turn`，三项均失败。 [审计](</Users/sun/Code/exp-relay/gates/CUBE-INTEGRATE-1-AUDIT.md>)

- 写入 `actionId` 使用原生会话 ID 和 `inputId` 的确定性 SHA-256，OAR request ID 仍用于关联本次客户端事件。在创建新尝试前查询 holder 已有结算。重投返回原 action 回执，新客户端可继续投递另一笔输入。修后两种 profile 各只有一条对应的原生输入、一次 Enter。持久化仍使用 holder 的原回执账本。
- 新客户端接回正在 working 的 PTY 后可以发 Esc。holder 发键前重新读取原生 working，返回的 accepted 只表示该次按键已送入。测试在同一原生会话、PTY PID、代次和转录路径上确认 Stop 回到 idle，并从同一根的原生转录解码出 aborted。已有归属的回合仍沿用原结束裁决。
- 新增及改写生产差异共 29 行，均为本轮批准的接线。两份 TUI `pty-host.ts` 和 `profile.ts` 分别逐字节一致。受影响四包测试合计 255/255，其中 cube 7、holder 13、tui-runtime 117、tui-runtime-agy 118。holder 和两套 TUI 严格 TypeScript 检查通过。cube 指向 holder 源码时通过严格检查，直接通过包导出仍命中审计记录的 TS7016 声明缺口。
- 确定性 action ID 适用于本修复发送的动作。使用旧随机 action ID 写入的回执无法通过新键直接查回。本轮使用假 CLI 和独立 v68 holder 验收。

## CUBE-SWITCH-1 同聊天切换 Agent

`@loom/cube-switch` 提供 `openChatSwitch(file, active, openTarget)`。上层把已有 OAR Session 交给它，并提供同一工作目录中获授权的新 Session 工厂。工厂按 `runtimeId` 和可选 `profile` 选择 Cube 注册表。托管 Claude 和 agy 都登记为 `tui`，通过 profile 区分。托管 Codex 由工厂先调用 `AppServerHost.createThread`，再用新建线程 ID 打开 `codex-hosted` Session。 [入口](packages/cube-switch/src/index.ts) · [来源](packages/cube-switch/PROVENANCE.md)

- `switchAgent({ switchId, runtimeId, profile, input })` 保留同一个 `chatId`，每次成功打开目标都绑定独立原生段，切回也开新段。一个本地 JSON 文件用原子替换提交段记录和来源历史快照，文件权限为 `0600`。同一控制器并发切换返回 `busy`，发现磁盘快照变化时旧控制器返回 `stale`。
- 来源空闲后才打开目标，打开后复核来源。忙时返回原始请求，可等终态或调用旧 Session 的 `abort()`，再提交同一个 `switchId`。目标打开失败保留旧段。明确拒绝时可在同一空段重试，或用 `rollback(switchId)` 回到仍打开的旧段。
- OAR 从已保留记录投影根用户输入和助手消息，失败和中止的已有回复标注为部分回复。T3 按 UTF-8 和 JSON 字节预算选完整条目，并注明省略数量。交接历史与原始输入打包为一次发送。空间连省略标记也放不下时，原输入单独发送，结果仍带省略数量。
- 通用 Session 走 `deliver(text, { when: 'when_idle', inputId })`。托管 TUI 有公开的 `promptVerified`，通过现有 holder 按原生会话 ID 和已落盘的 `inputId` 派生确定性的 `actionId`。只有确定拒绝才生成新的投递 ID。回执不明时，重试只检查已有 OAR 记录和公开 TUI 状态。重开后记录不足时保留待确认状态。
- 模拟 macOS PTY 对 1,173 字节的粘贴只写了 1,022 字节，holder 阻止了 Enter。这版将托管 TUI 的交接正文和原输入合计限制在 800 字节，为运行时标记和粘贴帧留出空间。原始输入自身超限时返回完整草稿。普通 OAR 路径的历史预算最高 16 KiB。

### 验证与已知缺口

- 本包 16 项测试覆盖 Claude → Codex → agy → Claude、部分回复、开段失败与回退、开段期间出现新回合、确定拒绝后重试、回执不明后重新打开、超预算省略及完整输入。Cube 8 项测试包含联跑，使用现有模拟 Claude/agy TUI 和模拟 Codex app-server 验证公开投递路径。先安装 `packages/cube-switch` 和 Cube 及其依赖，再分别执行两包的 `npm test`。本轮使用模拟进程。
- 跨厂商传递文本和可归属的历史来源。附件、原生工具调用状态、运行时权限、推理状态和待答审批留在原段。回切以新会话接续文本。首版入口是库 API，聊天选择器由上层接入。
- 首版由一个宿主控制会话及同一段记录文件。跨进程写锁、托管 TUI 手工草稿及写租约的统一读接口、迟到历史回填和旧原生历史回补仍缺。串流重开后可用记录取决于 OAR 保留范围。TUI 持久回执目前没有独立的只读 Session 查询，重开后缺乏确认的输入继续待确认。

## CUBE-CHAT-TUI-1

### 终端组件选型

| 候选 | 许可证、依赖与复制边界 |
| --- | --- |
| Pi 的 pi-tui | MIT。选定 `@earendil-works/pi-tui@1.8.0`，Node ≥22.19，三个直接依赖。复制 npm 发布包的运行时 `dist` 与许可证，裁掉可选原生扩展，复用差分渲染、编辑器和 Markdown。 [发布包](https://www.npmjs.com/package/@earendil-works/pi-tui/v/1.8.0) · [组件文档](https://upd.dev/badlogic/pi-mono/src/branch/stable/packages/coding-agent/docs/tui.md) |
| OAR #1151 | OAR 0.143.0 为 Apache-2.0。社区议题提供 observe 投影和会话控制的接线思路，未附可复制的成品。 [议题](https://github.com/botiverse/oar/issues/1151) |
| Ink | MIT，支持 Node，需引入 React 和渲染依赖，另需多行编辑组件。 [包清单](https://github.com/vadimdemedes/ink/blob/master/package.json) |
| OpenCode / OpenTUI | MIT，Zig 原生渲染层与各平台产物增加移植成本。 [OpenTUI](https://github.com/anomalyco/opentui) |
| Kimi Code | MIT，现有组件基于 Pi 的分支，带自己的原生扩展。 [组件包](https://github.com/MoonshotAI/kimi-code/tree/main/packages/pi-tui) |

### 实现与边界

`cube-chat` 通过 Cube 注册表打开 OAR Session，使用公共 observe 折叠对话、用户输入、工具、任务及请求。支持多行输入、增量回复、Esc 中断，以及支持 OAR `answerQuestion` 的 runtime 提问。OAR 0.143.0 没有通用审批回答控制。holder 忙时由界面在内存排队，收到可信 idle 后继续。托管和 holder 路径沿用 Session dispose 的释放行为。重接显示新观测流提供的记录，增量粒度由 runtime 决定。 [使用说明](packages/cube-chat/README.md) · [来源与追加 85](packages/cube-chat/PROVENANCE.md)

### 模拟验证

- Cube Chat 3/3，Cube 注册表 7/7，Codex hosted 12/12，TUI runtime 117/117。覆盖流式渲染、工具摘要、多行输入、steer、模拟 holder 排队、提问、Esc 和释放。Cube 既有回归使用假 Claude／agy 与独立 holder、模拟 Codex app-server。Cube Chat 严格 TypeScript 检查通过。
- hc 终端 `t4f0` 实际运行 OAR scripted。读屏确认输入两行 `hold` 和 `line`，助手从 `First chunk` 更新到 `First chunk + second chunk`，显示 `Tool · demo-tool · ok`。Esc 后显示 `Interrupted` 并回到 idle，Ctrl+C 退出码 0。
- 94 份 pi-tui 发布文件与 tarball 逐字节一致。新增自写程序 348 行，含交互测试、Cube 接线与跟进脚本。未启动真实 agent 或读取凭据。

## CUBE-HIST-1 信息流存盘与查询

| 调研 | 采用结果 |
| --- | --- |
| OAR 0.143.0 | `rawEvents` 从 `afterSeq: -1` 回放保留前缀后继续观察，`events` 用同一个流同步交付未合并事件。直接复用这两个订阅。Voyage 每次打开覆盖单条航次 JSONL，提供原始记录写入和结束标记。Pi Durable 依赖宿主传入的 Harness 和 Storage，持久化的是 Pi 自身会话。 [OAR 内核](https://github.com/botiverse/oar/blob/v0.143.0/packages/oar/src/shared/session-kernel.ts) · [Voyage](https://github.com/botiverse/oar/blob/v0.143.0/packages/oar/src/voyage.ts) · [Pi Durable](https://github.com/botiverse/oar/blob/v0.143.0/packages/oar/src/runtimes/pi-durable/session.ts) |
| Orca `60f0d458` | Orchestration DB 采用 WAL、增量回收和事务，复用初始化顺序及回滚防护。Terminal records 保存 PTY 运行态，daemon history 的长度帧携带输出、resize 和 clear，恢复按 PTY 分代与帧边界进行。 [Orchestration DB](https://github.com/stablyai/orca/blob/60f0d45851bd1ec1c630dc151082478f205988b6/src/main/runtime/orchestration/db/orchestration-db.ts) · [Terminal records](https://github.com/stablyai/orca/blob/60f0d45851bd1ec1c630dc151082478f205988b6/src/main/runtime/terminal/records/runtime-terminal-state-records.ts) · [History log](https://github.com/stablyai/orca/blob/60f0d45851bd1ec1c630dc151082478f205988b6/src/main/daemon/history/storage/terminal-history-log.ts) |
| T3 Code `6b02cbff` | SQLite 事件库使用序号分页和高水位，Effect PubSub 在提交后分发，回放期间暂存实时事件。Cube 使用自己的会话游标，在读取端通过同一个 SQLite 游标查询衔接回放和尾随，跨进程也走这条路径。 [事件存储](https://github.com/pingdotgg/t3code/blob/6b02cbff3a0cd9a0f2c97007562a1ce74fd35aa0/apps/server/src/persistence/OrchestrationEventStore.ts) · [回放和尾随](https://github.com/pingdotgg/t3code/blob/6b02cbff3a0cd9a0f2c97007562a1ce74fd35aa0/apps/server/src/orchestration-v2/LiveStreamBudget.ts) |

采用 `node:sqlite` WAL。每条 OAR 原始记录及其事件在同一事务提交，`body` 以 V8 格式存盘，保留可序列化的字段、字节和 `undefined`。同目录的 `.writer` SQLite 文件持有进程级写者锁，进程退出时由系统释放。TUI 从已授权的原生文件读取元数据，打开和观察到回合结束时记录 `{path, offset}`，偏移是当时的文件字节长度。 [Node V8 序列化](https://nodejs.org/api/v8.html#serialization-api) · [SQLite WAL](https://sqlite.org/wal.html)

- `cubeRuntimes()` 和 Cube Chat 默认启用 Hist，使用 `CUBE_HIST_PATH` 或 `${XDG_STATE_HOME:-~/.local/state}/cube/hist.sqlite`。默认库在进程内复用写者，同一库仍只允许一个写进程。`cubeRuntimes({ history: false })` 关闭 Hist，失去跨进程投递去重。传入自建 `history` 时由调用方负责 `close()`，其他进程可用 `openHist(path, { readOnly: true })` 查询。
- `runtime + nativeId` 标识历史，`entry.key.openId` 标识打开分段。历史游标从 1 开始跨分段递增，OAR 的 `seq` 原样保留。`read` 的 `from`、`to` 包含端点，最多返回 `limit` 条。`subscribe` 的 `fromCursor` 是已消费的游标，订阅从下一条开始。全量订阅中它作为已有会话的统一起点，新会话从 1 开始。需要不同续读位置时，各会话分别订阅。
- `subscribe` 根据持久化游标和保留水位发出明确缺口。`read` 返回留存且可解码的记录。`ttlMs` 默认 30 天，设为 `Infinity` 可停用。仅最后写入超过 TTL 且已解除挂接的会话会整体清理，保留会话摘要，`firstCursor = lastCursor + 1`。
- 挂接前的回放以 OAR 当时保留的记录为准，已被 OAR 缩减的字段会保留 OAR 的缩减标记。实时写入失败会发出 `CUBE_HIST_WRITE` 警告并停止该会话的采集，库中已提交的数据仍可查询。
- Cube Hist 5 项和 Cube 8 项模拟测试通过，覆盖原样回放、取消、并发多会话、只读跨进程尾随、TTL、显式缺口、重开续写及 SQLite 半截 WAL 帧恢复。SQLite 事务替代了 NDJSON 半行恢复。未运行真机。 [实现来源与追加 88](packages/cube-hist/PROVENANCE.md)
