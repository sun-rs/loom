# 来源与许可

- 原始 `skills/loom/` 的 36 个文件来自 `/Users/sun/.claude/skills/loom`，实际指向 `/Users/sun/.agents/skills/loom`。复制时逐文件与 Loom Git 对象中的 `skills/loom/` 比对，字节一致。
- 初版 `lib/role-skill.mjs` 原样取自 `/Users/sun/Code/repos/loom_new` 的 `main@ca8d7e629950e851154cecad9b32f9e4f951a85a`。它仅引用 Node 内置模块，保留 `../skills/loom` 布局。包根保留原有入口。
- [MANIFEST.original.sha256](MANIFEST.original.sha256) 固定 `310f338e` 的入口和 36 个原始文件。当前版本用 [MANIFEST.sha256](MANIFEST.sha256) 复核，可在本包运行 `shasum -a 256 -c MANIFEST.sha256`。
- 上述 Loom 提交的仓库根和项目清单未声明项目级许可证。本包为私有工作区包。

按追加 112，`src/orchestrator.ts` 从原 Orch 组合根迁入记忆接线，通过公开 Hist 和 Orch 事件读取回链，同时从 OA 迁入 Loom 事故升级链配置。`test/memory.test.ts` 与 `test/wave-three.test.ts` 从 `packages/orch/test/` 迁入，保留模拟运行时和持久化回归。由 `build-types.mjs` 为 App 组合入口及记忆适配器生成公开声明。

当前 App 命令与字段见 [CLI 接线](../app-cli/README.md#命令接线)。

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

## APP-P1-SKILL

用户于 2026-12-04 批准「同意 下发」。共用、Leader、Auditor 和 Worker 正文逐字取自 `/Users/sun/Code/exp-relay/app-enforce/REPORT.md` §2。参考与模块来自 `/Users/sun/Code/exp-relay/app-skill-draft/skill/` 修订稿，按 §2 保留判断模板。事件正文携带可执行入口、业务事实和原 ID。Super 继续使用原件和原共用规则，原 SHA-256 基线可从 `310f338e` 回验。

首次业务输入由 Orch 派发或结构化邮件预约承载。受信宿主显式传给 `roles.start` 的正文也是业务输入。普通启动只绑定角色。邮件正文在传输前与原 operation ID 一起冻结，卡回执走原业务 ID 记账。模块按卡面事件、可核的重派、受管消息类型或宿主结构化 `payload.event` 选取。每次最多两份，当前触发映射单次最多产生两份。

只读研究在获批配置 `approval.readOnlyResearch` 中启用。无头 Worker 在该配置中声明绝对路径和版本 `executable: { command, version }`，TUI 沿既有受管启动入口。宿主用 `roles.start(workerSlot, { taskId })` 按冻结卡面启动。卡的 `cwd` 必须是规范 Git 根，`write-path` 必须是一个已存在的、独立于目标仓和 Git 元数据的规范制品目录。macOS 用内核沙箱约束实际进程及后代，仅开放该制品目录的文件写入。无头启动使用 App 管理的沙箱启动器，AGY 的数据目录随卡绑定。首检从实际执行配置取 cwd 和写范围。其他平台在启动前拒绝该配置。

P1-16 的 App 生产接线为 60 个新增或改写的非空行，计 `src/orchestrator.ts`。事件选取、沙箱执行策略和下层通用投递端口各自独立验证。

## PILOT-FIX-1 OA 与角色用量接线

`src/orchestrator.ts` 将可信的原生权限框写为项目授权人 Decision，等原生启动结束且 idle 后注册；`src/usage.ts`、`src/status.ts` 读取 agy 归一化样本并显示缓存口径。 [逐项胶水统计](../../scripts/pilot/PROVENANCE.md)

## APP-P2-CORE

只读研究由 `src/research.mjs` 组合 App、角色 RPC、门禁邮箱和项目记忆。公开的 `app.decisions.request()` 按请求类型选择 SLA。可信用户入口使用 `app.decisions.answer()`。 `app.usage().byVendor` 和 `app.usage().turns` 分别给出厂商汇总与轮次证据。用量告警按原生业务轮起点及 Orch 邮件/派发证据归类，相同轮次计同一条预算。

[试点迁移来源、胶水和验证](../../scripts/pilot/PROVENANCE.md#app-p2-core)

## APP-E2E-1 回放门禁

`test/research-replay.test.mjs` 直接启动 `src/research.mjs`。夹具使用临时 Git 仓、脚本化 Codex RPC 和 AGY holder 回执，保留 App、Cube、Orch、OA、记忆和角色 CLI 的实际接线。取证、综合、审计三张卡分别首检、提交和验收。门禁通过后，Leader 用新一代会话 RPC 读取启动索引中的显式种子，并等待 App 自动停止。现有 `loom.test.ts` 的 pass/reject 两条回放逐角色检查其余发布命令的可执行性。

可运行 `./scripts/upstream-follow.sh --test-only --reuse-deps` 使用当前工作树依赖，或在 holder 和 Orch 构建完成后单跑 `node --test packages/app-roles/test/research-replay.test.mjs`。回放使用 macOS 的研究 Worker 沙箱。

回放发现阶段记忆提炼可能因上下文触及 `maxInputBytes` 而跳过。显式种子写入、跨会话启动索引和 `mem show` 已验证。阶段提炼的输入切分，以及真机轮换时原生进程的提前退场，留作后续独立工作。

SOLARS-PILOT-2 在 `src/research.mjs` 和 `src/orchestrator.ts` 接入各自绑定的 Codex 高级角色，复用托管入口和受限无头代理。`src/research-tui.mjs` 通过同一 Herdr tab 附着当前托管线程。短场景的卡数、结论制品及门禁终止规则由研究组合根配置。

SOLARS-PILOT-2 Skill WIP 收口。`src/business-input.ts` 将现有 `references/card.md` 的三行回执格式带入 Worker 首派提示，生产提示改写 1 行。
