# CUBE-STATE-1

`createCubeState(hist)` 接受 Cube Hist 的只读查询源。`ready` 在启动游标全部回放后完成。`snapshot()` 返回状态表，`get(key)` 按 `runtime` 和 `nativeId` 查询。`subscribe(listener, filter?)` 传递 `previous` 和 `current`，返回退订函数。`close()` 中止尾随，`done` 可用于观察尾随结束或读取错误。

- Hist 游标跨 `openId` 延续。重开时重新初始化 OAR 归约器，保留可见历史中的活动时间、上次结果和上次错误。结果包含当前轮、待处理审批及提问和最近记录时间。
- `reduceSessionView` 复用 OAR 的 `reduceStatus` 和 `reduceConversation`，`reduceTaskState` 归约后台任务，`turnEndAfter` 读取仍有运行中工作时同帧报告的轮结束。调用方可用当前轮的 `lastEventAt` 判断多久没有活动。`observeStalls` 的 Session 订阅和计时器留在调用层。
- `oar-record` 提供归约输入。其派生 `oar-event` 和原生文件指针推进 Hist 游标。收到 gap 时重读该会话，丢失的区间之后从可读后缀重新归约，保留 gap 标记。读取已覆盖的尾随项按游标去重。
- `tui/status` 中的 `本轮已结束·等待后台` 和 OAR 后台任务可触发 `waiting-background`。`tui/coverage` 的 holder 断连可触发 `disconnected`。PTY 关闭和 OAR `exited` 提供退出证据。
- Hosted Codex 桥接退出的现有 stderr 诊断 `Hosted Codex WebSocket disconnected` 可触发 `unavailable`。`host.ensure()` 失败、Session 建成前的桥接连接失败，以及共享宿主在桥接尚未断开时的健康变化，需要 Hist 或 runtime 补记。TUI 若既无后台状态快照又无 OAR 任务记录，也需要 runtime 补记。

`npm test` 使用 OAR kernel 与内存 Hist 替身，覆盖正常轮、审批／提问阻塞恢复、中断、失败、后台等待、断连、退出、多会话、重开、回放与实时一致和缺口重建。另以并行分支的内存 SQLite Hist 和 OAR scripted 会话验证了相同的实时及回放视图。合并时可直接传入真实 Hist reader，并以 Hist 导出替换本地契约类型。
