# PTY holder 文件来源

CUBE-V2-FIX-4 清扫后保留 374 份上游源码或规则文件。现行逐文件状态、删除与拆分原因见 [边界清扫清单](BOUNDARY-SWEEP.md)。下方来源表保留原审核记录。

Orca 基线为 `stablyai/orca@60f0d45851bd1ec1c630dc151082478f205988b6`，MIT 见 [LICENSE](LICENSE)。每份 Orca 源文件都是先复制完整文件，再调整导入或裁剪。逐文件复核用 `git -C <orca-upstream> show 60f0d45851bd1ec1c630dc151082478f205988b6:<上游路径>`。「原样」表示除 SPDX 头和搬迁导入外无内容变化。

上游 blob 没有变化的复制件沿用原文件头的出处提交。

Super 在 2026-12-03 追加 58 后批准 PtyHost 适配、唯一 owner 人工租约接线、service 组装与验收。被否决的自写 `generation-endpoint.ts` 和 `generations.ts` 已删除。同协议复用与陈旧替换、旧协议分端点都由表中复制裁剪的 Orca 模块承担。

Super 追加 63 批准 Orca 发送方法与提示词编排的整文件复制裁剪、PtyHost 写阶段接线，以及由 HOST-2 在账本旁持久化零写入。追加 64 迁出 [共享契约包](../pty-holder-protocol/PROVENANCE.md)，唯一组合根为 service.ts。

## 胶水与获批自写

| 文件 | 标记 | 来源与用途 |
| --- | --- | --- |
| `service.ts` | 胶水 | 按 Orca 启动 argv、ready IPC、PID 辅助和 DaemonServer 组装 Unix holder，接 HOST-2 工厂与角色 token；沿用 Orca `src/main/daemon/daemon-entry.ts` 在资源关闭后退出的信号处理与空闲回调。 |
| `orca-pty-host.ts` | 获批自写 | PtyHost 与授权绑定生命周期胶水。复用 Orca DaemonClient 的 disconnect/hello/连接，复用 adapter 的序列抽取与 listener registry。订阅复用上述读取路径。追加 63 的发送复用该适配和 Orca 提示词阶段编排，按 actionId 委托 WritePort。CUBE-CLAUDE-FIX-1 将现有作用域和写入围栏传给 WritePort，供背压续写前重验。 |
| `owner-session-input.ts` | 获批自写 | 在复制的 session-input-path 与请求路由上接多镜像角色、会话代、租约与 HOST-2 队列二次入场核验。 |
| `owner-mirror-leases.ts` | 获批自写（转入原样） | 原为同批 HOST-3 的 owner 镜像租约草稿。按 Super 批准整文件移入 HOLDER，由 owner-session-input 持有唯一实例。HOST-3 删除其源文件。 |
| `owner-input-port.ts` | 胶水 | holder 的端点身份和回执读取注入配置，写端口在共享契约包。 |
| `holder-agent-prompt-port.ts` | 获批自写 | 审计返工批复。把 Orca 的送入前置检查、整帧粘贴、Enter 围栏与已批准的 HOST-2 分段回执接在同一 WritePort。物理字节及终态由 HOST-2 结算。 |
| `holder-send-result.ts` | 胶水 | 从权威两段账本读数装配 send RPC 返回值，不再写账。 |
| `test/send.test.ts` | 获批自写（验收） | 用两个独立进程验证认证发送、弹窗扣 Enter 和 actionId 回查。 |
| `fixtures/fake-composer.ts` | 原样 | 从 HOST-2 专项样本复制的假 composer。 |
| `test/host.test.ts` | 获批自写（验收） | 用 Orca v68 客户端替换实验原型 smoke 的原型协议和 FD 场景，驱动独立测试进程和 Bash/cat。 |
| `build.mjs` | 胶水 | Node ESM 构建适配，node-pty 保持原生依赖。 |
| `index.ts` | 胶水 | 汇出独立 holder 启动、v68 客户端和唯一 PtyHost 适配。 |
| `tsconfig.json` | 胶水 | 校验包入口与本卡测试。 |
| `package.json` | 胶水 | 启动构建、类型校验和卡测试；固定 xterm、node-pty 和旧 Orca 类型依赖。 |
| `package-lock.json` | 胶水（生成） | npm 锁定依赖。 |
| `.gitignore` | 胶水 | 本地依赖和编译输出。 |
| `LICENSE` | 原样 | Orca 上游根 MIT 许可。 |
| `REPORT.md` | 胶水（交付文档） | 专项验收与缺口。 |
| `PROVENANCE.md` | 胶水（来源记录） | 逐文件审查定位。 |

## 审计返工批准块

依据 Super 在统一审计 REJECT 后的约 92 行批复。下表列出现行块的物理行范围，包含移入的既有接线和接口声明。Orca 原件裁剪列在后表。

| 批准项 | 标记 | 模块、行数与责任 |
| --- | --- | --- |
| R1 在途合并约 25 行 | 获批自写 | `owner-session-input.ts:19–20、127–129、138、156–168` 共 19 行（含块边界）。Orca 提供按代的 Promise tail；holder 以会话和 actionId 复用同一 Promise，并让公开查询等待该请求结算。原 `admit`、适配器创建和清理留在队列回调内。 |
| R1 失效两段 zero 约 8 行 | 获批自写 | `owner-session-input.ts:139–146` 8 行。只为还没有阶段记录的已受理动作复用 `skipWrite`，旧阶段回执照账本返回。 |
| R2 读账故障约 10 行 | 获批自写 | `service.ts:5、69` 2 行接入 HOST-2 `8b8833a0` 导出的 `readActionReceipts`。与进程内回查共用 SQLite 打开及读失败的分段 unknown。 |
| R4 发送入口约 12 行 | 获批自写 | `terminal-send-method.ts:17–21、24–31` 13 行方法适配，包含原返回封套。原 `server/daemon-server.ts:226–234` 的 9 行 RPC 装配改接 `defineMethod` 和局部 schema；`rpc/core.ts:9–15` 为 7 行进程内接口声明。 |
| R4 提示编排约 25 行 | 获批自写 | `holder-agent-prompt-port.ts` 37 物理行，其中 15–35 的 21 行为阶段适配（含既有拒绝及两段 skip 代码迁出），其余为导入、签名与对象边界。原 `OrcaPtyHost.send` 继续转交相同的 WritePort。阶段内同步复核与物理写仍由 HOST-2 承担。 |
| R4 陈旧替换约 12 行 | 获批自写 | `launch/daemon-replacement-preflight.ts:18–23、31–32、39、45、47` 11 行，使用已认证 hello 的入口/版本、现有 idle-only cleanup 与端点确认。保留 Orca 原陈旧安装分支、释放 adoption probe 及保留活会话的诊断；launcher 的原 1 行调用展开为 3 行注入回调。 |

## Orca 逐文件比对

