# 工具例外

1. 核实拒绝
2. 查询历史
3. 重试与回执

## 核实拒绝

用 `"$LOOM_BIN" status` 或 `"$LOOM_BIN" log "$ADDR" --evidence` 核对拒绝、执行路径和 Worker 可用性。

## 查询历史

- 用 `"$LOOM_BIN" log "$ADDR"` 按会话地址或卡 ID 查最近 5 轮 L1 摘要。用 `"$LOOM_BIN" log auditor --turns 20` 跨换班查同一角色，角色名也可写成 `--role auditor`。
- 用 `"$LOOM_BIN" log "$ADDR" --turn 3 --level L2 --diff --evidence` 查看一个轮次的详情、差异和证据。`--turn` 不与分页或范围选项组合。用 `--before` 传结果中的 `nextBefore`，或用 `--page N` 翻页。`--all` 读取全部 L1 摘要。
- 用 `"$LOOM_BIN" log --wave "$WAVE"` 查波次汇总。用 `"$LOOM_BIN" log --role auditor --grep "$KEYWORD"` 搜索角色历史。需要机器可读结果时加 `--json`。
- 旧 `hist` 入口仍可用。角色时间线写作 `hist --role auditor --turns 20 --level L1`，会话查询写作 `hist "$ADDR"`，独立波次查询写作 `hist --wave "$WAVE"`。新用法以 `log` 为准。

## 重试与回执

agy 与 Claude 共用的高级角色守卫允许读取项目外资料和执行 `shasum`、`diff -rq` 等核验。红线拒绝由 Super 处理。收到可重试的拒绝回执时，用 `"$LOOM_BIN" grant tool --retry DENY-ID --file PATH --lines START-END --reason "具体理由" -- "原命令"`。原工具指定了不同的工作目录时，加 `--workdir DIR`。loomd 已确认 Worker 或投递故障时可省理由，回执标记 `worker-unavailable`。输出保留最后 40 行。
