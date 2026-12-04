# PTY holder 共享契约来源

CUBE-V2-FIX-4 清扫后保留 97 份上游源码或规则文件。现行逐文件状态、删除与拆分原因见 [边界清扫清单](../pty-holder/BOUNDARY-SWEEP.md)。下方来源表保留原审核记录。

依据 Super 追加 64 迁移。Orca 基线为 `60f0d45851bd1ec1c630dc151082478f205988b6`。源文件先整份复制，再按需裁剪，见 [MIT 许可](LICENSE)。共享包提供 v68 线协议、客户端传输、端点路径与共享写端口。

上游 blob 没有变化的复制件沿用原文件头的出处提交。

| 文件 | 标记 | 上游 `git show 60f0d45851bd1ec1c630dc151082478f205988b6:<路径>` | 差异与理由 |
| --- | --- | --- | --- |
| `endpoint/publication/daemon-endpoint-probe.ts` | 原样 | `src/main/daemon/endpoint/publication/daemon-endpoint-probe.ts` | 仅来源头／目录导入。 |
| `endpoint/publication/daemon-private-file-modes.ts` | 原样 | `src/main/daemon/endpoint/publication/daemon-private-file-modes.ts` | 仅来源头／目录导入。 |
| `endpoint/publication/daemon-socket-endpoint-path.ts` | 裁剪 | `src/main/daemon/endpoint/publication/daemon-socket-endpoint-path.ts` | 替换超长 socket 回退目录前缀，隔开 Orca 桌面与 holder 命名空间；保留私有目录所有权和长度检查。 |
| `history/seed-transfer/terminal-history-seed-transfer-protocol.ts` | 原样 | `src/main/daemon/history/seed-transfer/terminal-history-seed-transfer-protocol.ts` | 仅来源头／目录导入。 |
| `protocol/daemon-checkpoint-file.ts` | 原样 | `src/main/daemon/protocol/daemon-checkpoint-file.ts` | 仅来源头／目录导入。 |
| `protocol/daemon-create-or-attach-result.ts` | 原样 | `src/main/daemon/protocol/daemon-create-or-attach-result.ts` | 仅来源头／目录导入。 |
| `protocol/daemon-errors.ts` | 原样 | `src/main/daemon/protocol/daemon-errors.ts` | 仅来源头／目录导入。 |
| `protocol/daemon-foreground-process-protocol.ts` | 原样 | `src/main/daemon/protocol/daemon-foreground-process-protocol.ts` | 仅来源头／目录导入。 |
| `protocol/daemon-hello-protocol.ts` | 裁剪 | `src/main/daemon/protocol/daemon-hello-protocol.ts` | 追加 63 在 hello 协商新增可选的 terminalSendReceipts。 |
| `protocol/daemon-history-replay-pty.ts` | 原样 | `src/main/daemon/protocol/daemon-history-replay-pty.ts` | 仅来源头／目录导入。 |
| `protocol/daemon-launch-note-protocol.ts` | 原样 | `src/main/daemon/protocol/daemon-launch-note-protocol.ts` | 仅来源头／目录导入。 |
| `protocol/daemon-protocol-version.ts` | 原样 | `src/main/daemon/protocol/daemon-protocol-version.ts` | 仅来源头／目录导入。 |
| `protocol/daemon-provider-process-protocol.ts` | 原样 | `src/main/daemon/protocol/daemon-provider-process-protocol.ts` | 仅来源头／目录导入。 |
| `protocol/daemon-provider-relay-protocol.ts` | 原样 | `src/main/daemon/protocol/daemon-provider-relay-protocol.ts` | 仅来源头／目录导入。 |
| `protocol/daemon-pty-owner-query-protocol.ts` | 原样 | `src/main/daemon/protocol/daemon-pty-owner-query-protocol.ts` | 仅来源头／目录导入。 |
| `protocol/daemon-pty-size.ts` | 原样 | `src/main/daemon/protocol/daemon-pty-size.ts` | 仅来源头／目录导入。 |
| `protocol/daemon-rpc-contract.ts` | 原样 | `src/main/daemon/protocol/daemon-rpc-contract.ts` | 仅来源头／目录导入。 |
| `protocol/daemon-session-info.ts` | 原样 | `src/main/daemon/protocol/daemon-session-info.ts` | 仅来源头／目录导入。 |
| `protocol/daemon-stream-events.ts` | 原样 | `src/main/daemon/protocol/daemon-stream-events.ts` | 仅来源头／目录导入。 |
| `protocol/daemon-tool-relay-front-protocol.ts` | 原样 | `src/main/daemon/protocol/daemon-tool-relay-front-protocol.ts` | 仅来源头／目录导入。 |
| `protocol/terminal-modes.ts` | 原样 | `src/main/daemon/protocol/terminal-modes.ts` | 仅来源头／目录导入。 |
| `protocol/terminal-snapshot.ts` | 原样 | `src/main/daemon/protocol/terminal-snapshot.ts` | 仅来源头／目录导入。 |
| `pty-subprocess/node-pty-error-hints.ts` | 原样 | `src/main/daemon/pty-subprocess/node-pty-error-hints.ts` | 仅来源头／目录导入。 |
| `transport/client/daemon-client-hello-handshake.ts` | 裁剪 | `src/main/daemon/transport/client/daemon-client-hello-handshake.ts` | 读取可选的 terminalSendReceipts，缺省保留原客户端行为。 |
| `transport/client/daemon-client-listener-registry.ts` | 原样 | `src/main/daemon/transport/client/daemon-client-listener-registry.ts` | 仅来源头／目录导入。 |
| `transport/client/daemon-client-ndjson-readers.ts` | 原样 | `src/main/daemon/transport/client/daemon-client-ndjson-readers.ts` | 仅来源头／目录导入。 |
| `transport/client/daemon-client-notify-settlement.ts` | 原样 | `src/main/daemon/transport/client/daemon-client-notify-settlement.ts` | 仅来源头／目录导入。 |
| `transport/client/daemon-client-pending-requests.ts` | 原样 | `src/main/daemon/transport/client/daemon-client-pending-requests.ts` | 仅来源头／目录导入。 |
| `transport/client/daemon-client-rpc-request.ts` | 原样 | `src/main/daemon/transport/client/daemon-client-rpc-request.ts` | 仅来源头／目录导入。 |
| `transport/client/daemon-client-socket-connect.ts` | 原样 | `src/main/daemon/transport/client/daemon-client-socket-connect.ts` | 仅来源头／目录导入。 |
| `transport/client/daemon-client-token.ts` | 原样 | `src/main/daemon/transport/client/daemon-client-token.ts` | 仅来源头／目录导入。 |
| `transport/client/daemon-client.ts` | 裁剪 | `src/main/daemon/transport/client/daemon-client.ts` | 公开握手中协商的 terminalSendReceipts 能力。 |
| `transport/client/daemon-responsive-deadline.ts` | 原样 | `src/main/daemon/transport/client/daemon-responsive-deadline.ts` | 仅来源头／目录导入。 |
| `transport/framing/daemon-stream-binary-framing.ts` | 原样 | `src/main/daemon/transport/framing/daemon-stream-binary-framing.ts` | 仅来源头／目录导入。 |
| `transport/framing/daemon-stream-data-split.ts` | 原样 | `src/main/daemon/transport/framing/daemon-stream-data-split.ts` | 仅来源头／目录导入。 |
| `transport/framing/daemon-stream-ingest-turn-bound.ts` | 原样 | `src/main/daemon/transport/framing/daemon-stream-ingest-turn-bound.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/providers/pty/process-inspection.ts` | 裁剪 | `src/main/providers/pty/process-inspection.ts` | 仅保留 v68 所用的 PtyProcessInspectionOptions 声明。 |
| `upstream/src/shared/agent-hook-listener/transport/agent-hook-relay.ts` | 裁剪 | `src/shared/agent-hook-listener/transport/agent-hook-relay.ts` | 保留原 AgentHookSource 词表/匹配；移除上层 SSH hook relay 报文与截断逻辑。 |
| `upstream/src/shared/agent-launch/catalog/tui-agent-config-types.ts` | 裁剪 | `src/shared/agent-launch/catalog/tui-agent-config-types.ts` | 移除无人读取的 worker 启动标记，保留通用 composer 就绪和粘贴契约。 |
| `upstream/src/shared/agent-launch/catalog/tui-agent-config.ts` | 裁剪 | `src/shared/agent-launch/catalog/tui-agent-config.ts` | 移除 Claude 配置中的 worker 启动标记，保留现有 composer 就绪信号。 |
| `upstream/src/shared/agent-launch/catalog/tui-agent.ts` | 原样 | `src/shared/agent-launch/catalog/tui-agent.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-launch/choices/agent-effort-level.ts` | 原样 | `src/shared/agent-launch/choices/agent-effort-level.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-launch/startup/claude-chat-entrypoint.ts` | 原样 | `src/shared/agent-launch/startup/claude-chat-entrypoint.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-launch/startup/codex-startup-delivery.ts` | 原样 | `src/shared/agent-launch/startup/codex-startup-delivery.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-launch/startup/codex-startup-image-command.ts` | 原样 | `src/shared/agent-launch/startup/codex-startup-image-command.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-launch/startup/omp-draft-launch.ts` | 原样 | `src/shared/agent-launch/startup/omp-draft-launch.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-launch/startup/omp-fresh-launch.ts` | 原样 | `src/shared/agent-launch/startup/omp-fresh-launch.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-launch/startup/parent-agent-session-env.ts` | 原样 | `src/shared/agent-launch/startup/parent-agent-session-env.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-launch/startup/tui-agent-startup-shell.ts` | 原样 | `src/shared/agent-launch/startup/tui-agent-startup-shell.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/lifecycle/agent-session-resume.ts` | 裁剪 | `src/shared/agent-session/lifecycle/agent-session-resume.ts` | 移除桌面睡眠记录、状态缓存和复建启动会话结构，保留原启动 note 类型、agent/provider session 识别。 |
| `upstream/src/shared/agent-session/lifecycle/operations/agent-session-host-authority.ts` | 裁剪 | `src/shared/agent-session/lifecycle/operations/agent-session-host-authority.ts` | 移除上层 Runtime create/ensure 请求和 desktop 遥连类型；保留 v68 claim/surface/owner 类型与运行时验证。 |
| `upstream/src/shared/agent-session/lifecycle/resume/provider-session-live-settings.ts` | 原样 | `src/shared/agent-session/lifecycle/resume/provider-session-live-settings.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/lifecycle/resume/sleeping-agent-launch-config.ts` | 原样 | `src/shared/agent-session/lifecycle/resume/sleeping-agent-launch-config.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/options/launch/agent-session-option-agent-args.ts` | 原样 | `src/shared/agent-session/options/launch/agent-session-option-agent-args.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/contracts/agent-status-types.ts` | 裁剪 | `src/shared/agent-status/contracts/agent-status-types.ts` | 保留原 agent 类型、状态与轻量围栏枚举，去掉应用 hook 状态投影/解析，holder 不从上层原始记录重建状态。 |
| `upstream/src/shared/agent-status/identity/terminal-agent.ts` | 原样 | `src/shared/agent-status/identity/terminal-agent.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/process/agent-command-line-entrypoint.ts` | 原样 | `src/shared/agent-status/process/agent-command-line-entrypoint.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/process/agent-headless-command.ts` | 原样 | `src/shared/agent-status/process/agent-headless-command.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/process/agent-node-entrypoint-identities.ts` | 原样 | `src/shared/agent-status/process/agent-node-entrypoint-identities.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/process/agent-node-package-entrypoints.ts` | 原样 | `src/shared/agent-status/process/agent-node-package-entrypoints.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/process/agent-process-recognition.ts` | 原样 | `src/shared/agent-status/process/agent-process-recognition.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/process/ante-headless-command.ts` | 原样 | `src/shared/agent-status/process/ante-headless-command.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/process/codebuddy-headless-command.ts` | 原样 | `src/shared/agent-status/process/codebuddy-headless-command.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/process/dsb-headless-command.ts` | 原样 | `src/shared/agent-status/process/dsb-headless-command.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/process/dsh-launch-command.ts` | 原样 | `src/shared/agent-status/process/dsh-launch-command.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/process/muse-headless-command.ts` | 原样 | `src/shared/agent-status/process/muse-headless-command.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/process/node-interpreter-options.ts` | 原样 | `src/shared/agent-status/process/node-interpreter-options.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/process/prime-agent-headless-command.ts` | 原样 | `src/shared/agent-status/process/prime-agent-headless-command.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/process/reasonix-headless-command.ts` | 原样 | `src/shared/agent-status/process/reasonix-headless-command.ts` | 仅来源头。 |
| `upstream/src/shared/agent-status/process/print-mode-headless-command.ts` | 原样 | `src/shared/agent-status/process/print-mode-headless-command.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/process/qoder-headless-command.ts` | 原样 | `src/shared/agent-status/process/qoder-headless-command.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/process/zcode-headless-command.ts` | 原样 | `src/shared/agent-status/process/zcode-headless-command.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/app-lifecycle/app-environment.ts` | 原样 | `src/shared/app-lifecycle/app-environment.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/cli/command-option-occurrence.ts` | 原样 | `src/shared/cli/command-option-occurrence.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/cli/orca-cli-command-name.ts` | 原样 | `src/shared/cli/orca-cli-command-name.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/concurrency/event-loop-yield.ts` | 原样 | `src/shared/concurrency/event-loop-yield.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/errors/errno-code.ts` | 原样 | `src/shared/errors/errno-code.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/github/repositories/links.ts` | 原样 | `src/shared/github/repositories/links.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/json-stream/bounded-utf8-prefix.ts` | 原样 | `src/shared/json-stream/bounded-utf8-prefix.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/json-stream/main-process-ndjson-framer.ts` | 原样 | `src/shared/json-stream/main-process-ndjson-framer.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/network/unix-socket-path-limit.ts` | 原样 | `src/shared/network/unix-socket-path-limit.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/shell/command-resolution/command-token-scanner.ts` | 原样 | `src/shared/shell/command-resolution/command-token-scanner.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/shell/launch/command-environment.ts` | 原样 | `src/shared/shell/launch/command-environment.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/shell/launch/environment-overlay.ts` | 原样 | `src/shared/shell/launch/environment-overlay.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/shell/launch/powershell-native-argument.ts` | 原样 | `src/shared/shell/launch/powershell-native-argument.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/shell/wsl/wsl-guest-root-marker.ts` | 裁剪 | `src/shared/shell/wsl/wsl-guest-root-marker.ts` | 仅保留 v68 inventory 的 WslGuestRoot 类型，移除 Windows/WSL bootstrap 与观察实现。 |
| `upstream/src/shared/source-control/ai/generation/commit-message-prompt.ts` | 原样 | `src/shared/source-control/ai/generation/commit-message-prompt.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/source-control/ai/generation/generation-argument.ts` | 原样 | `src/shared/source-control/ai/generation/generation-argument.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal-themes/classic.ts` | 原样 | `src/shared/terminal-themes/classic.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal-themes/defaults.ts` | 原样 | `src/shared/terminal-themes/defaults.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal-themes/popular-dark-core.ts` | 原样 | `src/shared/terminal-themes/popular-dark-core.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal-themes/popular-dark-extended.ts` | 原样 | `src/shared/terminal-themes/popular-dark-extended.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal-themes/popular-dark.ts` | 原样 | `src/shared/terminal-themes/popular-dark.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal-themes/popular-light.ts` | 原样 | `src/shared/terminal-themes/popular-light.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal-themes/terminal-theme-catalog-merge.ts` | 原样 | `src/shared/terminal-themes/terminal-theme-catalog-merge.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal-themes/terminal-theme-catalog.ts` | 原样 | `src/shared/terminal-themes/terminal-theme-catalog.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal-themes/terminal-theme-defaults.ts` | 原样 | `src/shared/terminal-themes/terminal-theme-defaults.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal-themes/types.ts` | 原样 | `src/shared/terminal-themes/types.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/images/terminal-image-protocol.ts` | 原样 | `src/shared/terminal/images/terminal-image-protocol.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/links/terminal-github-pr-link-detector.ts` | 原样 | `src/shared/terminal/links/terminal-github-pr-link-detector.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/links/terminal-osc-link-ranges.ts` | 原样 | `src/shared/terminal/links/terminal-osc-link-ranges.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/output/shell-ready-marker-timing.ts` | 原样 | `src/shared/terminal/output/shell-ready-marker-timing.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/protocol/escape/terminal-cursor-restore.ts` | 原样 | `src/shared/terminal/protocol/escape/terminal-cursor-restore.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/protocol/escape/terminal-synchronized-output-scan.ts` | 原样 | `src/shared/terminal/protocol/escape/terminal-synchronized-output-scan.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/protocol/queries/terminal-osc-color-reply.ts` | 原样 | `src/shared/terminal/protocol/queries/terminal-osc-color-reply.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/protocol/queries/terminal-view-attributes.ts` | 原样 | `src/shared/terminal/protocol/queries/terminal-view-attributes.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/pty/admission/spawn-admission-contract.ts` | 原样 | `src/shared/terminal/pty/admission/spawn-admission-contract.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/pty/ingress/pty-owner-color-query-colors.ts` | 裁剪 | `src/shared/terminal/pty/ingress/pty-owner-color-query-colors.ts` | 由同一个 Orca 默认深色主题条目提取颜色，去掉未使用的桌面/插件全局设置依赖；保留原 OSC 颜色查验。 |
| `upstream/src/shared/terminal/pty/ingress/pty-startup-ingress-intent.ts` | 原样 | `src/shared/terminal/pty/ingress/pty-startup-ingress-intent.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/pty/lifecycle/pty-incarnation.ts` | 原样 | `src/shared/terminal/pty/lifecycle/pty-incarnation.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/pty/lifecycle/pty-owner-backend.ts` | 原样 | `src/shared/terminal/pty/lifecycle/pty-owner-backend.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/pty/lifecycle/pty-write-settlement.ts` | 裁剪 | `src/shared/terminal/pty/lifecycle/pty-write-settlement.ts` | 保留写入接收、拒绝及结果不确定的结算契约，删编排邮箱举例。 |
| `upstream/src/shared/terminal/pty/lifecycle/terminal-exit-cause.ts` | 原样 | `src/shared/terminal/pty/lifecycle/terminal-exit-cause.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/pty/lifecycle/terminal-owner.ts` | 原样 | `src/shared/terminal/pty/lifecycle/terminal-owner.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/pty/lifecycle/terminal-spawn-error-copy.ts` | 原样 | `src/shared/terminal/pty/lifecycle/terminal-spawn-error-copy.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/pty/lifecycle/terminal-start-failure.ts` | 原样 | `src/shared/terminal/pty/lifecycle/terminal-start-failure.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/pty/native-process/xterm-conpty-options.ts` | 原样 | `src/shared/terminal/pty/native-process/xterm-conpty-options.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/runtime-policy/terminal-limit-policy.ts` | 原样 | `src/shared/terminal/runtime-policy/terminal-limit-policy.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/runtime/runtime-terminal-contracts.ts` | 裁剪 | `src/shared/terminal/runtime/runtime-terminal-contracts.ts` | 从完整 Orca 契约中仅保留逐字原有的可见行、投影与 presentation 类型，去掉桌面/远程 Runtime 类型。 |
| `upstream/src/shared/text/own-retained-string.ts` | 原样 | `src/shared/text/own-retained-string.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/text/owned-utf16-suffix.ts` | 原样 | `src/shared/text/owned-utf16-suffix.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/workspace-layout/stable-pane-id.ts` | 原样 | `src/shared/workspace-layout/stable-pane-id.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/workspace-layout/terminal-surface-id.ts` | 原样 | `src/shared/workspace-layout/terminal-surface-id.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/workspace-layout/terminal-surfaces/terminal-tab-id.ts` | 原样 | `src/shared/workspace-layout/terminal-surfaces/terminal-tab-id.ts` | 仅来源头／目录导入。 |
| `endpoint/daemon-endpoint-paths.ts` | 裁剪 | `src/main/daemon/launch/daemon-spawner.ts` | 仅保留端点路径与已批准的镜像角色 token 路径。 |
| `health/daemon-health-request-protocol.ts` | 裁剪 | `src/main/daemon/health/daemon-health-requests.ts` | 仅保留五个 v68 请求定义，处理器留在 holder。 |
| `terminal-cursor-context.ts` | 裁剪 | `src/shared/terminal/input/terminal-composer-draft.ts` | 仅保留原样的 TerminalCursorContext 声明。 |
| `pty-host-contract.ts` | 原样 | 卡面提供的 PtyHost 契约 | 原样迁移。 |
| `write-receipts.ts` | 裁剪 | HOST-2 回执模块 | 提取共享类型。 |
| `write-port.ts`、`terminal-send-contract.ts` | 胶水 | Super 追加 63、64 | 共享接口和结果类型。CUBE-CLAUDE-FIX-1 将现有准入校验传入粘贴，供背压续写前重验。FIX-2 往 owner 写端提供可选的原始输入模式读证。 |
| `index.ts`、`package.json`、`package-lock.json` | 胶水 | 包装与依赖接线 | 导出共享入口与类型依赖。 |

