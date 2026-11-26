# CELL-ACCT-1-C · Wave 3 存储、通知和展示

按 [账号快照设计](DESIGN.md) 的快照、通知和对外账号契约实施。

- supervisor 创建项目唯一的 store 并将 `observeAccounts(observations)` 传给 A 卡的 `ownedSessions`。`accounts-refresh` 调用 B 卡的 `refreshAccounts`，将观察写入同一 store。按身份与窗口合并，保持只读 CLI 离线可用与告警去重。
- `loom accounts --json` 输出 `accounts[]`。支持同一 CLI 的多账号及模型/共享池窗口，保留 `active`、重置卡和有效期。对齐 main 的 TUI-STATUS-2 `docs/ACCOUNTS-SCHEMA.md`，分歧报 Super。
- 文本每账号一行，显示 CLI·套餐、最近重置倒计时、每窗口独立的用量计量条与时间进度标记、已用比例、重置卡、使用中标签和有效期。无快照或过期时提示手动刷新。Status 与 Status TUI 同时呈现账号摘要及实时会话健康状态。

## 独占写入文件

- `daemon/{accounts,supervisor,notifications,rpc}.mjs`
- `cli/{loom,accounts,status,status-tui,policy}.mjs`

验证使用 `daemon/{accounts,account-notifications}.test.mjs` 和 `cli/{accounts,account-status}.test.mjs`。与 A 集成后共同验收 `daemon/account-wiring.test.mjs`，该测试从 loomd 原始帧进入真实存储，再走 CLI 命令入口。