| 包内路径 | 状态 | 上游 `git show 60f0d45851bd1ec1c630dc151082478f205988b6:<路径>` | 差异与理由 |
| --- | --- | --- | --- |
| `emulation/conpty-reflow-viewport.ts` | 原样 | `src/main/daemon/emulation/conpty-reflow-viewport.ts` | 仅来源头／目录导入。 |
| `emulation/headless-emulator-modes.ts` | 原样 | `src/main/daemon/emulation/headless-emulator-modes.ts` | 仅来源头／目录导入。 |
| `emulation/headless-emulator.ts` | 裁剪 | `src/main/daemon/emulation/headless-emulator.ts` | 保留固定 xterm 模型、模式/光标/滚屏，允许同步 live write 使用上游 forwardQueryReplies 选项。 |
| `emulation/headless-osc-link-ranges.ts` | 原样 | `src/main/daemon/emulation/headless-osc-link-ranges.ts` | 仅来源头／目录导入。 |
| `emulation/headless-terminal-rows.ts` | 原样 | `src/main/daemon/emulation/headless-terminal-rows.ts` | 仅来源头／目录导入。 |
| `emulation/osc7-file-uri.ts` | 原样 | `src/main/daemon/emulation/osc7-file-uri.ts` | 仅来源头／目录导入。 |
| `emulation/osc7-uri-extraction.ts` | 原样 | `src/main/daemon/emulation/osc7-uri-extraction.ts` | 仅来源头／目录导入。 |
| `emulation/startup-device-attributes-responder.ts` | 原样 | `src/main/daemon/emulation/startup-device-attributes-responder.ts` | 仅来源头／目录导入。 |
| `emulation/terminal-frame-restore-sequences.ts` | 原样 | `src/main/daemon/emulation/terminal-frame-restore-sequences.ts` | 仅来源头／目录导入。 |
| `emulation/terminal-mode-rehydrate-sequences.ts` | 原样 | `src/main/daemon/emulation/terminal-mode-rehydrate-sequences.ts` | 仅来源头／目录导入。 |
| `emulation/terminal-osc-cwd-title-scanner.ts` | 原样 | `src/main/daemon/emulation/terminal-osc-cwd-title-scanner.ts` | 仅来源头／目录导入。 |
| `emulation/terminal-screen-projection.ts` | 原样 | `src/main/daemon/emulation/terminal-screen-projection.ts` | 仅来源头／目录导入。 |
| `emulation/terminal-snapshot-ansi-buffers.ts` | 原样 | `src/main/daemon/emulation/terminal-snapshot-ansi-buffers.ts` | 仅来源头／目录导入。 |
| `emulation/terminal-view-attribute-responder.ts` | 原样 | `src/main/daemon/emulation/terminal-view-attribute-responder.ts` | 仅来源头／目录导入。 |
| `emulation/xterm-env-polyfill.ts` | 原样 | `src/main/daemon/emulation/xterm-env-polyfill.ts` | 仅来源头／目录导入。 |
| `endpoint/identity/daemon-endpoint-incarnation.ts` | 原样 | `src/main/daemon/endpoint/identity/daemon-endpoint-incarnation.ts` | 仅来源头／目录导入。 |
| `endpoint/identity/daemon-incarnation-evidence-types.ts` | 原样 | `src/main/daemon/endpoint/identity/daemon-incarnation-evidence-types.ts` | 仅来源头／目录导入。 |
| `endpoint/identity/daemon-pid-file-parse.ts` | 原样 | `src/main/daemon/endpoint/identity/daemon-pid-file-parse.ts` | 仅来源头／目录导入。 |
| `endpoint/identity/daemon-ready-identity.ts` | 原样 | `src/main/daemon/endpoint/identity/daemon-ready-identity.ts` | 仅来源头／目录导入。 |
| `endpoint/publication/daemon-endpoint-lifecycle.ts` | 原样 | `src/main/daemon/endpoint/publication/daemon-endpoint-lifecycle.ts` | 仅来源头／目录导入。 |
| `endpoint/publication/daemon-endpoint-ownership.ts` | 原样 | `src/main/daemon/endpoint/publication/daemon-endpoint-ownership.ts` | 仅来源头／目录导入。 |
| `health/daemon-async-io-probe.ts` | 原样 | `src/main/daemon/health/daemon-async-io-probe.ts` | 仅来源头／目录导入。 |
| `health/daemon-health-identity.ts` | 原样 | `src/main/daemon/health/daemon-health-identity.ts` | 仅来源头／目录导入。 |
| `health/daemon-health-requests.ts` | 裁剪 | `src/main/daemon/health/daemon-health-requests.ts` | 移除 macOS 系统 DNS 与 Full Disk Access 查询实现，保留 ping、PTY spawn、I/O 自检，v68 请求定义迁到契约包。 |
| `health/daemon-health.ts` | 原样 | `src/main/daemon/health/daemon-health.ts` | 仅来源头／目录导入。 |
| `history/seed-transfer/terminal-history-seed-chunks.ts` | 原样 | `src/main/daemon/history/seed-transfer/terminal-history-seed-chunks.ts` | 仅来源头／目录导入。 |
| `history/seed-transfer/terminal-history-seed-transfer-registry.ts` | 原样 | `src/main/daemon/history/seed-transfer/terminal-history-seed-transfer-registry.ts` | 仅来源头／目录导入。 |
| `history/storage/terminal-history-file-limits.ts` | 原样 | `src/main/daemon/history/storage/terminal-history-file-limits.ts` | 仅来源头／目录导入。 |
| `launch/daemon-command-arguments.ts` | 原样 | `src/main/daemon/launch/daemon-command-arguments.ts` | 仅来源头／目录导入。 |
| `launch/daemon-endpoint-adoption.ts` | 裁剪 | `src/main/daemon/launch/daemon-endpoint-adoption.ts` | 在既有认证认领中传入所选协议，保留身份复核与可释放认领。 |
| `launch/daemon-launched-child-spawn.ts` | 裁剪 | `src/main/daemon/launch/daemon-launched-child-spawn.ts` | 移除 Electron/Bun、AppImage、systemd、Windows 移位和 GUI argv，保留 detached fork、临时 IPC、稳定 cwd 和启动 argv。 |
| `launch/daemon-launched-child.ts` | 裁剪 | `src/main/daemon/launch/daemon-launched-child.ts` | 移除 scope/AppImage 回退及超时杀子进程，保留上游 IPC readiness、有限 stderr、退出/占用分类，失败释放 IPC。 |
| `launch/daemon-out-of-process-launcher.ts` | 裁剪 | `src/main/daemon/launch/daemon-out-of-process-launcher.ts` | 去掉桌面包、自带 Rust、launchd/AppImage、软回退及基于 PID 的终止。保留版本化端点的认证认领、竞争赎回和 detached readiness。 |
| `launch/daemon-protocol-cleanup.ts` | 裁剪 | `src/main/daemon/launch/daemon-protocol-cleanup.ts` | 保留认证 shutdownIfIdle 和上游等待循环，去掉强杀、旧 PID 回收分支；等待采用肯定死亡探活。 |
| `launch/daemon-recovery-budget.ts` | 原样 | `src/main/daemon/launch/daemon-recovery-budget.ts` | 仅来源头／目录导入。 |
| `launch/daemon-replacement-preflight.ts` | 裁剪 | `src/main/daemon/launch/daemon-replacement-preflight.ts` | 恢复原 113–148 行陈旧安装分支，保留 releaseAdoptionClient、替换标签与 idle-only 拒绝/成功诊断。裁去桌面 health/TCC/AppImage/telemetry 与后续 PID 终止。认证 hello 和等待接线按上表。 |
| `launch/daemon-respawn-throttle.ts` | 原样 | `src/main/daemon/launch/daemon-respawn-throttle.ts` | 仅来源头／目录导入。 |
| `launch/daemon-spawner.ts` | 裁剪 | `src/main/daemon/launch/daemon-spawner.ts` | 保留认证 PID 记录、端点 artifact 归属操作和关闭前释放认领；版本化路径和镜像 token 路径移至共享包。 |
| `observability/daemon-file-log.ts` | 原样 | `src/main/daemon/observability/daemon-file-log.ts` | 仅来源头／目录导入。 |
| `observability/daemon-listener-registry.ts` | 原样 | `src/main/daemon/observability/daemon-listener-registry.ts` | 仅来源头／目录导入。 |
| `observability/session-exit-log-fields.ts` | 原样 | `src/main/daemon/observability/session-exit-log-fields.ts` | 仅来源头／目录导入。 |
| `permissions/directory-enumeration-probe.ts` | 原样 | `src/main/daemon/permissions/directory-enumeration-probe.ts` | 仅来源头／目录导入。 |
| `process-scopes/daemon-cgroup-scope.ts` | 原样 | `src/main/daemon/process-scopes/daemon-cgroup-scope.ts` | 仅来源头／目录导入。 |
| `process-scopes/daemon-rttime-limit.ts` | 原样 | `src/main/daemon/process-scopes/daemon-rttime-limit.ts` | 仅来源头／目录导入。 |
| `process-scopes/daemon-user-manager-lifetime.ts` | 原样 | `src/main/daemon/process-scopes/daemon-user-manager-lifetime.ts` | 仅来源头／目录导入。 |
| `process-scopes/terminal-memory-limits.ts` | 原样 | `src/main/daemon/process-scopes/terminal-memory-limits.ts` | 仅来源头／目录导入。 |
| `process-scopes/terminal-scopes-runtime.ts` | 原样 | `src/main/daemon/process-scopes/terminal-scopes-runtime.ts` | 仅来源头／目录导入。 |
| `process-scopes/terminal-scopes.ts` | 原样 | `src/main/daemon/process-scopes/terminal-scopes.ts` | 仅来源头／目录导入。 |
| `providers/adapter/daemon-pty-provider-sequence.ts` | 原样 | `src/main/daemon/providers/adapter/daemon-pty-provider-sequence.ts` | 仅来源头／目录导入。 |
| `providers/routing/daemon-legacy-adapters.ts` | 裁剪 | `src/main/daemon/providers/routing/daemon-legacy-adapters.ts` | 保留 Orca 的旧协议枚举、attachOnly 版本下限和按协议目录发现；用复制的 DaemonClient 提供旧协议客户端，省去桌面 history adapter 和 PID/文件清扫。 |
| `pty-subprocess/daemon-pty-physical-owner.ts` | 裁剪 | `src/main/daemon/pty-subprocess/daemon-pty-physical-owner.ts` | 去掉 Windows ConPTY job、早期输出诊断与特殊回收；保留 POSIX PTY 所有权、退出监听、组进程终止和清理。 |
| `pty-subprocess/foreground-fallback-process.ts` | 原样 | `src/main/daemon/pty-subprocess/foreground-fallback-process.ts` | 仅来源头／目录导入。 |
| `pty-subprocess/foreground-process-tracker.ts` | 原样 | `src/main/daemon/pty-subprocess/foreground-process-tracker.ts` | 仅来源头／目录导入。 |
| `pty-subprocess/native-pty-spawn.ts` | 裁剪 | `src/main/daemon/pty-subprocess/native-pty-spawn.ts` | 保留 Unix node-pty spawn 与 macOS TCC wrapper，去掉 Windows job、ConPTY fallback、WSL argv、重复 spawn。 |
| `pty-subprocess/pre-listener-events.ts` | 原样 | `src/main/daemon/pty-subprocess/pre-listener-events.ts` | 仅来源头／目录导入。 |
| `pty-subprocess/pty-foreground-tracker-types.ts` | 原样 | `src/main/daemon/pty-subprocess/pty-foreground-tracker-types.ts` | 仅来源头／目录导入。 |
| `pty-subprocess/pty-shell-foreground-confirmation.ts` | 原样 | `src/main/daemon/pty-subprocess/pty-shell-foreground-confirmation.ts` | 仅来源头／目录导入。 |
| `pty-subprocess/pty-subprocess.ts` | 裁剪 | `src/main/daemon/pty-subprocess/pty-subprocess.ts` | 使用原 Unix 创建和 spawn health；移除桌面发行版记录、Windows 回退以及 ConPTY 启动事件，保留取消收敛。 |
| `pty-subprocess/shell-launch-plan.ts` | 裁剪 | `src/main/daemon/pty-subprocess/shell-launch-plan.ts` | 摘除 Windows/WSL 分支，仅保留 Unix shell/env/cwd 规划和原 startup 特性。 |
| `pty-subprocess/spawn-environment.ts` | 原样 | `src/main/daemon/pty-subprocess/spawn-environment.ts` | 仅来源头／目录导入。 |
| `pty-subprocess/spawn-file-child-processes.ts` | 原样 | `src/main/daemon/pty-subprocess/spawn-file-child-processes.ts` | 仅来源头／目录导入。 |
| `pty-subprocess/spawn-file-foreground-process.ts` | 原样 | `src/main/daemon/pty-subprocess/spawn-file-foreground-process.ts` | 仅来源头／目录导入。 |
| `pty-subprocess/spawn-preflight.ts` | 裁剪 | `src/main/daemon/pty-subprocess/spawn-preflight.ts` | 去掉 Windows cwd 与 ConPTY probe，保留 Unix cwd/helper 检查、临时 /bin/sh 的 PTY 真自检。 |
| `pty-subprocess/subprocess-handle.ts` | 裁剪 | `src/main/daemon/pty-subprocess/subprocess-handle.ts` | 摘除 ConPTY/job/WinPTY 分支和对启动输入试读的耦合；保留 Unix master、订阅、输入关闭、组信号和 FD 情况。 |
| `server/daemon-client-connections.ts` | 裁剪 | `src/main/daemon/server/daemon-client-connections.ts` | 保留 Orca v68 hello、control/stream 配对和 binary 协商；按追加 63 向 owner 控制连接发布可选发送回执能力；移除 provider/tool relay，接入同 socket 的 owner/observe/manual token、换流断开清理。 |
| `server/daemon-client-frame-guards.ts` | 原样 | `src/main/daemon/server/daemon-client-frame-guards.ts` | 仅来源头／目录导入。 |
| `server/daemon-control-request.ts` | 原样 | `src/main/daemon/server/daemon-control-request.ts` | 仅来源头／目录导入。 |
| `server/daemon-hello-fence.ts` | 原样 | `src/main/daemon/server/daemon-hello-fence.ts` | 仅来源头／目录导入。 |
| `server/daemon-pty-spawn-preparations.ts` | 原样 | `src/main/daemon/server/daemon-pty-spawn-preparations.ts` | 仅来源头／目录导入。 |
| `server/daemon-request-router.ts` | 裁剪 | `src/main/daemon/server/daemon-request-router.ts` | 保留 PTY create/attach/snapshot/resize/kill/detach、健康、idle 退休等；去掉 relay/handover/桌面检查与暂停 RPC，写路径接唯一 owner 门禁和队列。 |
| `server/daemon-server-lifecycle.ts` | 裁剪 | `src/main/daemon/server/daemon-server-lifecycle.ts` | 移除未认领计时和断连自退；保留 Orca listen/publication、关闭状态栅栏、RPC 回复放行和已证实 idle 退休。 |
| `server/daemon-server-options.ts` | 裁剪 | `src/main/daemon/server/daemon-server-options.ts` | 移除桌面 relay/admission 参数，加入 owner 输入工厂、镜像私有 token 和资源清理。 |
| `server/daemon-server.ts` | 裁剪 | `src/main/daemon/server/daemon-server.ts` | 移除 provider/tool relay、桌面自动工作和全局上限；保留端点、会话、认证连接、准备/路由和清理，接入每会话所有权及 pending create 退休栅栏。 |
| `server/daemon-session-attachments.ts` | 裁剪 | `src/main/daemon/server/daemon-session-attachments.ts` | 从单 viewer 扩为每会话/每认证连接的 attach token；独立 detach，保留输入时间戳。 |
| `server/daemon-session-streams.ts` | 裁剪 | `src/main/daemon/server/daemon-session-streams.ts` | 保留 Orca stream batcher；每客户端独立 keep-tail/gap，去掉桌面后台元事实和全局暂停 producer。 |
| `server/daemon-shutdown-requests.ts` | 裁剪 | `src/main/daemon/server/daemon-shutdown-requests.ts` | 去掉 relay/export/强制 RPC shutdown；只保留经过认证连接、无活会话与无待创建操作的原子 idle 栅栏。 |
| `server/daemon-terminal-admission.ts` | 裁剪 | `src/main/daemon/server/daemon-terminal-admission.ts` | 保留取消、attachOnly、流注册；删除桌面 host usage 与 background fact，接入绑定代、owner 门禁和多客户端输出。 |
| `server/daemon-terminal-kill.ts` | 原样 | `src/main/daemon/server/daemon-terminal-kill.ts` | 仅来源头／目录导入。 |
| `sessions/daemon-session-scrollback-window.ts` | 原样 | `src/main/daemon/sessions/daemon-session-scrollback-window.ts` | 仅来源头／目录导入。 |
| `sessions/immediate-kill-reply-budget.ts` | 原样 | `src/main/daemon/sessions/immediate-kill-reply-budget.ts` | 仅来源头／目录导入。 |
| `sessions/session-focus-report.ts` | 原样 | `src/main/daemon/sessions/session-focus-report.ts` | 仅来源头／目录导入。 |
| `sessions/session-initial-output.ts` | 原样 | `src/main/daemon/sessions/session-initial-output.ts` | 仅来源头／目录导入。 |
| `sessions/session-input-path.ts` | 裁剪 | `src/main/daemon/sessions/session-input-path.ts` | 复用 Orca 输入关闭侦测和拒写；由单 viewer 通知调整为按 attach token 扇出与清除。 |
| `sessions/session-launch-note.ts` | 原样 | `src/main/daemon/sessions/session-launch-note.ts` | 仅来源头／目录导入。 |
| `sessions/session-options.ts` | 裁剪 | `src/main/daemon/sessions/session-options.ts` | 移除 WSL guest root 回调，增加宿主初始化同一 Session 输入队列的可选回调。 |
| `sessions/session-output-pipeline.ts` | 裁剪 | `src/main/daemon/sessions/session-output-pipeline.ts` | 保留 ingress、shell ready 和输出路径；原自动回包及启动输入通过同一 owner 队列。 |
| `sessions/session-output-plane.ts` | 裁剪 | `src/main/daemon/sessions/session-output-plane.ts` | 保留原 xterm/滚屏/输出路径；追加精确水位、只放行已解析的写视图、owner live 查询应答。 |
| `sessions/session-powershell-prompt-repaint.ts` | 原样 | `src/main/daemon/sessions/session-powershell-prompt-repaint.ts` | 仅来源头／目录导入。 |
| `sessions/session-process-inspection.ts` | 原样 | `src/main/daemon/sessions/session-process-inspection.ts` | 仅来源头／目录导入。 |
| `sessions/session-producer-pause.ts` | 裁剪 | `src/main/daemon/sessions/session-producer-pause.ts` | 保留原暂停状态机，接入只读暂停标志，避免停流时提供写证据。 |
| `sessions/session-repaint-nudge.ts` | 原样 | `src/main/daemon/sessions/session-repaint-nudge.ts` | 仅来源头／目录导入。 |
| `sessions/session-shell-ready-barrier.ts` | 原样 | `src/main/daemon/sessions/session-shell-ready-barrier.ts` | 仅来源头／目录导入。 |
| `sessions/session-subprocess-handle.ts` | 原样 | `src/main/daemon/sessions/session-subprocess-handle.ts` | 仅来源头／目录导入。 |
| `sessions/session-termination-controller.ts` | 裁剪 | `src/main/daemon/sessions/session-termination-controller.ts` | 将上层角色称谓改为通用终端关闭说明。 |
| `sessions/session.ts` | 裁剪 | `src/main/daemon/sessions/session.ts` | 保留 Session 生命周期和原写入处理；接入初始化 owner 队列、同步写 sink、只读画面端口、创建戳与目录回退。 CUBE-V2-FIX-2 将上层角色称谓改为通用终端关闭说明。 |
| `sessions/terminal-descendant-shutdown.ts` | 原样 | `src/main/daemon/sessions/terminal-descendant-shutdown.ts` | 仅来源头／目录导入。 |
| `shell-readiness/daemon-bash-shell-ready-rcfile.ts` | 原样 | `src/main/daemon/shell-readiness/daemon-bash-shell-ready-rcfile.ts` | 仅来源头／目录导入。 |
| `shell-readiness/daemon-shell-ready-marker.ts` | 原样 | `src/main/daemon/shell-readiness/daemon-shell-ready-marker.ts` | 仅来源头／目录导入。 |
| `shell-readiness/daemon-shell-ready-wrapper-fileset.ts` | 原样 | `src/main/daemon/shell-readiness/daemon-shell-ready-wrapper-fileset.ts` | 仅来源头／目录导入。 |
| `shell-readiness/daemon-zsh-shell-ready-wrapper-spec.ts` | 原样 | `src/main/daemon/shell-readiness/daemon-zsh-shell-ready-wrapper-spec.ts` | 仅来源头／目录导入。 |
| `shell-readiness/post-ready-flush-gate.ts` | 原样 | `src/main/daemon/shell-readiness/post-ready-flush-gate.ts` | 仅来源头／目录导入。 |
| `shell-readiness/shell-ready.ts` | 原样 | `src/main/daemon/shell-readiness/shell-ready.ts` | 仅来源头／目录导入。 |
| `shell-readiness/terminal-armed-input-modes.ts` | 原样 | `src/main/daemon/shell-readiness/terminal-armed-input-modes.ts` | 仅来源头／目录导入。 |
| `shell-readiness/terminal-shell-clean-exit-confirmation.ts` | 原样 | `src/main/daemon/shell-readiness/terminal-shell-clean-exit-confirmation.ts` | 仅来源头／目录导入。 |
| `shell-readiness/terminal-shell-lifecycle-scanner.ts` | 原样 | `src/main/daemon/shell-readiness/terminal-shell-lifecycle-scanner.ts` | 仅来源头／目录导入。 |
| `shell-readiness/terminal-shell-prompt-phase.ts` | 原样 | `src/main/daemon/shell-readiness/terminal-shell-prompt-phase.ts` | 仅来源头／目录导入。 |
| `shell-readiness/terminal-shell-recovery-barrier.ts` | 原样 | `src/main/daemon/shell-readiness/terminal-shell-recovery-barrier.ts` | 仅来源头／目录导入。 |
| `terminal-host/terminal-attach-cancellation.ts` | 原样 | `src/main/daemon/terminal-host/terminal-attach-cancellation.ts` | 仅来源头／目录导入。 |
| `terminal-host/terminal-creation-work.ts` | 裁剪 | `src/main/daemon/terminal-host/terminal-creation-work.ts` | 移除桌面 spawn gate lease 释放函数，保留物理创建账目、取消、并发串行和待恢复所有权。 |
| `terminal-host/terminal-host-agent-session-claim.ts` | 原样 | `src/main/daemon/terminal-host/terminal-host-agent-session-claim.ts` | 仅来源头／目录导入。 |
| `terminal-host/terminal-host-agent-session-generations.ts` | 原样 | `src/main/daemon/terminal-host/terminal-host-agent-session-generations.ts` | 仅来源头／目录导入。 |
| `terminal-host/terminal-host-create-contract.ts` | 原样 | `src/main/daemon/terminal-host/terminal-host-create-contract.ts` | 仅来源头／目录导入。 |
| `terminal-host/terminal-host-disposal.ts` | 原样 | `src/main/daemon/terminal-host/terminal-host-disposal.ts` | 仅来源头／目录导入。 |
| `terminal-host/terminal-host-options.ts` | 裁剪 | `src/main/daemon/terminal-host/terminal-host-options.ts` | 移除桌面 spawn gate，接入 Session 建立时的 owner 输入初始化回调。 |
| `terminal-host/terminal-host-producer-flow.ts` | 原样 | `src/main/daemon/terminal-host/terminal-host-producer-flow.ts` | 仅来源头／目录导入。 |
| `terminal-host/terminal-host-returned-process.ts` | 裁剪 | `src/main/daemon/terminal-host/terminal-host-returned-process.ts` | 去掉桌面计量、Windows job 参数；保留返回子进程所拥有的清理与退出结算。 |
| `terminal-host/terminal-host-session-access.ts` | 原样 | `src/main/daemon/terminal-host/terminal-host-session-access.ts` | 仅来源头／目录导入。 |
| `terminal-host/terminal-host-session-create.ts` | 裁剪 | `src/main/daemon/terminal-host/terminal-host-session-create.ts` | 保留 Orca createOrAttach 及 attachOnly；移除单 viewer 强拆、多平台 WSL 和桌面 spawn gate。 |
| `terminal-host/terminal-host-session-cwd.ts` | 原样 | `src/main/daemon/terminal-host/terminal-host-session-cwd.ts` | 仅来源头／目录导入。 |
| `terminal-host/terminal-host-session-exit.ts` | 原样 | `src/main/daemon/terminal-host/terminal-host-session-exit.ts` | 仅来源头／目录导入。 |
| `terminal-host/terminal-host-session-inspection-operations.ts` | 原样 | `src/main/daemon/terminal-host/terminal-host-session-inspection-operations.ts` | 仅来源头／目录导入。 |
| `terminal-host/terminal-host-session-listing.ts` | 裁剪 | `src/main/daemon/terminal-host/terminal-host-session-listing.ts` | 保留原 inventory/live 判定，移除 WSL guest root 旁表，原占位 createdAt 接到 Session 创建时间。 |
| `terminal-host/terminal-host-session-process.ts` | 裁剪 | `src/main/daemon/terminal-host/terminal-host-session-process.ts` | 移除桌面 admitted restore 计量与标识；保留启动命令清理和 cwd 可读性。 |
| `terminal-host/terminal-host-session-publish.ts` | 裁剪 | `src/main/daemon/terminal-host/terminal-host-session-publish.ts` | 保留创建取消、原进程资源追踪及 startup command；去掉 WSL guest root/桌面 spawn gate，接入队列初始化和带序列的首个快照。 |
| `terminal-host/terminal-host-session-shutdown.ts` | 裁剪 | `src/main/daemon/terminal-host/terminal-host-session-shutdown.ts` | 移除 Windows job 扫尾参数，保留 Unix 进程树关闭与最终快照。 |
| `terminal-host/terminal-host-tombstones.ts` | 原样 | `src/main/daemon/terminal-host/terminal-host-tombstones.ts` | 仅来源头／目录导入。 |
| `terminal-host/terminal-host.ts` | 裁剪 | `src/main/daemon/terminal-host/terminal-host.ts` | 删除桌面 foreground watchers、process inspection 和 FD export；保留 Session owner map、create/attach/write/resize/termination 和退出回收。 |
| `terminal-host/terminal-session-teardown.ts` | 裁剪 | `src/main/daemon/terminal-host/terminal-session-teardown.ts` | 移除 Windows job 终止参数，保留 POSIX 子进程/组回收和取消期间的 teardown 所有权。 |
| `transport/stream/daemon-stream-backlog-probe.ts` | 裁剪 | `src/main/daemon/transport/stream/daemon-stream-backlog-probe.ts` | 移除桌面后台遥测定期采样和元事实；保留原 backlog 事件记录接口。 |
| `transport/stream/daemon-stream-backpressure.ts` | 原样 | `src/main/daemon/transport/stream/daemon-stream-backpressure.ts` | 仅来源头／目录导入。 |
| `transport/stream/daemon-stream-data-batch.ts` | 原样 | `src/main/daemon/transport/stream/daemon-stream-data-batch.ts` | 仅来源头／目录导入。 |
| `transport/stream/daemon-stream-data-batcher-options.ts` | 原样 | `src/main/daemon/transport/stream/daemon-stream-data-batcher-options.ts` | 仅来源头／目录导入。 |
| `transport/stream/daemon-stream-data-batcher.ts` | 裁剪 | `src/main/daemon/transport/stream/daemon-stream-data-batcher.ts` | 复用批处理、切片和每客户端 keep-tail；补 bulk 切片终点水位及客户端级上限断线。 |
| `transport/stream/daemon-stream-data-entry.ts` | 原样 | `src/main/daemon/transport/stream/daemon-stream-data-entry.ts` | 仅来源头／目录导入。 |
| `transport/stream/daemon-stream-droppable-membership.ts` | 原样 | `src/main/daemon/transport/stream/daemon-stream-droppable-membership.ts` | 仅来源头／目录导入。 |
| `transport/stream/daemon-stream-entry-accounting.ts` | 原样 | `src/main/daemon/transport/stream/daemon-stream-entry-accounting.ts` | 仅来源头／目录导入。 |
| `transport/stream/daemon-stream-held-refill.ts` | 原样 | `src/main/daemon/transport/stream/daemon-stream-held-refill.ts` | 仅来源头／目录导入。 |
| `transport/stream/daemon-stream-keep-tail-drop.ts` | 原样 | `src/main/daemon/transport/stream/daemon-stream-keep-tail-drop.ts` | 仅来源头／目录导入。 |
| `transport/stream/daemon-stream-paused-deliveries.ts` | 原样 | `src/main/daemon/transport/stream/daemon-stream-paused-deliveries.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/agent-hooks/installation/locking/managed-hook-owner-identity.ts` | 原样 | `src/main/agent-hooks/installation/locking/managed-hook-owner-identity.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/crash-reporting/breadcrumbs/crash-breadcrumb-store.ts` | 原样 | `src/main/crash-reporting/breadcrumbs/crash-breadcrumb-store.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/crash-reporting/breadcrumbs/durable-crash-breadcrumb.ts` | 原样 | `src/main/crash-reporting/breadcrumbs/durable-crash-breadcrumb.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/crash-reporting/process-exits/main-process-lifecycle-identity.ts` | 原样 | `src/main/crash-reporting/process-exits/main-process-lifecycle-identity.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/crash-reporting/process-exits/self-initiated-tree-kill-log.ts` | 原样 | `src/main/crash-reporting/process-exits/self-initiated-tree-kill-log.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/observability/bounded-log-file-writer.ts` | 原样 | `src/main/observability/bounded-log-file-writer.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/observability/tracer.ts` | 原样 | `src/main/observability/tracer.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/opencode/status-hooks/legacy-shared-config-dir.ts` | 原样 | `src/main/opencode/status-hooks/legacy-shared-config-dir.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/orcad/native-runtime/node-pty-spawn-helper.ts` | 原样 | `src/main/orcad/native-runtime/node-pty-spawn-helper.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/providers/foreground/agent-process-batch.ts` | 原样 | `src/main/providers/foreground/agent-process-batch.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/providers/foreground/agent-process.ts` | 原样 | `src/main/providers/foreground/agent-process.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/providers/foreground/context-paths.ts` | 原样 | `src/main/providers/foreground/context-paths.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/providers/foreground/pty-confirmation.ts` | 原样 | `src/main/providers/foreground/pty-confirmation.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/providers/foreground/remote-evidence.ts` | 原样 | `src/main/providers/foreground/remote-evidence.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/providers/foreground/windows/agent-process.ts` | 原样 | `src/main/providers/foreground/windows/agent-process.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/providers/foreground/windows/cached-agent-revalidation.ts` | 原样 | `src/main/providers/foreground/windows/cached-agent-revalidation.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/providers/foreground/windows/console-attached-processes.ts` | 原样 | `src/main/providers/foreground/windows/console-attached-processes.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/providers/foreground/windows/context-path-match.ts` | 原样 | `src/main/providers/foreground/windows/context-path-match.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/providers/foreground/windows/process-rows.ts` | 原样 | `src/main/providers/foreground/windows/process-rows.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/providers/foreground/windows/pty-job-membership.ts` | 原样 | `src/main/providers/foreground/windows/pty-job-membership.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/providers/foreground/windows/shell-alone-in-job.ts` | 原样 | `src/main/providers/foreground/windows/shell-alone-in-job.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/providers/local-pty/local-pty-executable-spawn.ts` | 原样 | `src/main/providers/local-pty/local-pty-executable-spawn.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/providers/pty/spawn-result.ts` | 原样 | `src/main/providers/pty/spawn-result.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/providers/shell-launch/macos/login-session-pty-probe.ts` | 原样 | `src/main/providers/shell-launch/macos/login-session-pty-probe.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/providers/shell-launch/macos/tcc-login-shell.ts` | 原样 | `src/main/providers/shell-launch/macos/tcc-login-shell.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/providers/working-directory/default-cwd.ts` | 原样 | `src/main/providers/working-directory/default-cwd.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/providers/working-directory/path-safety.ts` | 原样 | `src/main/providers/working-directory/path-safety.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/providers/working-directory/process-cwd.ts` | 原样 | `src/main/providers/working-directory/process-cwd.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/providers/working-directory/validation.ts` | 原样 | `src/main/providers/working-directory/validation.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/pty/environment/windows-path-segment-merge.ts` | 原样 | `src/main/pty/environment/windows-path-segment-merge.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/pty/history/fish-history-session.ts` | 原样 | `src/main/pty/history/fish-history-session.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/pty/history/worktree-history-file-path.ts` | 原样 | `src/main/pty/history/worktree-history-file-path.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/pty/process-retirement/idle-pty-teardown-refusal.ts` | 原样 | `src/main/pty/process-retirement/idle-pty-teardown-refusal.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/pty/process-retirement/node-pty-master-fd-retirement.ts` | 原样 | `src/main/pty/process-retirement/node-pty-master-fd-retirement.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/pty/process-retirement/node-pty-pts-name.ts` | 原样 | `src/main/pty/process-retirement/node-pty-pts-name.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/pty/process-retirement/pending-pty-group-sweep.ts` | 原样 | `src/main/pty/process-retirement/pending-pty-group-sweep.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/pty/process-retirement/posix-pty-foreground-group.ts` | 原样 | `src/main/pty/process-retirement/posix-pty-foreground-group.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/pty/process-retirement/posix-pty-process-groups.ts` | 原样 | `src/main/pty/process-retirement/posix-pty-process-groups.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/pty/process-retirement/posix-pty-process-table.ts` | 原样 | `src/main/pty/process-retirement/posix-pty-process-table.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/pty/process-retirement/pty-descendant-exit-verification.ts` | 原样 | `src/main/pty/process-retirement/pty-descendant-exit-verification.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/pty/process-retirement/pty-descendant-fresh-table.ts` | 原样 | `src/main/pty/process-retirement/pty-descendant-fresh-table.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/pty/process-retirement/pty-descendant-termination.ts` | 裁剪 | `src/main/pty/process-retirement/pty-descendant-termination.ts` | 裁剪 Windows PID/job 终止；保留 POSIX 捕获、身份核对、子进程回收与升级信号。 |
| `upstream/src/main/pty/process-retirement/pty-master-foreground-observation.ts` | 原样 | `src/main/pty/process-retirement/pty-master-foreground-observation.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/pty/process-retirement/pty-process-table-parser.ts` | 原样 | `src/main/pty/process-retirement/pty-process-table-parser.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/pty/process-retirement/pty-shell-job-preservation.ts` | 原样 | `src/main/pty/process-retirement/pty-shell-job-preservation.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/pty/process-retirement/terminal-process-rows.ts` | 原样 | `src/main/pty/process-retirement/terminal-process-rows.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/pty/shell-startup/appimage-terminal-env.ts` | 原样 | `src/main/pty/shell-startup/appimage-terminal-env.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/pty/shell-startup/bash-prompt-command-composition.ts` | 原样 | `src/main/pty/shell-startup/bash-prompt-command-composition.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/pty/shell-startup/build-mode-env.ts` | 原样 | `src/main/pty/shell-startup/build-mode-env.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/pty/shell-startup/chromium-crashpad-pipe-env.ts` | 原样 | `src/main/pty/shell-startup/chromium-crashpad-pipe-env.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/pty/shell-startup/chromium-session-bus-env.ts` | 原样 | `src/main/pty/shell-startup/chromium-session-bus-env.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/pty/shell-startup/conda-activation-env.ts` | 原样 | `src/main/pty/shell-startup/conda-activation-env.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/pty/shell-startup/fish-xdg-data-dirs-handoff.ts` | 原样 | `src/main/pty/shell-startup/fish-xdg-data-dirs-handoff.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/pty/shell-startup/git-bash.ts` | 原样 | `src/main/pty/shell-startup/git-bash.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/pty/shell-startup/inherited-tmux-env.ts` | 原样 | `src/main/pty/shell-startup/inherited-tmux-env.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/pty/shell-startup/legacy-terminal-posix-tombstone.ts` | 原样 | `src/main/pty/shell-startup/legacy-terminal-posix-tombstone.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/pty/shell-startup/legacy-terminal-shim-dir.ts` | 原样 | `src/main/pty/shell-startup/legacy-terminal-shim-dir.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/pty/shell-startup/legacy-terminal-windows-tombstone.ts` | 原样 | `src/main/pty/shell-startup/legacy-terminal-windows-tombstone.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/pty/shell-startup/omp-shell-wrapper.ts` | 原样 | `src/main/pty/shell-startup/omp-shell-wrapper.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/pty/shell-startup/pi-process-owner-env.ts` | 原样 | `src/main/pty/shell-startup/pi-process-owner-env.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/pty/shell-startup/posix-shell-startup-command.ts` | 原样 | `src/main/pty/shell-startup/posix-shell-startup-command.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/pty/shell-startup/powershell-osc133-bootstrap.ts` | 原样 | `src/main/pty/shell-startup/powershell-osc133-bootstrap.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/pty/shell-startup/shell-cwd-report.ts` | 原样 | `src/main/pty/shell-startup/shell-cwd-report.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/pty/shell-startup/shell-ready-marker-scanner.ts` | 原样 | `src/main/pty/shell-startup/shell-ready-marker-scanner.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/pty/shell-startup/shell-startup-features.ts` | 原样 | `src/main/pty/shell-startup/shell-startup-features.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/pty/shell-startup/shell-startup-identity-scanner.ts` | 原样 | `src/main/pty/shell-startup/shell-startup-identity-scanner.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/pty/shell-startup/shell-startup-output-scanner.ts` | 原样 | `src/main/pty/shell-startup/shell-startup-output-scanner.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/pty/shell-startup/shell-startup-prompt-suppression-env.ts` | 原样 | `src/main/pty/shell-startup/shell-startup-prompt-suppression-env.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/pty/shell-startup/shell-templates.ts` | 原样 | `src/main/pty/shell-startup/shell-templates.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/pty/shell-startup/shell-wrapper-content-address.ts` | 原样 | `src/main/pty/shell-startup/shell-wrapper-content-address.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/pty/shell-startup/shell-wrapper-file-writer.ts` | 原样 | `src/main/pty/shell-startup/shell-wrapper-file-writer.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/pty/shell-startup/terminal-color-env.ts` | 原样 | `src/main/pty/shell-startup/terminal-color-env.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/pty/shell-startup/zsh-deferred-startup-line-init.ts` | 原样 | `src/main/pty/shell-startup/zsh-deferred-startup-line-init.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/pty/shell-startup/zsh-startup-wrapper-builder.ts` | 原样 | `src/main/pty/shell-startup/zsh-startup-wrapper-builder.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/pty/shell-startup/zsh-wrapper-dir-ownership.ts` | 原样 | `src/main/pty/shell-startup/zsh-wrapper-dir-ownership.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/runtime/rpc/core.ts` | 裁剪＋获批自写 | `src/main/runtime/rpc/core.ts` | 取 250–269 的 schema 推导、typed method、defineMethod 及 InvalidArgumentError；以 holder 形状声明局部上下文，裁去桌面权限源、布局写入权限、远程 feature 和 streaming。 |
| `upstream/src/main/runtime/rpc/methods/terminal/terminal-input-delivery.ts` | 裁剪 | `src/main/runtime/rpc/methods/terminal/terminal-input-delivery.ts` | 只保留 46–54 行逐字的可让出执行的字节长度检查及原错误类型。 |
| `upstream/src/main/runtime/rpc/methods/terminal/terminal-send-method.ts` | 裁剪＋获批自写 | `src/main/runtime/rpc/methods/terminal/terminal-send-method.ts` | 取 47–50、67、230、304 的 defineMethod 注册、schema、长度检查、agent prompt 分支和 send 封套。按 owner 角色保留唯一 agent-prompt 路径；裁去 mobile、唤醒、视口、启动对话框与桌面编排回执。RPC 映射和独立回查见上表。 |
| `upstream/src/main/runtime/rpc/methods/terminal/terminal-send-pre-wake-refusal.ts` | 裁剪 | `src/main/runtime/rpc/methods/terminal/terminal-send-pre-wake-refusal.ts` | 保留 19–27 行入口及文本长度检查，去掉唤醒、原渲染器 launch draft 和桌面预量测缓存。 |
| `upstream/src/main/runtime/terminal/input/terminal-agent-prompt-guards.ts` | 裁剪 | `src/main/runtime/terminal/input/terminal-agent-prompt-guards.ts` | 取 196–215 行异步 hold 及临写 checkNow 分支，已追平草稿和同步权限的读取接 holder 端口。去掉桌面专属 activity、等待与重试。 |
| `upstream/src/main/runtime/terminal/input/terminal-agent-prompt.ts` | 裁剪＋获批自写 | `src/main/runtime/terminal/input/terminal-agent-prompt.ts` | 取 101、128–136、168–195 行前置检查、原整帧粘贴判断、异步 submitGuard 和临写 checkSubmitHoldNow。裁去 OMP 合帧、Windows 文件、渲染器延时、resubmit 与 turn 验证；阶段 write/skip 致密接线见上表。 |
| `upstream/src/main/runtime/terminal/input/terminal-agent-status-and-submission.ts` | 裁剪 | `src/main/runtime/terminal/input/terminal-agent-status-and-submission.ts` | 逐字保留 20–40 行方法体和 Promise tail 清理，局部类持有原表，generation 改接 holder incarnation 字符串。异步阶段按原串行语义隔离。 |
| `upstream/src/main/startup/linux-runtime/linux-rttime-limit.ts` | 原样 | `src/main/startup/linux-runtime/linux-rttime-limit.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/windows/bundled-conpty-fallback.ts` | 原样 | `src/main/windows/bundled-conpty-fallback.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/windows/conpty-spawn-time.ts` | 原样 | `src/main/windows/conpty-spawn-time.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/windows/windows-command-line-recovery-health.ts` | 原样 | `src/main/windows/windows-command-line-recovery-health.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/windows/windows-job-object.ts` | 原样 | `src/main/windows/windows-job-object.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/windows/windows-process-identity-rows.ts` | 原样 | `src/main/windows/windows-process-identity-rows.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/windows/windows-process-table-cim-scan.ts` | 原样 | `src/main/windows/windows-process-table-cim-scan.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/windows/windows-process-table-timeout-error.ts` | 原样 | `src/main/windows/windows-process-table-timeout-error.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/windows/windows-process-table.ts` | 原样 | `src/main/windows/windows-process-table.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/windows/windows-pty-job.ts` | 原样 | `src/main/windows/windows-pty-job.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/wsl/execution/wsl-exe-process.ts` | 原样 | `src/main/wsl/execution/wsl-exe-process.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/wsl/execution/wsl-interop-spawn-directory.ts` | 原样 | `src/main/wsl/execution/wsl-interop-spawn-directory.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/wsl/execution/wsl-managed-cli-path-restore.ts` | 原样 | `src/main/wsl/execution/wsl-managed-cli-path-restore.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/wsl/filesystem/unc-path-access.ts` | 原样 | `src/main/wsl/filesystem/unc-path-access.ts` | 仅来源头／目录导入。 |
| `upstream/src/main/wsl/filesystem/wsl-directory-probe-command.ts` | 原样 | `src/main/wsl/filesystem/wsl-directory-probe-command.ts` | 仅来源头／目录导入。 |
| `upstream/src/packages/process-host/src/bounded-output-sink.ts` | 原样 | `src/packages/process-host/src/bounded-output-sink.ts` | 仅来源头／目录导入。 |
| `upstream/src/packages/process-host/src/child-termination-reporter.ts` | 原样 | `src/packages/process-host/src/child-termination-reporter.ts` | 仅来源头／目录导入。 |
| `upstream/src/packages/process-host/src/fork-process.ts` | 原样 | `src/packages/process-host/src/fork-process.ts` | 仅来源头／目录导入。 |
| `upstream/src/packages/process-host/src/growing-byte-buffer.ts` | 原样 | `src/packages/process-host/src/growing-byte-buffer.ts` | 仅来源头／目录导入。 |
| `upstream/src/packages/process-host/src/native-executable-resolution.ts` | 原样 | `src/packages/process-host/src/native-executable-resolution.ts` | 仅来源头／目录导入。 |
| `upstream/src/packages/process-host/src/native-process-spawn.ts` | 原样 | `src/packages/process-host/src/native-process-spawn.ts` | 仅来源头／目录导入。 |
| `upstream/src/packages/process-host/src/posix-group-termination.ts` | 原样 | `src/packages/process-host/src/posix-group-termination.ts` | 仅来源头／目录导入。 |
| `upstream/src/packages/process-host/src/process-spec.ts` | 原样 | `src/packages/process-host/src/process-spec.ts` | 仅来源头／目录导入。 |
| `upstream/src/packages/process-host/src/process-tree-kill-gate.ts` | 原样 | `src/packages/process-host/src/process-tree-kill-gate.ts` | 仅来源头／目录导入。 |
| `upstream/src/packages/process-host/src/process-tree-termination.ts` | 原样 | `src/packages/process-host/src/process-tree-termination.ts` | 仅来源头／目录导入。 |
| `upstream/src/packages/process-host/src/run-process-sync.ts` | 原样 | `src/packages/process-host/src/run-process-sync.ts` | 仅来源头／目录导入。 |
| `upstream/src/packages/process-host/src/run-process.ts` | 原样 | `src/packages/process-host/src/run-process.ts` | 仅来源头／目录导入。 |
| `upstream/src/packages/process-host/src/spawn-observer.ts` | 原样 | `src/packages/process-host/src/spawn-observer.ts` | 仅来源头／目录导入。 |
| `upstream/src/packages/process-host/src/spawn-process.ts` | 原样 | `src/packages/process-host/src/spawn-process.ts` | 仅来源头／目录导入。 |
| `upstream/src/packages/process-host/src/spawn-resolution.ts` | 原样 | `src/packages/process-host/src/spawn-resolution.ts` | 仅来源头／目录导入。 |
| `upstream/src/packages/process-host/src/windows-cmd-shim-resolution.ts` | 原样 | `src/packages/process-host/src/windows-cmd-shim-resolution.ts` | 仅来源头／目录导入。 |
| `upstream/src/packages/process-host/src/windows-command-line.ts` | 原样 | `src/packages/process-host/src/windows-command-line.ts` | 仅来源头／目录导入。 |
| `upstream/src/packages/process-host/src/windows-path-executable.ts` | 原样 | `src/packages/process-host/src/windows-path-executable.ts` | 仅来源头／目录导入。 |
| `upstream/src/packages/process-host/src/windows-system-binary.ts` | 原样 | `src/packages/process-host/src/windows-system-binary.ts` | 仅来源头／目录导入。 |
| `upstream/src/packages/process-host/src/windows-tree-kill.ts` | 原样 | `src/packages/process-host/src/windows-tree-kill.ts` | 仅来源头／目录导入。 |
| `upstream/src/packages/process-host/src/wsl-distro-allowlist.ts` | 原样 | `src/packages/process-host/src/wsl-distro-allowlist.ts` | 仅来源头／目录导入。 |
| `upstream/src/packages/process-host/src/wsl-not-installed-latch.ts` | 原样 | `src/packages/process-host/src/wsl-not-installed-latch.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-accounts/antigravity/antigravity-account-switch-settings.ts` | 原样 | `src/shared/agent-accounts/antigravity/antigravity-account-switch-settings.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-accounts/antigravity/antigravity-chat-auth-config.ts` | 原样 | `src/shared/agent-accounts/antigravity/antigravity-chat-auth-config.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-accounts/claude/claude-account-switch-settings.ts` | 原样 | `src/shared/agent-accounts/claude/claude-account-switch-settings.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-accounts/claude/claude-profile-routing.ts` | 原样 | `src/shared/agent-accounts/claude/claude-profile-routing.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-accounts/codex/codex-selection-lane.ts` | 原样 | `src/shared/agent-accounts/codex/codex-selection-lane.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-accounts/host-account-sign-in-types.ts` | 原样 | `src/shared/agent-accounts/host-account-sign-in-types.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-accounts/managed-account-display-names.ts` | 原样 | `src/shared/agent-accounts/managed-account-display-names.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-accounts/managed-account-types.ts` | 原样 | `src/shared/agent-accounts/managed-account-types.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-accounts/usage-credentials/zcode-plan-sites.ts` | 原样 | `src/shared/agent-accounts/usage-credentials/zcode-plan-sites.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-hook-listener/configuration/agent-hook-consent.ts` | 原样 | `src/shared/agent-hook-listener/configuration/agent-hook-consent.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-hook-listener/configuration/agent-hook-types.ts` | 原样 | `src/shared/agent-hook-listener/configuration/agent-hook-types.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-hook-listener/providers/claude/claude-hook-plugin.ts` | 原样 | `src/shared/agent-hook-listener/providers/claude/claude-hook-plugin.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-hook-listener/providers/claude/view/claude-agent-view.ts` | 原样 | `src/shared/agent-hook-listener/providers/claude/view/claude-agent-view.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-hook-listener/transport/agent-hook-scrub-safe-env.ts` | 原样 | `src/shared/agent-hook-listener/transport/agent-hook-scrub-safe-env.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-journal-orca-card-items.ts` | 裁剪 | `src/shared/agent-journal-orca-card-items.ts` | 删派发启动卡类型，保留独立的会话交接和其他既有卡片。 |
| `upstream/src/shared/agent-launch/catalog/agent-cli-installation-problem.ts` | 原样 | `src/shared/agent-launch/catalog/agent-cli-installation-problem.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-launch/catalog/tui-agent-display-names.ts` | 原样 | `src/shared/agent-launch/catalog/tui-agent-display-names.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-launch/catalog/tui-agent-selection.ts` | 原样 | `src/shared/agent-launch/catalog/tui-agent-selection.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-launch/choices/agent-choice-args-analysis.ts` | 原样 | `src/shared/agent-launch/choices/agent-choice-args-analysis.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-launch/choices/agent-choice-args.ts` | 原样 | `src/shared/agent-launch/choices/agent-choice-args.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-launch/choices/agent-choice-cli-apply.ts` | 原样 | `src/shared/agent-launch/choices/agent-choice-cli-apply.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-launch/choices/agent-choice-layers.ts` | 原样 | `src/shared/agent-launch/choices/agent-choice-layers.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-launch/choices/agent-choice-reconciliation.ts` | 原样 | `src/shared/agent-launch/choices/agent-choice-reconciliation.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-launch/choices/agent-choice-settings.ts` | 原样 | `src/shared/agent-launch/choices/agent-choice-settings.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-launch/choices/agent-launch-choices.ts` | 原样 | `src/shared/agent-launch/choices/agent-launch-choices.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-launch/choices/agent-launch-profile.ts` | 原样 | `src/shared/agent-launch/choices/agent-launch-profile.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-launch/choices/structured-native-chat-launch-route.ts` | 裁剪 | `src/shared/agent-launch/choices/structured-native-chat-launch-route.ts` | 保留通用会话启动路径，删上层编排调用方说明。 |
| `upstream/src/shared/agent-launch/choices/tui-agent-launch-defaults.ts` | 原样 | `src/shared/agent-launch/choices/tui-agent-launch-defaults.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-launch/contracts/agent-launch-intent.ts` | 裁剪 | `src/shared/agent-launch/contracts/agent-launch-intent.ts` | 保留通用启动意图与回执，删上层 worker 回执说明。 |
| `upstream/src/shared/agent-launch/contracts/agent-launch-surface.ts` | 原样 | `src/shared/agent-launch/contracts/agent-launch-surface.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-launch/contracts/workspace-launch-kind.ts` | 原样 | `src/shared/agent-launch/contracts/workspace-launch-kind.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-launch/environment/managed-data-account-environment.ts` | 原样 | `src/shared/agent-launch/environment/managed-data-account-environment.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-launch/installation/agent-cli-update.ts` | 原样 | `src/shared/agent-launch/installation/agent-cli-update.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-launch/permissions/agent-chat-permission-mode-option-id.ts` | 原样 | `src/shared/agent-launch/permissions/agent-chat-permission-mode-option-id.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-launch/permissions/agent-chat-permission-mode.ts` | 原样 | `src/shared/agent-launch/permissions/agent-chat-permission-mode.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-launch/permissions/agent-chat-permission-support.ts` | 原样 | `src/shared/agent-launch/permissions/agent-chat-permission-support.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-launch/permissions/agent-permission-args.ts` | 原样 | `src/shared/agent-launch/permissions/agent-permission-args.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-launch/permissions/agent-permission-env.ts` | 原样 | `src/shared/agent-launch/permissions/agent-permission-env.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-launch/permissions/agent-workspace-trust-decision.ts` | 原样 | `src/shared/agent-launch/permissions/agent-workspace-trust-decision.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-launch/permissions/copilot-launch-option-names.ts` | 原样 | `src/shared/agent-launch/permissions/copilot-launch-option-names.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-launch/permissions/grok-launch-option-names.ts` | 原样 | `src/shared/agent-launch/permissions/grok-launch-option-names.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-launch/permissions/tui-agent-permission-choice.ts` | 原样 | `src/shared/agent-launch/permissions/tui-agent-permission-choice.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-launch/permissions/tui-agent-permissions.ts` | 原样 | `src/shared/agent-launch/permissions/tui-agent-permissions.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-launch/startup/agent-command-line-intent.ts` | 原样 | `src/shared/agent-launch/startup/agent-command-line-intent.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-launch/startup/agent-command-plan.ts` | 原样 | `src/shared/agent-launch/startup/agent-command-plan.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-launch/startup/agent-command-setup-prefix.ts` | 原样 | `src/shared/agent-launch/startup/agent-command-setup-prefix.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-launch/startup/agent-draft-platform-limit.ts` | 原样 | `src/shared/agent-launch/startup/agent-draft-platform-limit.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-launch/startup/agent-executable-args.ts` | 原样 | `src/shared/agent-launch/startup/agent-executable-args.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-launch/startup/agent-overlay-env.ts` | 原样 | `src/shared/agent-launch/startup/agent-overlay-env.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-launch/startup/agent-resume-launch-command.ts` | 原样 | `src/shared/agent-launch/startup/agent-resume-launch-command.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-launch/startup/agent-startup-update-prompt.ts` | 原样 | `src/shared/agent-launch/startup/agent-startup-update-prompt.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-launch/startup/argv-prompt-separator.ts` | 原样 | `src/shared/agent-launch/startup/argv-prompt-separator.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-launch/startup/automation-extra-agent-args.ts` | 原样 | `src/shared/agent-launch/startup/automation-extra-agent-args.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-launch/startup/claude-agent-teams-tmux-compat.ts` | 原样 | `src/shared/agent-launch/startup/claude-agent-teams-tmux-compat.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-launch/startup/codex-cli-installation.ts` | 原样 | `src/shared/agent-launch/startup/codex-cli-installation.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-launch/startup/flag-prompt-startup.ts` | 原样 | `src/shared/agent-launch/startup/flag-prompt-startup.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-launch/startup/hermes-startup-query.ts` | 原样 | `src/shared/agent-launch/startup/hermes-startup-query.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-launch/startup/opencode-cli-version.ts` | 原样 | `src/shared/agent-launch/startup/opencode-cli-version.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-launch/startup/opencode-startup-prompt.ts` | 原样 | `src/shared/agent-launch/startup/opencode-startup-prompt.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-launch/startup/setup-runner-command.ts` | 原样 | `src/shared/agent-launch/startup/setup-runner-command.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-launch/startup/startup-line-prompt-carry.ts` | 原样 | `src/shared/agent-launch/startup/startup-line-prompt-carry.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-launch/startup/tui-agent-launch-command-override.ts` | 原样 | `src/shared/agent-launch/startup/tui-agent-launch-command-override.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-launch/startup/tui-agent-launch-command.ts` | 原样 | `src/shared/agent-launch/startup/tui-agent-launch-command.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-launch/startup/tui-agent-startup.ts` | 原样 | `src/shared/agent-launch/startup/tui-agent-startup.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/agent-session-attachments.ts` | 原样 | `src/shared/agent-session/agent-session-attachments.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/agent-session-model-catalog-wire.ts` | 原样 | `src/shared/agent-session/agent-session-model-catalog-wire.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/agent-session-wire.ts` | 原样 | `src/shared/agent-session/agent-session-wire.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/background-tasks/agent-session-background-task-child-views-capability.ts` | 原样 | `src/shared/agent-session/background-tasks/agent-session-background-task-child-views-capability.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/background-tasks/agent-session-background-task-wire.ts` | 裁剪 | `src/shared/agent-session/background-tasks/agent-session-background-task-wire.ts` | 删编排历史面板的发布字段，保留原生后台任务状态和停止能力。 |
| `upstream/src/shared/agent-session/background-tasks/agent-session-command-details.ts` | 原样 | `src/shared/agent-session/background-tasks/agent-session-command-details.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/capabilities/agent-session-runtime-capabilities.ts` | 原样 | `src/shared/agent-session/capabilities/agent-session-runtime-capabilities.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/capabilities/structured-agent-session-surface-capabilities.ts` | 原样 | `src/shared/agent-session/capabilities/structured-agent-session-surface-capabilities.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/chat-deletion/orca-chat-delete.ts` | 裁剪 | `src/shared/agent-session/chat-deletion/orca-chat-delete.ts` | 删编排 worker 占用的删除拒绝原因，保留普通会话删除契约。 |
| `upstream/src/shared/agent-session/conversation-context/agent-session-compaction.ts` | 原样 | `src/shared/agent-session/conversation-context/agent-session-compaction.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/conversation-context/agent-session-context-clear.ts` | 原样 | `src/shared/agent-session/conversation-context/agent-session-context-clear.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/conversation-context/agent-session-context-usage-schema.ts` | 原样 | `src/shared/agent-session/conversation-context/agent-session-context-usage-schema.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/conversation-context/agent-session-context-usage.ts` | 原样 | `src/shared/agent-session/conversation-context/agent-session-context-usage.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/conversation-context/agent-session-conversation-command.ts` | 原样 | `src/shared/agent-session/conversation-context/agent-session-conversation-command.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/conversation-context/agent-session-provider-context.ts` | 原样 | `src/shared/agent-session/conversation-context/agent-session-provider-context.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/conversation-naming/agent-session-chat-label.ts` | 原样 | `src/shared/agent-session/conversation-naming/agent-session-chat-label.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/conversation-naming/agent-session-conversation-name.ts` | 原样 | `src/shared/agent-session/conversation-naming/agent-session-conversation-name.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/conversation-naming/agent-session-fork-name.ts` | 原样 | `src/shared/agent-session/conversation-naming/agent-session-fork-name.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/failures/agent-session-argument-problem.ts` | 原样 | `src/shared/agent-session/failures/agent-session-argument-problem.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/failures/agent-session-attachment-failure-words.ts` | 原样 | `src/shared/agent-session/failures/agent-session-attachment-failure-words.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/failures/agent-session-availability-sentences.ts` | 原样 | `src/shared/agent-session/failures/agent-session-availability-sentences.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/failures/agent-session-availability.ts` | 原样 | `src/shared/agent-session/failures/agent-session-availability.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/failures/agent-session-command-refusal-words.ts` | 原样 | `src/shared/agent-session/failures/agent-session-command-refusal-words.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/failures/agent-session-expired-attachments.ts` | 原样 | `src/shared/agent-session/failures/agent-session-expired-attachments.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/failures/agent-session-failure-copy.ts` | 原样 | `src/shared/agent-session/failures/agent-session-failure-copy.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/failures/agent-session-failure-details.ts` | 原样 | `src/shared/agent-session/failures/agent-session-failure-details.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/failures/agent-session-failure-fact-schema.ts` | 原样 | `src/shared/agent-session/failures/agent-session-failure-fact-schema.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/failures/agent-session-failure-quoted-detail.ts` | 原样 | `src/shared/agent-session/failures/agent-session-failure-quoted-detail.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/failures/agent-session-failure-words.ts` | 原样 | `src/shared/agent-session/failures/agent-session-failure-words.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/failures/agent-session-failure.ts` | 原样 | `src/shared/agent-session/failures/agent-session-failure.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/failures/agent-session-legacy-refusal-fields.ts` | 原样 | `src/shared/agent-session/failures/agent-session-legacy-refusal-fields.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/failures/agent-session-model-failure-words.ts` | 原样 | `src/shared/agent-session/failures/agent-session-model-failure-words.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/failures/agent-session-provider-retry-words.ts` | 原样 | `src/shared/agent-session/failures/agent-session-provider-retry-words.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/failures/agent-session-refusal-details.ts` | 裁剪 | `src/shared/agent-session/failures/agent-session-refusal-details.ts` | 删邮箱所有权未确认的拒绝详情，保留终端和会话恢复详情。 |
| `upstream/src/shared/agent-session/failures/agent-session-request-timeout.ts` | 原样 | `src/shared/agent-session/failures/agent-session-request-timeout.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/failures/agent-session-setup-refusal-words.ts` | 原样 | `src/shared/agent-session/failures/agent-session-setup-refusal-words.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/failures/agent-session-start-refusal-resumable.ts` | 原样 | `src/shared/agent-session/failures/agent-session-start-refusal-resumable.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/failures/agent-session-usage-limit-words.ts` | 原样 | `src/shared/agent-session/failures/agent-session-usage-limit-words.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/failures/agent-session-usage-limit.ts` | 原样 | `src/shared/agent-session/failures/agent-session-usage-limit.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/failures/agent-session-wire-refusals.ts` | 原样 | `src/shared/agent-session/failures/agent-session-wire-refusals.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/failures/agent-session-write-failure.ts` | 原样 | `src/shared/agent-session/failures/agent-session-write-failure.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/identity/orca-session-address-prefix.ts` | 原样 | `src/shared/agent-session/identity/orca-session-address-prefix.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/identity/orca-session-address.ts` | 裁剪 | `src/shared/agent-session/identity/orca-session-address.ts` | 保留通用会话地址编解码，删编排邮箱和派发地址说明。 |
| `upstream/src/shared/agent-session/journal/agent-journal-bot-message-fields.ts` | 裁剪 | `src/shared/agent-session/journal/agent-journal-bot-message-fields.ts` | 删编辑邮箱卡片时继承的条目归属字段。 |
| `upstream/src/shared/agent-session/journal/agent-journal-creation-facts.ts` | 裁剪 | `src/shared/agent-session/journal/agent-journal-creation-facts.ts` | 删包含派发 ID、任务及后续派发的启动事实，保留自主创建会话的交接事实。 |
| `upstream/src/shared/agent-session/journal/agent-journal-status-item-fields.ts` | 原样 | `src/shared/agent-session/journal/agent-journal-status-item-fields.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/journal/agent-journal-tool-call-lifecycle.ts` | 原样 | `src/shared/agent-session/journal/agent-journal-tool-call-lifecycle.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/journal/agent-journal-turn-lifecycle.ts` | 原样 | `src/shared/agent-session/journal/agent-journal-turn-lifecycle.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/journal/agent-journal-typed-by.ts` | 原样 | `src/shared/agent-session/journal/agent-journal-typed-by.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/journal/agent-session-harness-switch-schema.ts` | 原样 | `src/shared/agent-session/journal/agent-session-harness-switch-schema.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/journal/agent-session-journal-approval-subject-schema.ts` | 原样 | `src/shared/agent-session/journal/agent-session-journal-approval-subject-schema.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/journal/agent-session-journal-approval-subject.ts` | 原样 | `src/shared/agent-session/journal/agent-session-journal-approval-subject.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/journal/agent-session-journal-bot-item-schemas.ts` | 原样 | `src/shared/agent-session/journal/agent-session-journal-bot-item-schemas.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/journal/agent-session-journal-bounded-payload-schema.ts` | 原样 | `src/shared/agent-session/journal/agent-session-journal-bounded-payload-schema.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/journal/agent-session-journal-identity.ts` | 原样 | `src/shared/agent-session/journal/agent-session-journal-identity.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/journal/agent-session-journal-item-key.ts` | 原样 | `src/shared/agent-session/journal/agent-session-journal-item-key.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/journal/agent-session-journal-open-union.ts` | 原样 | `src/shared/agent-session/journal/agent-session-journal-open-union.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/journal/agent-session-journal-position.ts` | 原样 | `src/shared/agent-session/journal/agent-session-journal-position.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/journal/agent-session-journal-producer.ts` | 原样 | `src/shared/agent-session/journal/agent-session-journal-producer.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/journal/agent-session-journal-schemas.ts` | 裁剪 | `src/shared/agent-session/journal/agent-session-journal-schemas.ts` | 删派发启动行的专用 schema，保留现有通用日志行和未知行兼容。 |
| `upstream/src/shared/agent-session/journal/agent-session-journal-subagent-schema.ts` | 原样 | `src/shared/agent-session/journal/agent-session-journal-subagent-schema.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/journal/agent-session-journal-thread-goal-schema.ts` | 原样 | `src/shared/agent-session/journal/agent-session-journal-thread-goal-schema.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/journal/agent-session-journal-turn-scope.ts` | 原样 | `src/shared/agent-session/journal/agent-session-journal-turn-scope.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/journal/agent-session-journal-types.ts` | 裁剪 | `src/shared/agent-session/journal/agent-session-journal-types.ts` | 停止重导出派发启动行类型，保留会话交接类型。 |
| `upstream/src/shared/agent-session/journal/agent-session-message-source.ts` | 裁剪 | `src/shared/agent-session/journal/agent-session-message-source.ts` | 删邮箱通知、任务派发及 worker 与协调者关系类型和 schema。保留通用发送方和消息来源。 |
| `upstream/src/shared/agent-session/journal/agent-session-turn-notice.ts` | 原样 | `src/shared/agent-session/journal/agent-session-turn-notice.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/journal/journal-connector-reply.ts` | 原样 | `src/shared/agent-session/journal/journal-connector-reply.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/journal/provider-timeline-item-key.ts` | 原样 | `src/shared/agent-session/journal/provider-timeline-item-key.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/lifecycle/accounts/agent-session-account-home.ts` | 原样 | `src/shared/agent-session/lifecycle/accounts/agent-session-account-home.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/lifecycle/agent-session-record.ts` | 原样 | `src/shared/agent-session/lifecycle/agent-session-record.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/lifecycle/agent-session-run-placement.ts` | 原样 | `src/shared/agent-session/lifecycle/agent-session-run-placement.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/lifecycle/launch/agent-session-setup-commands.ts` | 原样 | `src/shared/agent-session/lifecycle/launch/agent-session-setup-commands.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/lifecycle/launch/agent-session-sign-in-override.ts` | 原样 | `src/shared/agent-session/lifecycle/launch/agent-session-sign-in-override.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/lifecycle/leases/agent-session-death-evidence.ts` | 原样 | `src/shared/agent-session/lifecycle/leases/agent-session-death-evidence.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/lifecycle/leases/agent-session-legacy-handoff-lease.ts` | 原样 | `src/shared/agent-session/lifecycle/leases/agent-session-legacy-handoff-lease.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/lifecycle/leases/claimed-agent-pty-owner-snapshot.ts` | 原样 | `src/shared/agent-session/lifecycle/leases/claimed-agent-pty-owner-snapshot.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/lifecycle/leases/claimed-agent-pty-owner.ts` | 原样 | `src/shared/agent-session/lifecycle/leases/claimed-agent-pty-owner.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/lifecycle/operations/agent-session-create-capabilities.ts` | 原样 | `src/shared/agent-session/lifecycle/operations/agent-session-create-capabilities.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding.ts` | 原样 | `src/shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-replacement.ts` | 原样 | `src/shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-replacement.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle.ts` | 原样 | `src/shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release.ts` | 原样 | `src/shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch.ts` | 原样 | `src/shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/lifecycle/records/agent-session-forked-from.ts` | 原样 | `src/shared/agent-session/lifecycle/records/agent-session-forked-from.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/lifecycle/records/agent-session-last-turn.ts` | 原样 | `src/shared/agent-session/lifecycle/records/agent-session-last-turn.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/lifecycle/records/agent-session-launch-args.ts` | 原样 | `src/shared/agent-session/lifecycle/records/agent-session-launch-args.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/lifecycle/records/agent-session-stored-agent.ts` | 原样 | `src/shared/agent-session/lifecycle/records/agent-session-stored-agent.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/lifecycle/records/agent-session-turn-record.ts` | 原样 | `src/shared/agent-session/lifecycle/records/agent-session-turn-record.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/lifecycle/resume/agent-session-resume-runtime-capabilities.ts` | 原样 | `src/shared/agent-session/lifecycle/resume/agent-session-resume-runtime-capabilities.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/lifecycle/rewind/agent-session-rewind-reasons.ts` | 原样 | `src/shared/agent-session/lifecycle/rewind/agent-session-rewind-reasons.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/lifecycle/rewind/agent-session-rewind.ts` | 原样 | `src/shared/agent-session/lifecycle/rewind/agent-session-rewind.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/lifecycle/stopping/agent-session-continue-interrupted-capability.ts` | 原样 | `src/shared/agent-session/lifecycle/stopping/agent-session-continue-interrupted-capability.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/lifecycle/stopping/agent-session-orca-stop.ts` | 原样 | `src/shared/agent-session/lifecycle/stopping/agent-session-orca-stop.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/lifecycle/stopping/agent-session-stop-capabilities.ts` | 原样 | `src/shared/agent-session/lifecycle/stopping/agent-session-stop-capabilities.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/lifecycle/stopping/agent-session-stop-row-identity.ts` | 原样 | `src/shared/agent-session/lifecycle/stopping/agent-session-stop-row-identity.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/lifecycle/stopping/agent-session-usage-limit-continue-wire.ts` | 原样 | `src/shared/agent-session/lifecycle/stopping/agent-session-usage-limit-continue-wire.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/lifecycle/stopping/agent-session-usage-limit-continue.ts` | 原样 | `src/shared/agent-session/lifecycle/stopping/agent-session-usage-limit-continue.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/lifecycle/stopping/agent-session-workspace-sleep.ts` | 原样 | `src/shared/agent-session/lifecycle/stopping/agent-session-workspace-sleep.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/options/agent-session-option-catalog.ts` | 原样 | `src/shared/agent-session/options/agent-session-option-catalog.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/options/catalog-providers/agent-session-option-catalog-antigravity.ts` | 原样 | `src/shared/agent-session/options/catalog-providers/agent-session-option-catalog-antigravity.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/options/catalog-providers/agent-session-option-catalog-claude-codex.ts` | 原样 | `src/shared/agent-session/options/catalog-providers/agent-session-option-catalog-claude-codex.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/options/catalog-providers/agent-session-option-catalog-codebuddy.ts` | 原样 | `src/shared/agent-session/options/catalog-providers/agent-session-option-catalog-codebuddy.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/options/catalog-providers/agent-session-option-catalog-copilot.ts` | 原样 | `src/shared/agent-session/options/catalog-providers/agent-session-option-catalog-copilot.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/options/catalog-providers/agent-session-option-catalog-cursor.ts` | 原样 | `src/shared/agent-session/options/catalog-providers/agent-session-option-catalog-cursor.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/options/catalog-providers/agent-session-option-catalog-dsh.ts` | 原样 | `src/shared/agent-session/options/catalog-providers/agent-session-option-catalog-dsh.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/options/catalog-providers/agent-session-option-catalog-grok.ts` | 原样 | `src/shared/agent-session/options/catalog-providers/agent-session-option-catalog-grok.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/options/catalog-providers/agent-session-option-catalog-muse.ts` | 原样 | `src/shared/agent-session/options/catalog-providers/agent-session-option-catalog-muse.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/options/catalog-providers/agent-session-option-catalog-omp.ts` | 原样 | `src/shared/agent-session/options/catalog-providers/agent-session-option-catalog-omp.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/options/catalog-providers/agent-session-option-catalog-opencode.ts` | 原样 | `src/shared/agent-session/options/catalog-providers/agent-session-option-catalog-opencode.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/options/catalog-providers/agent-session-option-catalog-pi.ts` | 原样 | `src/shared/agent-session/options/catalog-providers/agent-session-option-catalog-pi.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/options/catalog-providers/agent-session-option-catalog-types.ts` | 原样 | `src/shared/agent-session/options/catalog-providers/agent-session-option-catalog-types.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/options/launch/agent-session-option-launch.ts` | 原样 | `src/shared/agent-session/options/launch/agent-session-option-launch.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/options/model-catalog/agent-model-catalog-ownership.ts` | 原样 | `src/shared/agent-session/options/model-catalog/agent-model-catalog-ownership.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/options/model-catalog/agent-session-model-option.ts` | 原样 | `src/shared/agent-session/options/model-catalog/agent-session-model-option.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/options/model-catalog/claude-model-list-probe.ts` | 原样 | `src/shared/agent-session/options/model-catalog/claude-model-list-probe.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/options/model-catalog/grok-model-list-probe.ts` | 原样 | `src/shared/agent-session/options/model-catalog/grok-model-list-probe.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/options/model-catalog/model-id-label.ts` | 原样 | `src/shared/agent-session/options/model-catalog/model-id-label.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/options/model-catalog/omp-model-list-probe.ts` | 原样 | `src/shared/agent-session/options/model-catalog/omp-model-list-probe.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/options/permissions/agent-session-permission-modes-capability.ts` | 原样 | `src/shared/agent-session/options/permissions/agent-session-permission-modes-capability.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/options/permissions/agent-session-status-permission-fields.ts` | 原样 | `src/shared/agent-session/options/permissions/agent-session-status-permission-fields.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/options/protocol/agent-session-execution-options.ts` | 原样 | `src/shared/agent-session/options/protocol/agent-session-execution-options.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/options/reconciliation/structured-agent-session-effective-effort.ts` | 原样 | `src/shared/agent-session/options/reconciliation/structured-agent-session-effective-effort.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/options/selection/structured-agent-session-option-codec.ts` | 原样 | `src/shared/agent-session/options/selection/structured-agent-session-option-codec.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/requests/agent-session-current-requests-capability.ts` | 原样 | `src/shared/agent-session/requests/agent-session-current-requests-capability.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/requests/agent-session-current-requests-wire.ts` | 原样 | `src/shared/agent-session/requests/agent-session-current-requests-wire.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/requests/agent-session-current-work-wire.ts` | 原样 | `src/shared/agent-session/requests/agent-session-current-work-wire.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/requests/agent-session-queued-message-wire.ts` | 裁剪 | `src/shared/agent-session/requests/agent-session-queued-message-wire.ts` | 删编辑邮箱卡片后保留的归属字段和邮箱优先级说明。 |
| `upstream/src/shared/agent-session/requests/agent-session-queued-submission.ts` | 原样 | `src/shared/agent-session/requests/agent-session-queued-submission.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/requests/prompts/agent-session-approval-tool.ts` | 原样 | `src/shared/agent-session/requests/prompts/agent-session-approval-tool.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/requests/prompts/agent-session-question-answer.ts` | 原样 | `src/shared/agent-session/requests/prompts/agent-session-question-answer.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/requests/structured-agent-session-assistant-prose.ts` | 原样 | `src/shared/agent-session/requests/structured-agent-session-assistant-prose.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/requests/structured-agent-session-command-entry.ts` | 原样 | `src/shared/agent-session/requests/structured-agent-session-command-entry.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/requests/structured-agent-session-current-answer.ts` | 原样 | `src/shared/agent-session/requests/structured-agent-session-current-answer.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/requests/structured-agent-session-dispatch-rejection.ts` | 原样 | `src/shared/agent-session/requests/structured-agent-session-dispatch-rejection.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/requests/structured-agent-session-latest-request.ts` | 原样 | `src/shared/agent-session/requests/structured-agent-session-latest-request.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/requests/structured-agent-session-unanswered-dispatch.ts` | 原样 | `src/shared/agent-session/requests/structured-agent-session-unanswered-dispatch.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/view/agent-session-attention-capabilities.ts` | 原样 | `src/shared/agent-session/view/agent-session-attention-capabilities.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/view/agent-session-attention.ts` | 原样 | `src/shared/agent-session/view/agent-session-attention.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/view/agent-session-goal-control-copy.ts` | 原样 | `src/shared/agent-session/view/agent-session-goal-control-copy.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/view/agent-session-turn-completion-wire.ts` | 原样 | `src/shared/agent-session/view/agent-session-turn-completion-wire.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/view/chat-pane-address.ts` | 原样 | `src/shared/agent-session/view/chat-pane-address.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/view/live-read/agent-session-frame-fields.ts` | 原样 | `src/shared/agent-session/view/live-read/agent-session-frame-fields.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/view/messages/codex-heartbeat-display-text.ts` | 原样 | `src/shared/agent-session/view/messages/codex-heartbeat-display-text.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/view/messages/structured-agent-session-tool-call-block.ts` | 原样 | `src/shared/agent-session/view/messages/structured-agent-session-tool-call-block.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/view/structured-agent-session-awaited-prompt.ts` | 原样 | `src/shared/agent-session/view/structured-agent-session-awaited-prompt.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/view/structured-agent-session-item-blocks.ts` | 原样 | `src/shared/agent-session/view/structured-agent-session-item-blocks.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/view/structured-agent-session-live-turn.ts` | 原样 | `src/shared/agent-session/view/structured-agent-session-live-turn.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/view/structured-agent-session-main-agent-working.ts` | 原样 | `src/shared/agent-session/view/structured-agent-session-main-agent-working.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/view/structured-agent-session-owed-work.ts` | 原样 | `src/shared/agent-session/view/structured-agent-session-owed-work.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/view/structured-agent-session-projection.ts` | 原样 | `src/shared/agent-session/view/structured-agent-session-projection.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/view/structured-agent-session-status-block.ts` | 原样 | `src/shared/agent-session/view/structured-agent-session-status-block.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-session/view/structured-agent-session-status-started-at.ts` | 原样 | `src/shared/agent-session/view/structured-agent-session-status-started-at.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/child-work/agent-status-child-work-activity-codec.ts` | 原样 | `src/shared/agent-status/child-work/agent-status-child-work-activity-codec.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/child-work/agent-status-child-work-alias.ts` | 原样 | `src/shared/agent-status/child-work/agent-status-child-work-alias.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/child-work/agent-status-child-work-codec.ts` | 原样 | `src/shared/agent-status/child-work/agent-status-child-work-codec.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/child-work/agent-status-child-work-legality.ts` | 原样 | `src/shared/agent-status/child-work/agent-status-child-work-legality.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/child-work/agent-status-child-work-value-guards.ts` | 原样 | `src/shared/agent-status/child-work/agent-status-child-work-value-guards.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/child-work/agent-status-child-work-view.ts` | 原样 | `src/shared/agent-status/child-work/agent-status-child-work-view.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/child-work/agent-status-child-work.ts` | 原样 | `src/shared/agent-status/child-work/agent-status-child-work.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/contracts/agent-pending-prompt.ts` | 原样 | `src/shared/agent-status/contracts/agent-pending-prompt.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/contracts/agent-status-field-normalization.ts` | 裁剪 | `src/shared/agent-status/contracts/agent-status-field-normalization.ts` | 删 Orca 派发提示词解析，保留普通提示词和状态字段预览。 |
| `upstream/src/shared/agent-status/contracts/agent-status-run.ts` | 原样 | `src/shared/agent-status/contracts/agent-status-run.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/contracts/agent-status-subject.ts` | 原样 | `src/shared/agent-status/contracts/agent-status-subject.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/identity/pane-agent-evidence-sources.ts` | 原样 | `src/shared/agent-status/identity/pane-agent-evidence-sources.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/identity/pane-agent-identity-adapter.ts` | 原样 | `src/shared/agent-status/identity/pane-agent-identity-adapter.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/identity/pane-agent-identity-resolver.ts` | 裁剪 | `src/shared/agent-status/identity/pane-agent-identity-resolver.ts` | 保留通用身份识别，删上层邮箱和编排举例。 |
| `upstream/src/shared/agent-status/lifecycle/agent-main-agent-verdict.ts` | 原样 | `src/shared/agent-status/lifecycle/agent-main-agent-verdict.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/lifecycle/agent-transitions.ts` | 原样 | `src/shared/agent-status/lifecycle/agent-transitions.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/lifecycle/agent-turn-outcome.ts` | 原样 | `src/shared/agent-status/lifecycle/agent-turn-outcome.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/lifecycle/main-agent-status.ts` | 原样 | `src/shared/agent-status/lifecycle/main-agent-status.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/presentation/agent-turn-lifecycle-text.ts` | 原样 | `src/shared/agent-status/presentation/agent-turn-lifecycle-text.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/presentation/agent-type-label.ts` | 原样 | `src/shared/agent-status/presentation/agent-type-label.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/process/foreground-process-selection.ts` | 原样 | `src/shared/agent-status/process/foreground-process-selection.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/process/foreground-wrapper-agent.ts` | 原样 | `src/shared/agent-status/process/foreground-wrapper-agent.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/process/opencode-headless-command.ts` | 原样 | `src/shared/agent-status/process/opencode-headless-command.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/process/shell-process-detection.ts` | 原样 | `src/shared/agent-status/process/shell-process-detection.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/title/agent-name-token-match.ts` | 原样 | `src/shared/agent-status/title/agent-name-token-match.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/title/agent-title-core.ts` | 原样 | `src/shared/agent-status/title/agent-title-core.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/title/agent-title-decoration.ts` | 原样 | `src/shared/agent-status/title/agent-title-decoration.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/title/agent-title-evidence.ts` | 原样 | `src/shared/agent-status/title/agent-title-evidence.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/title/agent-title-glyphs.ts` | 原样 | `src/shared/agent-status/title/agent-title-glyphs.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/title/agent-title-name-anchoring.ts` | 原样 | `src/shared/agent-status/title/agent-title-name-anchoring.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/title/agent-title-status.ts` | 原样 | `src/shared/agent-status/title/agent-title-status.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/title/osc-title-extraction.ts` | 原样 | `src/shared/agent-status/title/osc-title-extraction.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/title/providers/cursor-terminal-title.ts` | 原样 | `src/shared/agent-status/title/providers/cursor-terminal-title.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/title/providers/dsb-terminal-title.ts` | 原样 | `src/shared/agent-status/title/providers/dsb-terminal-title.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/title/providers/dsh-terminal-title.ts` | 原样 | `src/shared/agent-status/title/providers/dsh-terminal-title.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/title/providers/jcode-terminal-title.ts` | 原样 | `src/shared/agent-status/title/providers/jcode-terminal-title.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/title/providers/opencode-terminal-title.ts` | 原样 | `src/shared/agent-status/title/providers/opencode-terminal-title.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/title/providers/pi-compatible-synthetic-title.ts` | 原样 | `src/shared/agent-status/title/providers/pi-compatible-synthetic-title.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/title/providers/pi-state-title-marker.ts` | 原样 | `src/shared/agent-status/title/providers/pi-state-title-marker.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/title/providers/qoder-terminal-title.ts` | 原样 | `src/shared/agent-status/title/providers/qoder-terminal-title.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/title/synthetic-agent-title.ts` | 原样 | `src/shared/agent-status/title/synthetic-agent-title.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/title/terminal-title-agent-type.ts` | 原样 | `src/shared/agent-status/title/terminal-title-agent-type.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/title/terminal-title-classification-memo.ts` | 原样 | `src/shared/agent-status/title/terminal-title-classification-memo.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/agent-status/title/terminal-title-wrapper-segments.ts` | 原样 | `src/shared/agent-status/title/terminal-title-wrapper-segments.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/ai-vault/contracts/ai-vault-session-title.ts` | 原样 | `src/shared/ai-vault/contracts/ai-vault-session-title.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/ai-vault/contracts/ai-vault-types.ts` | 原样 | `src/shared/ai-vault/contracts/ai-vault-types.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/ai-vault/scanning/ai-vault-scan-issue-copy.ts` | 原样 | `src/shared/ai-vault/scanning/ai-vault-scan-issue-copy.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/ai-vault/search/ai-vault-search-settings.ts` | 原样 | `src/shared/ai-vault/search/ai-vault-search-settings.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/app-lifecycle/computer-awake-mode.ts` | 原样 | `src/shared/app-lifecycle/computer-awake-mode.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/app-lifecycle/identity/app-icon.ts` | 原样 | `src/shared/app-lifecycle/identity/app-icon.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/app-lifecycle/identity/app-version.ts` | 原样 | `src/shared/app-lifecycle/identity/app-version.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/app-lifecycle/windows/window-material.ts` | 原样 | `src/shared/app-lifecycle/windows/window-material.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/automation-bot-target.ts` | 原样 | `src/shared/automation-bot-target.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/automation-event-triggers.ts` | 原样 | `src/shared/automation-event-triggers.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/automation-github-triggers.ts` | 原样 | `src/shared/automation-github-triggers.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/automation-google-triggers.ts` | 原样 | `src/shared/automation-google-triggers.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/automation-last-run.ts` | 原样 | `src/shared/automation-last-run.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/automation-once.ts` | 原样 | `src/shared/automation-once.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/automation-trigger-filters.ts` | 原样 | `src/shared/automation-trigger-filters.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/automations/automation-definition.ts` | 原样 | `src/shared/automations/automation-definition.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/automations/automation-run-message.ts` | 原样 | `src/shared/automations/automation-run-message.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/automations/automation-wait-label.ts` | 原样 | `src/shared/automations/automation-wait-label.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/automations/history/automation-run-failure-copy.ts` | 原样 | `src/shared/automations/history/automation-run-failure-copy.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/automations/history/automation-run.ts` | 原样 | `src/shared/automations/history/automation-run.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/automations/launch/automation-launch-types.ts` | 原样 | `src/shared/automations/launch/automation-launch-types.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/automations/scheduling/automation-cron-field-parsing.ts` | 原样 | `src/shared/automations/scheduling/automation-cron-field-parsing.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/automations/scheduling/automation-cron-occurrence.ts` | 原样 | `src/shared/automations/scheduling/automation-cron-occurrence.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/automations/scheduling/automation-schedule-calendar.ts` | 原样 | `src/shared/automations/scheduling/automation-schedule-calendar.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/automations/scheduling/automation-schedule-canonical-form.ts` | 原样 | `src/shared/automations/scheduling/automation-schedule-canonical-form.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/automations/scheduling/automation-schedule-parsing.ts` | 原样 | `src/shared/automations/scheduling/automation-schedule-parsing.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/automations/scheduling/automation-schedule-refusal.ts` | 原样 | `src/shared/automations/scheduling/automation-schedule-refusal.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/avatar-generation/avatar-generation-contract.ts` | 原样 | `src/shared/avatar-generation/avatar-generation-contract.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/bot-avatar.ts` | 原样 | `src/shared/bot-avatar.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/bot-created-kickoff.ts` | 原样 | `src/shared/bot-created-kickoff.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/bot-quiet-result.ts` | 原样 | `src/shared/bot-quiet-result.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/bot-tool-sign-in.ts` | 原样 | `src/shared/bot-tool-sign-in.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/bot-tools.ts` | 原样 | `src/shared/bot-tools.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/bot-types.ts` | 原样 | `src/shared/bot-types.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/bots-global-settings.ts` | 原样 | `src/shared/bots-global-settings.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/bots/bot-acts-for.ts` | 原样 | `src/shared/bots/bot-acts-for.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/bots/bot-agent-setup.ts` | 原样 | `src/shared/bots/bot-agent-setup.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/bots/bot-automation-result-note.ts` | 原样 | `src/shared/bots/bot-automation-result-note.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/bots/bot-automation-rows.ts` | 原样 | `src/shared/bots/bot-automation-rows.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/bots/bot-avatar-color.ts` | 原样 | `src/shared/bots/bot-avatar-color.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/bots/bot-avatar-outfit.ts` | 原样 | `src/shared/bots/bot-avatar-outfit.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/bots/bot-cancelled-waits.ts` | 原样 | `src/shared/bots/bot-cancelled-waits.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/bots/bot-chat-tree.ts` | 裁剪 | `src/shared/bots/bot-chat-tree.ts` | 整文件删除。Cube 无需按派发关系投影嵌套 worker 及其活动。 |
| `upstream/src/shared/bots/bot-connector-offer.ts` | 原样 | `src/shared/bots/bot-connector-offer.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/bots/bot-context-note.ts` | 原样 | `src/shared/bots/bot-context-note.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/bots/bot-failure-copy.ts` | 裁剪 | `src/shared/bots/bot-failure-copy.ts` | 将通用翻译回调类型移到其余调用方所在文件，以删除 worker 树。 |
| `upstream/src/shared/bots/bot-folder-name.ts` | 原样 | `src/shared/bots/bot-folder-name.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/bots/bot-group-remote-context.ts` | 裁剪 | `src/shared/bots/bot-group-remote-context.ts` | 整文件删除。Cube 无需通过远端邮箱记录为 agent 群组补配上下文。 |
| `upstream/src/shared/bots/bot-import-cards.ts` | 原样 | `src/shared/bots/bot-import-cards.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/bots/bot-import.ts` | 原样 | `src/shared/bots/bot-import.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/bots/bot-item-ask.ts` | 原样 | `src/shared/bots/bot-item-ask.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/bots/bot-item-link-names.ts` | 裁剪 | `src/shared/bots/bot-item-link-names.ts` | 删派发链接的 worker 标题及 PR 归属分支。 |
| `upstream/src/shared/bots/bot-item-mail-sender.ts` | 裁剪 | `src/shared/bots/bot-item-mail-sender.ts` | 整文件删除。保留名称仅用于上层识别特定邮箱发件人。 |
| `upstream/src/shared/bots/bot-item-note.ts` | 原样 | `src/shared/bots/bot-item-note.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/bots/bot-item-owner.ts` | 裁剪 | `src/shared/bots/bot-item-owner.ts` | 删邮箱通知及负载读取，保留普通条目归属 schema。 |
| `upstream/src/shared/bots/bot-items.ts` | 裁剪 | `src/shared/bots/bot-items.ts` | 删派发链接和 worker 活动驱动的条目状态，保留普通链接及按时间判定的陈旧状态。 |
| `upstream/src/shared/bots/bot-launch.ts` | 原样 | `src/shared/bots/bot-launch.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/bots/bot-look-around.ts` | 原样 | `src/shared/bots/bot-look-around.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/bots/bot-made-for-workspaces.ts` | 原样 | `src/shared/bots/bot-made-for-workspaces.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/bots/bot-member-capacity.ts` | 原样 | `src/shared/bots/bot-member-capacity.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/bots/bot-memory-updated-note.ts` | 原样 | `src/shared/bots/bot-memory-updated-note.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/bots/bot-offer-answers.ts` | 原样 | `src/shared/bots/bot-offer-answers.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/bots/bot-package.ts` | 原样 | `src/shared/bots/bot-package.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/bots/bot-proposal.ts` | 原样 | `src/shared/bots/bot-proposal.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/bots/bot-record-schemas.ts` | 原样 | `src/shared/bots/bot-record-schemas.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/bots/bot-request-card.ts` | 原样 | `src/shared/bots/bot-request-card.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/bots/bot-retired-agents.ts` | 原样 | `src/shared/bots/bot-retired-agents.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/bots/bot-shared-from.ts` | 原样 | `src/shared/bots/bot-shared-from.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/bots/bot-take-over.ts` | 原样 | `src/shared/bots/bot-take-over.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/bots/bot-template-catalog/coding.ts` | 原样 | `src/shared/bots/bot-template-catalog/coding.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/bots/bot-template-catalog/ops-personal.ts` | 原样 | `src/shared/bots/bot-template-catalog/ops-personal.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/bots/bot-template-catalog/planning.ts` | 原样 | `src/shared/bots/bot-template-catalog/planning.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/bots/bot-template-catalog/releases.ts` | 原样 | `src/shared/bots/bot-template-catalog/releases.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/bots/bot-template-catalog/support.ts` | 原样 | `src/shared/bots/bot-template-catalog/support.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/bots/bot-templates.ts` | 原样 | `src/shared/bots/bot-templates.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/bots/bot-text-scan.ts` | 原样 | `src/shared/bots/bot-text-scan.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/bots/bot-tidy-up.ts` | 原样 | `src/shared/bots/bot-tidy-up.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/bots/connector-offer-directions.ts` | 原样 | `src/shared/bots/connector-offer-directions.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/bots/host-orca-sign-in.ts` | 原样 | `src/shared/bots/host-orca-sign-in.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/browser/browser-use-settings.ts` | 原样 | `src/shared/browser/browser-use-settings.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/browser/client-hosting/browser-expected-url.ts` | 原样 | `src/shared/browser/client-hosting/browser-expected-url.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/browser/extensions/browser-extension-settings.ts` | 原样 | `src/shared/browser/extensions/browser-extension-settings.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/browser/extensions/browser-extensions-banner.ts` | 原样 | `src/shared/browser/extensions/browser-extensions-banner.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/browser/guest-lifecycle/browser-memory-saver.ts` | 原样 | `src/shared/browser/guest-lifecycle/browser-memory-saver.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/browser/navigation/browser-link-opening-settings.ts` | 原样 | `src/shared/browser/navigation/browser-link-opening-settings.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/browser/passwords/browser-passwords-types.ts` | 原样 | `src/shared/browser/passwords/browser-passwords-types.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/browser/profiles/browser-profile-scope.ts` | 原样 | `src/shared/browser/profiles/browser-profile-scope.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/clipboard/clipboard-text.ts` | 原样 | `src/shared/clipboard/clipboard-text.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/clipboard/remote-viewer-clipboard-env.ts` | 原样 | `src/shared/clipboard/remote-viewer-clipboard-env.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/collections/grouped-by.ts` | 原样 | `src/shared/collections/grouped-by.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/collections/string-result-cache.ts` | 原样 | `src/shared/collections/string-result-cache.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/collections/structural-value-equality.ts` | 原样 | `src/shared/collections/structural-value-equality.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/color/color-validation.ts` | 原样 | `src/shared/color/color-validation.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/composio/composio-setup-card.ts` | 原样 | `src/shared/composio/composio-setup-card.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/concurrency/abort-signal-reason.ts` | 原样 | `src/shared/concurrency/abort-signal-reason.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/concurrency/deadline-settle-notifier.ts` | 原样 | `src/shared/concurrency/deadline-settle-notifier.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/concurrency/priority-semaphore.ts` | 原样 | `src/shared/concurrency/priority-semaphore.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/concurrency/promise-settlement-waiters.ts` | 原样 | `src/shared/concurrency/promise-settlement-waiters.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/concurrency/promise-timeout-fallback.ts` | 原样 | `src/shared/concurrency/promise-timeout-fallback.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/connector-asker-contract.ts` | 原样 | `src/shared/connector-asker-contract.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/connector-asker-prompt.ts` | 原样 | `src/shared/connector-asker-prompt.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/connector-bot-access-contract.ts` | 原样 | `src/shared/connector-bot-access-contract.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/connector-cloud-features.ts` | 原样 | `src/shared/connector-cloud-features.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/connector-message-asker.ts` | 原样 | `src/shared/connector-message-asker.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/connector-pr-event-contract.ts` | 原样 | `src/shared/connector-pr-event-contract.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/connector-prompt-contract.ts` | 原样 | `src/shared/connector-prompt-contract.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/connector-trigger-event-contract.ts` | 原样 | `src/shared/connector-trigger-event-contract.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/connector-webhook-contract.ts` | 原样 | `src/shared/connector-webhook-contract.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/connector-work-link-contract.ts` | 原样 | `src/shared/connector-work-link-contract.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/connectors/connector-client-limits.ts` | 原样 | `src/shared/connectors/connector-client-limits.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/connectors/connector-cloud-contract.ts` | 原样 | `src/shared/connectors/connector-cloud-contract.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/connectors/connector-cloud-paths.ts` | 原样 | `src/shared/connectors/connector-cloud-paths.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/connectors/connector-cloud-schemas.ts` | 原样 | `src/shared/connectors/connector-cloud-schemas.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/connectors/connector-failure-contract.ts` | 原样 | `src/shared/connectors/connector-failure-contract.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/connectors/connector-turn-activity-contract.ts` | 原样 | `src/shared/connectors/connector-turn-activity-contract.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/connectors/external-conversation-link.ts` | 原样 | `src/shared/connectors/external-conversation-link.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/connectors/slack-message-markup.ts` | 原样 | `src/shared/connectors/slack-message-markup.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/crash-reporting/crash-report-attribution-lines.ts` | 原样 | `src/shared/crash-reporting/crash-report-attribution-lines.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/crash-reporting/crash-report-exit-code.ts` | 原样 | `src/shared/crash-reporting/crash-report-exit-code.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/crash-reporting/crash-report-redaction.ts` | 原样 | `src/shared/crash-reporting/crash-report-redaction.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/crash-reporting/crash-report-signature-lines.ts` | 原样 | `src/shared/crash-reporting/crash-report-signature-lines.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/crash-reporting/crash-reporting-diagnostic-bundle.ts` | 原样 | `src/shared/crash-reporting/crash-reporting-diagnostic-bundle.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/crash-reporting/crash-reporting.ts` | 原样 | `src/shared/crash-reporting/crash-reporting.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/crash-reporting/posix-wait-status.ts` | 原样 | `src/shared/crash-reporting/posix-wait-status.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/crash-reporting/react-update-depth-attribution.ts` | 原样 | `src/shared/crash-reporting/react-update-depth-attribution.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/editor/appearance/editor-typography-settings-types.ts` | 原样 | `src/shared/editor/appearance/editor-typography-settings-types.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/editor/formatting/editor-formatter.ts` | 原样 | `src/shared/editor/formatting/editor-formatter.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/editor/saving/editor-end-of-line.ts` | 原样 | `src/shared/editor/saving/editor-end-of-line.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/editor/saving/editor-save-settings.ts` | 原样 | `src/shared/editor/saving/editor-save-settings.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/emulator/emulator-opening-preferences.ts` | 原样 | `src/shared/emulator/emulator-opening-preferences.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/errors/classified-error.ts` | 原样 | `src/shared/errors/classified-error.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/errors/error-message.ts` | 原样 | `src/shared/errors/error-message.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/execution-host/execution-host.ts` | 裁剪 | `src/shared/execution-host/execution-host.ts` | 去掉桌面设置选择焦点环境，保留原 host ID 处理。 |
| `upstream/src/shared/execution-host/host-setting-overrides.ts` | 原样 | `src/shared/execution-host/host-setting-overrides.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/execution-host/project-execution-runtime.ts` | 原样 | `src/shared/execution-host/project-execution-runtime.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/execution-host/project-runtime-legacy-migration.ts` | 原样 | `src/shared/execution-host/project-runtime-legacy-migration.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/execution-host/project-runtime-preference.ts` | 原样 | `src/shared/execution-host/project-runtime-preference.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/feature-education/explore/agents-orchestration-steps.ts` | 裁剪 | `src/shared/feature-education/explore/agents-orchestration-steps.ts` | 整文件删除。编排导览不属于终端库。 |
| `upstream/src/shared/feature-education/explore/feature-wall-tiles.ts` | 裁剪 | `src/shared/feature-education/explore/feature-wall-tiles.ts` | 将工作区条目改为通用工作区说明，删编排用途元数据。 |
| `upstream/src/shared/feature-education/explore/feature-wall-tour-depth.ts` | 裁剪 | `src/shared/feature-education/explore/feature-wall-tour-depth.ts` | 删编排导览的步骤、映射和深度统计。 |
| `upstream/src/shared/feature-education/explore/feature-wall-workflows.ts` | 裁剪 | `src/shared/feature-education/explore/feature-wall-workflows.ts` | 删编排导览分类及展示项。 |
| `upstream/src/shared/feature-education/explore/review-steps.ts` | 原样 | `src/shared/feature-education/explore/review-steps.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/feature-education/explore/workbench-steps.ts` | 裁剪 | `src/shared/feature-education/explore/workbench-steps.ts` | 保留工作台步骤，删编排导览引用。 |
| `upstream/src/shared/file-access/cross-platform-path.ts` | 原样 | `src/shared/file-access/cross-platform-path.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/file-access/wsl-paths.ts` | 原样 | `src/shared/file-access/wsl-paths.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/file-import/filesystem-import-result.ts` | 原样 | `src/shared/file-import/filesystem-import-result.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/file-listing/directory-listing-budget.ts` | 原样 | `src/shared/file-listing/directory-listing-budget.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/file-preview/image-data-uri.ts` | 原样 | `src/shared/file-preview/image-data-uri.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/file-preview/raster-image-base64-preview.ts` | 原样 | `src/shared/file-preview/raster-image-base64-preview.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/file-preview/raster-image-dimensions.ts` | 原样 | `src/shared/file-preview/raster-image-dimensions.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/file-preview/raster-image-preview-limits.ts` | 原样 | `src/shared/file-preview/raster-image-preview-limits.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/file-review/diff-comment-types.ts` | 原样 | `src/shared/file-review/diff-comment-types.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/git/commands/git-credential-prompt-env.ts` | 原样 | `src/shared/git/commands/git-credential-prompt-env.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/git/diff/git-diff-encoding.ts` | 原样 | `src/shared/git/diff/git-diff-encoding.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/git/remotes/git-fork-sync.ts` | 原样 | `src/shared/git/remotes/git-fork-sync.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/git/remotes/git-remote-host-alias.ts` | 原样 | `src/shared/git/remotes/git-remote-host-alias.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/git/remotes/git-remote-identity.ts` | 原样 | `src/shared/git/remotes/git-remote-identity.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/github/accounts/account-binding.ts` | 原样 | `src/shared/github/accounts/account-binding.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/github/projects/project-types.ts` | 原样 | `src/shared/github/projects/project-types.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/github/pull-requests/pull-request-types.ts` | 原样 | `src/shared/github/pull-requests/pull-request-types.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/github/repositories/repository-identity-key.ts` | 原样 | `src/shared/github/repositories/repository-identity-key.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/github/repositories/repository-identity.ts` | 原样 | `src/shared/github/repositories/repository-identity.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/gitlab/gitlab-types.ts` | 原样 | `src/shared/gitlab/gitlab-types.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/google/google-bot-accounts.ts` | 原样 | `src/shared/google/google-bot-accounts.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/google/google-bot-connect-state.ts` | 原样 | `src/shared/google/google-bot-connect-state.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/google/google-client-config.ts` | 原样 | `src/shared/google/google-client-config.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/google/google-connect-types.ts` | 原样 | `src/shared/google/google-connect-types.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/google/google-scopes.ts` | 原样 | `src/shared/google/google-scopes.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/google/google-setup-card.ts` | 原样 | `src/shared/google/google-setup-card.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/google/google-setup-run.ts` | 原样 | `src/shared/google/google-setup-run.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/hashing/sha256.ts` | 原样 | `src/shared/hashing/sha256.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/i18n/english-translate.ts` | 原样 | `src/shared/i18n/english-translate.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/i18n/locale-text-collators.ts` | 原样 | `src/shared/i18n/locale-text-collators.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/i18n/ui-language-settings.ts` | 原样 | `src/shared/i18n/ui-language-settings.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/i18n/ui-language.ts` | 原样 | `src/shared/i18n/ui-language.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/jira/jira-project-reference.ts` | 原样 | `src/shared/jira/jira-project-reference.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/jira/jira-source-host.ts` | 原样 | `src/shared/jira/jira-source-host.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/jira/jira-types.ts` | 原样 | `src/shared/jira/jira-types.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/json-stream/json-text-structure-limit.ts` | 原样 | `src/shared/json-stream/json-text-structure-limit.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/keybindings/global-settings.ts` | 原样 | `src/shared/keybindings/global-settings.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/keybindings/keybinding-diagnostic-copy.ts` | 原样 | `src/shared/keybindings/keybinding-diagnostic-copy.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/keybindings/types.ts` | 原样 | `src/shared/keybindings/types.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/linear/project-types.ts` | 原样 | `src/shared/linear/project-types.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/linear/workspace-types.ts` | 原样 | `src/shared/linear/workspace-types.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/markdown/markdown-plain-line.ts` | 原样 | `src/shared/markdown/markdown-plain-line.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/native-chat-message-sender-fields.ts` | 裁剪 | `src/shared/native-chat-message-sender-fields.ts` | 删从邮箱编辑记录投影条目归属，保留普通消息归因。 |
| `upstream/src/shared/native-chat/attachments/native-chat-image-label.ts` | 原样 | `src/shared/native-chat/attachments/native-chat-image-label.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/native-chat/bot-cards/native-chat-bot-card-fields.ts` | 原样 | `src/shared/native-chat/bot-cards/native-chat-bot-card-fields.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/native-chat/input/native-chat-session-options.ts` | 原样 | `src/shared/native-chat/input/native-chat-session-options.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/native-chat/input/session-options/native-chat-session-option-defaults.ts` | 裁剪 | `src/shared/native-chat/input/session-options/native-chat-session-option-defaults.ts` | 保留通用启动选项归一化，删上层编排参数说明。 |
| `upstream/src/shared/native-chat/native-chat-types.ts` | 裁剪 | `src/shared/native-chat/native-chat-types.ts` | 删派发启动卡和邮箱归属的投影字段，保留普通消息形状。 |
| `upstream/src/shared/native-chat/settings/native-chat-appearance-settings.ts` | 原样 | `src/shared/native-chat/settings/native-chat-appearance-settings.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/native-chat/settings/native-chat-idle-stop.ts` | 原样 | `src/shared/native-chat/settings/native-chat-idle-stop.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/native-chat/settings/native-chat-providers.ts` | 原样 | `src/shared/native-chat/settings/native-chat-providers.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/native-chat/settings/native-chat-shared-codex-servers.ts` | 原样 | `src/shared/native-chat/settings/native-chat-shared-codex-servers.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/native-chat/settings/native-chat-usage-limit-auto-continue.ts` | 原样 | `src/shared/native-chat/settings/native-chat-usage-limit-auto-continue.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/native-chat/took-over-notice.ts` | 原样 | `src/shared/native-chat/took-over-notice.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/native-chat/tools/native-chat-tool-identity.ts` | 原样 | `src/shared/native-chat/tools/native-chat-tool-identity.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/native-chat/tools/native-chat-tool-preview-prefix.ts` | 原样 | `src/shared/native-chat/tools/native-chat-tool-preview-prefix.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/native-chat/tools/native-chat-tool-summary.ts` | 原样 | `src/shared/native-chat/tools/native-chat-tool-summary.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/native-chat/transcript/continuation/native-chat-orca-stop-cut.ts` | 原样 | `src/shared/native-chat/transcript/continuation/native-chat-orca-stop-cut.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/native-chat/transcript/notices/claude-model-fallback.ts` | 原样 | `src/shared/native-chat/transcript/notices/claude-model-fallback.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/native-chat/transcript/turns/native-chat-turn-status.ts` | 原样 | `src/shared/native-chat/transcript/turns/native-chat-turn-status.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/native-chat/visuals/native-chat-visual-directive.ts` | 原样 | `src/shared/native-chat/visuals/native-chat-visual-directive.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/network/tailnet-address.ts` | 原样 | `src/shared/network/tailnet-address.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/new-tab-menu/new-tab-menu-layout.ts` | 原样 | `src/shared/new-tab-menu/new-tab-menu-layout.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/notifications/notification-settings-types.ts` | 原样 | `src/shared/notifications/notification-settings-types.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/notifications/notification-source.ts` | 原样 | `src/shared/notifications/notification-source.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/observability/credential-assignment-redaction.ts` | 原样 | `src/shared/observability/credential-assignment-redaction.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/observability/redactor.ts` | 原样 | `src/shared/observability/redactor.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/open-directory.ts` | 原样 | `src/shared/open-directory.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/orcad-migration/orcad-migration-manifest-fields.ts` | 原样 | `src/shared/orcad-migration/orcad-migration-manifest-fields.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/orchestration/mailbox/orchestration-party-identity.ts` | 裁剪 | `src/shared/orchestration/mailbox/orchestration-party-identity.ts` | 整文件删除。邮箱参与方是应用层寻址，通用发送方保留终端句柄及会话 ID。 |
| `upstream/src/shared/orchestration/workers/nested-worker-depth.ts` | 裁剪 | `src/shared/orchestration/workers/nested-worker-depth.ts` | 整文件删除。Worker 深度、迁移和超限处置属于编排策略。 |
| `upstream/src/shared/orchestration/workers/orca-dispatch-status-prompt.ts` | 裁剪 | `src/shared/orchestration/workers/orca-dispatch-status-prompt.ts` | 整文件删除。协调者简报的解析和折叠不属于通用终端状态。 |
| `upstream/src/shared/orchestration/workers/structured-worker-handle.ts` | 裁剪 | `src/shared/orchestration/workers/structured-worker-handle.ts` | 整文件删除。Cube 只使用通用终端句柄。 |
| `upstream/src/shared/perf-notices/perf-notice-settings.ts` | 原样 | `src/shared/perf-notices/perf-notice-settings.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/plugins/appearance/plugin-appearance-settings-types.ts` | 原样 | `src/shared/plugins/appearance/plugin-appearance-settings-types.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/plugins/catalog/plugin-update-policy.ts` | 原样 | `src/shared/plugins/catalog/plugin-update-policy.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/plugins/contributions/plugin-file-match.ts` | 原样 | `src/shared/plugins/contributions/plugin-file-match.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/plugins/contributions/plugin-file-type.ts` | 原样 | `src/shared/plugins/contributions/plugin-file-type.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/plugins/manifest/plugin-schema-field-docs.ts` | 原样 | `src/shared/plugins/manifest/plugin-schema-field-docs.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/plugins/plugin-system-settings.ts` | 原样 | `src/shared/plugins/plugin-system-settings.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/process-observation/darwin/darwin-process-table-capture.ts` | 原样 | `src/shared/process-observation/darwin/darwin-process-table-capture.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/process-observation/darwin/darwin-terminal-names.ts` | 原样 | `src/shared/process-observation/darwin/darwin-terminal-names.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/process-observation/darwin/darwin-terminal-naming-single-flight.ts` | 原样 | `src/shared/process-observation/darwin/darwin-terminal-naming-single-flight.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/process-observation/darwin/libproc-addon.ts` | 原样 | `src/shared/process-observation/darwin/libproc-addon.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/process-observation/darwin/libproc-argv-completion.ts` | 原样 | `src/shared/process-observation/darwin/libproc-argv-completion.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/process-observation/darwin/libproc-native-reads.ts` | 原样 | `src/shared/process-observation/darwin/libproc-native-reads.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/process-observation/darwin/libproc-process-table.ts` | 原样 | `src/shared/process-observation/darwin/libproc-process-table.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/process-observation/darwin/libproc-ps-fallback.ts` | 原样 | `src/shared/process-observation/darwin/libproc-ps-fallback.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/process-observation/darwin/libproc-ps-format.ts` | 原样 | `src/shared/process-observation/darwin/libproc-ps-format.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/process-observation/lsof-nonblocking-args.ts` | 原样 | `src/shared/process-observation/lsof-nonblocking-args.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/process-observation/physical-exit-tracker.ts` | 原样 | `src/shared/process-observation/physical-exit-tracker.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/process-observation/process-output-field-scanner.ts` | 原样 | `src/shared/process-observation/process-output-field-scanner.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/process-observation/tables/process-snapshot-cache.ts` | 原样 | `src/shared/process-observation/tables/process-snapshot-cache.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/process-observation/tables/process-table-index.ts` | 原样 | `src/shared/process-observation/tables/process-table-index.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/process-observation/tables/process-table-ps-capture.ts` | 原样 | `src/shared/process-observation/tables/process-table-ps-capture.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/process-observation/tables/process-table-snapshot-reader.ts` | 原样 | `src/shared/process-observation/tables/process-table-snapshot-reader.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/process-observation/tables/process-table-snapshot.ts` | 原样 | `src/shared/process-observation/tables/process-table-snapshot.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/process-observation/tables/ps-locale-environment.ts` | 原样 | `src/shared/process-observation/tables/ps-locale-environment.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/program-status/facet.ts` | 原样 | `src/shared/program-status/facet.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/program-status/protocol.ts` | 原样 | `src/shared/program-status/protocol.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/program-status/query-responder.ts` | 原样 | `src/shared/program-status/query-responder.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/program-status/records.ts` | 原样 | `src/shared/program-status/records.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/project/host-setup/project-host-setup-target.ts` | 原样 | `src/shared/project/host-setup/project-host-setup-target.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/project/project-types.ts` | 原样 | `src/shared/project/project-types.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/quoted-text-fence.ts` | 原样 | `src/shared/quoted-text-fence.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/remote-runtime/e2ee/mobile-e2ee-v2-contract.ts` | 原样 | `src/shared/remote-runtime/e2ee/mobile-e2ee-v2-contract.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/remote-runtime/e2ee/mobile-e2ee-v2-framing.ts` | 原样 | `src/shared/remote-runtime/e2ee/mobile-e2ee-v2-framing.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/remote-runtime/e2ee/paired-e2ee-client-handshake.ts` | 原样 | `src/shared/remote-runtime/e2ee/paired-e2ee-client-handshake.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/remote-runtime/e2ee/paired-e2ee-primitives.ts` | 原样 | `src/shared/remote-runtime/e2ee/paired-e2ee-primitives.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/remote-runtime/e2ee/paired-e2ee-v2-client-session.ts` | 原样 | `src/shared/remote-runtime/e2ee/paired-e2ee-v2-client-session.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/remote-runtime/host-catalog/runtime-environment-reconciliation-record.ts` | 原样 | `src/shared/remote-runtime/host-catalog/runtime-environment-reconciliation-record.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/remote-runtime/host-catalog/runtime-environment-schemas.ts` | 原样 | `src/shared/remote-runtime/host-catalog/runtime-environment-schemas.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/remote-runtime/host-catalog/runtime-environments.ts` | 原样 | `src/shared/remote-runtime/host-catalog/runtime-environments.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/remote-runtime/host-catalog/runtime-source-env.ts` | 裁剪 | `src/shared/remote-runtime/host-catalog/runtime-source-env.ts` | 保留启动来源环境标记，删上层编排兼容标记说明。 |
| `upstream/src/shared/remote-runtime/host-catalog/wsl-host-deployment-link.ts` | 原样 | `src/shared/remote-runtime/host-catalog/wsl-host-deployment-link.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/remote-runtime/host-status/runtime-host-descriptor.ts` | 原样 | `src/shared/remote-runtime/host-status/runtime-host-descriptor.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/remote-runtime/orcad-distribution/orcad-artifacts.ts` | 裁剪 | `src/shared/remote-runtime/orcad-distribution/orcad-artifacts.ts` | 删编排查询线程的分发产物，保留 PTY 及平台辅助产物。 |
| `upstream/src/shared/remote-runtime/orcad-distribution/orcad-health-types.ts` | 原样 | `src/shared/remote-runtime/orcad-distribution/orcad-health-types.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/remote-runtime/orcad-lifecycle/orcad-idle-exit.ts` | 原样 | `src/shared/remote-runtime/orcad-lifecycle/orcad-idle-exit.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/remote-runtime/orcad-lifecycle/orcad-retained-marker.ts` | 原样 | `src/shared/remote-runtime/orcad-lifecycle/orcad-retained-marker.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/remote-runtime/orcad-lifecycle/orcad-stop-request.ts` | 原样 | `src/shared/remote-runtime/orcad-lifecycle/orcad-stop-request.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/remote-runtime/orcad-lifecycle/orcad-unexpected-exit.ts` | 原样 | `src/shared/remote-runtime/orcad-lifecycle/orcad-unexpected-exit.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/remote-runtime/pairing/device-key-proof.ts` | 原样 | `src/shared/remote-runtime/pairing/device-key-proof.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/remote-runtime/pairing/mobile-pairing-base64.ts` | 原样 | `src/shared/remote-runtime/pairing/mobile-pairing-base64.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/remote-runtime/pairing/mobile-pairing-protocol-limits.ts` | 原样 | `src/shared/remote-runtime/pairing/mobile-pairing-protocol-limits.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/remote-runtime/pairing/mobile-relay-pairing-offer.ts` | 原样 | `src/shared/remote-runtime/pairing/mobile-relay-pairing-offer.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/remote-runtime/pairing/paired-runtime-connection.ts` | 原样 | `src/shared/remote-runtime/pairing/paired-runtime-connection.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/remote-runtime/pairing/pairing.ts` | 原样 | `src/shared/remote-runtime/pairing/pairing.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/remote-runtime/pairing/remote-pairing-address.ts` | 原样 | `src/shared/remote-runtime/pairing/remote-pairing-address.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/remote-runtime/serve-supervisor/orcad-managed-launch-env.ts` | 原样 | `src/shared/remote-runtime/serve-supervisor/orcad-managed-launch-env.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/remote-runtime/serve-supervisor/orcad-server-launch-env.ts` | 原样 | `src/shared/remote-runtime/serve-supervisor/orcad-server-launch-env.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/remote-runtime/ssh/ssh-remote-control-settings.ts` | 原样 | `src/shared/remote-runtime/ssh/ssh-remote-control-settings.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/remote-runtime/ssh/ssh-retained-payload-limits.ts` | 原样 | `src/shared/remote-runtime/ssh/ssh-retained-payload-limits.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/remote-runtime/wsl-hosts/wsl-host-failure-copy.ts` | 原样 | `src/shared/remote-runtime/wsl-hosts/wsl-host-failure-copy.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/remote-runtime/wsl-hosts/wsl-host-types.ts` | 原样 | `src/shared/remote-runtime/wsl-hosts/wsl-host-types.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/repository/appearance/repo-icon.ts` | 原样 | `src/shared/repository/appearance/repo-icon.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/repository/repo-kind.ts` | 原样 | `src/shared/repository/repo-kind.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/repository/repo-types.ts` | 原样 | `src/shared/repository/repo-types.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/rpc-contract/agent-launch/agent-launch-settings-params.ts` | 原样 | `src/shared/rpc-contract/agent-launch/agent-launch-settings-params.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/rpc-contract/bot-avatar-params.ts` | 原样 | `src/shared/rpc-contract/bot-avatar-params.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/rpc-contract/bots-lifecycle-params.ts` | 原样 | `src/shared/rpc-contract/bots-lifecycle-params.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/rpc-contract/bots-params.ts` | 原样 | `src/shared/rpc-contract/bots-params.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/rpc-contract/rpc-param-primitives.ts` | 原样 | `src/shared/rpc-contract/rpc-param-primitives.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/rpc-contract/terminal/terminal-handle-params.ts` | 裁剪 | `src/shared/rpc-contract/terminal/terminal-handle-params.ts` | 追加 63 批准。保留终端句柄、incarnation、text/enter/agentPrompt；限制为 owner 两段写形态，加入 actionId 与状态围栏及回执查询参数。 |
| `upstream/src/shared/schema/lazy-zod-schema.ts` | 原样 | `src/shared/schema/lazy-zod-schema.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/secure-storage/secret-at-rest-protection.ts` | 原样 | `src/shared/secure-storage/secret-at-rest-protection.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/settings/floating-workspace-settings-types.ts` | 原样 | `src/shared/settings/floating-workspace-settings-types.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/settings/global-settings-base.ts` | 裁剪 | `src/shared/settings/global-settings-base.ts` | 解除对编排嵌套深度设置的类型依赖。 |
| `upstream/src/shared/settings/global-settings-types.ts` | 裁剪 | `src/shared/settings/global-settings-types.ts` | 删编排 worker 回收、协调者审批和面板设置。 |
| `upstream/src/shared/settings/workspace-chat-history-settings.ts` | 原样 | `src/shared/settings/workspace-chat-history-settings.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/shell/fish-cwd-report.ts` | 原样 | `src/shared/shell/fish-cwd-report.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/shell/launch/agents/claude-shell-function.ts` | 原样 | `src/shared/shell/launch/agents/claude-shell-function.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/shell/launch/agents/codex-shell-function.ts` | 原样 | `src/shared/shell/launch/agents/codex-shell-function.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/shell/launch/agents/managed-data-account-shell.ts` | 原样 | `src/shared/shell/launch/agents/managed-data-account-shell.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/shell/launch/agents/powershell-agent-wrappers.ts` | 原样 | `src/shared/shell/launch/agents/powershell-agent-wrappers.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/shell/launch/orca-cli-shell-path.ts` | 原样 | `src/shared/shell/launch/orca-cli-shell-path.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/shell/launch/posix-stdout-fence.ts` | 原样 | `src/shared/shell/launch/posix-stdout-fence.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/shell/launch/powershell-command-encoding.ts` | 原样 | `src/shared/shell/launch/powershell-command-encoding.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/shell/launch/shell-argument-quoting.ts` | 原样 | `src/shared/shell/launch/shell-argument-quoting.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/shell/launch/startup-command-staging.ts` | 原样 | `src/shared/shell/launch/startup-command-staging.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/shell/launch/startup-command-submission.ts` | 原样 | `src/shared/shell/launch/startup-command-submission.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/shell/launch/terminal-git-credential-guard.ts` | 原样 | `src/shared/shell/launch/terminal-git-credential-guard.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/shell/launch/windows-cmd-runner-delayed-launch.ts` | 原样 | `src/shared/shell/launch/windows-cmd-runner-delayed-launch.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/shell/launch/windows-environment-expansion.ts` | 原样 | `src/shared/shell/launch/windows-environment-expansion.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/shell/launch/windows-terminal-shell.ts` | 原样 | `src/shared/shell/launch/windows-terminal-shell.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/shell/wsl/wsl-env.ts` | 原样 | `src/shared/shell/wsl/wsl-env.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/shell/wsl/wsl-login-shell-command.ts` | 原样 | `src/shared/shell/wsl/wsl-login-shell-command.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/sidebar-list/sorting/sort-stamps.ts` | 原样 | `src/shared/sidebar-list/sorting/sort-stamps.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/skills/packages/skill-package-manifest.ts` | 原样 | `src/shared/skills/packages/skill-package-manifest.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/source-control/ai/generation/commit-message-agent-spec.ts` | 原样 | `src/shared/source-control/ai/generation/commit-message-agent-spec.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/source-control/ai/generation/commit-message-agent-specs-primary.ts` | 原样 | `src/shared/source-control/ai/generation/commit-message-agent-specs-primary.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/source-control/ai/generation/commit-message-agent-specs-secondary.ts` | 原样 | `src/shared/source-control/ai/generation/commit-message-agent-specs-secondary.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/source-control/ai/generation/commit-message-ai-types.ts` | 原样 | `src/shared/source-control/ai/generation/commit-message-ai-types.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/source-control/ai/generation/commit-message-model-parsers.ts` | 原样 | `src/shared/source-control/ai/generation/commit-message-model-parsers.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/source-control/ai/recipes/source-control-action-argument-document.ts` | 原样 | `src/shared/source-control/ai/recipes/source-control-action-argument-document.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/source-control/ai/recipes/source-control-action-model-selection.ts` | 原样 | `src/shared/source-control/ai/recipes/source-control-action-model-selection.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/source-control/ai/recipes/source-control-ai-actions.ts` | 原样 | `src/shared/source-control/ai/recipes/source-control-ai-actions.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/source-control/ai/settings/source-control-ai-settings-types.ts` | 原样 | `src/shared/source-control/ai/settings/source-control-ai-settings-types.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/source-control/gitea-settings.ts` | 原样 | `src/shared/source-control/gitea-settings.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/source-control/hosted-review/hosted-review-contracts.ts` | 原样 | `src/shared/source-control/hosted-review/hosted-review-contracts.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/source-control/hosted-review/review-refresh-policy.ts` | 原样 | `src/shared/source-control/hosted-review/review-refresh-policy.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/source-control/hosted-review/stacked-hosted-review-failure-copy.ts` | 原样 | `src/shared/source-control/hosted-review/stacked-hosted-review-failure-copy.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/speech/dictation/dictation-dictionary.ts` | 原样 | `src/shared/speech/dictation/dictation-dictionary.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/speech/speech-types.ts` | 原样 | `src/shared/speech/speech-types.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/telemetry/schemas/telemetry-agent-dashboard-event-schemas.ts` | 原样 | `src/shared/telemetry/schemas/telemetry-agent-dashboard-event-schemas.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/telemetry/schemas/telemetry-property-schemas.ts` | 裁剪 | `src/shared/telemetry/schemas/telemetry-property-schemas.ts` | 删编排启动来源和导览标签，保留其他属性校验。 |
| `upstream/src/shared/telemetry/schemas/telemetry-protected-milestone-schemas.ts` | 原样 | `src/shared/telemetry/schemas/telemetry-protected-milestone-schemas.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/telemetry/telemetry-settings-types.ts` | 原样 | `src/shared/telemetry/telemetry-settings-types.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal-themes/terminal-color-overrides.ts` | 原样 | `src/shared/terminal-themes/terminal-color-overrides.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal-themes/terminal-custom-themes.ts` | 原样 | `src/shared/terminal-themes/terminal-custom-themes.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/appearance/terminal-bold-bright-settings.ts` | 原样 | `src/shared/terminal/appearance/terminal-bold-bright-settings.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/appearance/terminal-scroll-settings.ts` | 原样 | `src/shared/terminal/appearance/terminal-scroll-settings.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/appearance/terminal-unicode-provider.ts` | 原样 | `src/shared/terminal/appearance/terminal-unicode-provider.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/daemon/daemon-async-io-health.ts` | 原样 | `src/shared/terminal/daemon/daemon-async-io-health.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/daemon/daemon-audit-eligibility.ts` | 原样 | `src/shared/terminal/daemon/daemon-audit-eligibility.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/input/dsh-composer-draft.ts` | 原样 | `src/shared/terminal/input/dsh-composer-draft.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/input/terminal-composer-draft.ts` | 裁剪 | `src/shared/terminal/input/terminal-composer-draft.ts` | 只迁移 TerminalCursorContext 声明到共享契约，原 composer 识别保持。 |
| `upstream/src/shared/terminal/input/terminal-composer-stock-placeholder.ts` | 原样 | `src/shared/terminal/input/terminal-composer-stock-placeholder.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/input/terminal-cursor-line-context.ts` | 原样 | `src/shared/terminal/input/terminal-cursor-line-context.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/input/terminal-grid-cursor-line-context.ts` | 原样 | `src/shared/terminal/input/terminal-grid-cursor-line-context.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/input/terminal-input.ts` | 原样 | `src/shared/terminal/input/terminal-input.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/input/terminal-untyped-input.ts` | 原样 | `src/shared/terminal/input/terminal-untyped-input.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/output/osc7-path-text.ts` | 原样 | `src/shared/terminal/output/osc7-path-text.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/output/terminal-osc133-command-finished.ts` | 原样 | `src/shared/terminal/output/terminal-osc133-command-finished.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/protocol/escape/terminal-alternate-screen-split.ts` | 原样 | `src/shared/terminal/protocol/escape/terminal-alternate-screen-split.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/protocol/escape/terminal-escape-introducer.ts` | 原样 | `src/shared/terminal/protocol/escape/terminal-escape-introducer.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/protocol/escape/terminal-partial-escape-tail.ts` | 原样 | `src/shared/terminal/protocol/escape/terminal-partial-escape-tail.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/protocol/input-modes/terminal-focus-reports.ts` | 原样 | `src/shared/terminal/protocol/input-modes/terminal-focus-reports.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/protocol/input-modes/terminal-kitty-keyboard-flags.ts` | 原样 | `src/shared/terminal/protocol/input-modes/terminal-kitty-keyboard-flags.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/protocol/input-modes/terminal-kitty-keyboard-mode-tracker.ts` | 原样 | `src/shared/terminal/protocol/input-modes/terminal-kitty-keyboard-mode-tracker.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/protocol/input-modes/terminal-mode-reset-profiles.ts` | 原样 | `src/shared/terminal/protocol/input-modes/terminal-mode-reset-profiles.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/protocol/input-modes/terminal-mouse-encoding.ts` | 原样 | `src/shared/terminal/protocol/input-modes/terminal-mouse-encoding.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/protocol/queries/conpty-device-attributes.ts` | 原样 | `src/shared/terminal/protocol/queries/conpty-device-attributes.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/protocol/queries/terminal-osc-appearance-query.ts` | 原样 | `src/shared/terminal/protocol/queries/terminal-osc-appearance-query.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/protocol/queries/terminal-osc-color-override-tracker.ts` | 原样 | `src/shared/terminal/protocol/queries/terminal-osc-color-override-tracker.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/protocol/queries/terminal-query-reply.ts` | 原样 | `src/shared/terminal/protocol/queries/terminal-query-reply.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/protocol/queries/terminal-reply-query-extraction.ts` | 原样 | `src/shared/terminal/protocol/queries/terminal-reply-query-extraction.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/pty/flow-control/long-pause-log-limiter.ts` | 原样 | `src/shared/terminal/pty/flow-control/long-pause-log-limiter.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/pty/foreground/foreground-process-evidence.ts` | 原样 | `src/shared/terminal/pty/foreground/foreground-process-evidence.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/pty/ingress/pty-ingress-held-span.ts` | 原样 | `src/shared/terminal/pty/ingress/pty-ingress-held-span.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/pty/ingress/pty-ingress-torn-holds.ts` | 原样 | `src/shared/terminal/pty/ingress/pty-ingress-torn-holds.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/pty/ingress/pty-owner-color-query-replies.ts` | 原样 | `src/shared/terminal/pty/ingress/pty-owner-color-query-replies.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/pty/ingress/pty-query-asker-presence.ts` | 原样 | `src/shared/terminal/pty/ingress/pty-query-asker-presence.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/pty/ingress/pty-query-asker-wait.ts` | 原样 | `src/shared/terminal/pty/ingress/pty-query-asker-wait.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/pty/ingress/pty-startup-ingress-contract.ts` | 原样 | `src/shared/terminal/pty/ingress/pty-startup-ingress-contract.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/pty/ingress/pty-startup-ingress.ts` | 原样 | `src/shared/terminal/pty/ingress/pty-startup-ingress.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/pty/ingress/pty-startup-query.ts` | 原样 | `src/shared/terminal/pty/ingress/pty-startup-query.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/pty/ingress/pty-startup-reply-delivery.ts` | 原样 | `src/shared/terminal/pty/ingress/pty-startup-reply-delivery.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/pty/ingress/pty-startup-reply-echo-shapes.ts` | 原样 | `src/shared/terminal/pty/ingress/pty-startup-reply-echo-shapes.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/pty/ingress/terminal-query-reply-delivery.ts` | 原样 | `src/shared/terminal/pty/ingress/terminal-query-reply-delivery.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/pty/lifecycle/pty-creation-disposition.ts` | 原样 | `src/shared/terminal/pty/lifecycle/pty-creation-disposition.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/pty/lifecycle/pty-session-id-format.ts` | 原样 | `src/shared/terminal/pty/lifecycle/pty-session-id-format.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/pty/lifecycle/retired-pty-incarnations.ts` | 原样 | `src/shared/terminal/pty/lifecycle/retired-pty-incarnations.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/pty/lifecycle/terminal-foreground-observation.ts` | 原样 | `src/shared/terminal/pty/lifecycle/terminal-foreground-observation.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/pty/lifecycle/terminal-process-inspection.ts` | 原样 | `src/shared/terminal/pty/lifecycle/terminal-process-inspection.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/pty/native-process/posix-controlling-terminal.ts` | 原样 | `src/shared/terminal/pty/native-process/posix-controlling-terminal.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/pty/native-process/pty-process-ceiling-state.ts` | 原样 | `src/shared/terminal/pty/native-process/pty-process-ceiling-state.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/pty/native-process/pty-slave-line-discipline-echo.ts` | 裁剪及适配 | `src/shared/terminal/pty/native-process/pty-slave-line-discipline-echo.ts` | CUBE-CLAUDE-FIX-2 复用 `stty` 探针，提供 Claude 粘贴前的 `-icanon -echo` 读证。 |
| `upstream/src/shared/terminal/quick-commands/terminal-quick-command-types.ts` | 原样 | `src/shared/terminal/quick-commands/terminal-quick-command-types.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/replay/terminal-scrollback-policy.ts` | 原样 | `src/shared/terminal/replay/terminal-scrollback-policy.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/replay/terminal-serialize-absolute-cursor.ts` | 原样 | `src/shared/terminal/replay/terminal-serialize-absolute-cursor.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/terminal-handle-prefix.ts` | 裁剪 | `src/shared/terminal/terminal-handle-prefix.ts` | 删编排 worker 的句柄前缀，只识别通用终端句柄。 |
| `upstream/src/shared/terminal/viewport/terminal-line-applied-columns.ts` | 原样 | `src/shared/terminal/viewport/terminal-line-applied-columns.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/terminal/viewport/terminal-viewport.ts` | 原样 | `src/shared/terminal/viewport/terminal-viewport.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/text-generation/launch/claude-background-run-isolation.ts` | 原样 | `src/shared/text-generation/launch/claude-background-run-isolation.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/text/sentence-joining.ts` | 原样 | `src/shared/text/sentence-joining.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/text/surrogate-safe-text-slice.ts` | 原样 | `src/shared/text/surrogate-safe-text-slice.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/text/utf8-byte-limits.ts` | 原样 | `src/shared/text/utf8-byte-limits.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/ui-chrome/ui-chrome-types.ts` | 原样 | `src/shared/ui-chrome/ui-chrome-types.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/updater/automatic-update-mode.ts` | 原样 | `src/shared/updater/automatic-update-mode.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/validation/zod-salvage.ts` | 原样 | `src/shared/validation/zod-salvage.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/work-items/task-provider-identity.ts` | 原样 | `src/shared/work-items/task-provider-identity.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/work-items/task-providers.ts` | 原样 | `src/shared/work-items/task-providers.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/work-items/task-source-context.ts` | 原样 | `src/shared/work-items/task-source-context.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/workspace-cleanup/workspace-cleanup-policy.ts` | 裁剪 | `src/shared/workspace-cleanup/workspace-cleanup-policy.ts` | 删编排 worker 的清理分类、默认值和规范化规则。 |
| `upstream/src/shared/workspace-layout/layout-owner-startup.ts` | 裁剪 | `src/shared/workspace-layout/layout-owner-startup.ts` | 仅保留 `LAYOUT_OWNER_ENV_KEYS` 及其三个键名，供 shell 启动时清理继承环境。 |
| `upstream/src/shared/workspace-layout/tab-groups/tab-types.ts` | 原样 | `src/shared/workspace-layout/tab-groups/tab-types.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/workspace-setup/orca-yaml-hook-types.ts` | 原样 | `src/shared/workspace-setup/orca-yaml-hook-types.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/workspace-setup/setup-script-import-providers.ts` | 原样 | `src/shared/workspace-setup/setup-script-import-providers.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/workspace/creation/workspace-source.ts` | 原样 | `src/shared/workspace/creation/workspace-source.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/workspace/identity/floating-workspace-id.ts` | 原样 | `src/shared/workspace/identity/floating-workspace-id.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/workspace/identity/workspace-scope.ts` | 原样 | `src/shared/workspace/identity/workspace-scope.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/worktree/base-refs/base-ref-drift-types.ts` | 原样 | `src/shared/worktree/base-refs/base-ref-drift-types.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/worktree/card-display-settings-types.ts` | 原样 | `src/shared/worktree/card-display-settings-types.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/worktree/catalog/catalog-version.ts` | 原样 | `src/shared/worktree/catalog/catalog-version.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/worktree/catalog/worktree-scan-failure.ts` | 原样 | `src/shared/worktree/catalog/worktree-scan-failure.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/worktree/create-types.ts` | 原样 | `src/shared/worktree/create-types.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/worktree/creation/create-timing-vocabulary.ts` | 裁剪 | `src/shared/worktree/creation/create-timing-vocabulary.ts` | 保留工作区创建计时类型，删编排调用方示例。 |
| `upstream/src/shared/worktree/creation/launch-types.ts` | 原样 | `src/shared/worktree/creation/launch-types.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/worktree/host-qualified-identity.ts` | 原样 | `src/shared/worktree/host-qualified-identity.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/worktree/id.ts` | 原样 | `src/shared/worktree/id.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/worktree/identity.ts` | 原样 | `src/shared/worktree/identity.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/worktree/lineage-types.ts` | 裁剪 | `src/shared/worktree/lineage-types.ts` | 删编排任务、运行和协调者的血缘标记，保留通用工作区血缘。 |
| `upstream/src/shared/worktree/paths/orca-workspace-layout.ts` | 原样 | `src/shared/worktree/paths/orca-workspace-layout.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/worktree/removal/archive-hook-removal-gate.ts` | 原样 | `src/shared/worktree/removal/archive-hook-removal-gate.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/worktree/removal/worktree-deletion-preferences.ts` | 原样 | `src/shared/worktree/removal/worktree-deletion-preferences.ts` | 仅来源头／目录导入。 |
| `upstream/src/shared/worktree/types.ts` | 原样 | `src/shared/worktree/types.ts` | 仅来源头／目录导入。 |

