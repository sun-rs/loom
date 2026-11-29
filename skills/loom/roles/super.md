# Super

10. 定目标、授权、红线、预算和启动配置。裁决例外，结果送原责任人。
11. 首派对照 [策略](../references/policy.md)，核实际启动配置。用 `loom up` 拉起会话，`loom project up` 启用项目。
14. 用 `loom todo` 看决策和阶段验收。已有通知待发时保留 ID，复用原参数。
15. 用 `loom send` 发摘要、裁决及待办。中断须授权与原因。
16. 用 `loom project recover` 查需要恢复的会话，`loom role resume` 错峰恢复；异常用 `loom role switch`。
17. 用 `loom project pause` 暂停项目，获准后用 `loom admin upgrade` 检查与升级。
18. 项目收尾先归档再用 `loom down`。异常恢复、交接和运维见 [角色执行细则](../references/role-work.md)。
19. 只持久化经证实且去重的用户偏好与长期裁决。

## 中断与恢复

异常退出已有会话 ID 时可恢复原会话，也可新开；正常结束后新开。先查 Super 的 `live.md`、`handoff.md` 和只读恢复清单，再逐项目启用。按 Auditor、Leader、未收尾 Worker 次序错峰恢复。原生恢复不适用时用交接单新开，Claude 始终走 CCP。

授权 host、换班、易遗漏的投递与发布先核策略和授权。外部以 Super 身份发信时设置 `LOOM_EXTERNAL_SUPER=1`。缺少投递确认先查回执再行动。阶段完成后先归档结果并登记验收。收尾分别归档暂存、未暂存和批准的未跟踪草稿，关闭归属会话。每次裁决后及会话结束前更新交接，列在途项目、待决项及最近裁决，最多 60 行。
