已逐个核对 Orca 原件，计划替换或删除现有镜像编排约 273 行，外终端过滤约 79 行，并已按裁定删除客户端包的 85 行人工租约实现。

范围以 Orca `833d887e90db420292bc6613006c615cd7e9e9a1` 为准。下表是旧稿物理行及预计删减量，替换数包含删除重复逻辑和桌面专用逻辑。保留数是新胶水行数预算，获批后据实际 diff 复核。原样复制会增加 vendor 行数。

## 镜像编排 442 行

| 现有位置 | 可复制的 Orca 原件与取舍 | 替换或删除旧稿 | 预计保留 |
| --- | --- | ---: | ---: |
| `mirror-session.ts` 1–105，类型、当前连接、启动和输入可用性 | `providers/adapter/daemon-pty-runtime-state.ts` 的断线状态清理及 `daemon-pty-session-input.ts` 的 `getPtyAvailability` 使用当前 incarnation；`daemon-pty-input-closed-incarnations.ts` 保留输入关闭证据。去掉重复客户端状态，复用现有 `daemon-client.ts`。 | 65 | 40 |
| 106–133，重连退避和回调 | `providers/adapter/daemon-pty-daemon-recovery.ts` 的并发恢复去重、恢复中禁止输入已裁剪复制；继续复用 `daemon-pty-connection-lifecycle.ts` 的认证与订阅安装顺序。由宿主启动的 respawn、Electron 配置、后台生产者恢复和应用通知不能进入镜像。 | 16 | 12 |
| 134–229，库存、路由与 attach | `providers/routing/daemon-session-owner-attach.ts`、`daemon-session-owner-choice.ts` 已复制；优先接入 `daemon-session-owner-inventory.ts` 以及 `providers/adapter/daemon-pty-spawn-request.ts` 的 v68 `attachOnly` 请求、`daemon-pty-spawn-result.ts` 的拒绝误创建检查。没有明确的当前 incarnation 时沿用 Orca 的库存不完整处理。 | 58 | 38 |
| 230–277，快照切水位及初次写权限 | `providers/adapter/daemon-pty-provider-sequence.ts` 从结果取得 continued 水位；`runtime/rpc/methods/terminal/terminal-stream-replay.ts` 的带水位待播与快照去重；`terminal-subscribe-binary-snapshot.ts` 只取先缓冲、后快照、再余量的顺序。renderer 快照落笔函数已复制。 | 24 | 24 |
| 278–345，订阅、缺段、慢端 | `providers/adapter/daemon-pty-adapter.ts` 的 `setupEventRouting` 优先保留 `data/dataGap/inputClosed/exit` 分路；`daemon-pty-event-subscriptions.ts` 的订阅注销，`terminal-stream-replay.ts` 的上限和快照覆盖去重。删工作区、WSL/bridge、agent 注册、退出分类的桌面回调。 | 47 | 21 |
| 346–383，有序输出和结束 | `terminal-stream-replay.ts` 的 `getOutputAfterSnapshotSeq` 直接处理重叠、无增量和不能按字符切的转换范围。`terminal-published-output-ring.ts` 已有网格与覆盖断点检查，首版只需快照，无需另建客户端 resume ring。沿用 Orca 的流事件及 incarnation 过滤。 | 24 | 14 |
| 384–442，人工 write/resize 及 detach | `daemon-pty-session-input.ts` 的当前可写、断线门禁和写失败不重播，`daemon-pty-event-subscriptions.ts` 的卸订阅与断控制连接。其 upstream write/resize 默认 notify 只有传输结算，镜像请求必须收到 owner 的 v68 RPC 拒绝才能知道租约未取得，所以只留 RPC 适配。 | 39 | 20 |
| **合计** | | **273** | **169** |

其中最多约 169 行为胶水预算，分别用于普通终端状态和回调绑定 40 行、无 respawn 的有限退避 12 行、私有端点到 v68 库存的绑定 38 行、快照与显式手工申领顺序 24 行、每个终端的写端背压和重新订阅 21 行、当前连接及终端错误的投递 14 行、v68 request 与 detach 的调用 20 行。业务覆盖应由上表复制代码承担。附属复核如下。