## CUBE-INTEGRATE-1 Orca 复制件

托管启动、生命周期和状态投影的接线见 [整合 PROVENANCE](../cube/PROVENANCE.md)。复制基线为本文件开头的提交。

| 文件 | 标记 | Orca 路径和裁剪理由 |
| --- | --- | --- |
| `managed/orca/adopted-transcript-source.ts` | 裁剪 | `src/main/native-chat/agent-session-journal/history-import/adopted-transcript-source.ts` · 保留 Claude cwd bucket 匹配，删除其他 provider、历史导入与数据库。 |
| `managed/orca/agent-hook-spool.ts` | 裁剪 | `src/shared/agent-hook-listener/transport/agent-hook-spool.ts` · 只保留有界生命周期内的完整行读取与记录类型。 |
| `managed/orca/agent-lead-status-fold.ts` | 裁剪 | `src/shared/agent-status/lifecycle/agent-lead-status-fold.ts` · 保留监控与已完成裁决；桌面状态类型裁为投影所需字段。 |
| `managed/orca/agent-state-rule-matchers.ts` | 原样 | `src/main/runtime/agent-state-rules/agent-state-rule-matchers.ts` · 保留上游屏幕行和文字匹配。 |
| `managed/orca/agy-hook-events.ts` | 裁剪 | `src/main/antigravity/hook-events.ts` · 保留事件、定义和中性响应，省去外部安装入口。 |
| `managed/orca/antigravity-brain-paths.ts` | 裁剪 | `src/main/antigravity/antigravity-brain-paths.ts` · 保留 CLI 启动参数、brain 目录和会话 JSONL 路径，删除子代理与轮询读文件。 |
| `managed/orca/antigravity-event-rules.ts` | 裁剪 | `src/shared/agent-hook-listener/providers/antigravity/antigravity-event-rules.ts` · 保留 busy、失败与取消的 Stop 谓词。 |
| `managed/orca/antigravity-events.ts` | 裁剪 | `src/shared/agent-hook-listener/providers/antigravity/antigravity-events.ts` · 保留后台命令 hook 配对，省去 Orca 桌面事件分发。 |
| `managed/orca/antigravity-tool-fields.ts` | 裁剪 | `src/shared/agent-hook-listener/providers/antigravity/antigravity-tool-fields.ts` · 保留后台配对使用的工具名和参数读取。 |
| `managed/orca/antigravity.json` | 原样 | `src/main/runtime/agent-state-rules/antigravity.json` · 保留完整规则数据；调用方选取普通和后台托盘就绪规则。 |
| `managed/orca/claude-managed-hook-events.ts` | 裁剪 | `src/main/claude/hooks/claude-managed-hook-events.ts` · 保留原生事件配置表，省去版本条件及全局安装计划。 |
| `managed/orca/claude-project-dir-encoding.ts` | 裁剪 | `src/main/ai-vault/scanners/claude/claude-project-dir-encoding.ts` · 使用原路径编码和 bucket 验证。 |
| `managed/orca/hook-config-schema.ts` | 裁剪 | `src/main/agent-hooks/installation/configuration/hook-config-schema.ts` · 保留 command hook 定义与默认超时。 |
| `managed/orca/hook-stdin-contract.ts` | 裁剪 | `src/main/agent-hooks/installation/scripts/hook-stdin-contract.ts` · 保留 POSIX 读取完整 JSON、排空 stdin 和本地 spool，无远程 POST。 |
| `managed/orca/hooks-json-bundle.ts` | 裁剪 | `src/main/antigravity/hooks-json-bundle.ts` · 保留两种事件定义构造；每个会话使用新文件，无需合并全局配置。 |
| `managed/orca/interactive-tool.ts` | 裁剪 | `src/shared/agent-hook-listener/interactive-tool.ts` · 保留结构化 hook 字段读取。 |
| `managed/orca/posix-hook-command.ts` | 原样 | `src/main/agent-hooks/installation/commands/posix-hook-command.ts` · 搬迁导入，沿用 POSIX guard、参数引用和排空。 |
| `managed/orca/tool-input-preview.ts` | 裁剪 | `src/shared/agent-hook-listener/tool-input-preview.ts` · 保留工具 JSON 解码依赖。 |

