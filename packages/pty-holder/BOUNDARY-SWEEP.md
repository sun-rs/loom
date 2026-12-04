# CUBE-V2-FIX-4 PTY 边界清扫

以 `cube/v2-cleanup@5eda7513` 为清扫前基线。清单包含四包的上游目录、带来源头的搬迁件、来源表登记的复制件及 MIT 许可。每行使用包内路径。拆分或迁移的行保留原路径，并注明通用代码的现址。

## 边界

- 库接收调用方的命令、参数、`env` 和 `envToDelete`。产品专用启动配置、PATH shim、托管账户和 CLI 配置由调用方构造。Cube 自身的会话身份和 shell-ready 控制使用 `CUBE_PTY_*`。
- 工作树 ID 和启动命令暂存只引入实际需要的短契约。机器人请求卡、聊天和工作区应用模块随旧类型闭包整块删除。现有终端启动记录保留调用方参数、环境、可选恢复文件与代际信息。
- 保留终端 OSC、兼容端点派生及 v67/v68 PTY 帧语义。保留协议和端点上的历史拼写，包括 Windows 命名管道、启动握手域和旧 shell 就绪标记。
- 门禁同扫源码、清单和 `dist/service.js`，匹配 Orca 专用环境前缀、Teams 和 CLI、bot 请求、产品中继及明确的编排标识。通用的线程 worker、终端事件 dispatch 和 shell PATH 可通过。

## 统计

| 包 | 基线复制件 | 通用 | 已拆 | 已删 | 清扫后复制件 |
| --- | ---: | ---: | ---: | ---: | ---: |
| `pty-holder` | 948 | 322 | 52 | 574 | 374 |
| `pty-holder-protocol` | 127 | 77 | 20 | 30 | 97 |
| `pty-holder-write` | 56 | 50 | 5 | 1 | 55 |
| `pty-holder-mirror` | 85 | 82 | 2 | 1 | 84 |
| 合计 | 1216 | 531 | 79 | 606 | 610 |

统计不含四份保留的 MIT 许可。按 holder 的两个入口、共享契约和写入入口、mirror CLI、测试夹具与其余仓内调用方，复查静态导入、类型导入、再导出和字面量动态引用。

## 验证

- 在隔离源码副本运行 `./scripts/upstream-follow.sh --test-only`，15 组 926 项通过。包括审批撤票、Claude 和 agy 的长粘贴背压、mirror v67/v68、重复请求结算和独立会话。
- 独立 Cube 与 Orch 项目各自通过包名导入及严格 TypeScript 编译。两者均使用 TypeScript 5.9.3、NodeNext、`strict`、`allowJs=false`、`skipLibCheck=false` 和 Node 24 类型。
- 任意一处重放机器人卡片、Teams 启动命令或团队环境标识，源码和产物门禁分别拦截。通用 worker、事件 dispatch 和 PATH 对照通过。旧机器人卡片模块导入失败。Teams 命令不再被识别为 TUI，团队标识不改变 PATH，调用方直接提供的 PATH 正常传递。
- agy 合成审批的识别只返回布尔值，草稿读取只返回 `{"kind":"blocked"}`，合成敏感标记未出现在结果中。回归使用本地夹具和模拟 provider，Windows、WSL 和真实 provider 未运行。

## 逐文件分类

### `pty-holder`

