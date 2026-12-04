# Solars 只读研究试点

在当前工作树使用 Node 25 和锁定依赖。两轮都由 `packages/app-roles/src/research.mjs` 启动。`scripts/pilot/pilot.mjs` 提供 Solars 的路径、预算、模型和记忆提炼器配置。

`scripts/pilot/run.sh start` 创建研究工作区下的 `.pilot` 目录。复跑前归档上一轮目录。 `scripts/pilot/run.sh boot-check` 仅检查受管 agy 启动。 `node scripts/pilot/pilot.mjs status` 读取状态，`--live` 刷新。启动需要本工作树已构建的 holder 和 Orch Core。

- `project.json` 默认将 Leader 配置为托管 Codex `gpt-6.2-sol` high，使用宿主的默认登录态。Auditor 继续使用受管 agy。`PILOT_PROJECT_CONFIG` 可覆盖角色配置。agy 的 `dangerously-skip-permissions` 要求启用角色沙箱。
- Worker 首检核对 Git 根、提交与写入范围。原生 Codex 使用宿主默认 `CODEX_HOME`。Worker 的 SQLite、日志和 RPC 写入独立临时目录，证据目录仅开放卡面逐项声明的文件。Worker 代理校验已有账号、模型、工具权限和预算。
- `RESEARCH.md` 从工作区根使用 `evidence/<卡号>/<文件>` 引用证据。 `candidates/*.md` 使用 `../evidence/<卡号>/<文件>`。App 按文件摘要冻结门禁包，Auditor 经自己的运行邮箱接收并填写 `AUDIT.md`。
- 业务超时先通知负责人，再升级 Auditor 和用户。代码处理基础设施故障后，OA 的事故出口把仍未恢复的事件交给 Super 或用户。试点在 `.pilot/events.jsonl` 和状态页记录告警；相应事件为 `oa.incident.super`、`oa.incident.user`。
- App 为授权 Decision 配置 15 分钟 SLA，为原生审批配置 5 分钟 SLA。试点显式开启 `decisions.autoResolveDefaults`。 `PILOT_DEADLINE`、`PILOT_AGY_USED`、`PILOT_CODEX_USED` 可延续原试点预算。
- `.pilot/final.json` 的 `usage` 按厂商和角色分列，每轮记录原生响应、净输入、输出与 API 参考价等价成本。含缓存 token 用于诊断。项目记忆从 Hist 的已确认业务轮提炼，提案在 Auditor 审核后进入下一会话的记忆索引。