- `daemon-pty-applied-size.ts` 是 `getSize` 与旧版库存降级的解析，返回 owner 已应用的网格。可以复用到首次快照及公用尺寸读取，约替换上表 230–277 预算中的 6 行。镜像不把本地终端尺寸冒充 owner 的已应用尺寸。
- `runtime/terminal/output/headless-terminal-hydration.ts` 处理桌面 renderer → headless，镜像方向是 owner → 普通终端。可复制写链中的 seed-before-live、重放静默；镜像无 renderer serializer，不带状态插件、信任对话框、自由屏更新、agent 识别。
- `pty-output-ingestion.ts` 的 rawLength 累加可以复制，但同文件其余部分分发 OSC 状态、工作区和副作用。它的流转接对应上表输出预算约 4 行，重叠处理优先取真正有 snapshot seq 的 `terminal-stream-replay.ts`。
- `terminal-output-generation.ts` 管 runtime 重生后的虚拟输出偏移、已发布 ring 和 renderer 补种。`synchronizePtyOutputSequenceFromProvider` 的换代拒绝是有用证据；镜像固定一个已核实的 incarnation，直接取 owner 水位，省去虚拟跨代偏移和状态图。相关的安全切水位由 `getOutputAfterSnapshotSeq` 覆盖。
- `protocol/daemon-history-replay-pty.ts` 是 resize-model hello 与 ConPTY checkpoint 回放参数，已由共享 HOST-1 协议引用。现有 `history-manager`、`history-reader`、checkpoint serializer 已从 Orca 复制，用于可独立读归档。在线只有 owner 或宿主生命周期指定写者持久化，镜像仅消费快照及其滚屏。
- `daemon-pty-event-subscriptions.ts` 的 `disconnectOnly` 尾部默认还会尝试 `shutdownIfIdle`；照搬整段会让镜像尝试退休宿主。裁掉期末 checkpoint、WSL、resume producers 与 idle 退休分支，留下卸订阅和断连接。

## 查询过滤 122 行

| 可复制文件 | 能替换与范围边界 | 预计旧稿删减 |
| --- | --- | ---: |
| `daemon/emulation/startup-device-attributes-responder.ts` | `StartupDeviceAttributesQueryFilter` 已整文件复制，含 split DA1 的保持与丢弃；`installDeviceAttributesResponder` 只由 owner 装，初始化/重放从此处不产生答复。仅此文件只知 DA1 的 `ESC[c/ESC[0c`，不能覆盖终端其他查询。 | 约 12 |
| `shared/terminal/protocol/queries/terminal-reply-query-scan.ts`、`runtime/rpc/methods/terminal/terminal-stream-replay.ts` | 已复制扫描器。用 `scanTerminalReplyQuerySequences` 统一 DA/DSR、DECRQM、kitty、OSC 色表与 DCS；直接裁用 `buildResumeGapChunk` 中跳过已回答查询的区间处理，以及 `stripSnapshotBoundaryQuerySuffixes`。原逻辑会保留 2031 订阅状态，普通终端外层需由 owner 统一消费这类自动回报。 | 约 41 |
| `daemon/emulation/headless-emulator.ts`、`terminal-view-attribute-responder.ts`、`shared/terminal/pty/ingress/pty-startup-ingress.ts` 与 `pty-owner-color-query-replies.ts` | 都是已存在的 owner 权威。OSC 10/11 可在 ingress 直接消耗，配置范围内还有 4/12/996/启动 kitty；emulator 处理 live-only 回复，调色板无权威输入要保持沉默。镜像调用现有投影，删除入口重复识别。 | 约 14 |
| `protocol/terminal-modes.ts`、`daemon/emulation/terminal-mode-rehydrate-sequences.ts` 与共享 `terminal-mode-reset-profiles.ts` | modes 是类型；复用已有 paste、cursor、mouse、kitty 重放构建和清理，focus 来自已复制的 serializer/mode 状态，不另行猜测。 | 约 12 |
| **合计** | | **约 79** |

预计余下约 43 行。其中约 25 行是胶水，把流消费回调、跨 chunk 半截和快照尾接入 Orca 扫描；约 18 行是待审批的外层物理终端策略，主要是阻断现有扫描器之外且会自动回包的 8-bit/C1、窗口报告及专有 OSC/DCS/APC。Orca 的 Electron/浏览器 xterm 可以拦截 onData，普通 TTY 只能在送给外层终端前丢弃。若批准这部分，保持已有分片、escape 截断和合法显示模式测试。DA1、OSC 与主模型分别采用上游实现，不写新的协议解析器。

## 人工输入与尺寸租约

- 已从镜像包删 `src/owner-mirror-leases.ts` 85 行及针对该表的本地单测。唯一 owner 是 HOST-1 的 `owner-session-input.ts`，镜像只发已有 v68 manual 首次 `resize` 请求及 `detach`，断控制/流连接也由 owner 清理。客户端新增业务租约代码 0 行。
- Orca `daemon/sessions/session-input-path.ts` 覆盖输入关闭及物理写前后检查；上游只跟踪最新 viewer。 `session-focus-report.ts` 已实现焦点去重和最后观测消失时的 focus-out。`daemon-pty-session-input.ts` 与 input-closed-incarnations 保护客户端对失效 master 的输入。
- 补核 `runtime/terminal/driver/runtime-terminal-driver-controller.ts`、`layout/remote-desktop-terminal-floor.ts`、`rpc/methods/terminal/terminal-input-delivery.ts`。mobile floor 使用可替换的运行时 driver、commit/rollback，remote desktop floor 管尺寸并仍共享输入。它们可供 HOST-1 定义边界时比对，镜像端不实例化第二份 floor 或租约。

以上表格是首轮审批依据。2026-12-03 Super 首批批准编排 169 行、查询胶水 25 行和物理 TTY 过滤 18 行，随后明确编排允许最多 205 物理行，查询过滤的 43 非空非导入行在原批准内。最终编排复用 `daemon-preserved-endpoint-loss.ts` 的探活循环，删除客户端租约，对照结论见 PROVENANCE。
