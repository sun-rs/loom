# CELL-ACCT-1-C · Wave 3 存储、通知和展示

按 [账号快照设计](DESIGN.md) 的快照、通知和对外账号契约实施。

- supervisor 创建项目唯一的 store 并将 `observeAccounts(observations)` 传给 A 卡的 `ownedSessions`。`accounts-refresh` 调用 B 卡的 `refreshAccounts`，将观察写入同一 store。按身份与窗口合并，保持只读 CLI 离线可用与告警去重。
- supervisor 另向 `ownedSessions` 提供 `observeAccountDiagnostics(diagnostics)`，转交 `store.observeDiagnostics(diagnostics)`。按设计的诊断结构单独持久化失败证据，保留旧读数的来源和观测时间，经项目通知路径上报 Super。
- `loom accounts --json` 输出 `accounts[]`。支持同一 CLI 的多账号及模型/共享池窗口，保留 `active`、重置卡和有效期。对齐 main 的 TUI-STATUS-2 `docs/ACCOUNTS-SCHEMA.md`，分歧报 Super。
- 文本每账号一行，显示 CLI·套餐、最近重置倒计时、每窗口独立的用量计量条与时间进度标记、已用比例、重置卡、使用中标签和有效期。无快照或过期时提示手动刷新。Status 与 Status TUI 同时呈现账号摘要及实时会话健康状态。
- 从已有多登录管理传递账号身份和独立目录供 B 只读刷新，保留活动账号，跨 RPC 请求保存按账号的冷却尝试记录。优先采纳新鲜的被动快照，其次为按需刷新；已绑定的实时额度/重置或认证报错优先，旧快照无法覆盖。
- 分别展示未登录、不支持和过期。版本校验拒收时显示「该版本暂不支持解析」并上报 Super。未知数字留空；窗口、重置卡和有效期的数字各带来源与观测时间，过期标明并在支持颜色时变灰。

## 独占写入文件

- `daemon/{accounts,supervisor,notifications,rpc}.mjs`
- `cli/{loom,accounts,status,status-tui,policy}.mjs`

验证使用 `daemon/{accounts,account-notifications}.test.mjs` 和 `cli/{accounts,account-status}.test.mjs`。与 A 集成后共同验收 `daemon/account-wiring.test.mjs`，该测试从 loomd 原始帧进入真实存储，再走 CLI 命令入口。

合入门禁全量测试须在临时 `HOME` 与仅含测试工具和假 provider CLI 哨兵的临时 `PATH` 下全绿，并检查哨兵调用记录为空。Wave 3 须与 A 补齐 Codex 和 agy 从 loomd 被动读取到真实入库的接线测试或实跑证据。
