# Worker 续作及授权

1. 续作和换人
2. 执行等级
3. 生命周期

## 续作和换人

R1/R2 局部返工且接口保持时发回原 Worker。仅在相邻小卡同领域同工作树、已用 ≤60%、累计压缩 ≤1、上卡无事实错误或越权时用 `loom send --next-card --reason "$WHY"`。

已压缩且剩余又 <15% 时在步骤边界取交接单。连续 10 分钟无进展可用 `loom card reassign "$TASK"`，确认造假或越权加 `--reason fabrication|overreach --evidence "$PROOF"`。换领域、方向被否、R3、造假或越权时新开卡并附精确 RED。交接单列任务、分支/基线、WIP、裁决及已过和待验收项。

## 执行等级

默认 sandbox。只需本卡进程树或测试临时资源时用 integration。当前 Leader 或 Auditor 可按 `references/admin.md` 为卡自签或补签 host 授权。新开用 `loom card start "$TASK" --wave "$WAVE" --tier host`，原会话续接用 `loom card resume "$ADDR" --tier host`。

## 生命周期

确有续作才用 `--keep-warm`。无待办可用 `"$LOOM_BIN" card release "$TASK"` 提前释放。缓存窗口结束及波次合入后的回收由 loomd 处理。