| 基线路径 | 分类 | 理由 |
| --- | --- | --- |
| `LICENSE` | 通用 | 上游 MIT 许可。 |
| `emulation/conpty-reflow-viewport.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `emulation/headless-emulator-modes.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `emulation/headless-emulator.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `emulation/headless-osc-link-ranges.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `emulation/headless-terminal-rows.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `emulation/osc7-file-uri.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `emulation/osc7-uri-extraction.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `emulation/startup-device-attributes-responder.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `emulation/terminal-frame-restore-sequences.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `emulation/terminal-mode-rehydrate-sequences.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `emulation/terminal-osc-cwd-title-scanner.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `emulation/terminal-screen-projection.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `emulation/terminal-snapshot-ansi-buffers.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `emulation/terminal-view-attribute-responder.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `emulation/xterm-env-polyfill.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `endpoint/identity/daemon-endpoint-incarnation.ts` | 通用 | PTY 端点认证、登记或进程代际识别。 |
| `endpoint/identity/daemon-incarnation-evidence-types.ts` | 通用 | PTY 端点认证、登记或进程代际识别。 |
| `endpoint/identity/daemon-pid-file-parse.ts` | 通用 | PTY 端点认证、登记或进程代际识别。 |
| `endpoint/identity/daemon-ready-identity.ts` | 已拆 | 保持进程代际校验，改用独立的 Linux 身份模块。 |
| `endpoint/publication/daemon-endpoint-lifecycle.ts` | 通用 | PTY 端点认证、登记或进程代际识别。 |
| `endpoint/publication/daemon-endpoint-ownership.ts` | 通用 | PTY 端点认证、登记或进程代际识别。 |
| `health/daemon-async-io-probe.ts` | 通用 | PTY holder 探活和 I/O 自检。 |
| `health/daemon-health-identity.ts` | 通用 | PTY holder 探活和 I/O 自检。 |
| `health/daemon-health-requests.ts` | 通用 | PTY holder 探活和 I/O 自检。 |
| `health/daemon-health.ts` | 已拆 | 保留独立 holder 健康检查与通用状态，移除 provider 中继和远程管理类型。 |
| `history/seed-transfer/terminal-history-seed-chunks.ts` | 通用 | PTY 历史记录、快照读写与恢复。 |
| `history/seed-transfer/terminal-history-seed-transfer-registry.ts` | 通用 | PTY 历史记录、快照读写与恢复。 |
| `history/storage/terminal-history-file-limits.ts` | 通用 | PTY 历史记录、快照读写与恢复。 |
| `launch/daemon-command-arguments.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `launch/daemon-endpoint-adoption.ts` | 通用 | PTY 端点认证、登记或进程代际识别。 |
| `launch/daemon-launched-child-spawn.ts` | 已拆 | 保留通用 PTY 行为，移除 Orca 产品配置或改用 holder 内部环境名。 |
| `launch/daemon-launched-child.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `launch/daemon-out-of-process-launcher.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `launch/daemon-protocol-cleanup.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `launch/daemon-recovery-budget.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `launch/daemon-replacement-preflight.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `launch/daemon-respawn-throttle.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `launch/daemon-spawner.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `managed/orca/adopted-transcript-source.ts` | 通用 | 本地 provider hook 和 TUI 会话证据解析。 |
| `managed/orca/agent-hook-spool.ts` | 通用 | 本地 provider hook 和 TUI 会话证据解析。 |
| `managed/orca/agent-lead-status-fold.ts` | 通用 | TUI 前台识别、参数、标题或状态协议。 |
| `managed/orca/agent-state-rule-matchers.ts` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `managed/orca/agy-hook-events.ts` | 通用 | 本地 provider hook 和 TUI 会话证据解析。 |
| `managed/orca/antigravity-brain-paths.ts` | 通用 | 本地 provider hook 和 TUI 会话证据解析。 |
| `managed/orca/antigravity-event-rules.ts` | 通用 | 本地 provider hook 和 TUI 会话证据解析。 |
| `managed/orca/antigravity-events.ts` | 通用 | 本地 provider hook 和 TUI 会话证据解析。 |
| `managed/orca/antigravity-tool-fields.ts` | 通用 | 本地 provider hook 和 TUI 会话证据解析。 |
| `managed/orca/antigravity.json` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `managed/orca/claude-managed-hook-events.ts` | 通用 | 本地 provider hook 和 TUI 会话证据解析。 |
| `managed/orca/claude-project-dir-encoding.ts` | 通用 | 本地 provider hook 和 TUI 会话证据解析。 |
| `managed/orca/hook-config-schema.ts` | 通用 | 本地 provider hook 和 TUI 会话证据解析。 |
| `managed/orca/hook-stdin-contract.ts` | 已拆 | 保留 provider hook 的本地 spool 和输入排空，移除 Orca 标签、工作树及部署元数据。 |
| `managed/orca/hooks-json-bundle.ts` | 通用 | 本地 provider hook 和 TUI 会话证据解析。 |
| `managed/orca/interactive-tool.ts` | 通用 | 本地 provider hook 和 TUI 会话证据解析。 |
| `managed/orca/posix-hook-command.ts` | 已拆 | 保留通用 PTY 行为，移除 Orca 产品配置或改用 holder 内部环境名。 |
| `managed/orca/tool-input-preview.ts` | 通用 | 本地 provider hook 和 TUI 会话证据解析。 |
| `observability/daemon-file-log.ts` | 通用 | 本地 PTY 诊断、有界留痕或数据脱敏。 |
| `observability/daemon-listener-registry.ts` | 通用 | 本地 PTY 诊断、有界留痕或数据脱敏。 |
| `observability/session-exit-log-fields.ts` | 通用 | 本地 PTY 诊断、有界留痕或数据脱敏。 |
| `permissions/directory-enumeration-probe.ts` | 通用 | PTY 运行使用的文件、并发、字段验证、文本或非交互命令辅助。 |
| `process-scopes/daemon-cgroup-scope.ts` | 已拆 | 仅保留通用 systemd 用户总线环境解析，移除旧桌面 scope 识别和迁移。 |
| `process-scopes/daemon-rttime-limit.ts` | 已拆 | 保留通用 PTY 行为，移除 Orca 产品配置或改用 holder 内部环境名。 |
| `process-scopes/daemon-user-manager-lifetime.ts` | 已删 | 桌面显示、健康报告、远程部署或非 PTY provider 服务及其辅助件。 |
| `process-scopes/terminal-memory-limits.ts` | 已拆 | 保留通用 PTY 行为，移除 Orca 产品配置或改用 holder 内部环境名。 |
| `process-scopes/terminal-scopes-runtime.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `process-scopes/terminal-scopes.ts` | 已拆 | 保留通用 PTY 行为，移除 Orca 产品配置或改用 holder 内部环境名。 |
| `providers/adapter/daemon-pty-provider-sequence.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `providers/routing/daemon-legacy-adapters.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `pty-subprocess/daemon-pty-physical-owner.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `pty-subprocess/foreground-fallback-process.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `pty-subprocess/foreground-process-tracker.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `pty-subprocess/native-pty-spawn.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `pty-subprocess/pre-listener-events.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `pty-subprocess/pty-foreground-tracker-types.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `pty-subprocess/pty-shell-foreground-confirmation.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `pty-subprocess/pty-subprocess.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `pty-subprocess/shell-launch-plan.ts` | 已拆 | 保留调用方启动参数、shell 选择和就绪流程，移除应用包装配置。 |
| `pty-subprocess/spawn-environment.ts` | 已拆 | 保留调用方 env/envToDelete、PATH 平台规范与会话隔离，移除团队 shim、AppImage 和应用环境恢复。 |
| `pty-subprocess/spawn-file-child-processes.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `pty-subprocess/spawn-file-foreground-process.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `pty-subprocess/spawn-preflight.ts` | 已拆 | 保留通用 PTY 行为，移除 Orca 产品配置或改用 holder 内部环境名。 |
| `pty-subprocess/subprocess-handle.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `server/daemon-client-connections.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `server/daemon-client-frame-guards.ts` | 已拆 | 保留 PTY 请求和控制／流连接校验，移除工具中继字段。 |
| `server/daemon-control-request.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `server/daemon-hello-fence.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `server/daemon-pty-spawn-preparations.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `server/daemon-request-router.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `server/daemon-server-lifecycle.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `server/daemon-server-options.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `server/daemon-server.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `server/daemon-session-attachments.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `server/daemon-session-streams.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `server/daemon-shutdown-requests.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `server/daemon-terminal-admission.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `server/daemon-terminal-kill.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `sessions/daemon-session-scrollback-window.ts` | 已拆 | 保留通用 PTY 行为，移除 Orca 产品配置或改用 holder 内部环境名。 |
| `sessions/immediate-kill-reply-budget.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `sessions/session-focus-report.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `sessions/session-initial-output.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `sessions/session-input-path.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `sessions/session-launch-note.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `sessions/session-options.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `sessions/session-output-pipeline.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `sessions/session-output-plane.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `sessions/session-powershell-prompt-repaint.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `sessions/session-process-inspection.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `sessions/session-producer-pause.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `sessions/session-repaint-nudge.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `sessions/session-shell-ready-barrier.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `sessions/session-subprocess-handle.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `sessions/session-termination-controller.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `sessions/session.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `sessions/terminal-descendant-shutdown.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `shell-readiness/daemon-bash-shell-ready-rcfile.ts` | 已拆 | 保留 Bash 启动、readline、OSC 7/133 和就绪检测，移除团队 PATH 与应用级配置恢复。 |
| `shell-readiness/daemon-shell-ready-marker.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `shell-readiness/daemon-shell-ready-wrapper-fileset.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `shell-readiness/daemon-zsh-shell-ready-wrapper-spec.ts` | 已拆 | 保留 shell wrapper 的就绪和标记规格，移除产品 PATH、托管账号和目录恢复规格。 |
| `shell-readiness/post-ready-flush-gate.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `shell-readiness/shell-ready.ts` | 已拆 | 保留多 shell 可用检测和就绪包装，移除 fish 产品启动预检和配置恢复。 |
| `shell-readiness/terminal-armed-input-modes.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `shell-readiness/terminal-shell-clean-exit-confirmation.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `shell-readiness/terminal-shell-lifecycle-scanner.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `shell-readiness/terminal-shell-prompt-phase.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `shell-readiness/terminal-shell-recovery-barrier.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `terminal-host/terminal-attach-cancellation.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `terminal-host/terminal-creation-work.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `terminal-host/terminal-host-agent-session-claim.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `terminal-host/terminal-host-agent-session-generations.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `terminal-host/terminal-host-create-contract.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `terminal-host/terminal-host-disposal.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `terminal-host/terminal-host-options.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `terminal-host/terminal-host-producer-flow.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `terminal-host/terminal-host-returned-process.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `terminal-host/terminal-host-session-access.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `terminal-host/terminal-host-session-create.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `terminal-host/terminal-host-session-cwd.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `terminal-host/terminal-host-session-exit.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `terminal-host/terminal-host-session-inspection-operations.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `terminal-host/terminal-host-session-listing.ts` | 已拆 | 保留通用 PTY 行为，移除 Orca 产品配置或改用 holder 内部环境名。 |
| `terminal-host/terminal-host-session-process.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `terminal-host/terminal-host-session-publish.ts` | 已拆 | 保留 PTY 创建、启动命令和输出发布，启动环境由调用方提供。 |
| `terminal-host/terminal-host-session-shutdown.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `terminal-host/terminal-host-tombstones.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `terminal-host/terminal-host.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `terminal-host/terminal-session-teardown.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `transport/stream/daemon-stream-backlog-probe.ts` | 已拆 | 保留通用 PTY 行为，移除 Orca 产品配置或改用 holder 内部环境名。 |
| `transport/stream/daemon-stream-backpressure.ts` | 通用 | PTY 控制连接、双向流分帧及限流。 |
| `transport/stream/daemon-stream-data-batch.ts` | 通用 | PTY 控制连接、双向流分帧及限流。 |
| `transport/stream/daemon-stream-data-batcher-options.ts` | 通用 | PTY 控制连接、双向流分帧及限流。 |
| `transport/stream/daemon-stream-data-batcher.ts` | 已拆 | 保留通用 PTY 行为，移除 Orca 产品配置或改用 holder 内部环境名。 |
| `transport/stream/daemon-stream-data-entry.ts` | 通用 | PTY 控制连接、双向流分帧及限流。 |
| `transport/stream/daemon-stream-droppable-membership.ts` | 通用 | PTY 控制连接、双向流分帧及限流。 |
| `transport/stream/daemon-stream-entry-accounting.ts` | 通用 | PTY 控制连接、双向流分帧及限流。 |
| `transport/stream/daemon-stream-held-refill.ts` | 通用 | PTY 控制连接、双向流分帧及限流。 |
| `transport/stream/daemon-stream-keep-tail-drop.ts` | 通用 | PTY 控制连接、双向流分帧及限流。 |
| `transport/stream/daemon-stream-paused-deliveries.ts` | 通用 | PTY 控制连接、双向流分帧及限流。 |
| `upstream/src/main/agent-hooks/installation/locking/managed-hook-owner-identity.ts` | 已拆 | 现为 `endpoint/identity/daemon-linux-process-identity.ts`。提取 Linux 启动 tick 与 boot ID 读取，移除产品 hook 安装锁、主机 token 和 SSH 身份。 |
| `upstream/src/main/crash-reporting/breadcrumbs/crash-breadcrumb-store.ts` | 已拆 | 保留 PTY 进程诊断的有界留痕，移除桌面 renderer 内存事件。 |
| `upstream/src/main/crash-reporting/breadcrumbs/durable-crash-breadcrumb.ts` | 通用 | 本地 PTY 诊断、有界留痕或数据脱敏。 |
| `upstream/src/main/crash-reporting/process-exits/main-process-lifecycle-identity.ts` | 通用 | 本地 PTY 诊断、有界留痕或数据脱敏。 |
| `upstream/src/main/crash-reporting/process-exits/self-initiated-tree-kill-log.ts` | 通用 | 本地 PTY 诊断、有界留痕或数据脱敏。 |
| `upstream/src/main/observability/bounded-log-file-writer.ts` | 通用 | 本地 PTY 诊断、有界留痕或数据脱敏。 |
| `upstream/src/main/observability/tracer.ts` | 通用 | 本地 PTY 诊断、有界留痕或数据脱敏。 |
| `upstream/src/main/opencode/status-hooks/legacy-shared-config-dir.ts` | 已删 | 产品 shell、环境覆盖、账户 shim、安装产物或为这些路径服务的辅助件。 |
| `upstream/src/main/orcad/native-runtime/node-pty-spawn-helper.ts` | 已删 | 桌面显示、健康报告、远程部署或非 PTY provider 服务及其辅助件。 |
| `upstream/src/main/providers/foreground/agent-process-batch.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `upstream/src/main/providers/foreground/agent-process.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `upstream/src/main/providers/foreground/context-paths.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `upstream/src/main/providers/foreground/pty-confirmation.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `upstream/src/main/providers/foreground/remote-evidence.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `upstream/src/main/providers/foreground/windows/agent-process.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `upstream/src/main/providers/foreground/windows/cached-agent-revalidation.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `upstream/src/main/providers/foreground/windows/console-attached-processes.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `upstream/src/main/providers/foreground/windows/context-path-match.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `upstream/src/main/providers/foreground/windows/process-rows.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `upstream/src/main/providers/foreground/windows/pty-job-membership.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `upstream/src/main/providers/foreground/windows/shell-alone-in-job.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `upstream/src/main/providers/local-pty/local-pty-executable-spawn.ts` | 已拆 | 保留 Node PTY 的 Unix shell 解析和标准 spawn-helper 查找，移除 Orca 原生打包目录和未使用的应用启动入口。 |
| `upstream/src/main/providers/pty/spawn-result.ts` | 已拆 | 保留 PTY 与前台 owner 结果，移除产品聊天恢复、OpenCode 探测和 release 登记字段。 |
| `upstream/src/main/providers/shell-launch/macos/login-session-pty-probe.ts` | 已拆 | 保留通用 PTY 行为，移除 Orca 产品配置或改用 holder 内部环境名。 |
| `upstream/src/main/providers/shell-launch/macos/tcc-login-shell.ts` | 已拆 | 保留通用 PTY 行为，移除 Orca 产品配置或改用 holder 内部环境名。 |
| `upstream/src/main/providers/working-directory/default-cwd.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `upstream/src/main/providers/working-directory/path-safety.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `upstream/src/main/providers/working-directory/process-cwd.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `upstream/src/main/providers/working-directory/validation.ts` | 已拆 | 保留通用 PTY 行为，移除 Orca 产品配置或改用 holder 内部环境名。 |
| `upstream/src/main/pty/environment/windows-path-segment-merge.ts` | 已删 | 产品安装、配置恢复或路径合并的辅助件。 |
| `upstream/src/main/pty/history/fish-history-session.ts` | 已删 | 产品 shell、环境覆盖、账户 shim、安装产物或为这些路径服务的辅助件。 |
| `upstream/src/main/pty/history/worktree-history-file-path.ts` | 已删 | 产品 shell、环境覆盖、账户 shim、安装产物或为这些路径服务的辅助件。 |
| `upstream/src/main/pty/process-retirement/idle-pty-teardown-refusal.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/main/pty/process-retirement/node-pty-master-fd-retirement.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/main/pty/process-retirement/node-pty-pts-name.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/main/pty/process-retirement/pending-pty-group-sweep.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/main/pty/process-retirement/posix-pty-foreground-group.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/main/pty/process-retirement/posix-pty-process-groups.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/main/pty/process-retirement/posix-pty-process-table.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/main/pty/process-retirement/pty-descendant-exit-verification.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/main/pty/process-retirement/pty-descendant-fresh-table.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/main/pty/process-retirement/pty-descendant-termination.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/main/pty/process-retirement/pty-master-foreground-observation.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/main/pty/process-retirement/pty-process-table-parser.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/main/pty/process-retirement/pty-shell-job-preservation.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/main/pty/process-retirement/terminal-process-rows.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/main/pty/shell-startup/appimage-terminal-env.ts` | 已删 | 产品 shell、环境覆盖、账户 shim、安装产物或为这些路径服务的辅助件。 |
| `upstream/src/main/pty/shell-startup/bash-prompt-command-composition.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `upstream/src/main/pty/shell-startup/build-mode-env.ts` | 已拆 | 保留通用 NODE_ENV 清理，移除桌面布局 owner 配置。 |
| `upstream/src/main/pty/shell-startup/chromium-crashpad-pipe-env.ts` | 已删 | 产品 shell、环境覆盖、账户 shim、安装产物或为这些路径服务的辅助件。 |
| `upstream/src/main/pty/shell-startup/chromium-session-bus-env.ts` | 已删 | 产品 shell、环境覆盖、账户 shim、安装产物或为这些路径服务的辅助件。 |
| `upstream/src/main/pty/shell-startup/conda-activation-env.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `upstream/src/main/pty/shell-startup/fish-xdg-data-dirs-handoff.ts` | 已拆 | 保留一次性的 XDG handoff 与 OSC 工作目录报告，移除托管账号和 agent shim。 |
| `upstream/src/main/pty/shell-startup/git-bash.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `upstream/src/main/pty/shell-startup/inherited-tmux-env.ts` | 已删 | 产品 shell、环境覆盖、账户 shim、安装产物或为这些路径服务的辅助件。 |
| `upstream/src/main/pty/shell-startup/legacy-terminal-posix-tombstone.ts` | 已删 | 产品 shell、环境覆盖、账户 shim、安装产物或为这些路径服务的辅助件。 |
| `upstream/src/main/pty/shell-startup/legacy-terminal-shim-dir.ts` | 已删 | 产品 shell、环境覆盖、账户 shim、安装产物或为这些路径服务的辅助件。 |
| `upstream/src/main/pty/shell-startup/legacy-terminal-windows-tombstone.ts` | 已删 | 产品 shell、环境覆盖、账户 shim、安装产物或为这些路径服务的辅助件。 |
| `upstream/src/main/pty/shell-startup/omp-shell-wrapper.ts` | 已删 | 产品 shell、环境覆盖、账户 shim、安装产物或为这些路径服务的辅助件。 |
| `upstream/src/main/pty/shell-startup/pi-process-owner-env.ts` | 已删 | 产品 shell、环境覆盖、账户 shim、安装产物或为这些路径服务的辅助件。 |
| `upstream/src/main/pty/shell-startup/posix-shell-startup-command.ts` | 已拆 | 保留通用 PTY 行为，移除 Orca 产品配置或改用 holder 内部环境名。 |
| `upstream/src/main/pty/shell-startup/powershell-osc133-bootstrap.ts` | 已拆 | 保留 PowerShell OSC 7/133、UTF-8 和按键适配，移除托管 CLI/账号环境恢复。 |
| `upstream/src/main/pty/shell-startup/shell-cwd-report.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `upstream/src/main/pty/shell-startup/shell-ready-marker-scanner.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `upstream/src/main/pty/shell-startup/shell-startup-features.ts` | 已拆 | 保留终端就绪、历史和生命周期标记选择，移除产品 overlay 环境。 |
| `upstream/src/main/pty/shell-startup/shell-startup-identity-scanner.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `upstream/src/main/pty/shell-startup/shell-startup-output-scanner.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `upstream/src/main/pty/shell-startup/shell-startup-prompt-suppression-env.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `upstream/src/main/pty/shell-startup/shell-templates.ts` | 已拆 | 保留通用 PTY 行为，移除 Orca 产品配置或改用 holder 内部环境名。 |
| `upstream/src/main/pty/shell-startup/shell-wrapper-content-address.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `upstream/src/main/pty/shell-startup/shell-wrapper-file-writer.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `upstream/src/main/pty/shell-startup/terminal-color-env.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `upstream/src/main/pty/shell-startup/zsh-deferred-startup-line-init.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `upstream/src/main/pty/shell-startup/zsh-startup-wrapper-builder.ts` | 已拆 | 保留就绪、目录和 OSC 生命周期脚本，移除团队 PATH 与应用配置恢复。 |
| `upstream/src/main/pty/shell-startup/zsh-wrapper-dir-ownership.ts` | 已拆 | 保留通用 PTY 行为，移除 Orca 产品配置或改用 holder 内部环境名。 |
| `upstream/src/main/runtime/rpc/core.ts` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/main/runtime/rpc/methods/terminal/terminal-input-delivery.ts` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/main/runtime/rpc/methods/terminal/terminal-send-method.ts` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/main/runtime/rpc/methods/terminal/terminal-send-pre-wake-refusal.ts` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/main/runtime/terminal/input/terminal-agent-prompt-guards.ts` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/main/runtime/terminal/input/terminal-agent-prompt.ts` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/main/runtime/terminal/input/terminal-agent-status-and-submission.ts` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/main/startup/linux-runtime/linux-rttime-limit.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/main/windows/bundled-conpty-fallback.ts` | 已删 | 桌面显示、健康报告、远程部署或非 PTY provider 服务及其辅助件。 |
| `upstream/src/main/windows/conpty-spawn-time.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/main/windows/windows-command-line-recovery-health.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/main/windows/windows-job-object.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/main/windows/windows-process-identity-rows.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/main/windows/windows-process-table-cim-scan.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/main/windows/windows-process-table-timeout-error.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/main/windows/windows-process-table.ts` | 已拆 | 保留 Windows 进程表、可选 native addon 和 CIM 回退，移除 Orca 发行目录依赖。 |
| `upstream/src/main/windows/windows-pty-job.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/main/wsl/execution/wsl-exe-process.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/main/wsl/execution/wsl-interop-spawn-directory.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/main/wsl/execution/wsl-managed-cli-path-restore.ts` | 已删 | Orca 专用 CLI、Teams 启动及 shim。 |
| `upstream/src/main/wsl/filesystem/unc-path-access.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/main/wsl/filesystem/wsl-directory-probe-command.ts` | 已拆 | 保留通用 PTY 行为，移除 Orca 产品配置或改用 holder 内部环境名。 |
| `upstream/src/packages/process-host/src/bounded-output-sink.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/packages/process-host/src/child-termination-reporter.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/packages/process-host/src/fork-process.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/packages/process-host/src/growing-byte-buffer.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/packages/process-host/src/native-executable-resolution.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/packages/process-host/src/native-process-spawn.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/packages/process-host/src/posix-group-termination.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/packages/process-host/src/process-spec.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/packages/process-host/src/process-tree-kill-gate.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/packages/process-host/src/process-tree-termination.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/packages/process-host/src/run-process-sync.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/packages/process-host/src/run-process.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/packages/process-host/src/spawn-observer.ts` | 已拆 | 保留通用 PTY 行为，移除 Orca 产品配置或改用 holder 内部环境名。 |
| `upstream/src/packages/process-host/src/spawn-process.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/packages/process-host/src/spawn-resolution.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/packages/process-host/src/windows-cmd-shim-resolution.ts` | 已拆 | 保留通用 PTY 行为，移除 Orca 产品配置或改用 holder 内部环境名。 |
| `upstream/src/packages/process-host/src/windows-command-line.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/packages/process-host/src/windows-path-executable.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/packages/process-host/src/windows-system-binary.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/packages/process-host/src/windows-tree-kill.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/packages/process-host/src/wsl-distro-allowlist.ts` | 已拆 | 保留通用 PTY 行为，移除 Orca 产品配置或改用 holder 内部环境名。 |
| `upstream/src/packages/process-host/src/wsl-not-installed-latch.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/shared/agent-accounts/antigravity/antigravity-account-switch-settings.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-accounts/antigravity/antigravity-chat-auth-config.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-accounts/claude/claude-account-switch-settings.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-accounts/claude/claude-profile-routing.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-accounts/codex/codex-selection-lane.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-accounts/host-account-sign-in-types.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-accounts/managed-account-display-names.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-accounts/managed-account-types.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-accounts/usage-credentials/zcode-plan-sites.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-hook-listener/configuration/agent-hook-consent.ts` | 已删 | 产品安装、配置恢复或路径合并的辅助件。 |
| `upstream/src/shared/agent-hook-listener/configuration/agent-hook-types.ts` | 已删 | 产品安装、配置恢复或路径合并的辅助件。 |
| `upstream/src/shared/agent-hook-listener/providers/claude/claude-hook-plugin.ts` | 已删 | 产品安装、配置恢复或路径合并的辅助件。 |
| `upstream/src/shared/agent-hook-listener/providers/claude/view/claude-agent-view.ts` | 已删 | Claude hook 的桌面状态投影随原应用链路删除。 |
| `upstream/src/shared/agent-hook-listener/transport/agent-hook-scrub-safe-env.ts` | 已拆 | 保留通用 PTY 行为，移除 Orca 产品配置或改用 holder 内部环境名。 |
| `upstream/src/shared/agent-journal-orca-card-items.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-launch/catalog/agent-cli-installation-problem.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-launch/catalog/tui-agent-display-names.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-launch/catalog/tui-agent-selection.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-launch/choices/agent-choice-args-analysis.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-launch/choices/agent-choice-args.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-launch/choices/agent-choice-cli-apply.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-launch/choices/agent-choice-layers.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-launch/choices/agent-choice-reconciliation.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-launch/choices/agent-choice-settings.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-launch/choices/agent-launch-choices.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-launch/choices/agent-launch-profile.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-launch/choices/structured-native-chat-launch-route.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-launch/choices/tui-agent-launch-defaults.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-launch/contracts/agent-launch-intent.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-launch/contracts/agent-launch-surface.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-launch/contracts/workspace-launch-kind.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-launch/environment/managed-data-account-environment.ts` | 已删 | 产品 shell、环境覆盖、账户 shim、安装产物或为这些路径服务的辅助件。 |
| `upstream/src/shared/agent-launch/installation/agent-cli-update.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-launch/permissions/agent-chat-permission-mode-option-id.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-launch/permissions/agent-chat-permission-mode.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-launch/permissions/agent-chat-permission-support.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-launch/permissions/agent-permission-args.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-launch/permissions/agent-permission-env.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-launch/permissions/agent-workspace-trust-decision.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-launch/permissions/copilot-launch-option-names.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-launch/permissions/grok-launch-option-names.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-launch/permissions/tui-agent-permission-choice.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-launch/permissions/tui-agent-permissions.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-launch/startup/agent-command-line-intent.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-launch/startup/agent-command-plan.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-launch/startup/agent-command-setup-prefix.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-launch/startup/agent-draft-platform-limit.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-launch/startup/agent-executable-args.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-launch/startup/agent-overlay-env.ts` | 已删 | 产品 shell、环境覆盖、账户 shim、安装产物或为这些路径服务的辅助件。 |
| `upstream/src/shared/agent-launch/startup/agent-resume-launch-command.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-launch/startup/agent-startup-update-prompt.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-launch/startup/argv-prompt-separator.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-launch/startup/automation-extra-agent-args.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-launch/startup/claude-agent-teams-tmux-compat.ts` | 已删 | Orca 专用 CLI、Teams 启动及 shim。 |
| `upstream/src/shared/agent-launch/startup/codex-cli-installation.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-launch/startup/flag-prompt-startup.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-launch/startup/hermes-startup-query.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-launch/startup/opencode-cli-version.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-launch/startup/opencode-startup-prompt.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-launch/startup/setup-runner-command.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-launch/startup/startup-line-prompt-carry.ts` | 已拆 | 仅保留暂存命令所需的行长度上限与控制字节检测。 |
| `upstream/src/shared/agent-launch/startup/tui-agent-launch-command-override.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-launch/startup/tui-agent-launch-command.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-launch/startup/tui-agent-startup.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/agent-session-attachments.ts` | 已删 | 应用的聊天、状态投影、命令菜单或持久会话模型。 |
| `upstream/src/shared/agent-session/agent-session-model-catalog-wire.ts` | 已删 | 应用的聊天、状态投影、命令菜单或持久会话模型。 |
| `upstream/src/shared/agent-session/agent-session-wire.ts` | 已删 | 应用的聊天、状态投影、命令菜单或持久会话模型。 |
| `upstream/src/shared/agent-session/background-tasks/agent-session-background-task-child-views-capability.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/background-tasks/agent-session-background-task-wire.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/background-tasks/agent-session-command-details.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/capabilities/agent-session-runtime-capabilities.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/capabilities/structured-agent-session-surface-capabilities.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/chat-deletion/orca-chat-delete.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/conversation-context/agent-session-compaction.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/conversation-context/agent-session-context-clear.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/conversation-context/agent-session-context-usage-schema.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/conversation-context/agent-session-context-usage.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/conversation-context/agent-session-conversation-command.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/conversation-context/agent-session-provider-context.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/conversation-naming/agent-session-chat-label.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/conversation-naming/agent-session-conversation-name.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/conversation-naming/agent-session-fork-name.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/failures/agent-session-argument-problem.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/failures/agent-session-attachment-failure-words.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/failures/agent-session-availability-sentences.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/failures/agent-session-availability.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/failures/agent-session-command-refusal-words.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/failures/agent-session-expired-attachments.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/failures/agent-session-failure-copy.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/failures/agent-session-failure-details.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/failures/agent-session-failure-fact-schema.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/failures/agent-session-failure-quoted-detail.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/failures/agent-session-failure-words.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/failures/agent-session-failure.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/failures/agent-session-legacy-refusal-fields.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/failures/agent-session-model-failure-words.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/failures/agent-session-provider-retry-words.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/failures/agent-session-refusal-details.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/failures/agent-session-request-timeout.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/failures/agent-session-setup-refusal-words.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/failures/agent-session-start-refusal-resumable.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/failures/agent-session-usage-limit-words.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/failures/agent-session-usage-limit.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/failures/agent-session-wire-refusals.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/failures/agent-session-write-failure.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/identity/orca-session-address-prefix.ts` | 已删 | 应用的聊天、状态投影、命令菜单或持久会话模型。 |
| `upstream/src/shared/agent-session/identity/orca-session-address.ts` | 已删 | 应用的聊天、状态投影、命令菜单或持久会话模型。 |
| `upstream/src/shared/agent-session/journal/agent-journal-bot-message-fields.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/agent-session/journal/agent-journal-creation-facts.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/journal/agent-journal-status-item-fields.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/journal/agent-journal-tool-call-lifecycle.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/journal/agent-journal-turn-lifecycle.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/journal/agent-journal-typed-by.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/journal/agent-session-harness-switch-schema.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/journal/agent-session-journal-approval-subject-schema.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/journal/agent-session-journal-approval-subject.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/journal/agent-session-journal-bot-item-schemas.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/agent-session/journal/agent-session-journal-bounded-payload-schema.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/journal/agent-session-journal-identity.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/journal/agent-session-journal-item-key.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/journal/agent-session-journal-open-union.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/journal/agent-session-journal-position.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/journal/agent-session-journal-producer.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/journal/agent-session-journal-schemas.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/journal/agent-session-journal-subagent-schema.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/journal/agent-session-journal-thread-goal-schema.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/journal/agent-session-journal-turn-scope.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/journal/agent-session-journal-types.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/journal/agent-session-message-source.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/journal/agent-session-turn-notice.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/journal/journal-connector-reply.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/agent-session/journal/provider-timeline-item-key.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/lifecycle/accounts/agent-session-account-home.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/lifecycle/agent-session-record.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/lifecycle/agent-session-run-placement.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/lifecycle/launch/agent-session-setup-commands.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/lifecycle/launch/agent-session-sign-in-override.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/lifecycle/leases/agent-session-death-evidence.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/lifecycle/leases/agent-session-legacy-handoff-lease.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/lifecycle/leases/claimed-agent-pty-owner-snapshot.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `upstream/src/shared/agent-session/lifecycle/leases/claimed-agent-pty-owner.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `upstream/src/shared/agent-session/lifecycle/operations/agent-session-create-capabilities.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-replacement.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/lifecycle/records/agent-session-forked-from.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/lifecycle/records/agent-session-last-turn.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/lifecycle/records/agent-session-launch-args.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/lifecycle/records/agent-session-stored-agent.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/lifecycle/records/agent-session-turn-record.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/lifecycle/resume/agent-session-resume-runtime-capabilities.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/lifecycle/rewind/agent-session-rewind-reasons.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/lifecycle/rewind/agent-session-rewind.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/lifecycle/stopping/agent-session-continue-interrupted-capability.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/lifecycle/stopping/agent-session-orca-stop.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/lifecycle/stopping/agent-session-stop-capabilities.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/lifecycle/stopping/agent-session-stop-row-identity.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/lifecycle/stopping/agent-session-usage-limit-continue-wire.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/lifecycle/stopping/agent-session-usage-limit-continue.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/lifecycle/stopping/agent-session-workspace-sleep.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/options/agent-session-option-catalog.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/options/catalog-providers/agent-session-option-catalog-antigravity.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/options/catalog-providers/agent-session-option-catalog-claude-codex.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/options/catalog-providers/agent-session-option-catalog-codebuddy.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/options/catalog-providers/agent-session-option-catalog-copilot.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/options/catalog-providers/agent-session-option-catalog-cursor.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/options/catalog-providers/agent-session-option-catalog-dsh.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/options/catalog-providers/agent-session-option-catalog-grok.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/options/catalog-providers/agent-session-option-catalog-muse.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/options/catalog-providers/agent-session-option-catalog-omp.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/options/catalog-providers/agent-session-option-catalog-opencode.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/options/catalog-providers/agent-session-option-catalog-pi.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/options/catalog-providers/agent-session-option-catalog-types.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/options/launch/agent-session-option-launch.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/options/model-catalog/agent-model-catalog-ownership.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/options/model-catalog/agent-session-model-option.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/options/model-catalog/claude-model-list-probe.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/options/model-catalog/grok-model-list-probe.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/options/model-catalog/model-id-label.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/options/model-catalog/omp-model-list-probe.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/options/permissions/agent-session-permission-modes-capability.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/options/permissions/agent-session-status-permission-fields.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/options/protocol/agent-session-execution-options.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/options/reconciliation/structured-agent-session-effective-effort.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/options/selection/structured-agent-session-option-codec.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/requests/agent-session-current-requests-capability.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/requests/agent-session-current-requests-wire.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/requests/agent-session-current-work-wire.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/requests/agent-session-queued-message-wire.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/requests/agent-session-queued-submission.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/requests/prompts/agent-session-approval-tool.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/requests/prompts/agent-session-question-answer.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/requests/structured-agent-session-assistant-prose.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/requests/structured-agent-session-command-entry.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/requests/structured-agent-session-current-answer.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/requests/structured-agent-session-dispatch-rejection.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/requests/structured-agent-session-latest-request.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/requests/structured-agent-session-unanswered-dispatch.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/view/agent-session-attention-capabilities.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/view/agent-session-attention.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/view/agent-session-goal-control-copy.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/view/agent-session-turn-completion-wire.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/view/chat-pane-address.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/view/live-read/agent-session-frame-fields.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/view/messages/codex-heartbeat-display-text.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/view/messages/structured-agent-session-tool-call-block.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/view/structured-agent-session-awaited-prompt.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/view/structured-agent-session-item-blocks.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/view/structured-agent-session-live-turn.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/view/structured-agent-session-main-agent-working.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/view/structured-agent-session-owed-work.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/view/structured-agent-session-projection.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/view/structured-agent-session-status-block.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/view/structured-agent-session-status-started-at.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-status/child-work/agent-status-child-work-activity-codec.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-status/child-work/agent-status-child-work-alias.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-status/child-work/agent-status-child-work-codec.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-status/child-work/agent-status-child-work-legality.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-status/child-work/agent-status-child-work-value-guards.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-status/child-work/agent-status-child-work-view.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-status/child-work/agent-status-child-work.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-status/contracts/agent-pending-prompt.ts` | 已删 | 应用的聊天、状态投影、命令菜单或持久会话模型。 |
| `upstream/src/shared/agent-status/contracts/agent-status-field-normalization.ts` | 已删 | 应用的聊天、状态投影、命令菜单或持久会话模型。 |
| `upstream/src/shared/agent-status/contracts/agent-status-run.ts` | 已删 | 应用的聊天、状态投影、命令菜单或持久会话模型。 |
| `upstream/src/shared/agent-status/contracts/agent-status-subject.ts` | 已删 | 应用的聊天、状态投影、命令菜单或持久会话模型。 |
| `upstream/src/shared/agent-status/identity/pane-agent-evidence-sources.ts` | 已删 | 应用的聊天、状态投影、命令菜单或持久会话模型。 |
| `upstream/src/shared/agent-status/identity/pane-agent-identity-adapter.ts` | 已删 | 应用的聊天、状态投影、命令菜单或持久会话模型。 |
| `upstream/src/shared/agent-status/identity/pane-agent-identity-resolver.ts` | 已删 | 应用的聊天、状态投影、命令菜单或持久会话模型。 |
| `upstream/src/shared/agent-status/lifecycle/agent-main-agent-verdict.ts` | 已删 | 应用的聊天、状态投影、命令菜单或持久会话模型。 |
| `upstream/src/shared/agent-status/lifecycle/agent-transitions.ts` | 已删 | 应用的聊天、状态投影、命令菜单或持久会话模型。 |
| `upstream/src/shared/agent-status/lifecycle/agent-turn-outcome.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-status/lifecycle/main-agent-status.ts` | 已删 | 应用的聊天、状态投影、命令菜单或持久会话模型。 |
| `upstream/src/shared/agent-status/presentation/agent-turn-lifecycle-text.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-status/presentation/agent-type-label.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-status/process/foreground-process-selection.ts` | 通用 | TUI 前台识别、参数、标题或状态协议。 |
| `upstream/src/shared/agent-status/process/foreground-wrapper-agent.ts` | 通用 | TUI 前台识别、参数、标题或状态协议。 |
| `upstream/src/shared/agent-status/process/opencode-headless-command.ts` | 已删 | 应用的聊天、状态投影、命令菜单或持久会话模型。 |
| `upstream/src/shared/agent-status/process/shell-process-detection.ts` | 通用 | TUI 前台识别、参数、标题或状态协议。 |
| `upstream/src/shared/agent-status/title/agent-name-token-match.ts` | 通用 | TUI 前台识别、参数、标题或状态协议。 |
| `upstream/src/shared/agent-status/title/agent-title-core.ts` | 通用 | TUI 前台识别、参数、标题或状态协议。 |
| `upstream/src/shared/agent-status/title/agent-title-decoration.ts` | 通用 | TUI 前台识别、参数、标题或状态协议。 |
| `upstream/src/shared/agent-status/title/agent-title-evidence.ts` | 已删 | 应用的聊天、状态投影、命令菜单或持久会话模型。 |
| `upstream/src/shared/agent-status/title/agent-title-glyphs.ts` | 通用 | TUI 前台识别、参数、标题或状态协议。 |
| `upstream/src/shared/agent-status/title/agent-title-name-anchoring.ts` | 已删 | 应用的聊天、状态投影、命令菜单或持久会话模型。 |
| `upstream/src/shared/agent-status/title/agent-title-status.ts` | 已删 | 应用的聊天、状态投影、命令菜单或持久会话模型。 |
| `upstream/src/shared/agent-status/title/osc-title-extraction.ts` | 通用 | TUI 前台识别、参数、标题或状态协议。 |
| `upstream/src/shared/agent-status/title/providers/cursor-terminal-title.ts` | 已删 | 应用的聊天、状态投影、命令菜单或持久会话模型。 |
| `upstream/src/shared/agent-status/title/providers/dsb-terminal-title.ts` | 已删 | 应用的聊天、状态投影、命令菜单或持久会话模型。 |
| `upstream/src/shared/agent-status/title/providers/dsh-terminal-title.ts` | 已删 | 应用的聊天、状态投影、命令菜单或持久会话模型。 |
| `upstream/src/shared/agent-status/title/providers/jcode-terminal-title.ts` | 已删 | 应用的聊天、状态投影、命令菜单或持久会话模型。 |
| `upstream/src/shared/agent-status/title/providers/opencode-terminal-title.ts` | 已删 | 应用的聊天、状态投影、命令菜单或持久会话模型。 |
| `upstream/src/shared/agent-status/title/providers/pi-compatible-synthetic-title.ts` | 通用 | TUI 前台识别、参数、标题或状态协议。 |
| `upstream/src/shared/agent-status/title/providers/pi-state-title-marker.ts` | 通用 | TUI 前台识别、参数、标题或状态协议。 |
| `upstream/src/shared/agent-status/title/providers/qoder-terminal-title.ts` | 已删 | 应用的聊天、状态投影、命令菜单或持久会话模型。 |
| `upstream/src/shared/agent-status/title/synthetic-agent-title.ts` | 通用 | TUI 前台识别、参数、标题或状态协议。 |
| `upstream/src/shared/agent-status/title/terminal-title-agent-type.ts` | 已删 | 应用的聊天、状态投影、命令菜单或持久会话模型。 |
| `upstream/src/shared/agent-status/title/terminal-title-classification-memo.ts` | 已删 | 应用的聊天、状态投影、命令菜单或持久会话模型。 |
| `upstream/src/shared/agent-status/title/terminal-title-wrapper-segments.ts` | 通用 | TUI 前台识别、参数、标题或状态协议。 |
| `upstream/src/shared/ai-vault/contracts/ai-vault-session-title.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/ai-vault/contracts/ai-vault-types.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/ai-vault/scanning/ai-vault-scan-issue-copy.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/ai-vault/search/ai-vault-search-settings.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/app-lifecycle/computer-awake-mode.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/app-lifecycle/identity/app-icon.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/app-lifecycle/identity/app-version.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/app-lifecycle/windows/window-material.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/automation-bot-target.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/automation-event-triggers.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/automation-github-triggers.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/automation-google-triggers.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/automation-last-run.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/automation-once.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/automation-trigger-filters.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/automations/automation-definition.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/automations/automation-run-message.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/automations/automation-wait-label.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/automations/history/automation-run-failure-copy.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/automations/history/automation-run.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/automations/launch/automation-launch-types.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/automations/scheduling/automation-cron-field-parsing.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/automations/scheduling/automation-cron-occurrence.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/automations/scheduling/automation-schedule-calendar.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/automations/scheduling/automation-schedule-canonical-form.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/automations/scheduling/automation-schedule-parsing.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/automations/scheduling/automation-schedule-refusal.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/avatar-generation/avatar-generation-contract.ts` | 已删 | 产品集成、导入预览、按键界面、迁移或更新设置。 |
| `upstream/src/shared/bot-avatar.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/bot-created-kickoff.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/bot-quiet-result.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/bot-tool-sign-in.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/bot-tools.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/bot-types.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/bots-global-settings.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/bots/bot-acts-for.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/bots/bot-agent-setup.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/bots/bot-automation-result-note.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/bots/bot-automation-rows.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/bots/bot-avatar-color.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/bots/bot-avatar-outfit.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/bots/bot-cancelled-waits.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/bots/bot-connector-offer.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/bots/bot-context-note.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/bots/bot-failure-copy.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/bots/bot-folder-name.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/bots/bot-import-cards.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/bots/bot-import.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/bots/bot-item-ask.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/bots/bot-item-link-names.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/bots/bot-item-note.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/bots/bot-item-owner.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/bots/bot-items.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/bots/bot-launch.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/bots/bot-look-around.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/bots/bot-made-for-workspaces.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/bots/bot-member-capacity.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/bots/bot-memory-updated-note.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/bots/bot-offer-answers.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/bots/bot-package.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/bots/bot-proposal.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/bots/bot-record-schemas.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/bots/bot-request-card.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/bots/bot-retired-agents.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/bots/bot-shared-from.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/bots/bot-take-over.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/bots/bot-template-catalog/coding.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/bots/bot-template-catalog/ops-personal.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/bots/bot-template-catalog/planning.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/bots/bot-template-catalog/releases.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/bots/bot-template-catalog/support.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/bots/bot-templates.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/bots/bot-text-scan.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/bots/bot-tidy-up.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/bots/connector-offer-directions.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/bots/host-orca-sign-in.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/browser/browser-use-settings.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/browser/client-hosting/browser-expected-url.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/browser/extensions/browser-extension-settings.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/browser/extensions/browser-extensions-banner.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/browser/guest-lifecycle/browser-memory-saver.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/browser/navigation/browser-link-opening-settings.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/browser/passwords/browser-passwords-types.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/browser/profiles/browser-profile-scope.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/clipboard/clipboard-text.ts` | 通用 | PTY 运行使用的文件、并发、字段验证、文本或非交互命令辅助。 |
| `upstream/src/shared/clipboard/remote-viewer-clipboard-env.ts` | 已删 | 产品 shell、环境覆盖、账户 shim、安装产物或为这些路径服务的辅助件。 |
| `upstream/src/shared/collections/grouped-by.ts` | 已删 | 原产品链路的通用辅助件，清扫后无 PTY 入口、夹具或仓内调用方引用。 |
| `upstream/src/shared/collections/string-result-cache.ts` | 已删 | 原产品链路的通用辅助件，清扫后无 PTY 入口、夹具或仓内调用方引用。 |
| `upstream/src/shared/collections/structural-value-equality.ts` | 已删 | 原产品链路的通用辅助件，清扫后无 PTY 入口、夹具或仓内调用方引用。 |
| `upstream/src/shared/color/color-validation.ts` | 已删 | 原产品链路的通用辅助件，清扫后无 PTY 入口、夹具或仓内调用方引用。 |
| `upstream/src/shared/composio/composio-setup-card.ts` | 已删 | 产品集成、导入预览、按键界面、迁移或更新设置。 |
| `upstream/src/shared/concurrency/abort-signal-reason.ts` | 通用 | PTY 运行使用的文件、并发、字段验证、文本或非交互命令辅助。 |
| `upstream/src/shared/concurrency/deadline-settle-notifier.ts` | 通用 | PTY 运行使用的文件、并发、字段验证、文本或非交互命令辅助。 |
| `upstream/src/shared/concurrency/priority-semaphore.ts` | 通用 | PTY 运行使用的文件、并发、字段验证、文本或非交互命令辅助。 |
| `upstream/src/shared/concurrency/promise-settlement-waiters.ts` | 通用 | PTY 运行使用的文件、并发、字段验证、文本或非交互命令辅助。 |
| `upstream/src/shared/concurrency/promise-timeout-fallback.ts` | 通用 | PTY 运行使用的文件、并发、字段验证、文本或非交互命令辅助。 |
| `upstream/src/shared/connector-asker-contract.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/connector-asker-prompt.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/connector-bot-access-contract.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/connector-cloud-features.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/connector-message-asker.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/connector-pr-event-contract.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/connector-prompt-contract.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/connector-trigger-event-contract.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/connector-webhook-contract.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/connector-work-link-contract.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/connectors/connector-client-limits.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/connectors/connector-cloud-contract.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/connectors/connector-cloud-paths.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/connectors/connector-cloud-schemas.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/connectors/connector-failure-contract.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/connectors/connector-turn-activity-contract.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/connectors/external-conversation-link.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/connectors/slack-message-markup.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/crash-reporting/crash-report-attribution-lines.ts` | 已删 | 桌面显示、健康报告、远程部署或非 PTY provider 服务及其辅助件。 |
| `upstream/src/shared/crash-reporting/crash-report-exit-code.ts` | 已删 | 桌面显示、健康报告、远程部署或非 PTY provider 服务及其辅助件。 |
| `upstream/src/shared/crash-reporting/crash-report-redaction.ts` | 通用 | 本地 PTY 诊断、有界留痕或数据脱敏。 |
| `upstream/src/shared/crash-reporting/crash-report-signature-lines.ts` | 已删 | 桌面显示、健康报告、远程部署或非 PTY provider 服务及其辅助件。 |
| `upstream/src/shared/crash-reporting/crash-reporting-diagnostic-bundle.ts` | 已删 | 桌面崩溃报告类型闭包，PTY只保留本地留痕。 |
| `upstream/src/shared/crash-reporting/crash-reporting.ts` | 已拆 | 仅保留本地诊断所需的标量与留痕类型，移除桌面崩溃报告和展示。 |
| `upstream/src/shared/crash-reporting/posix-wait-status.ts` | 已删 | 桌面崩溃报告类型闭包，PTY只保留本地留痕。 |
| `upstream/src/shared/crash-reporting/react-update-depth-attribution.ts` | 已删 | 桌面显示、健康报告、远程部署或非 PTY provider 服务及其辅助件。 |
| `upstream/src/shared/editor/appearance/editor-typography-settings-types.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/editor/formatting/editor-formatter.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/editor/saving/editor-end-of-line.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/editor/saving/editor-save-settings.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/emulator/emulator-opening-preferences.ts` | 已删 | 产品集成、导入预览、按键界面、迁移或更新设置。 |
| `upstream/src/shared/errors/classified-error.ts` | 已删 | 原产品链路的通用辅助件，清扫后无 PTY 入口、夹具或仓内调用方引用。 |
| `upstream/src/shared/errors/error-message.ts` | 通用 | PTY 运行使用的文件、并发、字段验证、文本或非交互命令辅助。 |
| `upstream/src/shared/execution-host/execution-host.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/execution-host/host-setting-overrides.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/execution-host/project-execution-runtime.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/execution-host/project-runtime-legacy-migration.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/execution-host/project-runtime-preference.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/feature-education/explore/feature-wall-tiles.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/feature-education/explore/feature-wall-tour-depth.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/feature-education/explore/feature-wall-workflows.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/feature-education/explore/review-steps.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/feature-education/explore/workbench-steps.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/file-access/cross-platform-path.ts` | 通用 | PTY 运行使用的文件、并发、字段验证、文本或非交互命令辅助。 |
| `upstream/src/shared/file-access/wsl-paths.ts` | 通用 | PTY 运行使用的文件、并发、字段验证、文本或非交互命令辅助。 |
| `upstream/src/shared/file-import/filesystem-import-result.ts` | 已删 | 产品集成、导入预览、按键界面、迁移或更新设置。 |
| `upstream/src/shared/file-listing/directory-listing-budget.ts` | 通用 | PTY 运行使用的文件、并发、字段验证、文本或非交互命令辅助。 |
| `upstream/src/shared/file-preview/image-data-uri.ts` | 已删 | 产品集成、导入预览、按键界面、迁移或更新设置。 |
| `upstream/src/shared/file-preview/raster-image-base64-preview.ts` | 已删 | 产品集成、导入预览、按键界面、迁移或更新设置。 |
| `upstream/src/shared/file-preview/raster-image-dimensions.ts` | 已删 | 产品集成、导入预览、按键界面、迁移或更新设置。 |
| `upstream/src/shared/file-preview/raster-image-preview-limits.ts` | 已删 | 产品集成、导入预览、按键界面、迁移或更新设置。 |
| `upstream/src/shared/file-review/diff-comment-types.ts` | 已删 | 代码托管、提交生成、评审或桌面 PR 通知链路。 |
| `upstream/src/shared/git/commands/git-credential-prompt-env.ts` | 通用 | PTY 运行使用的文件、并发、字段验证、文本或非交互命令辅助。 |
| `upstream/src/shared/git/diff/git-diff-encoding.ts` | 已删 | 代码托管、提交生成、评审或桌面 PR 通知链路。 |
| `upstream/src/shared/git/remotes/git-fork-sync.ts` | 已删 | 代码托管、提交生成、评审或桌面 PR 通知链路。 |
| `upstream/src/shared/git/remotes/git-remote-host-alias.ts` | 已删 | 代码托管、提交生成、评审或桌面 PR 通知链路。 |
| `upstream/src/shared/git/remotes/git-remote-identity.ts` | 已删 | 代码托管、提交生成、评审或桌面 PR 通知链路。 |
| `upstream/src/shared/github/accounts/account-binding.ts` | 已删 | 代码托管、提交生成、评审或桌面 PR 通知链路。 |
| `upstream/src/shared/github/projects/project-types.ts` | 已删 | 代码托管、提交生成、评审或桌面 PR 通知链路。 |
| `upstream/src/shared/github/pull-requests/pull-request-types.ts` | 已删 | 代码托管、提交生成、评审或桌面 PR 通知链路。 |
| `upstream/src/shared/github/repositories/repository-identity-key.ts` | 已删 | 代码托管、提交生成、评审或桌面 PR 通知链路。 |
| `upstream/src/shared/github/repositories/repository-identity.ts` | 已删 | 代码托管、提交生成、评审或桌面 PR 通知链路。 |
| `upstream/src/shared/gitlab/gitlab-types.ts` | 已删 | 代码托管、提交生成、评审或桌面 PR 通知链路。 |
| `upstream/src/shared/google/google-bot-accounts.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/google/google-bot-connect-state.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/google/google-client-config.ts` | 已删 | 产品集成、导入预览、按键界面、迁移或更新设置。 |
| `upstream/src/shared/google/google-connect-types.ts` | 已删 | 产品集成、导入预览、按键界面、迁移或更新设置。 |
| `upstream/src/shared/google/google-scopes.ts` | 已删 | 产品集成、导入预览、按键界面、迁移或更新设置。 |
| `upstream/src/shared/google/google-setup-card.ts` | 已删 | 产品集成、导入预览、按键界面、迁移或更新设置。 |
| `upstream/src/shared/google/google-setup-run.ts` | 已删 | 产品集成、导入预览、按键界面、迁移或更新设置。 |
| `upstream/src/shared/hashing/sha256.ts` | 已删 | 原产品链路的通用辅助件，清扫后无 PTY 入口、夹具或仓内调用方引用。 |
| `upstream/src/shared/i18n/english-translate.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/i18n/locale-text-collators.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/i18n/ui-language-settings.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/i18n/ui-language.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/jira/jira-project-reference.ts` | 已删 | 代码托管、提交生成、评审或桌面 PR 通知链路。 |
| `upstream/src/shared/jira/jira-source-host.ts` | 已删 | 代码托管、提交生成、评审或桌面 PR 通知链路。 |
| `upstream/src/shared/jira/jira-types.ts` | 已删 | 代码托管、提交生成、评审或桌面 PR 通知链路。 |
| `upstream/src/shared/json-stream/json-text-structure-limit.ts` | 已删 | 原产品链路的通用辅助件，清扫后无 PTY 入口、夹具或仓内调用方引用。 |
| `upstream/src/shared/keybindings/global-settings.ts` | 已删 | 产品集成、导入预览、按键界面、迁移或更新设置。 |
| `upstream/src/shared/keybindings/keybinding-diagnostic-copy.ts` | 已删 | 产品集成、导入预览、按键界面、迁移或更新设置。 |
| `upstream/src/shared/keybindings/types.ts` | 已删 | 产品集成、导入预览、按键界面、迁移或更新设置。 |
| `upstream/src/shared/linear/project-types.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/linear/workspace-types.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/markdown/markdown-plain-line.ts` | 已删 | 原产品链路的通用辅助件，清扫后无 PTY 入口、夹具或仓内调用方引用。 |
| `upstream/src/shared/native-chat-message-sender-fields.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/native-chat/attachments/native-chat-image-label.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/native-chat/bot-cards/native-chat-bot-card-fields.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/native-chat/input/native-chat-session-options.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/native-chat/input/session-options/native-chat-session-option-defaults.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/native-chat/native-chat-types.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/native-chat/settings/native-chat-appearance-settings.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/native-chat/settings/native-chat-idle-stop.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/native-chat/settings/native-chat-providers.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/native-chat/settings/native-chat-shared-codex-servers.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/native-chat/settings/native-chat-usage-limit-auto-continue.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/native-chat/took-over-notice.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/native-chat/tools/native-chat-tool-identity.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/native-chat/tools/native-chat-tool-preview-prefix.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/native-chat/tools/native-chat-tool-summary.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/native-chat/transcript/continuation/native-chat-orca-stop-cut.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/native-chat/transcript/notices/claude-model-fallback.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/native-chat/transcript/turns/native-chat-turn-status.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/native-chat/visuals/native-chat-visual-directive.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/network/tailnet-address.ts` | 已删 | 原产品链路的通用辅助件，清扫后无 PTY 入口、夹具或仓内调用方引用。 |
| `upstream/src/shared/new-tab-menu/new-tab-menu-layout.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/notifications/notification-settings-types.ts` | 已删 | 桌面显示、健康报告、远程部署或非 PTY provider 服务及其辅助件。 |
| `upstream/src/shared/notifications/notification-source.ts` | 已删 | 桌面显示、健康报告、远程部署或非 PTY provider 服务及其辅助件。 |
| `upstream/src/shared/observability/credential-assignment-redaction.ts` | 通用 | 本地 PTY 诊断、有界留痕或数据脱敏。 |
| `upstream/src/shared/observability/redactor.ts` | 通用 | 本地 PTY 诊断、有界留痕或数据脱敏。 |
| `upstream/src/shared/open-directory.ts` | 通用 | PTY 运行使用的文件、并发、字段验证、文本或非交互命令辅助。 |
| `upstream/src/shared/orcad-migration/orcad-migration-manifest-fields.ts` | 已删 | 产品集成、导入预览、按键界面、迁移或更新设置。 |
| `upstream/src/shared/perf-notices/perf-notice-settings.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/plugins/appearance/plugin-appearance-settings-types.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/plugins/catalog/plugin-update-policy.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/plugins/contributions/plugin-file-match.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/plugins/contributions/plugin-file-type.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/plugins/manifest/plugin-schema-field-docs.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/plugins/plugin-system-settings.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/process-observation/darwin/darwin-process-table-capture.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/shared/process-observation/darwin/darwin-terminal-names.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/shared/process-observation/darwin/darwin-terminal-naming-single-flight.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/shared/process-observation/darwin/libproc-addon.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/shared/process-observation/darwin/libproc-argv-completion.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/shared/process-observation/darwin/libproc-native-reads.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/shared/process-observation/darwin/libproc-process-table.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/shared/process-observation/darwin/libproc-ps-fallback.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/shared/process-observation/darwin/libproc-ps-format.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/shared/process-observation/lsof-nonblocking-args.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/shared/process-observation/physical-exit-tracker.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/shared/process-observation/process-output-field-scanner.ts` | 已删 | 原产品链路的通用辅助件，清扫后无 PTY 入口、夹具或仓内调用方引用。 |
| `upstream/src/shared/process-observation/tables/process-snapshot-cache.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/shared/process-observation/tables/process-table-index.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/shared/process-observation/tables/process-table-ps-capture.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/shared/process-observation/tables/process-table-snapshot-reader.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/shared/process-observation/tables/process-table-snapshot.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/shared/process-observation/tables/ps-locale-environment.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `upstream/src/shared/program-status/facet.ts` | 已删 | 应用的聊天、状态投影、命令菜单或持久会话模型。 |
| `upstream/src/shared/program-status/protocol.ts` | 通用 | TUI 前台识别、参数、标题或状态协议。 |
| `upstream/src/shared/program-status/query-responder.ts` | 通用 | TUI 前台识别、参数、标题或状态协议。 |
| `upstream/src/shared/program-status/records.ts` | 已删 | 应用的聊天、状态投影、命令菜单或持久会话模型。 |
| `upstream/src/shared/project/host-setup/project-host-setup-target.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/project/project-types.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/quoted-text-fence.ts` | 已删 | 原产品链路的通用辅助件，清扫后无 PTY 入口、夹具或仓内调用方引用。 |
| `upstream/src/shared/remote-runtime/e2ee/mobile-e2ee-v2-contract.ts` | 已删 | 桌面显示、健康报告、远程部署或非 PTY provider 服务及其辅助件。 |
| `upstream/src/shared/remote-runtime/e2ee/mobile-e2ee-v2-framing.ts` | 已删 | 桌面显示、健康报告、远程部署或非 PTY provider 服务及其辅助件。 |
| `upstream/src/shared/remote-runtime/e2ee/paired-e2ee-client-handshake.ts` | 已删 | 桌面显示、健康报告、远程部署或非 PTY provider 服务及其辅助件。 |
| `upstream/src/shared/remote-runtime/e2ee/paired-e2ee-primitives.ts` | 已删 | 桌面显示、健康报告、远程部署或非 PTY provider 服务及其辅助件。 |
| `upstream/src/shared/remote-runtime/e2ee/paired-e2ee-v2-client-session.ts` | 已删 | 桌面显示、健康报告、远程部署或非 PTY provider 服务及其辅助件。 |
| `upstream/src/shared/remote-runtime/host-catalog/runtime-environment-reconciliation-record.ts` | 已删 | 桌面显示、健康报告、远程部署或非 PTY provider 服务及其辅助件。 |
| `upstream/src/shared/remote-runtime/host-catalog/runtime-environment-schemas.ts` | 已删 | 桌面显示、健康报告、远程部署或非 PTY provider 服务及其辅助件。 |
| `upstream/src/shared/remote-runtime/host-catalog/runtime-environments.ts` | 已删 | 桌面显示、健康报告、远程部署或非 PTY provider 服务及其辅助件。 |
| `upstream/src/shared/remote-runtime/host-catalog/runtime-source-env.ts` | 已删 | 桌面显示、健康报告、远程部署或非 PTY provider 服务及其辅助件。 |
| `upstream/src/shared/remote-runtime/host-catalog/wsl-host-deployment-link.ts` | 已删 | 桌面显示、健康报告、远程部署或非 PTY provider 服务及其辅助件。 |
| `upstream/src/shared/remote-runtime/host-status/runtime-host-descriptor.ts` | 已删 | 桌面显示、健康报告、远程部署或非 PTY provider 服务及其辅助件。 |
| `upstream/src/shared/remote-runtime/orcad-distribution/orcad-artifacts.ts` | 已删 | 桌面显示、健康报告、远程部署或非 PTY provider 服务及其辅助件。 |
| `upstream/src/shared/remote-runtime/orcad-distribution/orcad-health-types.ts` | 已拆 | 现为 `health/daemon-health-verdict.ts`。仅保留 holder 健康检查的四种结果，移除远程发行、配对和停止契约。 |
| `upstream/src/shared/remote-runtime/orcad-lifecycle/orcad-idle-exit.ts` | 已删 | 桌面显示、健康报告、远程部署或非 PTY provider 服务及其辅助件。 |
| `upstream/src/shared/remote-runtime/orcad-lifecycle/orcad-retained-marker.ts` | 已删 | 桌面显示、健康报告、远程部署或非 PTY provider 服务及其辅助件。 |
| `upstream/src/shared/remote-runtime/orcad-lifecycle/orcad-stop-request.ts` | 已删 | 桌面显示、健康报告、远程部署或非 PTY provider 服务及其辅助件。 |
| `upstream/src/shared/remote-runtime/orcad-lifecycle/orcad-unexpected-exit.ts` | 已删 | 桌面显示、健康报告、远程部署或非 PTY provider 服务及其辅助件。 |
| `upstream/src/shared/remote-runtime/pairing/device-key-proof.ts` | 已删 | 桌面显示、健康报告、远程部署或非 PTY provider 服务及其辅助件。 |
| `upstream/src/shared/remote-runtime/pairing/mobile-pairing-base64.ts` | 已删 | 桌面显示、健康报告、远程部署或非 PTY provider 服务及其辅助件。 |
| `upstream/src/shared/remote-runtime/pairing/mobile-pairing-protocol-limits.ts` | 已删 | 桌面显示、健康报告、远程部署或非 PTY provider 服务及其辅助件。 |
| `upstream/src/shared/remote-runtime/pairing/mobile-relay-pairing-offer.ts` | 已删 | 桌面显示、健康报告、远程部署或非 PTY provider 服务及其辅助件。 |
| `upstream/src/shared/remote-runtime/pairing/paired-runtime-connection.ts` | 已删 | 桌面显示、健康报告、远程部署或非 PTY provider 服务及其辅助件。 |
| `upstream/src/shared/remote-runtime/pairing/pairing.ts` | 已删 | 桌面显示、健康报告、远程部署或非 PTY provider 服务及其辅助件。 |
| `upstream/src/shared/remote-runtime/pairing/remote-pairing-address.ts` | 已删 | 桌面显示、健康报告、远程部署或非 PTY provider 服务及其辅助件。 |
| `upstream/src/shared/remote-runtime/serve-supervisor/orcad-managed-launch-env.ts` | 已删 | 桌面显示、健康报告、远程部署或非 PTY provider 服务及其辅助件。 |
| `upstream/src/shared/remote-runtime/serve-supervisor/orcad-server-launch-env.ts` | 已删 | 桌面显示、健康报告、远程部署或非 PTY provider 服务及其辅助件。 |
| `upstream/src/shared/remote-runtime/ssh/ssh-remote-control-settings.ts` | 已删 | 桌面显示、健康报告、远程部署或非 PTY provider 服务及其辅助件。 |
| `upstream/src/shared/remote-runtime/ssh/ssh-retained-payload-limits.ts` | 已删 | 桌面显示、健康报告、远程部署或非 PTY provider 服务及其辅助件。 |
| `upstream/src/shared/remote-runtime/wsl-hosts/wsl-host-failure-copy.ts` | 已删 | 桌面显示、健康报告、远程部署或非 PTY provider 服务及其辅助件。 |
| `upstream/src/shared/remote-runtime/wsl-hosts/wsl-host-types.ts` | 已删 | 桌面显示、健康报告、远程部署或非 PTY provider 服务及其辅助件。 |
| `upstream/src/shared/repository/appearance/repo-icon.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/repository/repo-kind.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/repository/repo-types.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/rpc-contract/agent-launch/agent-launch-settings-params.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/rpc-contract/bot-avatar-params.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/rpc-contract/bots-lifecycle-params.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/rpc-contract/bots-params.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/rpc-contract/rpc-param-primitives.ts` | 已删 | 原产品链路的通用辅助件，清扫后无 PTY 入口、夹具或仓内调用方引用。 |
| `upstream/src/shared/rpc-contract/terminal/terminal-handle-params.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `upstream/src/shared/schema/lazy-zod-schema.ts` | 已删 | 原产品链路的通用辅助件，清扫后无 PTY 入口、夹具或仓内调用方引用。 |
| `upstream/src/shared/secure-storage/secret-at-rest-protection.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/settings/floating-workspace-settings-types.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/settings/global-settings-base.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/settings/global-settings-types.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/settings/workspace-chat-history-settings.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/shell/fish-cwd-report.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `upstream/src/shared/shell/launch/agents/claude-shell-function.ts` | 已删 | 产品 shell、环境覆盖、账户 shim、安装产物或为这些路径服务的辅助件。 |
| `upstream/src/shared/shell/launch/agents/codex-shell-function.ts` | 已删 | 产品 shell、环境覆盖、账户 shim、安装产物或为这些路径服务的辅助件。 |
| `upstream/src/shared/shell/launch/agents/managed-data-account-shell.ts` | 已删 | 产品 shell、环境覆盖、账户 shim、安装产物或为这些路径服务的辅助件。 |
| `upstream/src/shared/shell/launch/agents/powershell-agent-wrappers.ts` | 已删 | 产品安装、配置恢复或路径合并的辅助件。 |
| `upstream/src/shared/shell/launch/orca-cli-shell-path.ts` | 已删 | 产品安装、配置恢复或路径合并的辅助件。 |
| `upstream/src/shared/shell/launch/posix-stdout-fence.ts` | 已删 | 产品 shell、环境覆盖、账户 shim、安装产物或为这些路径服务的辅助件。 |
| `upstream/src/shared/shell/launch/powershell-command-encoding.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `upstream/src/shared/shell/launch/shell-argument-quoting.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `upstream/src/shared/shell/launch/startup-command-staging.ts` | 已拆 | 保留通用 PTY 行为，移除 Orca 产品配置或改用 holder 内部环境名。 |
| `upstream/src/shared/shell/launch/startup-command-submission.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `upstream/src/shared/shell/launch/terminal-git-credential-guard.ts` | 已删 | 产品 shell、环境覆盖、账户 shim、安装产物或为这些路径服务的辅助件。 |
| `upstream/src/shared/shell/launch/windows-cmd-runner-delayed-launch.ts` | 已删 | 产品安装、配置恢复或路径合并的辅助件。 |
| `upstream/src/shared/shell/launch/windows-environment-expansion.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `upstream/src/shared/shell/launch/windows-terminal-shell.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `upstream/src/shared/shell/wsl/wsl-env.ts` | 已拆 | 仅保留通用 WSLENV 键合并，移除专用终端 handle 与 runtime 标记传播。 |
| `upstream/src/shared/shell/wsl/wsl-login-shell-command.ts` | 已拆 | 仅保留 WSL 命令入参数组，移除应用交互启动与配置脚本。 |
| `upstream/src/shared/sidebar-list/sorting/sort-stamps.ts` | 已删 | 产品集成、导入预览、按键界面、迁移或更新设置。 |
| `upstream/src/shared/skills/packages/skill-package-manifest.ts` | 已删 | 产品集成、导入预览、按键界面、迁移或更新设置。 |
| `upstream/src/shared/source-control/ai/generation/commit-message-agent-spec.ts` | 已删 | 代码托管、提交生成、评审或桌面 PR 通知链路。 |
| `upstream/src/shared/source-control/ai/generation/commit-message-agent-specs-primary.ts` | 已删 | 代码托管、提交生成、评审或桌面 PR 通知链路。 |
| `upstream/src/shared/source-control/ai/generation/commit-message-agent-specs-secondary.ts` | 已删 | 代码托管、提交生成、评审或桌面 PR 通知链路。 |
| `upstream/src/shared/source-control/ai/generation/commit-message-ai-types.ts` | 已删 | 代码托管、提交生成、评审或桌面 PR 通知链路。 |
| `upstream/src/shared/source-control/ai/generation/commit-message-model-parsers.ts` | 已删 | 代码托管、提交生成、评审或桌面 PR 通知链路。 |
| `upstream/src/shared/source-control/ai/recipes/source-control-action-argument-document.ts` | 已删 | 代码托管、提交生成、评审或桌面 PR 通知链路。 |
| `upstream/src/shared/source-control/ai/recipes/source-control-action-model-selection.ts` | 已删 | 代码托管、提交生成、评审或桌面 PR 通知链路。 |
| `upstream/src/shared/source-control/ai/recipes/source-control-ai-actions.ts` | 已删 | 代码托管、提交生成、评审或桌面 PR 通知链路。 |
| `upstream/src/shared/source-control/ai/settings/source-control-ai-settings-types.ts` | 已删 | 代码托管、提交生成、评审或桌面 PR 通知链路。 |
| `upstream/src/shared/source-control/gitea-settings.ts` | 已删 | 代码托管、提交生成、评审或桌面 PR 通知链路。 |
| `upstream/src/shared/source-control/hosted-review/hosted-review-contracts.ts` | 已删 | 代码托管、提交生成、评审或桌面 PR 通知链路。 |
| `upstream/src/shared/source-control/hosted-review/review-refresh-policy.ts` | 已删 | 代码托管、提交生成、评审或桌面 PR 通知链路。 |
| `upstream/src/shared/source-control/hosted-review/stacked-hosted-review-failure-copy.ts` | 已删 | 代码托管、提交生成、评审或桌面 PR 通知链路。 |
| `upstream/src/shared/speech/dictation/dictation-dictionary.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/speech/speech-types.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/telemetry/schemas/telemetry-agent-dashboard-event-schemas.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/telemetry/schemas/telemetry-property-schemas.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/telemetry/schemas/telemetry-protected-milestone-schemas.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/telemetry/telemetry-settings-types.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/terminal-themes/terminal-color-overrides.ts` | 已删 | 桌面显示、健康报告、远程部署或非 PTY provider 服务及其辅助件。 |
| `upstream/src/shared/terminal-themes/terminal-custom-themes.ts` | 已删 | 桌面显示、健康报告、远程部署或非 PTY provider 服务及其辅助件。 |
| `upstream/src/shared/terminal/appearance/terminal-bold-bright-settings.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/terminal/appearance/terminal-scroll-settings.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/terminal/appearance/terminal-unicode-provider.ts` | 已拆 | 保留通用 PTY 行为，移除 Orca 产品配置或改用 holder 内部环境名。 |
| `upstream/src/shared/terminal/daemon/daemon-async-io-health.ts` | 通用 | PTY holder 探活和 I/O 自检。 |
| `upstream/src/shared/terminal/daemon/daemon-audit-eligibility.ts` | 通用 | PTY holder 探活和 I/O 自检。 |
| `upstream/src/shared/terminal/input/dsh-composer-draft.ts` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/shared/terminal/input/terminal-composer-draft.ts` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/shared/terminal/input/terminal-composer-stock-placeholder.ts` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/shared/terminal/input/terminal-cursor-line-context.ts` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/shared/terminal/input/terminal-grid-cursor-line-context.ts` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/shared/terminal/input/terminal-input.ts` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/shared/terminal/input/terminal-untyped-input.ts` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/shared/terminal/output/osc7-path-text.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `upstream/src/shared/terminal/output/terminal-osc133-command-finished.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `upstream/src/shared/terminal/protocol/escape/terminal-alternate-screen-split.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `upstream/src/shared/terminal/protocol/escape/terminal-escape-introducer.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `upstream/src/shared/terminal/protocol/escape/terminal-partial-escape-tail.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `upstream/src/shared/terminal/protocol/input-modes/terminal-focus-reports.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `upstream/src/shared/terminal/protocol/input-modes/terminal-kitty-keyboard-flags.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `upstream/src/shared/terminal/protocol/input-modes/terminal-kitty-keyboard-mode-tracker.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `upstream/src/shared/terminal/protocol/input-modes/terminal-mode-reset-profiles.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `upstream/src/shared/terminal/protocol/input-modes/terminal-mouse-encoding.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `upstream/src/shared/terminal/protocol/queries/conpty-device-attributes.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `upstream/src/shared/terminal/protocol/queries/terminal-osc-appearance-query.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `upstream/src/shared/terminal/protocol/queries/terminal-osc-color-override-tracker.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `upstream/src/shared/terminal/protocol/queries/terminal-query-reply.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `upstream/src/shared/terminal/protocol/queries/terminal-reply-query-extraction.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `upstream/src/shared/terminal/pty/flow-control/long-pause-log-limiter.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `upstream/src/shared/terminal/pty/foreground/foreground-process-evidence.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `upstream/src/shared/terminal/pty/ingress/pty-ingress-held-span.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `upstream/src/shared/terminal/pty/ingress/pty-ingress-torn-holds.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `upstream/src/shared/terminal/pty/ingress/pty-owner-color-query-replies.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `upstream/src/shared/terminal/pty/ingress/pty-query-asker-presence.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `upstream/src/shared/terminal/pty/ingress/pty-query-asker-wait.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `upstream/src/shared/terminal/pty/ingress/pty-startup-ingress-contract.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `upstream/src/shared/terminal/pty/ingress/pty-startup-ingress.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `upstream/src/shared/terminal/pty/ingress/pty-startup-query.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `upstream/src/shared/terminal/pty/ingress/pty-startup-reply-delivery.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `upstream/src/shared/terminal/pty/ingress/pty-startup-reply-echo-shapes.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `upstream/src/shared/terminal/pty/ingress/terminal-query-reply-delivery.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `upstream/src/shared/terminal/pty/lifecycle/pty-creation-disposition.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `upstream/src/shared/terminal/pty/lifecycle/pty-session-id-format.ts` | 已拆 | 仅保留前台定位所需的旧 PTY 标识和工作树标识解析。 |
| `upstream/src/shared/terminal/pty/lifecycle/retired-pty-incarnations.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `upstream/src/shared/terminal/pty/lifecycle/terminal-foreground-observation.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `upstream/src/shared/terminal/pty/lifecycle/terminal-process-inspection.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `upstream/src/shared/terminal/pty/native-process/posix-controlling-terminal.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `upstream/src/shared/terminal/pty/native-process/pty-process-ceiling-state.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `upstream/src/shared/terminal/pty/native-process/pty-slave-line-discipline-echo.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `upstream/src/shared/terminal/quick-commands/terminal-quick-command-types.ts` | 已删 | 应用的聊天、状态投影、命令菜单或持久会话模型。 |
| `upstream/src/shared/terminal/replay/terminal-scrollback-policy.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `upstream/src/shared/terminal/replay/terminal-serialize-absolute-cursor.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `upstream/src/shared/terminal/terminal-handle-prefix.ts` | 已删 | 应用的聊天、状态投影、命令菜单或持久会话模型。 |
| `upstream/src/shared/terminal/viewport/terminal-line-applied-columns.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `upstream/src/shared/terminal/viewport/terminal-viewport.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `upstream/src/shared/text-generation/launch/claude-background-run-isolation.ts` | 已删 | 原产品链路的通用辅助件，清扫后无 PTY 入口、夹具或仓内调用方引用。 |
| `upstream/src/shared/text/sentence-joining.ts` | 已删 | 原产品链路的通用辅助件，清扫后无 PTY 入口、夹具或仓内调用方引用。 |
| `upstream/src/shared/text/surrogate-safe-text-slice.ts` | 已删 | 原产品链路的通用辅助件，清扫后无 PTY 入口、夹具或仓内调用方引用。 |
| `upstream/src/shared/text/utf8-byte-limits.ts` | 通用 | PTY 运行使用的文件、并发、字段验证、文本或非交互命令辅助。 |
| `upstream/src/shared/ui-chrome/ui-chrome-types.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/updater/automatic-update-mode.ts` | 已删 | 产品集成、导入预览、按键界面、迁移或更新设置。 |
| `upstream/src/shared/validation/zod-salvage.ts` | 已删 | 原产品链路的通用辅助件，清扫后无 PTY 入口、夹具或仓内调用方引用。 |
| `upstream/src/shared/work-items/task-provider-identity.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/work-items/task-providers.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/work-items/task-source-context.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/workspace-cleanup/workspace-cleanup-policy.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/workspace-layout/layout-owner-startup.ts` | 已删 | 桌面显示、健康报告、远程部署或非 PTY provider 服务及其辅助件。 |
| `upstream/src/shared/workspace-layout/tab-groups/tab-types.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/workspace-setup/orca-yaml-hook-types.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/workspace-setup/setup-script-import-providers.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/workspace/creation/workspace-source.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/workspace/identity/floating-workspace-id.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/workspace/identity/workspace-scope.ts` | 已拆 | 仅保留旧 PTY 会话所需的工作区 key 解析，移除侧栏选择和宿主识别。 |
| `upstream/src/shared/worktree/base-refs/base-ref-drift-types.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/worktree/card-display-settings-types.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/worktree/catalog/catalog-version.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/worktree/catalog/worktree-scan-failure.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/worktree/create-types.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/worktree/creation/create-timing-vocabulary.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/worktree/creation/launch-types.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/worktree/host-qualified-identity.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/worktree/id.ts` | 已拆 | 仅保留 PTY 前台进程定位所需的工作树路径解析。 |
| `upstream/src/shared/worktree/identity.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/worktree/lineage-types.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/worktree/paths/orca-workspace-layout.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/worktree/removal/archive-hook-removal-gate.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/worktree/removal/worktree-deletion-preferences.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/worktree/types.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |

### `pty-holder-protocol`

| 基线路径 | 分类 | 理由 |
| --- | --- | --- |
| `LICENSE` | 通用 | 上游 MIT 许可。 |
| `endpoint/daemon-endpoint-paths.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `endpoint/publication/daemon-endpoint-probe.ts` | 通用 | PTY 端点认证、登记或进程代际识别。 |
| `endpoint/publication/daemon-private-file-modes.ts` | 通用 | PTY 端点认证、登记或进程代际识别。 |
| `endpoint/publication/daemon-socket-endpoint-path.ts` | 通用 | PTY 端点认证、登记或进程代际识别。 |
| `health/daemon-health-request-protocol.ts` | 通用 | PTY holder 探活和 I/O 自检。 |
| `history/seed-transfer/terminal-history-seed-transfer-protocol.ts` | 通用 | PTY 历史记录、快照读写与恢复。 |
| `protocol/daemon-checkpoint-file.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `protocol/daemon-create-or-attach-result.ts` | 已拆 | 保留 PTY 创建／重连结果，移除产品 runtime release 登记回执。 |
| `protocol/daemon-errors.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `protocol/daemon-foreground-process-protocol.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `protocol/daemon-hello-protocol.ts` | 已拆 | 保留控制／流握手与终端能力，移除工具／桌面 provider 中继契约。 |
| `protocol/daemon-history-replay-pty.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `protocol/daemon-launch-note-protocol.ts` | 已拆 | 就地保留 v68 启动参数和配置数据契约，移除对完整会话恢复模块的依赖。 |
| `protocol/daemon-protocol-version.ts` | 已拆 | 保留 PTY 版本值、兼容端点表与通用能力，移除产品版本常量。 |
| `protocol/daemon-provider-process-protocol.ts` | 已删 | 桌面显示、健康报告、远程部署或非 PTY provider 服务及其辅助件。 |
| `protocol/daemon-provider-relay-protocol.ts` | 已删 | 桌面显示、健康报告、远程部署或非 PTY provider 服务及其辅助件。 |
| `protocol/daemon-pty-owner-query-protocol.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `protocol/daemon-pty-size.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `protocol/daemon-rpc-contract.ts` | 已拆 | 保留 PTY 请求联合类型，移除桌面 provider 与 bot 工具中继请求。 |
| `protocol/daemon-session-info.ts` | 已拆 | 保留通用 PTY 行为，移除 Orca 产品配置或改用 holder 内部环境名。 |
| `protocol/daemon-stream-events.ts` | 已拆 | 保留 PTY 流、进程和终端状态事件，移除产品 PR 通知。 |
| `protocol/daemon-tool-relay-front-protocol.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `protocol/terminal-modes.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `protocol/terminal-snapshot.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `pty-subprocess/node-pty-error-hints.ts` | 已拆 | 保留通用恢复提示及旧错误前缀识别，移除产品重启提示。 |
| `terminal-cursor-context.ts` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `transport/client/daemon-client-hello-handshake.ts` | 已拆 | 保留认证、协议版本和 PTY 帧协商，移除桌面 provider／工具中继协商。 |
| `transport/client/daemon-client-listener-registry.ts` | 通用 | PTY 控制连接、双向流分帧及限流。 |
| `transport/client/daemon-client-ndjson-readers.ts` | 通用 | PTY 控制连接、双向流分帧及限流。 |
| `transport/client/daemon-client-notify-settlement.ts` | 通用 | PTY 控制连接、双向流分帧及限流。 |
| `transport/client/daemon-client-pending-requests.ts` | 通用 | PTY 控制连接、双向流分帧及限流。 |
| `transport/client/daemon-client-rpc-request.ts` | 通用 | PTY 控制连接、双向流分帧及限流。 |
| `transport/client/daemon-client-socket-connect.ts` | 通用 | PTY 控制连接、双向流分帧及限流。 |
| `transport/client/daemon-client-token.ts` | 通用 | PTY 控制连接、双向流分帧及限流。 |
| `transport/client/daemon-client.ts` | 通用 | PTY 控制连接、双向流分帧及限流。 |
| `transport/client/daemon-responsive-deadline.ts` | 通用 | PTY 控制连接、双向流分帧及限流。 |
| `transport/framing/daemon-stream-binary-framing.ts` | 通用 | PTY 控制连接、双向流分帧及限流。 |
| `transport/framing/daemon-stream-data-split.ts` | 通用 | PTY 控制连接、双向流分帧及限流。 |
| `transport/framing/daemon-stream-ingest-turn-bound.ts` | 通用 | PTY 控制连接、双向流分帧及限流。 |
| `upstream/src/main/providers/pty/process-inspection.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `upstream/src/shared/agent-hook-listener/transport/agent-hook-relay.ts` | 已删 | 机器人、连接器或 bot 工具中继及其专用契约。 |
| `upstream/src/shared/agent-launch/catalog/tui-agent-config-types.ts` | 已拆 | 保留 TUI 识别和写入参数形状，移除应用预写信任与草稿环境接口。 |
| `upstream/src/shared/agent-launch/catalog/tui-agent-config.ts` | 已拆 | 保留真实 TUI 的识别和写入参数，移除 Orca 团队、草稿环境与预写信任配置。 |
| `upstream/src/shared/agent-launch/catalog/tui-agent.ts` | 已拆 | 保留可独立运行的 TUI 类型，移除 Orca 团队模式。 |
| `upstream/src/shared/agent-launch/choices/agent-effort-level.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-launch/startup/claude-chat-entrypoint.ts` | 已删 | 产品 shell、环境覆盖、账户 shim、安装产物或为这些路径服务的辅助件。 |
| `upstream/src/shared/agent-launch/startup/codex-startup-delivery.ts` | 已拆 | 保留 Codex 原生参数和 shell-ready 时序，移除产品图片启动包裹。 |
| `upstream/src/shared/agent-launch/startup/codex-startup-image-command.ts` | 已删 | 产品 shell、环境覆盖、账户 shim、安装产物或为这些路径服务的辅助件。 |
| `upstream/src/shared/agent-launch/startup/omp-draft-launch.ts` | 已删 | 产品 shell、环境覆盖、账户 shim、安装产物或为这些路径服务的辅助件。 |
| `upstream/src/shared/agent-launch/startup/omp-fresh-launch.ts` | 已删 | 产品 shell、环境覆盖、账户 shim、安装产物或为这些路径服务的辅助件。 |
| `upstream/src/shared/agent-launch/startup/parent-agent-session-env.ts` | 已拆 | 保留父 provider 会话身份隔离，移除 Orca 结构化聊天入口覆盖。 |
| `upstream/src/shared/agent-launch/startup/tui-agent-startup-shell.ts` | 已拆 | 仅保留通用 shell 类型及跨 shell 参数引用。 |
| `upstream/src/shared/agent-session/lifecycle/agent-session-resume.ts` | 已拆 | 仅保留 PTY 认领所需的可恢复 TUI 名单和标识校验。 |
| `upstream/src/shared/agent-session/lifecycle/operations/agent-session-host-authority.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `upstream/src/shared/agent-session/lifecycle/resume/provider-session-live-settings.ts` | 已删 | 结构化聊天、应用启动规划、档案／账户、自动化或其类型闭包。 |
| `upstream/src/shared/agent-session/lifecycle/resume/sleeping-agent-launch-config.ts` | 已删 | 调用方构建逻辑已删除，既有启动配置数据形状并入 `protocol/daemon-launch-note-protocol.ts`。 |
| `upstream/src/shared/agent-session/options/launch/agent-session-option-agent-args.ts` | 已拆 | 保留通用 agent 参数边界，移除团队模式的 Claude 别名。 |
| `upstream/src/shared/agent-status/contracts/agent-status-types.ts` | 通用 | TUI 前台识别、参数、标题或状态协议。 |
| `upstream/src/shared/agent-status/identity/terminal-agent.ts` | 通用 | TUI 前台识别、参数、标题或状态协议。 |
| `upstream/src/shared/agent-status/process/agent-command-line-entrypoint.ts` | 通用 | TUI 前台识别、参数、标题或状态协议。 |
| `upstream/src/shared/agent-status/process/agent-headless-command.ts` | 通用 | TUI 前台识别、参数、标题或状态协议。 |
| `upstream/src/shared/agent-status/process/agent-node-entrypoint-identities.ts` | 通用 | TUI 前台识别、参数、标题或状态协议。 |
| `upstream/src/shared/agent-status/process/agent-node-package-entrypoints.ts` | 通用 | TUI 前台识别、参数、标题或状态协议。 |
| `upstream/src/shared/agent-status/process/agent-process-recognition.ts` | 已拆 | 保留真实可执行名、解释器和前台识别，移除 Orca 团队及上游生成的 OMP、Codex 包装识别。 |
| `upstream/src/shared/agent-status/process/ante-headless-command.ts` | 通用 | TUI 前台识别、参数、标题或状态协议。 |
| `upstream/src/shared/agent-status/process/codebuddy-headless-command.ts` | 通用 | TUI 前台识别、参数、标题或状态协议。 |
| `upstream/src/shared/agent-status/process/dsb-headless-command.ts` | 通用 | TUI 前台识别、参数、标题或状态协议。 |
| `upstream/src/shared/agent-status/process/dsh-launch-command.ts` | 通用 | TUI 前台识别、参数、标题或状态协议。 |
| `upstream/src/shared/agent-status/process/muse-headless-command.ts` | 通用 | TUI 前台识别、参数、标题或状态协议。 |
| `upstream/src/shared/agent-status/process/node-interpreter-options.ts` | 通用 | TUI 前台识别、参数、标题或状态协议。 |
| `upstream/src/shared/agent-status/process/prime-agent-headless-command.ts` | 通用 | TUI 前台识别、参数、标题或状态协议。 |
| `upstream/src/shared/agent-status/process/print-mode-headless-command.ts` | 通用 | TUI 前台识别、参数、标题或状态协议。 |
| `upstream/src/shared/agent-status/process/qoder-headless-command.ts` | 通用 | TUI 前台识别、参数、标题或状态协议。 |
| `upstream/src/shared/agent-status/process/reasonix-headless-command.ts` | 通用 | TUI 前台识别、参数、标题或状态协议。 |
| `upstream/src/shared/agent-status/process/zcode-headless-command.ts` | 通用 | TUI 前台识别、参数、标题或状态协议。 |
| `upstream/src/shared/app-lifecycle/app-environment.ts` | 已删 | 应用设置、界面、工作区目录或产品集成依赖。 |
| `upstream/src/shared/cli/command-option-occurrence.ts` | 通用 | TUI 前台识别、参数、标题或状态协议。 |
| `upstream/src/shared/cli/orca-cli-command-name.ts` | 已删 | Orca 专用 CLI、Teams 启动及 shim。 |
| `upstream/src/shared/concurrency/event-loop-yield.ts` | 通用 | PTY 运行使用的文件、并发、字段验证、文本或非交互命令辅助。 |
| `upstream/src/shared/errors/errno-code.ts` | 通用 | PTY 运行使用的文件、并发、字段验证、文本或非交互命令辅助。 |
| `upstream/src/shared/github/repositories/links.ts` | 已删 | 代码托管、提交生成、评审或桌面 PR 通知链路。 |
| `upstream/src/shared/json-stream/bounded-utf8-prefix.ts` | 通用 | PTY 控制连接、双向流分帧及限流。 |
| `upstream/src/shared/json-stream/main-process-ndjson-framer.ts` | 通用 | PTY 控制连接、双向流分帧及限流。 |
| `upstream/src/shared/network/unix-socket-path-limit.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `upstream/src/shared/shell/command-resolution/command-token-scanner.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `upstream/src/shared/shell/launch/command-environment.ts` | 已删 | 产品安装、配置恢复或路径合并的辅助件。 |
| `upstream/src/shared/shell/launch/environment-overlay.ts` | 已删 | 产品安装、配置恢复或路径合并的辅助件。 |
| `upstream/src/shared/shell/launch/powershell-native-argument.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `upstream/src/shared/shell/wsl/wsl-guest-root-marker.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `upstream/src/shared/source-control/ai/generation/commit-message-prompt.ts` | 已删 | 代码托管、提交生成、评审或桌面 PR 通知链路。 |
| `upstream/src/shared/source-control/ai/generation/generation-argument.ts` | 已删 | 代码托管、提交生成、评审或桌面 PR 通知链路。 |
| `upstream/src/shared/terminal-themes/classic.ts` | 已删 | 桌面显示、健康报告、远程部署或非 PTY provider 服务及其辅助件。 |
| `upstream/src/shared/terminal-themes/defaults.ts` | 已删 | 桌面显示、健康报告、远程部署或非 PTY provider 服务及其辅助件。 |
| `upstream/src/shared/terminal-themes/popular-dark-core.ts` | 已删 | 桌面显示、健康报告、远程部署或非 PTY provider 服务及其辅助件。 |
| `upstream/src/shared/terminal-themes/popular-dark-extended.ts` | 已删 | 桌面显示、健康报告、远程部署或非 PTY provider 服务及其辅助件。 |
| `upstream/src/shared/terminal-themes/popular-dark.ts` | 已删 | 桌面显示、健康报告、远程部署或非 PTY provider 服务及其辅助件。 |
| `upstream/src/shared/terminal-themes/popular-light.ts` | 已删 | 桌面显示、健康报告、远程部署或非 PTY provider 服务及其辅助件。 |
| `upstream/src/shared/terminal-themes/terminal-theme-catalog-merge.ts` | 已删 | 桌面显示、健康报告、远程部署或非 PTY provider 服务及其辅助件。 |
| `upstream/src/shared/terminal-themes/terminal-theme-catalog.ts` | 已删 | 桌面显示、健康报告、远程部署或非 PTY provider 服务及其辅助件。 |
| `upstream/src/shared/terminal-themes/terminal-theme-defaults.ts` | 已删 | 桌面显示、健康报告、远程部署或非 PTY provider 服务及其辅助件。 |
| `upstream/src/shared/terminal-themes/types.ts` | 已删 | 桌面显示、健康报告、远程部署或非 PTY provider 服务及其辅助件。 |
| `upstream/src/shared/terminal/images/terminal-image-protocol.ts` | 已删 | 桌面显示、健康报告、远程部署或非 PTY provider 服务及其辅助件。 |
| `upstream/src/shared/terminal/links/terminal-github-pr-link-detector.ts` | 已删 | 代码托管、提交生成、评审或桌面 PR 通知链路。 |
| `upstream/src/shared/terminal/links/terminal-osc-link-ranges.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `upstream/src/shared/terminal/output/shell-ready-marker-timing.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `upstream/src/shared/terminal/protocol/escape/terminal-cursor-restore.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `upstream/src/shared/terminal/protocol/escape/terminal-synchronized-output-scan.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `upstream/src/shared/terminal/protocol/queries/terminal-osc-color-reply.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `upstream/src/shared/terminal/protocol/queries/terminal-view-attributes.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `upstream/src/shared/terminal/pty/admission/spawn-admission-contract.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `upstream/src/shared/terminal/pty/ingress/pty-owner-color-query-colors.ts` | 已拆 | 保留 OSC 颜色协商和原默认色值，移除产品主题目录。 |
| `upstream/src/shared/terminal/pty/ingress/pty-startup-ingress-intent.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `upstream/src/shared/terminal/pty/lifecycle/pty-incarnation.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `upstream/src/shared/terminal/pty/lifecycle/pty-owner-backend.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `upstream/src/shared/terminal/pty/lifecycle/pty-write-settlement.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `upstream/src/shared/terminal/pty/lifecycle/terminal-exit-cause.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `upstream/src/shared/terminal/pty/lifecycle/terminal-owner.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `upstream/src/shared/terminal/pty/lifecycle/terminal-spawn-error-copy.ts` | 已拆 | 保留通用 PTY 资源异常提示，移除产品 UI 文案。 |
| `upstream/src/shared/terminal/pty/lifecycle/terminal-start-failure.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `upstream/src/shared/terminal/pty/native-process/xterm-conpty-options.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `upstream/src/shared/terminal/runtime-policy/terminal-limit-policy.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `upstream/src/shared/terminal/runtime/runtime-terminal-contracts.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `upstream/src/shared/text/own-retained-string.ts` | 通用 | PTY 运行使用的文件、并发、字段验证、文本或非交互命令辅助。 |
| `upstream/src/shared/text/owned-utf16-suffix.ts` | 通用 | PTY 运行使用的文件、并发、字段验证、文本或非交互命令辅助。 |
| `upstream/src/shared/workspace-layout/stable-pane-id.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `upstream/src/shared/workspace-layout/terminal-surface-id.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `upstream/src/shared/workspace-layout/terminal-surfaces/terminal-tab-id.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |

### `pty-holder-write`

| 基线路径 | 分类 | 理由 |
| --- | --- | --- |
| `LICENSE` | 通用 | 上游 MIT 许可。 |
| `upstream/src/main/daemon/emulation/headless-terminal-rows.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `upstream/src/main/daemon/emulation/terminal-screen-projection.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `upstream/src/main/runtime/agent-state-rules/active-agent-state-rules.ts` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/main/runtime/agent-state-rules/agent-state-rule-matchers.ts` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/main/runtime/agent-state-rules/agent-state-rule-pattern-safety.ts` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/main/runtime/agent-state-rules/agent-state-rules-bundle.ts` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/main/runtime/agent-state-rules/agent-state-rules-catalog.ts` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/main/runtime/agent-state-rules/agent-state-rules-release.json` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/main/runtime/agent-state-rules/agent-state-rules-schema.ts` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/main/runtime/agent-state-rules/agent-state-text-anchors.ts` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/main/runtime/agent-state-rules/antigravity-text-composer.ts` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/main/runtime/agent-state-rules/antigravity.json` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/main/runtime/agent-state-rules/blocked-text-layer.ts` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/main/runtime/agent-state-rules/claude.json` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/main/runtime/agent-state-rules/cline.json` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/main/runtime/agent-state-rules/codex.json` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/main/runtime/agent-state-rules/copilot.json` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/main/runtime/agent-state-rules/cursor.json` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/main/runtime/agent-state-rules/dsh.json` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/main/runtime/agent-state-rules/hermes.json` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/main/runtime/agent-state-rules/omp.json` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/main/runtime/agent-state-rules/opencode.json` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/main/runtime/agent-state-rules/opencode2.json` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/main/runtime/agent-state-rules/pi.json` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/main/runtime/agent-state-rules/prime-agent.json` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/main/runtime/agent-state-rules/unknown-pane.json` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/main/runtime/terminal/input/agent-prompt-signals.ts` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/main/runtime/terminal/input/terminal-agent-prompt-guards.ts` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/main/runtime/terminal/input/terminal-agent-prompt.ts` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/main/runtime/terminal/wait/antigravity-permission-prompt-context.ts` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/main/runtime/terminal/wait/antigravity-permission-prompt.ts` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/main/runtime/terminal/wait/antigravity-readiness-screen.ts` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/main/runtime/terminal/wait/blocked-tail-screen-clear.ts` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/main/runtime/terminal/wait/claude-open-dialog-hold.ts` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/main/runtime/terminal/wait/launch-unexpected-composer-text.ts` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/main/runtime/terminal/wait/startup-dialog-blocked-signals.ts` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/main/runtime/terminal/wait/terminal-wait-tail-window.ts` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/renderer/src/components/native-chat/session/terminal/send/native-chat-paste-landed.ts` | 已拆 | 现为 `upstream/src/shared/agent-launch/startup/agent-paste-chip.ts`。保留从 CLI 画面识别大文本折叠占位的规则，迁离桌面聊天树。 |
| `upstream/src/shared/agent-launch/catalog/tui-agent-config-types.ts` | 已拆 | 保留 TUI 识别和写入参数形状，移除应用预写信任与草稿环境接口。 |
| `upstream/src/shared/agent-launch/catalog/tui-agent-config.ts` | 已拆 | 保留真实 TUI 的识别和写入参数，移除 Orca 团队、草稿环境与预写信任配置。 |
| `upstream/src/shared/agent-launch/catalog/tui-agent.ts` | 已拆 | 保留可独立运行的 TUI 类型，移除 Orca 团队模式。 |
| `upstream/src/shared/agent-launch/startup/agent-prompt-injection.ts` | 已拆 | 保留输入、草稿与粘贴校验，改接拆出的 TUI 占位识别。 |
| `upstream/src/shared/agent-launch/startup/agent-tui-input-clear.ts` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/shared/agent-status/identity/terminal-agent.ts` | 通用 | TUI 前台识别、参数、标题或状态协议。 |
| `upstream/src/shared/cli/orca-cli-command-name.ts` | 已删 | Orca 专用 CLI、Teams 启动及 shim。 |
| `upstream/src/shared/schema/lazy-zod-schema.ts` | 通用 | PTY 运行使用的文件、并发、字段验证、文本或非交互命令辅助。 |
| `upstream/src/shared/terminal/input/dsh-composer-draft.ts` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/shared/terminal/input/terminal-composer-draft.ts` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/shared/terminal/input/terminal-composer-stock-placeholder.ts` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/shared/terminal/input/terminal-cursor-line-context.ts` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/shared/terminal/input/terminal-grid-cursor-line-context.ts` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/shared/terminal/input/terminal-input.ts` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `upstream/src/shared/terminal/runtime/runtime-terminal-contracts.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `upstream/src/shared/terminal/viewport/terminal-line-applied-columns.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `upstream/src/shared/text/regex-escaping.ts` | 通用 | PTY 运行使用的文件、并发、字段验证、文本或非交互命令辅助。 |
| `upstream/src/shared/text/utf8-byte-limits.ts` | 通用 | PTY 运行使用的文件、并发、字段验证、文本或非交互命令辅助。 |

