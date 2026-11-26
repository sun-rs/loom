# CELL-SCHED-1-B loomd 与 provider 启动接线

Wave 3。以 Wave 1 已审核测试候选为基线，按同目录 DESIGN.md 冻结契约实现。

## 可写文件

- `daemon/supervisor.mjs`、`daemon/sessions.mjs`、`daemon/notifications.mjs`、`daemon/rpc.mjs`
- `daemon/main.mjs`（串行派发、启动接管与关停）
- `daemon/host-client.mjs`、`daemon/oar.mjs`、`daemon/session-host.mjs`、`daemon/worker-environment.mjs`（绑定透传及合并优先级）
- `daemon/tui.mjs`、`daemon/codex-holder.mjs`、`daemon/codex-launch.mjs`（已有启动路径，仅做目录透传）

接入正常 spawn、已绑定会话的原生额度事故及队列续派，复用既有授权与容量检查。监测状态刷新为既有事故输入，队列到点只由 timer 触发。核对 durable job 与 queue ID 的重放，保留父级、wave、barrier、执行 profile。接入 RPC 投影和 Super 去重通知。启动目录覆盖只在原有子进程环境层生效，保持 worker 沙箱，禁止改 holder/。 

## 验收

固定集成候选使用隔离环境运行 `node --test daemon/{schedule-wiring,account-refresh,account-notifications,account-wiring}.test.mjs`。假会话走正常 spawn、原生事件及定时回调，无真实 CLI、凭据读取或全局配置写入。A/C 的文件和 Wave 1 测试均只读。
