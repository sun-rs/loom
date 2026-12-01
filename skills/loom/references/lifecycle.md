# 生命周期操作

收到角色盘点、同卡续作、会话释放、换班或重启恢复任务时读取本页。

| 场景 | 命令与处理 |
| --- | --- |
| 查项目名册 | `loom status --view roster --project DIR` 默认显示 10 条摘要。`--offset N` 翻页，`--all --json` 查看完整角色地址、原生会话 ID、启动代次、累计运行时长、当前卡和未决操作。Super 的全局名册用 `--project "${LOOM_GLOBAL_DIR:-$HOME/.loom}"` 查询。 |
| 同卡续接 | Leader 可用 `loom card resume TASK` 恢复已释放的原生会话。重新调用 `loom card start TASK --wave W ...` 时，loomd 优先续接同卡、配置相同且上下文证据仍有效的 Worker。回执的 `dispatch` 区分 `revived` 和 `new`。 |
| 释放与闲置回收 | `loom card release TASK` 正常释放经过身份核验且没有在跑卡或待处理投递的 Worker。loomd 定期检查闲置时限，回收后经 agent-reminders 向 Leader 发一次提醒。 |
| 换班 | `loom role rotate self --prepare` 取得交接文件路径。写好交接单后执行 `loom role rotate self`。接班者首报和适用的见证核验通过后，loomd 关闭前任并更新名册。 |
| 测试孤儿 | `loom admin doctor fixtures` 列出有可信回执、标记、年龄和宿主库存证据的候选。Super 核对后用 `loom admin doctor fixtures --execute ID` 回收指定候选。 |
| 运行时重启 | 用户用 `loom up` 拉起 Super。Super 用 `loom project recover --all-projects` 盘点，再用 `loom project resume DIR` 启动该项目 loomd 并按计划恢复 Leader 和 Auditor。高级角色在项目内用 `loom worker resume [TASK\|ADDR]` 恢复自己负责的未结卡 Worker，省略目标时处理该层所有合格项。 |

`reconcile` 或 `pending-operation` 表示某次生命周期操作的结果待核。核对名册代次、原生会话和工作树后再处置。`spawn_new` 表示需要按卡面或交接单新开。`retry` 和 `blocked` 返回本次恢复的阻塞原因。
