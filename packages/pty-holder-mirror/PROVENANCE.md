# HOST-3 PROVENANCE

CUBE-V2-FIX-4 清扫后保留 84 份上游源码或规则文件。现行逐文件状态、删除与拆分原因见 [边界清扫清单](../pty-holder/BOUNDARY-SWEEP.md)。下方来源表保留原审核记录。

Orca 源码以 MIT 授权复制，固定 `stablyai/orca@60f0d45851bd1ec1c630dc151082478f205988b6`。除 LICENSE 外，每个复制文件有 SPDX、版权、提交及源路径。清扫前镜像包保留 85 个 Orca 源文件，其中 28 个正文原样，57 个裁剪或重接导入。

上游 blob 没有变化的复制件沿用原文件头的出处提交。

按任一表项核对实际 diff。工作树外的 `orca-upstream` 只读。

```bash
git -C /Users/sun/Code/exp-relay/orca-upstream show 60f0d45851bd1ec1c630dc151082478f205988b6:src/main/daemon/history/restoration/history-reader.ts |
  diff -u - <(tail -n +5 vendor/src/main/daemon/history/restoration/history-reader.ts)
```

## 装配及授权

2026-12-03 Super（hc `t46x`）根据 [逐块评估](ORCA-REUSE-REVIEW.md) 先批 169 行编排、25 行查询胶水和 18 行物理 TTY 过滤。随后明确批准编排最多 205 物理行，43 非空非导入行的查询文件在原批准范围内，并认可继续复用 preserved endpoint。原型中的客户端本地租约表已删，唯一人工输入与尺寸租约置于 HOST-1 的 owner-session-input。按 cube/base 架构裁定，生产与测试统一消费 L0 的 `@loom/pty-holder-protocol`（首次抽取提交 `545ed6e9`），删去了镜像的重复 v68 transport、端点与共有依赖。

R3 复审前，Super（hc `t46x`）批准生产胶水净增不超过 35 行及约 90 行测试接线。生产 `src` 净增 6 行，其余接线集中在下表四个整文件复制后裁剪件。端点探测及版本表仍取共享 L0，库存确认使用既有 RPC。旧代候选只使用对应版本的镜像角色路径，发现过程不执行 Orca 的 stale 文件清理。


| 包内文件 | 分类 | 来源或用途 |
| --- | --- | --- |
| `.gitignore` | 胶水 | 忽略本包安装目录。 |
| `LICENSE` | 原样 | 上述提交的根 LICENSE。 |
| `package.json` | 胶水 | 固定 Orca 使用的 xterm 版本，声明 Node CLI 与本卡专项脚本。 |
| `package-lock.json` | 胶水 | npm 为上述依赖生成。 |
| `src/loom-pty-mirror.mjs` | 胶水 | 启动包内 TS CLI。 |
| `src/loom-pty-mirror.ts` | 胶水 | 普通 Node 终端 raw 与尺寸回调、信号清理、HOST-1 私有目录/令牌路径、已复制 HistoryReader 的入口。 |
| `src/mirror-session.ts` | 获批自写 | 206 物理行（原收口 202 行，R3 净增 4 行）；仅装配认证库存与 attachOnly，绑定 Orca preserved endpoint、流事件、inputClosed、输出待播和快照切水位。手工输入由 HOST-1 v68 resize/write/detach 接收；断线时输入请求不重播。 |
| `src/terminal-display.ts` | 获批自写 | 43 非空非导入行；接已有 resume 查询剥离、escape tail 及快照落笔，额外阻断外层物理终端自行答复的控制。 |
| `test/external-holder.ts` | 胶水 | 启动外部 holder 命令、等待 ready 并收尾；R3 旧代夹具沿用 HOST-1 的独立进程 serve 方式。 |
| `test/generation.test.ts` | 胶水 | Super R3 许可内的 CLI 回归验收，验证同目录 v67/v68、确认不存在和库存未确认。 |
| `test/history.test.ts` | 胶水 | 私有目录内建立归档，验证 checkpoint 加增量重放及正常/备选缓冲。 |
| `test/mirror.test.ts` | 胶水 | 只经 v68 socket 对外部 holder 验证，以本文件内 bash 样本验证，无外部夹具依赖。 |
| `test/verify-hc.ts` | 胶水 | 可选验收，现有 hc run/read/kill 操作用于临时镜像。生产 CLI 不导入本文件。 |
| `ORCA-REUSE-REVIEW.md` | 胶水 | 审批前逐块核对及后续审批记录。 |
| `REPORT.md` | 胶水 | 人工入口、验证与待集成事项。 |
| `PROVENANCE.md` | 胶水 | 逐文件提取与审批记录。 |

