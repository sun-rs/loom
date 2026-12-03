# CUBE-STATE-1

`createCubeState(hist)` 接受 Cube Hist 的只读查询源。`ready` 在启动游标全部回放后完成。`snapshot()` 返回状态表，`get(key)` 按 `runtime` 和 `nativeId` 查询。`subscribe(listener, filter?)` 传递 `previous` 和 `current`，返回退订函数。`close()` 中止尾随，`done` 可用于观察尾随结束或读取错误。

- Hist 游标跨 `openId` 延续。重开时重新初始化 OAR 归约器，保留可见历史中的活动时间、上次结果和上次错误。结果包含当前轮、待处理审批及提问和最近记录时间。
- `reduceSessionView` 复用 OAR 的 `reduceStatus` 和 `reduceConversation`，`reduceTaskState` 归约后台任务，`turnEndAfter` 读取仍有运行中工作时同帧报告的轮结束。调用方可用当前轮的 `lastEventAt` 判断多久没有活动。`observeStalls` 的 Session 订阅和计时器留在调用层。
- `oar-record` 提供归约输入。其派生 `oar-event` 和原生文件指针推进 Hist 游标。收到 gap 时重读该会话，丢失的区间之后从可读后缀重新归约，保留 gap 标记。读取已覆盖的尾随项按游标去重。
- `tui/status` 中的 `本轮已结束·等待后台` 和 OAR 后台任务可触发 `waiting-background`。`tui/coverage` 的 holder 断连可触发 `disconnected`。PTY 关闭和 OAR `exited` 提供退出证据。
- 与 `t4f1` 核对后确认，已打开会话的异常桥接断连经 OAR `exited` 的 stderr 原样入 Hist，`unavailable` 表示该会话失去桥接。 [桥接记录](../codex-hosted/src/bridge.ts)
- 待 runtime／宿主边界补记的是打开尝试失败（`host.ensure()` 拒绝，或桥接初始化／恢复失败）和共享宿主健康变化。前者发生在 Cube attach 之前，后者目前走宿主控制接口，现有 Hist 流均无对应记录。TUI 在缺少后台状态快照与 OAR 任务记录时也需 runtime 补记。 [Hosted Runtime](../codex-hosted/src/index.ts) · [宿主控制](../codex-hosted/src/host.ts) · [Cube attach](../cube/src/index.ts)

生产代码依赖 Cube Hist 的公开读契约，内存替身留在单元测试。Cube 端到端测试从 `cubeRuntimes` 自动 attach 两个模拟 Claude 会话，验证阻塞恢复、正常轮、中断、隔离的多会话状态、独立进程从 SQLite 回放一致性及损坏记录触发的重建。 [端到端测试](../cube/test/integration.test.ts)
