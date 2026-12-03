# PTY holder 共享契约来源

依据 Super 追加 64 迁移。Orca 基线为 `833d887e90db420292bc6613006c615cd7e9e9a1`，按 MIT 逐文件完整复制后裁剪，见 [LICENSE](LICENSE)。此包包含 v68 线协议、客户端传输、端点发现与共享写端口。

| 文件 | 来源 | 变更 |
| --- | --- | --- |
| `endpoint/publication/daemon-endpoint-probe.ts` | `src/main/daemon/endpoint/publication/daemon-endpoint-probe.ts` | 原样迁移，必要时调整导入。 |
| `endpoint/publication/daemon-private-file-modes.ts` | `src/main/daemon/endpoint/publication/daemon-private-file-modes.ts` | 原样迁移，必要时调整导入。 |
| `endpoint/publication/daemon-socket-endpoint-path.ts` | `src/main/daemon/endpoint/publication/daemon-socket-endpoint-path.ts` | 保留基线裁剪的 holder 回退目录与私有权限校验。 |
| `history/seed-transfer/terminal-history-seed-transfer-protocol.ts` | `src/main/daemon/history/seed-transfer/terminal-history-seed-transfer-protocol.ts` | 原样迁移，必要时调整导入。 |
| `protocol/daemon-checkpoint-file.ts` | `src/main/daemon/protocol/daemon-checkpoint-file.ts` | 原样迁移，必要时调整导入。 |
| `protocol/daemon-create-or-attach-result.ts` | `src/main/daemon/protocol/daemon-create-or-attach-result.ts` | 原样迁移，必要时调整导入。 |
| `protocol/daemon-errors.ts` | `src/main/daemon/protocol/daemon-errors.ts` | 原样迁移，必要时调整导入。 |
| `protocol/daemon-fenced-kill-request.ts` | `src/main/daemon/protocol/daemon-fenced-kill-request.ts` | 原样迁移，必要时调整导入。 |
| `protocol/daemon-foreground-process-protocol.ts` | `src/main/daemon/protocol/daemon-foreground-process-protocol.ts` | 原样迁移，必要时调整导入。 |
| `protocol/daemon-hello-protocol.ts` | `src/main/daemon/protocol/daemon-hello-protocol.ts` | 按 Super 追加 63 在 hello 增加可选、认证后的 terminalSendReceipts。 |
| `protocol/daemon-history-replay-pty.ts` | `src/main/daemon/protocol/daemon-history-replay-pty.ts` | 原样迁移，必要时调整导入。 |
| `protocol/daemon-launch-note-protocol.ts` | `src/main/daemon/protocol/daemon-launch-note-protocol.ts` | 原样迁移，必要时调整导入。 |
| `protocol/daemon-protocol-version.ts` | `src/main/daemon/protocol/daemon-protocol-version.ts` | 原样迁移，必要时调整导入。 |
| `protocol/daemon-provider-process-protocol.ts` | `src/main/daemon/protocol/daemon-provider-process-protocol.ts` | 原样迁移，必要时调整导入。 |
| `protocol/daemon-provider-relay-protocol.ts` | `src/main/daemon/protocol/daemon-provider-relay-protocol.ts` | 原样迁移，必要时调整导入。 |
| `protocol/daemon-pty-owner-query-protocol.ts` | `src/main/daemon/protocol/daemon-pty-owner-query-protocol.ts` | 原样迁移，必要时调整导入。 |
| `protocol/daemon-pty-router-events.ts` | `src/main/daemon/protocol/daemon-pty-router-events.ts` | 原样迁移，必要时调整导入。 |
| `protocol/daemon-pty-size.ts` | `src/main/daemon/protocol/daemon-pty-size.ts` | 原样迁移，必要时调整导入。 |
| `protocol/daemon-rpc-contract.ts` | `src/main/daemon/protocol/daemon-rpc-contract.ts` | 原样迁移，必要时调整导入。 |
| `protocol/daemon-session-info.ts` | `src/main/daemon/protocol/daemon-session-info.ts` | 原样迁移，必要时调整导入。 |
| `protocol/daemon-stream-events.ts` | `src/main/daemon/protocol/daemon-stream-events.ts` | 原样迁移，必要时调整导入。 |
| `protocol/daemon-tool-relay-front-protocol.ts` | `src/main/daemon/protocol/daemon-tool-relay-front-protocol.ts` | 原样迁移，必要时调整导入。 |
| `protocol/terminal-modes.ts` | `src/main/daemon/protocol/terminal-modes.ts` | 原样迁移，必要时调整导入。 |
| `protocol/terminal-snapshot.ts` | `src/main/daemon/protocol/terminal-snapshot.ts` | 原样迁移，必要时调整导入。 |
| `pty-subprocess/node-pty-error-hints.ts` | `src/main/daemon/pty-subprocess/node-pty-error-hints.ts` | 原样迁移，必要时调整导入。 |
| `transport/client/daemon-client-hello-handshake.ts` | `src/main/daemon/transport/client/daemon-client-hello-handshake.ts` | 读取可选的 terminalSendReceipts；缺省保持原客户端行为。 |
| `transport/client/daemon-client-listener-registry.ts` | `src/main/daemon/transport/client/daemon-client-listener-registry.ts` | 原样迁移，必要时调整导入。 |
| `transport/client/daemon-client-ndjson-readers.ts` | `src/main/daemon/transport/client/daemon-client-ndjson-readers.ts` | 原样迁移，必要时调整导入。 |
| `transport/client/daemon-client-notify-settlement.ts` | `src/main/daemon/transport/client/daemon-client-notify-settlement.ts` | 原样迁移，必要时调整导入。 |
| `transport/client/daemon-client-pending-requests.ts` | `src/main/daemon/transport/client/daemon-client-pending-requests.ts` | 原样迁移，必要时调整导入。 |
| `transport/client/daemon-client-rpc-request.ts` | `src/main/daemon/transport/client/daemon-client-rpc-request.ts` | 原样迁移，必要时调整导入。 |
| `transport/client/daemon-client-socket-connect.ts` | `src/main/daemon/transport/client/daemon-client-socket-connect.ts` | 原样迁移，必要时调整导入。 |
| `transport/client/daemon-client-token.ts` | `src/main/daemon/transport/client/daemon-client-token.ts` | 原样迁移，必要时调整导入。 |
| `transport/client/daemon-client.ts` | `src/main/daemon/transport/client/daemon-client.ts` | 公开握手中协商的 send 能力。 |
| `transport/client/daemon-responsive-deadline.ts` | `src/main/daemon/transport/client/daemon-responsive-deadline.ts` | 原样迁移，必要时调整导入。 |
| `transport/framing/daemon-stream-binary-framing.ts` | `src/main/daemon/transport/framing/daemon-stream-binary-framing.ts` | 原样迁移，必要时调整导入。 |
| `transport/framing/daemon-stream-data-split.ts` | `src/main/daemon/transport/framing/daemon-stream-data-split.ts` | 原样迁移，必要时调整导入。 |
| `transport/framing/daemon-stream-ingest-turn-bound.ts` | `src/main/daemon/transport/framing/daemon-stream-ingest-turn-bound.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/main/providers/pty/process-inspection.ts` | `src/main/providers/pty/process-inspection.ts` | 仅保留 v68 消息用的 PtyProcessInspectionOptions 声明。 |
| `upstream/src/shared/agent-hook-listener/transport/agent-hook-relay.ts` | `src/shared/agent-hook-listener/transport/agent-hook-relay.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/agent-launch/catalog/tui-agent-config-types.ts` | `src/shared/agent-launch/catalog/tui-agent-config-types.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/agent-launch/catalog/tui-agent-config.ts` | `src/shared/agent-launch/catalog/tui-agent-config.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/agent-launch/catalog/tui-agent.ts` | `src/shared/agent-launch/catalog/tui-agent.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/agent-launch/choices/agent-effort-level.ts` | `src/shared/agent-launch/choices/agent-effort-level.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/agent-launch/startup/claude-chat-entrypoint.ts` | `src/shared/agent-launch/startup/claude-chat-entrypoint.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/agent-launch/startup/codex-startup-delivery.ts` | `src/shared/agent-launch/startup/codex-startup-delivery.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/agent-launch/startup/codex-startup-image-command.ts` | `src/shared/agent-launch/startup/codex-startup-image-command.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/agent-launch/startup/omp-draft-launch.ts` | `src/shared/agent-launch/startup/omp-draft-launch.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/agent-launch/startup/omp-fresh-launch.ts` | `src/shared/agent-launch/startup/omp-fresh-launch.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/agent-launch/startup/parent-agent-session-env.ts` | `src/shared/agent-launch/startup/parent-agent-session-env.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/agent-launch/startup/tui-agent-startup-shell.ts` | `src/shared/agent-launch/startup/tui-agent-startup-shell.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/agent-session/lifecycle/agent-session-resume.ts` | `src/shared/agent-session/lifecycle/agent-session-resume.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/agent-session/lifecycle/operations/agent-session-host-authority.ts` | `src/shared/agent-session/lifecycle/operations/agent-session-host-authority.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/agent-session/lifecycle/resume/provider-session-live-settings.ts` | `src/shared/agent-session/lifecycle/resume/provider-session-live-settings.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/agent-session/lifecycle/resume/sleeping-agent-launch-config.ts` | `src/shared/agent-session/lifecycle/resume/sleeping-agent-launch-config.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/agent-session/options/launch/agent-session-option-agent-args.ts` | `src/shared/agent-session/options/launch/agent-session-option-agent-args.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/agent-status/contracts/agent-status-types.ts` | `src/shared/agent-status/contracts/agent-status-types.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/agent-status/identity/terminal-agent.ts` | `src/shared/agent-status/identity/terminal-agent.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/agent-status/process/agent-command-line-entrypoint.ts` | `src/shared/agent-status/process/agent-command-line-entrypoint.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/agent-status/process/agent-headless-command.ts` | `src/shared/agent-status/process/agent-headless-command.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/agent-status/process/agent-node-entrypoint-identities.ts` | `src/shared/agent-status/process/agent-node-entrypoint-identities.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/agent-status/process/agent-node-package-entrypoints.ts` | `src/shared/agent-status/process/agent-node-package-entrypoints.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/agent-status/process/agent-process-recognition.ts` | `src/shared/agent-status/process/agent-process-recognition.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/agent-status/process/ante-headless-command.ts` | `src/shared/agent-status/process/ante-headless-command.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/agent-status/process/codebuddy-headless-command.ts` | `src/shared/agent-status/process/codebuddy-headless-command.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/agent-status/process/dsb-headless-command.ts` | `src/shared/agent-status/process/dsb-headless-command.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/agent-status/process/dsh-launch-command.ts` | `src/shared/agent-status/process/dsh-launch-command.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/agent-status/process/muse-headless-command.ts` | `src/shared/agent-status/process/muse-headless-command.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/agent-status/process/node-interpreter-options.ts` | `src/shared/agent-status/process/node-interpreter-options.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/agent-status/process/prime-agent-headless-command.ts` | `src/shared/agent-status/process/prime-agent-headless-command.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/agent-status/process/print-mode-headless-command.ts` | `src/shared/agent-status/process/print-mode-headless-command.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/agent-status/process/qoder-headless-command.ts` | `src/shared/agent-status/process/qoder-headless-command.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/agent-status/process/zcode-headless-command.ts` | `src/shared/agent-status/process/zcode-headless-command.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/app-lifecycle/app-environment.ts` | `src/shared/app-lifecycle/app-environment.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/cli/command-option-occurrence.ts` | `src/shared/cli/command-option-occurrence.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/cli/orca-cli-command-name.ts` | `src/shared/cli/orca-cli-command-name.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/concurrency/event-loop-yield.ts` | `src/shared/concurrency/event-loop-yield.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/errors/errno-code.ts` | `src/shared/errors/errno-code.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/github/repositories/links.ts` | `src/shared/github/repositories/links.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/json-stream/bounded-utf8-prefix.ts` | `src/shared/json-stream/bounded-utf8-prefix.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/json-stream/main-process-ndjson-framer.ts` | `src/shared/json-stream/main-process-ndjson-framer.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/network/unix-socket-path-limit.ts` | `src/shared/network/unix-socket-path-limit.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/shell/command-resolution/command-token-scanner.ts` | `src/shared/shell/command-resolution/command-token-scanner.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/shell/launch/command-environment.ts` | `src/shared/shell/launch/command-environment.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/shell/launch/environment-overlay.ts` | `src/shared/shell/launch/environment-overlay.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/shell/launch/powershell-native-argument.ts` | `src/shared/shell/launch/powershell-native-argument.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/shell/wsl/wsl-guest-root-marker.ts` | `src/shared/shell/wsl/wsl-guest-root-marker.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/source-control/ai/generation/commit-message-prompt.ts` | `src/shared/source-control/ai/generation/commit-message-prompt.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/source-control/ai/generation/generation-argument.ts` | `src/shared/source-control/ai/generation/generation-argument.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/terminal-themes/classic.ts` | `src/shared/terminal-themes/classic.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/terminal-themes/defaults.ts` | `src/shared/terminal-themes/defaults.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/terminal-themes/popular-dark-core.ts` | `src/shared/terminal-themes/popular-dark-core.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/terminal-themes/popular-dark-extended.ts` | `src/shared/terminal-themes/popular-dark-extended.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/terminal-themes/popular-dark.ts` | `src/shared/terminal-themes/popular-dark.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/terminal-themes/popular-light.ts` | `src/shared/terminal-themes/popular-light.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/terminal-themes/terminal-theme-catalog-merge.ts` | `src/shared/terminal-themes/terminal-theme-catalog-merge.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/terminal-themes/terminal-theme-catalog.ts` | `src/shared/terminal-themes/terminal-theme-catalog.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/terminal-themes/terminal-theme-defaults.ts` | `src/shared/terminal-themes/terminal-theme-defaults.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/terminal-themes/types.ts` | `src/shared/terminal-themes/types.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/terminal/images/terminal-image-protocol.ts` | `src/shared/terminal/images/terminal-image-protocol.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/terminal/links/terminal-github-pr-link-detector.ts` | `src/shared/terminal/links/terminal-github-pr-link-detector.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/terminal/links/terminal-osc-link-ranges.ts` | `src/shared/terminal/links/terminal-osc-link-ranges.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/terminal/output/shell-ready-marker-timing.ts` | `src/shared/terminal/output/shell-ready-marker-timing.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/terminal/protocol/escape/terminal-cursor-restore.ts` | `src/shared/terminal/protocol/escape/terminal-cursor-restore.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/terminal/protocol/escape/terminal-synchronized-output-scan.ts` | `src/shared/terminal/protocol/escape/terminal-synchronized-output-scan.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/terminal/protocol/queries/terminal-osc-color-reply.ts` | `src/shared/terminal/protocol/queries/terminal-osc-color-reply.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/terminal/protocol/queries/terminal-view-attributes.ts` | `src/shared/terminal/protocol/queries/terminal-view-attributes.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/terminal/pty/admission/spawn-admission-contract.ts` | `src/shared/terminal/pty/admission/spawn-admission-contract.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/terminal/pty/ingress/pty-owner-color-query-colors.ts` | `src/shared/terminal/pty/ingress/pty-owner-color-query-colors.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/terminal/pty/ingress/pty-startup-ingress-intent.ts` | `src/shared/terminal/pty/ingress/pty-startup-ingress-intent.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/terminal/pty/lifecycle/pty-fenced-termination.ts` | `src/shared/terminal/pty/lifecycle/pty-fenced-termination.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/terminal/pty/lifecycle/pty-incarnation.ts` | `src/shared/terminal/pty/lifecycle/pty-incarnation.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/terminal/pty/lifecycle/pty-owner-backend.ts` | `src/shared/terminal/pty/lifecycle/pty-owner-backend.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/terminal/pty/lifecycle/pty-write-settlement.ts` | `src/shared/terminal/pty/lifecycle/pty-write-settlement.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/terminal/pty/lifecycle/terminal-exit-cause.ts` | `src/shared/terminal/pty/lifecycle/terminal-exit-cause.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/terminal/pty/lifecycle/terminal-owner.ts` | `src/shared/terminal/pty/lifecycle/terminal-owner.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/terminal/pty/lifecycle/terminal-spawn-error-copy.ts` | `src/shared/terminal/pty/lifecycle/terminal-spawn-error-copy.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/terminal/pty/lifecycle/terminal-start-failure.ts` | `src/shared/terminal/pty/lifecycle/terminal-start-failure.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/terminal/pty/native-process/xterm-conpty-options.ts` | `src/shared/terminal/pty/native-process/xterm-conpty-options.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/terminal/runtime-policy/terminal-limit-policy.ts` | `src/shared/terminal/runtime-policy/terminal-limit-policy.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/terminal/runtime/runtime-terminal-contracts.ts` | `src/shared/terminal/runtime/runtime-terminal-contracts.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/text/own-retained-string.ts` | `src/shared/text/own-retained-string.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/text/owned-utf16-suffix.ts` | `src/shared/text/owned-utf16-suffix.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/workspace-layout/stable-pane-id.ts` | `src/shared/workspace-layout/stable-pane-id.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/workspace-layout/terminal-surface-id.ts` | `src/shared/workspace-layout/terminal-surface-id.ts` | 原样迁移，必要时调整导入。 |
| `upstream/src/shared/workspace-layout/terminal-surfaces/terminal-tab-id.ts` | `src/shared/workspace-layout/terminal-surfaces/terminal-tab-id.ts` | 原样迁移，必要时调整导入。 |
| `endpoint/daemon-endpoint-paths.ts` | `src/main/daemon/launch/daemon-spawner.ts` | 仅保留端点路径，含已批准的镜像角色 token 路径。 |
| `health/daemon-health-request-protocol.ts` | `src/main/daemon/health/daemon-health-requests.ts` | 仅保留五个 v68 请求定义，处理器仍在 holder。 |
| `terminal-cursor-context.ts` | `src/shared/terminal/input/terminal-composer-draft.ts` | 仅保留原样的 TerminalCursorContext 声明。 |
| `pty-host-contract.ts` | 卡面提供的 PtyHost 契约 | 原样迁移。 |
| `write-receipts.ts` | HOST-2 回执模块 | 提取类型，SQLite 账本仍由写包持有。 |
| `write-port.ts`、`terminal-send-contract.ts` | Super 追加 63、64 | 共享接口和结果类型。 |
| `index.ts`、`package.json`、`package-lock.json` | 包装与依赖接线 | 导出共享入口与类型依赖。 |