## Orca 源文件逐项核对

| 包内文件 | 分类 | 上游路径及裁剪依据 |
| --- | --- | --- |
| `vendor/src/main/daemon/emulation/conpty-reflow-viewport.ts` | 原样 | `src/main/daemon/emulation/conpty-reflow-viewport.ts` · 正文逐字节一致，增补 MIT 及来源头。 |
| `vendor/src/main/daemon/emulation/headless-emulator-modes.ts` | 裁剪 | `src/main/daemon/emulation/headless-emulator-modes.ts` · 仅重接相对导入、共享 HOST-1 类型/协议和独立 Node 入口所需的 .ts 后缀。 |
| `vendor/src/main/daemon/emulation/headless-emulator.ts` | 裁剪 | `src/main/daemon/emulation/headless-emulator.ts` · 改 xterm Node CommonJS 入口为默认导入后解构；保留终端写、模式、查询、行读取和序列化。 |
| `vendor/src/main/daemon/emulation/headless-osc-link-ranges.ts` | 裁剪 | `src/main/daemon/emulation/headless-osc-link-ranges.ts` · 仅重接相对导入、共享 HOST-1 类型/协议和独立 Node 入口所需的 .ts 后缀。 |
| `vendor/src/main/daemon/emulation/headless-terminal-rows.ts` | 裁剪 | `src/main/daemon/emulation/headless-terminal-rows.ts` · 仅重接相对导入、共享 HOST-1 类型/协议和独立 Node 入口所需的 .ts 后缀。 |
| `vendor/src/main/daemon/emulation/osc7-file-uri.ts` | 裁剪 | `src/main/daemon/emulation/osc7-file-uri.ts` · 仅重接相对导入、共享 HOST-1 类型/协议和独立 Node 入口所需的 .ts 后缀。 |
| `vendor/src/main/daemon/emulation/osc7-uri-extraction.ts` | 原样 | `src/main/daemon/emulation/osc7-uri-extraction.ts` · 正文逐字节一致，增补 MIT 及来源头。 |
| `vendor/src/main/daemon/emulation/startup-device-attributes-responder.ts` | 裁剪 | `src/main/daemon/emulation/startup-device-attributes-responder.ts` · 仅重接相对导入、共享 HOST-1 类型/协议和独立 Node 入口所需的 .ts 后缀。 |
| `vendor/src/main/daemon/emulation/terminal-frame-restore-sequences.ts` | 裁剪 | `src/main/daemon/emulation/terminal-frame-restore-sequences.ts` · 仅重接相对导入、共享 HOST-1 类型/协议和独立 Node 入口所需的 .ts 后缀。 |
| `vendor/src/main/daemon/emulation/terminal-mode-rehydrate-sequences.ts` | 裁剪 | `src/main/daemon/emulation/terminal-mode-rehydrate-sequences.ts` · 仅重接相对导入、共享 HOST-1 类型/协议和独立 Node 入口所需的 .ts 后缀。 |
| `vendor/src/main/daemon/emulation/terminal-osc-cwd-title-scanner.ts` | 裁剪 | `src/main/daemon/emulation/terminal-osc-cwd-title-scanner.ts` · 仅重接相对导入、共享 HOST-1 类型/协议和独立 Node 入口所需的 .ts 后缀。 |
| `vendor/src/main/daemon/emulation/terminal-snapshot-ansi-buffers.ts` | 裁剪 | `src/main/daemon/emulation/terminal-snapshot-ansi-buffers.ts` · 仅重接相对导入、共享 HOST-1 类型/协议和独立 Node 入口所需的 .ts 后缀。 |
| `vendor/src/main/daemon/emulation/terminal-view-attribute-responder.ts` | 裁剪 | `src/main/daemon/emulation/terminal-view-attribute-responder.ts` · 仅重接相对导入、共享 HOST-1 类型/协议和独立 Node 入口所需的 .ts 后缀。 |
| `vendor/src/main/daemon/emulation/xterm-env-polyfill.ts` | 原样 | `src/main/daemon/emulation/xterm-env-polyfill.ts` · 正文逐字节一致，增补 MIT 及来源头。 |
| `vendor/src/main/daemon/endpoint/identity/daemon-pid-file-parse.ts` | 裁剪 | `src/main/daemon/endpoint/identity/daemon-pid-file-parse.ts` · 保留上游完整 JSON 与旧式 PID 记录解析；裁去无需用于存活探测的元数据和不完整记录恢复。 |
| `vendor/src/main/daemon/history/restoration/cold-restore-replay-writer.ts` | 裁剪 | `src/main/daemon/history/restoration/cold-restore-replay-writer.ts` · 仅重接相对导入、共享 HOST-1 类型/协议和独立 Node 入口所需的 .ts 后缀。 |
| `vendor/src/main/daemon/history/restoration/history-reader.ts` | 裁剪 | `src/main/daemon/history/restoration/history-reader.ts` · 仅重接相对导入、共享 HOST-1 类型/协议和独立 Node 入口所需的 .ts 后缀。 |
| `vendor/src/main/daemon/history/restoration/terminal-checkpoint-serializer.ts` | 裁剪 | `src/main/daemon/history/restoration/terminal-checkpoint-serializer.ts` · 仅重接相对导入、共享 HOST-1 类型/协议和独立 Node 入口所需的 .ts 后缀。 |
| `vendor/src/main/daemon/history/restoration/terminal-history-checkpoint-reader.ts` | 裁剪 | `src/main/daemon/history/restoration/terminal-history-checkpoint-reader.ts` · 仅重接相对导入、共享 HOST-1 类型/协议和独立 Node 入口所需的 .ts 后缀。 |
| `vendor/src/main/daemon/history/restoration/terminal-history-cold-restore-info.ts` | 裁剪 | `src/main/daemon/history/restoration/terminal-history-cold-restore-info.ts` · 仅重接相对导入、共享 HOST-1 类型/协议和独立 Node 入口所需的 .ts 后缀。 |
| `vendor/src/main/daemon/history/restoration/terminal-history-dimensions.ts` | 原样 | `src/main/daemon/history/restoration/terminal-history-dimensions.ts` · 正文逐字节一致，增补 MIT 及来源头。 |
| `vendor/src/main/daemon/history/restoration/terminal-history-legacy-scrollback-restore.ts` | 裁剪 | `src/main/daemon/history/restoration/terminal-history-legacy-scrollback-restore.ts` · 仅重接相对导入、共享 HOST-1 类型/协议和独立 Node 入口所需的 .ts 后缀。 |
| `vendor/src/main/daemon/history/restoration/terminal-history-probe.ts` | 裁剪 | `src/main/daemon/history/restoration/terminal-history-probe.ts` · 仅重接相对导入、共享 HOST-1 类型/协议和独立 Node 入口所需的 .ts 后缀。 |
| `vendor/src/main/daemon/history/restoration/terminal-history-restorable-retention.ts` | 原样 | `src/main/daemon/history/restoration/terminal-history-restorable-retention.ts` · 正文逐字节一致，增补 MIT 及来源头。 |
| `vendor/src/main/daemon/history/storage/history-manager.ts` | 裁剪 | `src/main/daemon/history/storage/history-manager.ts` · 仅重接相对导入、共享 HOST-1 类型/协议和独立 Node 入口所需的 .ts 后缀。 |
| `vendor/src/main/daemon/history/storage/history-paths.ts` | 原样 | `src/main/daemon/history/storage/history-paths.ts` · 正文逐字节一致，增补 MIT 及来源头。 |
| `vendor/src/main/daemon/history/storage/terminal-history-file-limits.ts` | 原样 | `src/main/daemon/history/storage/terminal-history-file-limits.ts` · 正文逐字节一致，增补 MIT 及来源头。 |
| `vendor/src/main/daemon/history/storage/terminal-history-file-reader.ts` | 裁剪 | `src/main/daemon/history/storage/terminal-history-file-reader.ts` · 仅重接相对导入、共享 HOST-1 类型/协议和独立 Node 入口所需的 .ts 后缀。 |
| `vendor/src/main/daemon/history/storage/terminal-history-log.ts` | 裁剪 | `src/main/daemon/history/storage/terminal-history-log.ts` · 仅重接相对导入、共享 HOST-1 类型/协议和独立 Node 入口所需的 .ts 后缀。 |
| `vendor/src/main/daemon/history/storage/terminal-history-manager-options.ts` | 裁剪 | `src/main/daemon/history/storage/terminal-history-manager-options.ts` · 仅重接相对导入、共享 HOST-1 类型/协议和独立 Node 入口所需的 .ts 后缀。 |
| `vendor/src/main/daemon/history/storage/terminal-history-metadata.ts` | 裁剪 | `src/main/daemon/history/storage/terminal-history-metadata.ts` · 仅重接相对导入、共享 HOST-1 类型/协议和独立 Node 入口所需的 .ts 后缀。 |
| `vendor/src/main/daemon/history/storage/terminal-history-mutation-tracker.ts` | 原样 | `src/main/daemon/history/storage/terminal-history-mutation-tracker.ts` · 正文逐字节一致，增补 MIT 及来源头。 |
| `vendor/src/main/daemon/history/storage/terminal-history-recovery-freezes.ts` | 裁剪 | `src/main/daemon/history/storage/terminal-history-recovery-freezes.ts` · 仅重接相对导入、共享 HOST-1 类型/协议和独立 Node 入口所需的 .ts 后缀。 |
| `vendor/src/main/daemon/history/storage/terminal-history-recovery-quarantine.ts` | 裁剪 | `src/main/daemon/history/storage/terminal-history-recovery-quarantine.ts` · 仅重接相对导入、共享 HOST-1 类型/协议和独立 Node 入口所需的 .ts 后缀。 |
| `vendor/src/main/daemon/history/storage/terminal-history-session-files.ts` | 裁剪 | `src/main/daemon/history/storage/terminal-history-session-files.ts` · 仅重接相对导入、共享 HOST-1 类型/协议和独立 Node 入口所需的 .ts 后缀。 |
| `vendor/src/main/daemon/history/storage/terminal-history-session-tombstone.ts` | 裁剪 | `src/main/daemon/history/storage/terminal-history-session-tombstone.ts` · 仅重接相对导入、共享 HOST-1 类型/协议和独立 Node 入口所需的 .ts 后缀。 |
| `vendor/src/main/daemon/history/storage/terminal-history-session-writer.ts` | 裁剪 | `src/main/daemon/history/storage/terminal-history-session-writer.ts` · 仅重接相对导入、共享 HOST-1 类型/协议和独立 Node 入口所需的 .ts 后缀。 |
| `vendor/src/main/daemon/launch/daemon-legacy-process-liveness.ts` | 裁剪 | `src/main/daemon/launch/daemon-legacy-process-liveness.ts` · 保留严格异步 PID 证据检查，复用 L0 路径和 errno 分类；裁去非严格同步版本。 |
| `vendor/src/main/daemon/providers/adapter/daemon-preserved-endpoint-loss.ts` | 裁剪 | `src/main/daemon/providers/adapter/daemon-preserved-endpoint-loss.ts` · 删 PID 探测辅助函数，保留上游可中止重探与连续死亡判定；加 retryOn 回调让镜像在预算、拒绝或代际不符时结束本连接。 |
| `vendor/src/main/daemon/providers/adapter/daemon-pty-adapter.ts` | 裁剪 | `src/main/daemon/providers/adapter/daemon-pty-adapter.ts` · 整文件复制后，留 setupEventRouting 的流事件解码与 rawLength/seq/变换元数据；去 Electron、WSL、terminal limit 与应用状态接线。 |
| `vendor/src/main/daemon/providers/adapter/daemon-pty-input-closed-incarnations.ts` | 原样 | `src/main/daemon/providers/adapter/daemon-pty-input-closed-incarnations.ts` · 上游原样记录 inputClosed 与 incarnation，覆盖 attach reply 前的关闭竞态。 |
| `vendor/src/main/daemon/providers/adapter/daemon-pty-provider-sequence.ts` | 裁剪 | `src/main/daemon/providers/adapter/daemon-pty-provider-sequence.ts` · 返回值用结构类型替代桌面 PtySpawnResult 引用；保留 attach/reset 与快照 sequence 判断。 |
| `vendor/src/main/daemon/providers/routing/daemon-legacy-adapters.ts` | 裁剪 | `src/main/daemon/providers/routing/daemon-legacy-adapters.ts` · 保留上游历史协议枚举、按代定位、探测与留存逻辑；用共享 L0 判明 missing/refused/unknown，去掉清理与桌面 adapter 生成，接入当前代和各代的镜像角色选项。 |
| `vendor/src/main/daemon/providers/routing/daemon-session-owner-attach.ts` | 裁剪 | `src/main/daemon/providers/routing/daemon-session-owner-attach.ts` · 用镜像所需的结构型输入与结果接口替换桌面 provider 类型；保留直接路由、已知代复核及 unknown/absent 分支。 |
| `vendor/src/main/daemon/providers/routing/daemon-session-owner-choice.ts` | 裁剪 | `src/main/daemon/providers/routing/daemon-session-owner-choice.ts` · 裁去桌面进程属性，仅取 incarnation；保留库存完整性及候选仲裁。 |
| `vendor/src/main/daemon/providers/routing/daemon-session-owner-inventory.ts` | 裁剪 | `src/main/daemon/providers/routing/daemon-session-owner-inventory.ts` · 保留上游候选索引、不完整库存判定、代际选择及替代会话判断；镜像每次重做库存，裁去长期路由写回、worktree 排序与 UI 支线。 |
| `vendor/src/main/filesystem/asar-transparent-fs.ts` | 原样 | `src/main/filesystem/asar-transparent-fs.ts` · 正文逐字节一致，增补 MIT 及来源头。 |
| `vendor/src/main/filesystem/host-tree-removal-failure.ts` | 裁剪 | `src/main/filesystem/host-tree-removal-failure.ts` · 仅重接相对导入、共享 HOST-1 类型/协议和独立 Node 入口所需的 .ts 后缀。 |
| `vendor/src/main/filesystem/host-tree-removal.ts` | 裁剪 | `src/main/filesystem/host-tree-removal.ts` · 只留历史 tombstone 清理调用的 removeHostTree；移除 checkout 路径与 worktree 依赖。 |
| `vendor/src/main/runtime/rpc/methods/terminal/terminal-stream-replay.ts` | 裁剪 | `src/main/runtime/rpc/methods/terminal/terminal-stream-replay.ts` · 留待播上限、覆盖剪切、跨快照边界查询片段和 resume 查询剥离；裁去 ACK、分帧、预算探测和其它 RPC 枚举。 |
| `vendor/src/main/runtime/rpc/methods/terminal/terminal-stream-types.ts` | 裁剪 | `src/main/runtime/rpc/methods/terminal/terminal-stream-types.ts` · 仅留待播的三个字段及 TerminalOutputChunk，去掉 mobile、ACK 与 view/driver 的布线类型。 |
| `vendor/src/main/runtime/rpc/terminal/terminal-output-frame-chunks.ts` | 裁剪 | `src/main/runtime/rpc/terminal/terminal-output-frame-chunks.ts` · 只留 TerminalOutputMeta，帧由 v68 DaemonClient 阅读。 |
| `vendor/src/main/runtime/rpc/terminal/terminal-stream-byte-length.ts` | 裁剪 | `src/main/runtime/rpc/terminal/terminal-stream-byte-length.ts` · 仅重接相对导入、共享 HOST-1 类型/协议和独立 Node 入口所需的 .ts 后缀。 |
| `vendor/src/main/runtime/terminal/output/terminal-published-output-ring.ts` | 裁剪 | `src/main/runtime/terminal/output/terminal-published-output-ring.ts` · 只留 PublishedTerminalOutput，镜像以 owner 快照恢复始终无须新建独立 ring。 |
| `vendor/src/renderer/src/components/terminal-pane/snapshots/terminal-snapshot-replay-paint.ts` | 裁剪 | `src/renderer/src/components/terminal-pane/snapshots/terminal-snapshot-replay-paint.ts` · 去 renderer Pane fit、已折叠旧画面独立入口，保留 prologue、尺寸检查和正常/备选屏回放顺序。 |
| `vendor/src/shared/agent-status/title/osc-title-extraction.ts` | 原样 | `src/shared/agent-status/title/osc-title-extraction.ts` · 正文逐字节一致，增补 MIT 及来源头。 |
| `vendor/src/shared/concurrency/priority-semaphore.ts` | 原样 | `src/shared/concurrency/priority-semaphore.ts` · 正文逐字节一致，增补 MIT 及来源头。 |
| `vendor/src/shared/execution-host/execution-host.ts` | 裁剪 | `src/shared/execution-host/execution-host.ts` · 只留路径处理所需的 parseRoutableExecutionHostId 与前缀解析，裁去 app settings、Repo、Worktree 类型。 |
| `vendor/src/shared/file-access/cross-platform-path.ts` | 裁剪 | `src/shared/file-access/cross-platform-path.ts` · 仅重接相对导入、共享 HOST-1 类型/协议和独立 Node 入口所需的 .ts 后缀。 |
| `vendor/src/shared/file-access/windows-path-access.ts` | 裁剪 | `src/shared/file-access/windows-path-access.ts` · 仅重接相对导入、共享 HOST-1 类型/协议和独立 Node 入口所需的 .ts 后缀。 |
| `vendor/src/shared/file-access/wsl-paths.ts` | 原样 | `src/shared/file-access/wsl-paths.ts` · 正文逐字节一致，增补 MIT 及来源头。 |
| `vendor/src/shared/file-content/node-bounded-file-reader.ts` | 原样 | `src/shared/file-content/node-bounded-file-reader.ts` · 正文逐字节一致，增补 MIT 及来源头。 |
| `vendor/src/shared/file-write/windows-retry-file-operations.ts` | 原样 | `src/shared/file-write/windows-retry-file-operations.ts` · 正文逐字节一致，增补 MIT 及来源头。 |
| `vendor/src/shared/file-write/windows-transient-lock-removal.ts` | 原样 | `src/shared/file-write/windows-transient-lock-removal.ts` · 正文逐字节一致，增补 MIT 及来源头。 |
| `vendor/src/shared/open-directory.ts` | 原样 | `src/shared/open-directory.ts` · 正文逐字节一致，增补 MIT 及来源头。 |
| `vendor/src/shared/program-status/protocol.ts` | 裁剪 | `src/shared/program-status/protocol.ts` · 仅重接相对导入、共享 HOST-1 类型/协议和独立 Node 入口所需的 .ts 后缀。 |
| `vendor/src/shared/program-status/query-responder.ts` | 裁剪 | `src/shared/program-status/query-responder.ts` · 仅重接相对导入、共享 HOST-1 类型/协议和独立 Node 入口所需的 .ts 后缀。 |
| `vendor/src/shared/terminal/appearance/terminal-unicode-provider.ts` | 原样 | `src/shared/terminal/appearance/terminal-unicode-provider.ts` · 正文逐字节一致，增补 MIT 及来源头。 |
| `vendor/src/shared/terminal/input/terminal-cursor-line-context.ts` | 裁剪 | `src/shared/terminal/input/terminal-cursor-line-context.ts` · 仅重接相对导入、共享 HOST-1 类型/协议和独立 Node 入口所需的 .ts 后缀。 |
| `vendor/src/shared/terminal/input/terminal-grid-cursor-line-context.ts` | 裁剪 | `src/shared/terminal/input/terminal-grid-cursor-line-context.ts` · 仅重接相对导入、共享 HOST-1 类型/协议和独立 Node 入口所需的 .ts 后缀。 |
| `vendor/src/shared/terminal/output/osc7-path-text.ts` | 原样 | `src/shared/terminal/output/osc7-path-text.ts` · 正文逐字节一致，增补 MIT 及来源头。 |
| `vendor/src/shared/terminal/protocol/escape/terminal-alternate-screen-split.ts` | 原样 | `src/shared/terminal/protocol/escape/terminal-alternate-screen-split.ts` · 正文逐字节一致，增补 MIT 及来源头。 |
| `vendor/src/shared/terminal/protocol/escape/terminal-escape-introducer.ts` | 原样 | `src/shared/terminal/protocol/escape/terminal-escape-introducer.ts` · 正文逐字节一致，增补 MIT 及来源头。 |
| `vendor/src/shared/terminal/protocol/escape/terminal-partial-escape-tail.ts` | 裁剪 | `src/shared/terminal/protocol/escape/terminal-partial-escape-tail.ts` · 额外导出上游 C1 前缀表给外层终端投影；保留原有状态机与截断策略。 |
| `vendor/src/shared/terminal/protocol/input-modes/terminal-focus-reports.ts` | 原样 | `src/shared/terminal/protocol/input-modes/terminal-focus-reports.ts` · 正文逐字节一致，增补 MIT 及来源头。 |
| `vendor/src/shared/terminal/protocol/input-modes/terminal-mode-reset-profiles.ts` | 裁剪 | `src/shared/terminal/protocol/input-modes/terminal-mode-reset-profiles.ts` · 仅重接相对导入、共享 HOST-1 类型/协议和独立 Node 入口所需的 .ts 后缀。 |
| `vendor/src/shared/terminal/protocol/input-modes/terminal-mouse-encoding.ts` | 原样 | `src/shared/terminal/protocol/input-modes/terminal-mouse-encoding.ts` · 正文逐字节一致，增补 MIT 及来源头。 |
| `vendor/src/shared/terminal/protocol/queries/conpty-device-attributes.ts` | 原样 | `src/shared/terminal/protocol/queries/conpty-device-attributes.ts` · 正文逐字节一致，增补 MIT 及来源头。 |
| `vendor/src/shared/terminal/protocol/queries/terminal-reply-query-extraction.ts` | 裁剪 | `src/shared/terminal/protocol/queries/terminal-reply-query-extraction.ts` · 仅重接相对导入、共享 HOST-1 类型/协议和独立 Node 入口所需的 .ts 后缀。 |
| `vendor/src/shared/terminal/protocol/queries/terminal-reply-query-scan.ts` | 裁剪 | `src/shared/terminal/protocol/queries/terminal-reply-query-scan.ts` · 仅重接相对导入、共享 HOST-1 类型/协议和独立 Node 入口所需的 .ts 后缀。 |
| `vendor/src/shared/terminal/replay/terminal-scrollback-policy.ts` | 原样 | `src/shared/terminal/replay/terminal-scrollback-policy.ts` · 正文逐字节一致，增补 MIT 及来源头。 |
| `vendor/src/shared/terminal/replay/terminal-serialize-absolute-cursor.ts` | 裁剪 | `src/shared/terminal/replay/terminal-serialize-absolute-cursor.ts` · 仅重接相对导入、共享 HOST-1 类型/协议和独立 Node 入口所需的 .ts 后缀。 |
| `vendor/src/shared/terminal/stream/terminal-multiplex-flow-control.ts` | 原样 | `src/shared/terminal/stream/terminal-multiplex-flow-control.ts` · 正文逐字节一致，增补 MIT 及来源头。 |
| `vendor/src/shared/terminal/viewport/terminal-line-applied-columns.ts` | 原样 | `src/shared/terminal/viewport/terminal-line-applied-columns.ts` · 正文逐字节一致，增补 MIT 及来源头。 |
| `vendor/src/shared/text/utf8-byte-limits.ts` | 原样 | `src/shared/text/utf8-byte-limits.ts` · 正文逐字节一致，增补 MIT 及来源头。 |

