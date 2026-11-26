# CELL-SCHED-1-B loomd 与 provider 启动接线

Wave 3。以 Wave 1 已审核测试候选为基线，按同目录 DESIGN.md 冻结契约实现。

## 可写文件

- `daemon/supervisor.mjs`、`daemon/sessions.mjs`、`daemon/notifications.mjs`、`daemon/rpc.mjs`
- `daemon/main.mjs`（串行派发、启动接管与关停）
- `daemon/host-client.mjs`、`daemon/oar.mjs`、`daemon/session-host.mjs`、`daemon/worker-environment.mjs`（绑定透传及合并优先级）
- `daemon/tui.mjs`、`daemon/codex-holder.mjs`、`daemon/codex-launch.mjs`（已有启动路径，仅做目录透传）
- `relay/project.mjs`（排队成员的屏障结算）

- 本卡负责生产归账接线。supervisor 默认必须把 policy 的 profiles（`accountRef` 与独立 `configDir`）传给已有 `--refresh`。绑定会话的被动读数和实时事故必须带该会话在私有 job 中保存的 `accountRef` 入库，重连继续使用同一引用。
- 接入正常 spawn、原生额度事故、队列续派、RPC 投影与 Super 去重通知，复用既有授权与容量检查。到点由 timer 触发。用 `scheduleQueueId` 对账 job，重启认领原续派地址。带 `previousAddr` 的持久队列先确认原 worker 已停止再续派。启动目录覆盖只在原有子进程环境层生效，保持 worker 沙箱，禁止改 holder/。
- 保留父级、wave、barrier 与执行 profile。排队逻辑成员在续派结果可用前阻止 barrier 完成或超时结算。续派承继原逻辑成员，最终只发布一次汇总，包含这张卡的真实结果。

## 验收

固定集成候选使用隔离环境运行 `node --test daemon/{schedule-wiring,account-refresh,account-notifications,account-wiring}.test.mjs`。假会话走正常 spawn、原生事件及定时回调，无真实 CLI、凭据读取或全局配置写入。A/C 的文件和 Wave 1 测试均只读。
