# CELL-SCHED-1-C Policy 与状态展示

Wave 3。以 Wave 1 已审核测试候选为基线，按同目录 DESIGN.md 冻结契约实现。

## 可写文件

- `cli/policy.mjs`
- `cli/status.mjs`
- `cli/status-tui.mjs`
- `examples/policy.json`（可选配置示例）

扩展 accounts policy 校验和默认值，保留既有预警配置。文本及 TUI 状态消费同一公开队列投影，呈现当地时间和打码信息，兼容离线与旧 daemon。沿用 CLI 已有的 JSON 输出处理已排队回执。

## 验收

用隔离 HOME、空的 provider PATH、禁用全局与系统 Git 配置运行 `node --test cli/{schedule-policy,schedule-status,accounts,account-status}.test.mjs`。A/B 的文件和 Wave 1 测试均只读。
