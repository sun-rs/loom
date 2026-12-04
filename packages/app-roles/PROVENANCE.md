# 来源与许可

- `skills/loom/` 的 36 个文件来自 `/Users/sun/.claude/skills/loom`，实际指向 `/Users/sun/.agents/skills/loom`。复制时逐文件与 Loom Git 对象中的 `skills/loom/` 比对，字节一致。
- `lib/role-skill.mjs` 原样取自 `/Users/sun/Code/repos/loom_new` 的 `main@ca8d7e629950e851154cecad9b32f9e4f951a85a`。它仅引用 Node 内置模块，保留 `../skills/loom` 布局。包根导出原入口，`createLoomApp` 复用 `roleCore` 生成会话启动输入。
- [MANIFEST.sha256](MANIFEST.sha256) 以本包目录为相对路径，记录入口和 36 个技能文件的原样字节。可在本包运行 `shasum -a 256 -c MANIFEST.sha256` 复核。
- 上述 Loom 提交的仓库根和项目清单未声明项目级许可证。本包为私有工作区包。

按追加 112，`src/orchestrator.ts` 从原 Orch 组合根迁入记忆接线，通过公开 Hist 和 Orch 事件读取回链，同时从 OA 迁入 Loom 事故升级链配置。`test/memory.test.ts` 与 `test/wave-three.test.ts` 从 `packages/orch/test/` 迁入，保留模拟运行时和持久化回归。由 `build-types.mjs` 为 App 组合入口及记忆适配器生成公开声明。

APP-C 待批的技能引用包括 `references/card.md` 的 loomd 首检查账提示、`references/workers.md` 的 `--wave`、`--tier` 和换人阈值，以及 `references/role-quickref.md` 的交接参数和原卡回执入口。当前 App 命令与字段见 [CLI 接线](../app-cli/README.md#命令接线)。

APP-D 的 `src/mail.ts` 是同 Run 邮箱解析、角色授权和命令回执胶水。邮件、问答、并发取件和投递证据由 Orch 的公开接口提供。

APP-D 原审胶水为 120/95 行。保留同 Run 及当前派发校验、稳定消息 ID 的幂等重放、等待者与自动投递的单一消费约束，以及按 Orch 事件推导四档回执的完整路径。Orch 的增量接线提供可选稳定 ID、等待问答和按宿主就绪开放投递，供这些路径使用。

## APP-P1-01 批准快照

宿主用项目标识、`appP1Candidate` 的两个固定提交和生效章程原件的 SHA-256 构造 `approval`，由受信的 `currentCharterSha256` 读取当前生效摘要。批准的运行设置应写入该快照。章程变更或撤销后，旧 App 实例的角色入口失效，宿主须用新批准快照重建实例。CLI 的 `--project` 只限定操作范围，卡和邮件处理器始终由宿主绑定当前会话证据。

默认 Leader/Auditor 选 Claude TUI，Worker 选 Codex 无头；宿主在批准配置中为每个角色独立选择运行时。WIP 常态 3、硬限 5 随配置发布，跨 Run 卡准入由 P1-05 实现。配置只在当前项目生效，项目授权人为用户。

## APP-P1-OA 待决、预算与计量

- 宿主通过 `app.oa.add({ owner: 'user', type: 'decision', subject, dueAt })` 登记项目待决。Herdr 状态页可用 `writeCli(['status'], app.readPorts)`，其读口与 `app.status()` 共用投影。`status --section decisions --id ID`、`todo show ID` 使用同一个 OA ID。待决和 OA 事故是项目级，`--run` 只筛选按 Run 归属的数据。事故确认沿用 `app.oa.incidents.ack(id, recipient, { tier, noticeId })` 的收件证据校验。只有宿主显式配置通知器时才向 `user` 外推。
- `app.usage({ project, run, since, until })` 返回源 Hist 游标、每轮和角色汇总，时间窗口按轮次开始时刻左闭右开。`status --section usage` 查看角色汇总。绑定按项目、原生会话和打开代次落盘，查询重放同一份 Hist。请求数取 Codex 原生用量快照的逐次增量或 Claude 原生结果的 `num_turns`。token 使用 OAR 公开的原生累计量，输入已含缓存分桶。缺回合边界、原生用量、可信基线或捕获覆盖时以 `null` 表示。仅有 TUI 状态或 Hist 原生文件指针时保持未知。本卡夹具验证金字塔所需数据，实跑排序和审查唤醒分类待取得对应原生证据。
- 计量使用 Cube Hist 和 OAR `0.143.0` 的公开 `RawEvent`、`TokenTotals` 合同，未复制旧 Loom 的日志路径发现、原生进程读取、价格和轮询代码。CLI 的 UTF-8 裁剪取自 Loom `7bde2023e5be42de6066912538e548a3e32680a9:lib/agent-memory/lib/check-evidence.mjs`（源 blob `e02c764fe70dff8065668b60891eb50573bf196b`）。预算算在渲染或序列化之后，含末尾换行。JSON 超预算时按组保留计数与省略数，列表使用原 ID 和续页位置。
- 胶水 90 行，按 App 生产新增或改写的非空接线行计。CLI 清单和分派、App 组合入口共 36 行，状态读口 54 行。通用 OA owner 支持、可独立验证的 UTF-8 预算算法和 Hist 计量算法另计。
