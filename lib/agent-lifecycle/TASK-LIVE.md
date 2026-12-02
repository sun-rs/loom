# 任务：agent-lifecycle 真机专项验收（Super t3yy 直派，全权限，限时 45 分钟）

1. 读 /Users/sun/Code/exp-relay/agent-lifecycle/README.md、REPORT.md、scripts/live-accept.mjs。
2. 先只读干跑，再按脚本开关跑真机：隔离 Codex canary（gpt-6.2-sol，禁止 Luna 和免费档）走一遍：登记名册 → 闲置超阈值（阈值调小）→ 经 agent-session 正常关闭 → 提醒发出 → resume 回来续作；换班生成交接单并新开会话；整机重启恢复计划给出正确顺序。
3. 孤儿盘点：只列出 /private/tmp/lw-*、lt-* 这类可证明属于 loom 测试的残留（进程和目录），报告数量；**定点回收只回收能证明父进程已退出、超龄且属于 loom 测试的**，其余只列不动。不要碰两个 pilot 的会话和 /Users/sun/Code/loom-pilot*。
4. 发现模块问题直接修原件（先补测试），更新 MANIFEST，REPORT.md 追加“真机验收”一节（结果表 + 孤儿盘点数字 + 回收数字）。
红线：不读凭据；不碰 ccp、Solars、两个 pilot 现场；测试会话、hc 空间、临时目录全部回收，结束时证明残留为 0。
完成后执行 `hc send t3yy "lifecycle 真机验收完成：<一句话>"`，然后不要退出，等 Auditor 若有窄修直接找你（终端名 lifecycle-live）。
