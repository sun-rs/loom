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
