# Agent Cube 分层与模块边界（Super，2026-12-03，用户要求：模块化、分层、不写成一坨）

```
L4  Orch 应用层
    packages/orch            组合投递、OA 与记忆，调用 Cube
    packages/orch-delivery   持久投递与回执 → 任务卡状态
    packages/orch-oa         任务卡、待办、阶段 SLA 提醒与事故报警
    packages/orch-memory     记忆导入、查阅与启动召回

L3  Cube 的 OAR 注册表 cubeRuntimes()：OAR 内置 runtime + codex-hosted + tui
    packages/cube-hist       记录 Session 事件，提供历史查询及订阅
    packages/cube-state      从 Hist 投影会话状态
    packages/cube-switch    同聊天分段及文本交接
    packages/cube-chat      使用 Cube 公开接口的聊天 CLI
L2  runtime 适配
    packages/codex-hosted      Codex：loom 托管 app-server + OAR codexRuntime 复用（只加接入）
    packages/tui-runtime       TUI 通用会话：标记↔原生根输入归属、回合边界、OAR 投影（不含写入实现）
    packages/tui-runtime-agy   agy profile（Orca agy 规则）   ← profile 只做解码/判定，不碰 PTY
    (claude profile 位于 tui-runtime/src/claude-profile.ts，后续可独立成包)
L1  PTY holder（独立进程，与 loom 解耦，loom 升级不影响）
    packages/pty-holder-protocol 共享契约：Orca v68 协议/端点客户端/类型的复制件（唯一一份，holder 与 mirror 都依赖它；不含实现）
    packages/pty-holder         服务、端点、会话、快照/重连、分代、统一 send RPC、唯一人工输入租约、PtyHost 适配（唯一一份）
    packages/pty-holder-write   宿主内写入路径：画面/草稿、串行队列、两段写围栏、持久回执
    packages/pty-holder-mirror  镜像客户端（通用终端，不依赖 hc）
L0  上游：Orca 复制件、OAR 0.143.0、node-pty、@xterm/headless
```

L0–L3 构成可独立使用的 Cube agent CLI 库。L4 的 Orch 通过公开接口调用 Cube。Cube 各包的源码与包清单由依赖方向测试约束。
单一职责的唯一实现：PtyHost 适配、人工输入租约、send、回执账本各只有一处。
ACP 路径归 OAR；本仓只做 TUI 路径与 Codex 接入。

## L1 内部组合（2026-12-03 补）
- 写端口接口（WritePort：inspectDraft/paste/submit/releaseWrite/lookupReceipt 等的类型）放在 pty-holder-protocol。
- pty-holder 的核心模块只依赖 WritePort 接口；pty-holder-write 实现 WritePort，只依赖 pty-holder-protocol。
- 唯一组合根：pty-holder 的服务入口（service.ts）同时 import pty-holder 与 pty-holder-write，把写实现注入。除组合根外，两包互不 import。

## 信息流与状态（2026-12-03 补，用户裁定追加 88）
```
L3 packages/cube-hist   唯一写者：订阅 cubeRuntimes 打开的每个 OAR Session 的 records/events，只追加存盘；提供查询接口
L3 packages/cube-state  从 cube-hist 的流（回放+实时尾随）在内存维护每个会话的状态；不直接读 Session，不另存事实
```
共同契约（cube-hist 导出，cube-state 只依赖它）：
- `SessionKey = { runtime: string; nativeId: string; openId?: string }`；每条存盘记录 `HistEntry = { key, cursor: number /*每会话单调*/, at: string, source: 'oar-record'|'oar-event'|'native-pointer', body: unknown /*OAR 原样*/ }`
- `hist.append(entry)` 仅内部写者调用；`hist.read({key, from?, to?, limit?})`；`hist.subscribe({key|all, fromCursor?}) → AsyncIterable<HistEntry>`（先回放后尾随，断点续读无缺口，有缺口发显式 gap）；`hist.sessions()` 列会话及最新游标。
- 状态归约优先复用 OAR observe（reduceStatus / observeConversation / observeSessionView），cube-state 只做多会话索引与订阅分发。
契约补充（Super，2026-12-03）：
- `HistEntry` 增加判别字段 `type: 'entry'`；缺口 `HistGap = { type: 'gap'; key: SessionKey; from: number; to: number; reason: 'retention'|'corrupt'|'unknown' }`；`subscribe` 产出 `HistEntry | HistGap`。
- `sessions(): Array<{ key: SessionKey; firstCursor: number; lastCursor: number; lastAt: string; segments: number }>`。
- `read` 与 `subscribe` 的参数都接受 `signal?: AbortSignal`；中止后迭代结束、释放资源。

## L4 Orch 应用层

`createOrchestrator({ cube, history, delivery?, oa?, memory? })` 接收已创建的 Cube 注册表和同一个 Hist 写者。Orch 通过 `cube.onSession(history, listener)` 获取已附着 Hist 的 Session、会话打开段和附着前游标，在会话释放时撤销绑定。

Delivery 持久化投递队列，通过 OAR Session 送达并用 Hist 核对阶段回执。OA 消费投递事件与 State、Hist 证据，在自己的 SQLite 中保存任务卡、待办和事故。派发和完成回执推进任务卡，阶段 SLA 驱动提醒与报警，通知经 Delivery 送达。记忆独立读取 Hist 的已完成根轮，身份绑定和导入时点由应用提供。各能力按需启用。详见 [Cube v2](CUBE-V2.md)。