### `pty-holder-mirror`

| 基线路径 | 分类 | 理由 |
| --- | --- | --- |
| `LICENSE` | 通用 | 上游 MIT 许可。 |
| `vendor/src/main/daemon/emulation/conpty-reflow-viewport.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `vendor/src/main/daemon/emulation/headless-emulator-modes.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `vendor/src/main/daemon/emulation/headless-emulator.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `vendor/src/main/daemon/emulation/headless-osc-link-ranges.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `vendor/src/main/daemon/emulation/headless-terminal-rows.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `vendor/src/main/daemon/emulation/osc7-file-uri.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `vendor/src/main/daemon/emulation/osc7-uri-extraction.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `vendor/src/main/daemon/emulation/startup-device-attributes-responder.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `vendor/src/main/daemon/emulation/terminal-frame-restore-sequences.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `vendor/src/main/daemon/emulation/terminal-mode-rehydrate-sequences.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `vendor/src/main/daemon/emulation/terminal-osc-cwd-title-scanner.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `vendor/src/main/daemon/emulation/terminal-snapshot-ansi-buffers.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `vendor/src/main/daemon/emulation/terminal-view-attribute-responder.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `vendor/src/main/daemon/emulation/xterm-env-polyfill.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `vendor/src/main/daemon/endpoint/identity/daemon-pid-file-parse.ts` | 通用 | PTY 端点认证、登记或进程代际识别。 |
| `vendor/src/main/daemon/history/restoration/cold-restore-replay-writer.ts` | 通用 | PTY 历史记录、快照读写与恢复。 |
| `vendor/src/main/daemon/history/restoration/history-reader.ts` | 通用 | PTY 历史记录、快照读写与恢复。 |
| `vendor/src/main/daemon/history/restoration/terminal-checkpoint-serializer.ts` | 通用 | PTY 历史记录、快照读写与恢复。 |
| `vendor/src/main/daemon/history/restoration/terminal-history-checkpoint-reader.ts` | 通用 | PTY 历史记录、快照读写与恢复。 |
| `vendor/src/main/daemon/history/restoration/terminal-history-cold-restore-info.ts` | 通用 | PTY 历史记录、快照读写与恢复。 |
| `vendor/src/main/daemon/history/restoration/terminal-history-dimensions.ts` | 通用 | PTY 历史记录、快照读写与恢复。 |
| `vendor/src/main/daemon/history/restoration/terminal-history-legacy-scrollback-restore.ts` | 通用 | PTY 历史记录、快照读写与恢复。 |
| `vendor/src/main/daemon/history/restoration/terminal-history-probe.ts` | 通用 | PTY 历史记录、快照读写与恢复。 |
| `vendor/src/main/daemon/history/restoration/terminal-history-restorable-retention.ts` | 通用 | PTY 历史记录、快照读写与恢复。 |
| `vendor/src/main/daemon/history/storage/history-manager.ts` | 通用 | PTY 历史记录、快照读写与恢复。 |
| `vendor/src/main/daemon/history/storage/history-paths.ts` | 通用 | PTY 历史记录、快照读写与恢复。 |
| `vendor/src/main/daemon/history/storage/terminal-history-file-limits.ts` | 通用 | PTY 历史记录、快照读写与恢复。 |
| `vendor/src/main/daemon/history/storage/terminal-history-file-reader.ts` | 通用 | PTY 历史记录、快照读写与恢复。 |
| `vendor/src/main/daemon/history/storage/terminal-history-log.ts` | 通用 | PTY 历史记录、快照读写与恢复。 |
| `vendor/src/main/daemon/history/storage/terminal-history-manager-options.ts` | 通用 | PTY 历史记录、快照读写与恢复。 |
| `vendor/src/main/daemon/history/storage/terminal-history-metadata.ts` | 通用 | PTY 历史记录、快照读写与恢复。 |
| `vendor/src/main/daemon/history/storage/terminal-history-mutation-tracker.ts` | 通用 | PTY 历史记录、快照读写与恢复。 |
| `vendor/src/main/daemon/history/storage/terminal-history-recovery-freezes.ts` | 通用 | PTY 历史记录、快照读写与恢复。 |
| `vendor/src/main/daemon/history/storage/terminal-history-recovery-quarantine.ts` | 通用 | PTY 历史记录、快照读写与恢复。 |
| `vendor/src/main/daemon/history/storage/terminal-history-session-files.ts` | 通用 | PTY 历史记录、快照读写与恢复。 |
| `vendor/src/main/daemon/history/storage/terminal-history-session-tombstone.ts` | 通用 | PTY 历史记录、快照读写与恢复。 |
| `vendor/src/main/daemon/history/storage/terminal-history-session-writer.ts` | 通用 | PTY 历史记录、快照读写与恢复。 |
| `vendor/src/main/daemon/launch/daemon-legacy-process-liveness.ts` | 通用 | PTY 主进程与子进程启动、前台查询、会话及 shell 生命周期。 |
| `vendor/src/main/daemon/providers/adapter/daemon-preserved-endpoint-loss.ts` | 通用 | PTY 端点认证、登记或进程代际识别。 |
| `vendor/src/main/daemon/providers/adapter/daemon-pty-adapter.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `vendor/src/main/daemon/providers/adapter/daemon-pty-input-closed-incarnations.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `vendor/src/main/daemon/providers/adapter/daemon-pty-provider-sequence.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `vendor/src/main/daemon/providers/routing/daemon-legacy-adapters.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `vendor/src/main/daemon/providers/routing/daemon-session-owner-attach.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `vendor/src/main/daemon/providers/routing/daemon-session-owner-choice.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `vendor/src/main/daemon/providers/routing/daemon-session-owner-inventory.ts` | 通用 | PTY 会话、owner、回执、协议和稳定终端标识。 |
| `vendor/src/main/filesystem/asar-transparent-fs.ts` | 已删 | 产品 shell、环境覆盖、账户 shim、安装产物或为这些路径服务的辅助件。 |
| `vendor/src/main/filesystem/host-tree-removal-failure.ts` | 通用 | PTY 运行使用的文件、并发、字段验证、文本或非交互命令辅助。 |
| `vendor/src/main/filesystem/host-tree-removal.ts` | 已拆 | 保留临时文件树清理和有界重试，使用 Node 文件系统接口。 |
| `vendor/src/main/runtime/rpc/methods/terminal/terminal-stream-replay.ts` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `vendor/src/main/runtime/rpc/methods/terminal/terminal-stream-types.ts` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `vendor/src/main/runtime/rpc/terminal/terminal-output-frame-chunks.ts` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `vendor/src/main/runtime/rpc/terminal/terminal-stream-byte-length.ts` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `vendor/src/main/runtime/terminal/output/terminal-published-output-ring.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `vendor/src/renderer/src/components/terminal-pane/snapshots/terminal-snapshot-replay-paint.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `vendor/src/shared/agent-status/title/osc-title-extraction.ts` | 通用 | TUI 前台识别、参数、标题或状态协议。 |
| `vendor/src/shared/concurrency/priority-semaphore.ts` | 通用 | PTY 运行使用的文件、并发、字段验证、文本或非交互命令辅助。 |
| `vendor/src/shared/execution-host/execution-host.ts` | 通用 | 操作系统的 PTY 进程观测、资源范围、退出或平台适配。 |
| `vendor/src/shared/file-access/cross-platform-path.ts` | 通用 | PTY 运行使用的文件、并发、字段验证、文本或非交互命令辅助。 |
| `vendor/src/shared/file-access/windows-path-access.ts` | 通用 | PTY 运行使用的文件、并发、字段验证、文本或非交互命令辅助。 |
| `vendor/src/shared/file-access/wsl-paths.ts` | 通用 | PTY 运行使用的文件、并发、字段验证、文本或非交互命令辅助。 |
| `vendor/src/shared/file-content/node-bounded-file-reader.ts` | 通用 | PTY 运行使用的文件、并发、字段验证、文本或非交互命令辅助。 |
| `vendor/src/shared/file-write/windows-retry-file-operations.ts` | 通用 | PTY 运行使用的文件、并发、字段验证、文本或非交互命令辅助。 |
| `vendor/src/shared/file-write/windows-transient-lock-removal.ts` | 通用 | PTY 运行使用的文件、并发、字段验证、文本或非交互命令辅助。 |
| `vendor/src/shared/open-directory.ts` | 通用 | PTY 运行使用的文件、并发、字段验证、文本或非交互命令辅助。 |
| `vendor/src/shared/program-status/protocol.ts` | 通用 | TUI 前台识别、参数、标题或状态协议。 |
| `vendor/src/shared/program-status/query-responder.ts` | 通用 | TUI 前台识别、参数、标题或状态协议。 |
| `vendor/src/shared/terminal/appearance/terminal-unicode-provider.ts` | 已拆 | 保留通用 PTY 行为，移除 Orca 产品配置或改用 holder 内部环境名。 |
| `vendor/src/shared/terminal/input/terminal-cursor-line-context.ts` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `vendor/src/shared/terminal/input/terminal-grid-cursor-line-context.ts` | 通用 | TUI 就绪、审批和输入状态识别，或终端写入和启动。 |
| `vendor/src/shared/terminal/output/osc7-path-text.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `vendor/src/shared/terminal/protocol/escape/terminal-alternate-screen-split.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `vendor/src/shared/terminal/protocol/escape/terminal-escape-introducer.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `vendor/src/shared/terminal/protocol/escape/terminal-partial-escape-tail.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `vendor/src/shared/terminal/protocol/input-modes/terminal-focus-reports.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `vendor/src/shared/terminal/protocol/input-modes/terminal-mode-reset-profiles.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `vendor/src/shared/terminal/protocol/input-modes/terminal-mouse-encoding.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `vendor/src/shared/terminal/protocol/queries/conpty-device-attributes.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `vendor/src/shared/terminal/protocol/queries/terminal-reply-query-extraction.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `vendor/src/shared/terminal/protocol/queries/terminal-reply-query-scan.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `vendor/src/shared/terminal/replay/terminal-scrollback-policy.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `vendor/src/shared/terminal/replay/terminal-serialize-absolute-cursor.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `vendor/src/shared/terminal/stream/terminal-multiplex-flow-control.ts` | 通用 | PTY 控制连接、双向流分帧及限流。 |
| `vendor/src/shared/terminal/viewport/terminal-line-applied-columns.ts` | 通用 | 终端 emulation、控制序列、画面投影或回放。 |
| `vendor/src/shared/text/utf8-byte-limits.ts` | 通用 | PTY 运行使用的文件、并发、字段验证、文本或非交互命令辅助。 |