## CUBE-V2-FIX-3 可达性清理

共删除 2 个复制文件、242 物理行。行数包含来源头、空行和注释。按实际引用合并 TypeScript 文件列表和 esbuild 输入元数据，检查 holder 的包入口与服务入口、protocol 和 write 的包入口，以及 mirror 的 CLI 入口与经 `tsImport` 启动的 TS 文件。自动回归实际引用的复制件也计为使用。

现有回归单独使用以下复制件。

- `vendor/src/main/daemon/history/restoration/terminal-checkpoint-serializer.ts`
- `vendor/src/main/daemon/history/storage/history-manager.ts`
- `vendor/src/main/daemon/history/storage/terminal-history-manager-options.ts`
- `vendor/src/main/daemon/history/storage/terminal-history-mutation-tracker.ts`
- `vendor/src/main/daemon/history/storage/terminal-history-recovery-freezes.ts`
- `vendor/src/main/daemon/history/storage/terminal-history-session-files.ts`
- `vendor/src/main/daemon/history/storage/terminal-history-session-writer.ts`

| 包内路径 | 状态 | Orca 源路径 | 删除行数 |
| --- | --- | --- | ---: |
| `vendor/src/main/daemon/providers/adapter/daemon-pty-daemon-recovery.ts` | 已删除 | `src/main/daemon/providers/adapter/daemon-pty-daemon-recovery.ts` | 60 |
| `vendor/src/shared/git/commands/git-command-classification.ts` | 已删除 | `src/shared/git/commands/git-command-classification.ts` | 182 |
