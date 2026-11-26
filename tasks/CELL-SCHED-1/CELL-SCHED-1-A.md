# CELL-SCHED-1-A 独立策略、队列与快照投影

Wave 3。以 Wave 1 已审核测试候选为基线，按同目录 DESIGN.md 冻结契约实现。

## 可写文件

- `lib/cell/scheduler.mjs`
- `lib/cell/queue.mjs`
- `daemon/accounts.mjs`

实现纯调度函数、持久队列及一次性计时、内部账号投影。验证旧快照优先级、未知重置、FIFO、恢复与幂等。队列私有请求与公开状态分开，丢失、损坏和重试时保留最后一份有效持久状态。保持现有账号公开接口。

## 验收

用隔离 HOME、空的 provider PATH、禁用全局与系统 Git 配置运行 `node --test lib/cell/{scheduler,queue}.test.mjs daemon/accounts.test.mjs`。不启动真实 provider CLI。B/C 的文件和 Wave 1 测试均只读。