## CUBE-V2-FIX-3 可达性清理

共删除 3 个复制文件、118 物理行。行数包含来源头、空行和注释。按实际引用合并 TypeScript 文件列表和 esbuild 输入元数据，检查 holder 的包入口与服务入口、protocol 和 write 的包入口，以及 mirror 的 CLI 入口与经 `tsImport` 启动的 TS 文件。自动回归实际引用的复制件也计为使用。

包内通配子路径供现有引用解析。可达性以被实际引用的子路径为准。

| 包内路径 | 状态 | Orca 源路径 | 删除行数 |
| --- | --- | --- | ---: |
| `protocol/daemon-fenced-kill-request.ts` | 已删除 | `src/main/daemon/protocol/daemon-fenced-kill-request.ts` | 46 |
| `protocol/daemon-pty-router-events.ts` | 已删除 | `src/main/daemon/protocol/daemon-pty-router-events.ts` | 26 |
| `upstream/src/shared/terminal/pty/lifecycle/pty-fenced-termination.ts` | 已删除 | `src/shared/terminal/pty/lifecycle/pty-fenced-termination.ts` | 46 |

## PILOT-FIX-1 审批事实类型

`pty-host-contract.ts` 为受绑定的 PTY 快照添加可选审批摘要。 [逐项胶水统计](../../scripts/pilot/PROVENANCE.md)