## CUBE-V2-FIX-3 可达性清理

共删除 23 个复制文件、2,569 物理行。行数包含来源头、空行和注释。按实际引用合并 TypeScript 文件列表和 esbuild 输入元数据，检查 holder 的包入口与服务入口、protocol 和 write 的包入口，以及 mirror 的 CLI 入口与经 `tsImport` 启动的 TS 文件。自动回归实际引用的复制件也计为使用。

现有回归单独使用以下复制件。

- `health/daemon-health.ts`
- `upstream/src/shared/remote-runtime/orcad-distribution/orcad-health-types.ts`
- `upstream/src/shared/remote-runtime/orcad-lifecycle/orcad-stop-request.ts`
- `upstream/src/shared/remote-runtime/orcad-lifecycle/orcad-unexpected-exit.ts`

| 包内路径 | 状态 | Orca 源路径 | 删除行数 |
| --- | --- | --- | ---: |
| `upstream/src/main/providers/pty/events.ts` | 已删除 | `src/main/providers/pty/events.ts` | 35 |
| `upstream/src/main/providers/pty/process-info.ts` | 已删除 | `src/main/providers/pty/process-info.ts` | 44 |
| `upstream/src/main/providers/pty/provider-contract.ts` | 已删除 | `src/main/providers/pty/provider-contract.ts` | 258 |
| `upstream/src/shared/agent-launch/permissions/agent-workspace-trust-spawn-request.ts` | 已删除 | `src/shared/agent-launch/permissions/agent-workspace-trust-spawn-request.ts` | 8 |
| `upstream/src/shared/agent-session/requests/structured-agent-session-opening-send.ts` | 已删除 | `src/shared/agent-session/requests/structured-agent-session-opening-send.ts` | 91 |
| `upstream/src/shared/agent-session/view/revised-in-place-lists.ts` | 已删除 | `src/shared/agent-session/view/revised-in-place-lists.ts` | 44 |
| `upstream/src/shared/bots/bot-group-command-schemas.ts` | 已删除 | `src/shared/bots/bot-group-command-schemas.ts` | 74 |
| `upstream/src/shared/bots/bot-group-journal.ts` | 已删除 | `src/shared/bots/bot-group-journal.ts` | 175 |
| `upstream/src/shared/bots/bot-group-mentions.ts` | 已删除 | `src/shared/bots/bot-group-mentions.ts` | 315 |
| `upstream/src/shared/bots/bot-group-record-schema.ts` | 已删除 | `src/shared/bots/bot-group-record-schema.ts` | 160 |
| `upstream/src/shared/bots/bot-group-schema.ts` | 已删除 | `src/shared/bots/bot-group-schema.ts` | 135 |
| `upstream/src/shared/bots/bot-group.ts` | 已删除 | `src/shared/bots/bot-group.ts` | 189 |
| `upstream/src/shared/file-links/file-uri-path.ts` | 已删除 | `src/shared/file-links/file-uri-path.ts` | 78 |
| `upstream/src/shared/native-chat/attachments/native-chat-image-reference.ts` | 已删除 | `src/shared/native-chat/attachments/native-chat-image-reference.ts` | 53 |
| `upstream/src/shared/native-chat/input/composer/agent-image-paste.ts` | 已删除 | `src/shared/native-chat/input/composer/agent-image-paste.ts` | 76 |
| `upstream/src/shared/native-chat/transcript/pending-sends/native-chat-send-order.ts` | 已删除 | `src/shared/native-chat/transcript/pending-sends/native-chat-send-order.ts` | 25 |
| `upstream/src/shared/native-chat/transcript/turns/native-chat-live-turn-membership.ts` | 已删除 | `src/shared/native-chat/transcript/turns/native-chat-live-turn-membership.ts` | 41 |
| `upstream/src/shared/native-chat/transcript/turns/native-chat-messages-waiting-behind-live-turn.ts` | 已删除 | `src/shared/native-chat/transcript/turns/native-chat-messages-waiting-behind-live-turn.ts` | 91 |
| `upstream/src/shared/native-chat/transcript/turns/native-chat-provider-turn-start.ts` | 已删除 | `src/shared/native-chat/transcript/turns/native-chat-provider-turn-start.ts` | 21 |
| `upstream/src/shared/native-chat/transcript/turns/native-chat-turn-grouping.ts` | 已删除 | `src/shared/native-chat/transcript/turns/native-chat-turn-grouping.ts` | 241 |
| `upstream/src/shared/native-chat/transcript/turns/native-chat-turn-membership.ts` | 已删除 | `src/shared/native-chat/transcript/turns/native-chat-turn-membership.ts` | 342 |
| `upstream/src/shared/native-chat/transcript/turns/native-chat-turn-row-attribution.ts` | 已删除 | `src/shared/native-chat/transcript/turns/native-chat-turn-row-attribution.ts` | 46 |
| `upstream/src/shared/terminal/input/image-paste-following-text.ts` | 已删除 | `src/shared/terminal/input/image-paste-following-text.ts` | 27 |

## PILOT-FIX-1 原生审批与补交接线

`managed/state.ts`、`service.ts` 接入既有权限框识别和 hook；`orca-pty-host.ts`、`holder-agent-prompt-port.ts` 复用当前围栏及既有的提交收据。 [逐项胶水统计](../../scripts/pilot/PROVENANCE.md)
