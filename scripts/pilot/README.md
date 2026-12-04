# Solars 只读研究试点

在 macOS 的 `cube/solars-pilot` 工作树，使用 Node 25 及任务卡指定的本机供应商入口。先执行 `node scripts/pilot/link-deps.mjs`，从固定的 integration 工作树复用第三方依赖，并在当前工作树构建 holder 和 Orch Core。

从当前工作树用普通进程运行 `scripts/pilot/run.sh start`。启动器创建 `/Users/sun/Code/solars-research/.pilot`，并拒绝覆盖已有运行目录。已有运行目录应在该次进程结束后作为证据归档。只检查 agy 的受管开机可执行 `scripts/pilot/run.sh boot-check`。

- Leader、Auditor 使用任务卡给定的 agy 启动参数，工作目录为研究工作区，原生会话数据按角色隔离。项目配置 `project.json` 可逐角色设置 `permissionMode`。App 缺省 `auto` 追加 `--mode auto`，`native` 保留交互审批。Solars 试点按裁决默认使用 `dangerously-skip-permissions`，同时保留角色级 macOS 沙箱。用 `PILOT_PROJECT_CONFIG` 指向覆盖配置可复跑指定模式。后台服务通过 holder 自己拥有会话。Herdr 的 Leader 和 Auditor 标签页只读附着，Status 页读取由 Cube、Orch、OA 和用量计量构成的状态视图。
- Worker 由获准的卡触发。Solars 基线在开卡和首检时核对。Codex 在该卡制品目录启动，由 macOS 沙箱限制写入，并由代理检验默认 Pro 账号、禁止已知禁用账号并确认 Sol medium。默认登录由 Codex 原生读取，运行结束清理认证入口和临时 holder 目录。
- 卡面、独立制品、研究总结和审查结果都保存在研究工作区。运行事件在 `.pilot/events.jsonl`，收尾快照在 `.pilot/final.json`。同时可运行 `node scripts/pilot/pilot.mjs status`。
- OA 通知与门禁使用 Orch 邮箱和业务 ID。项目记忆以前台角色的已确认历史为输入，由 DeepSeek 提炼并交 Auditor 审核。单批输入按 2,000 token 保守估算并截取，输出上限 512 token。预算由项目记录和供应商 token 回读共同约束。
- agy 和 Claude 的原生工具审批进入项目授权人的 Decisions。原生弹窗结束后自动结案。状态页的角色用量同时显示含缓存和扣除缓存读的总量。app 在每次试点运行结束记录 Solars Git 状态与基线。复跑可传入 `PILOT_DEADLINE`、`PILOT_AGY_USED` 和 `PILOT_CODEX_USED` 延续原试点预算。
