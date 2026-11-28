# loom 命令体系设计（2026-11-28，t17w 设计，Super 收录；待用户定稿）

依据：用户要求"命令体系更清晰好用、降低复杂度，不是全收进 status"；对照 release 24147c64 帮助（约 60 条用法）。原文：~/.loom-next/runs/loom-next/briefing/DISCUSS-ANSWER-t17w-cli-surface.md。

## 0. 诊断
- 现在的问题不在于条数多，而在于**一条命令身兼多职**，以及**读写混在同一条里**：`notifications` 一条就有 peek、take、needs-decision、resolve、complete、gate-complete 六种用途；；`--take` 让一个查询命令带上了写入的副作用；；`rotation-policy` 有 14 个子动作；；`spawn` 有 20 多个参数，Leader 派 worker 只用得到其中 4 个。
- 全收进 `status` 会把这些问题换个地方重演。`status --todo-add` 就是用查询命令做写入，同样的错误。
- 我的方案：**少量名词做顶层，读和写分开，按角色裁剪帮助，内部命令隐藏**。
## 1. 使用者分层与最小命令集
| 使用者 | 需要的命令 |
|---|---|
| 用户 | `up`、`down`、`status`（加 `--live` 即交互 TUI）、`todo`、`admin doctor/upgrade/accounts` |
| Super | 用户那几条，加 `send`、`todo add/done`、`project up/recover/pause`、`role resume/rotate/switch`、`rule add`、`grant host`、`mem proposals` |
| Leader | `send`、`card start/show/resume/keep/release/reassign`、`gate pack/escalate`、`todo add/done`、`grant host --request`、`role rotate self` |
| Auditor | `send`、`card show --evidence/--log/--diff`、`gate show/pass/reject/finding`、`todo add/done`、`grant tool`、`role rotate self` |
| Worker | `card check`、`card handoff`，共 2 条。其余靠最终回复的三行格式 |
| 脚本、CI | 所有读命令都支持 `--json`：`status`、`todo`、`card show`、`gate show`、`log`；另有 `admin lint/doctor` |
以下**只留作内部命令**，放到 `loom internal …` 下，不出现在帮助里：
- `notifications --take`，即 loomd 的签收；
- `layout get/adopt`；
- 生成交接简报（`handover`）；
- rotation-policy 的 verify、verify-note、verify-decision、abort；
- `mem write/update/invalidate`，给记忆提取器用，带 request-id 和 revision；
- `daemon start --foreground`；
- `upgrade --holder`。
## 2. 组织原则
1. **名词在前、动词在后**，借鉴 gh 和 kubectl。顶层名词共 13 个：`up`、`down`、`status`、`send`、`todo`、`card`、`gate`、`role`、`rule`、`grant`、`log`、`mem`、`project`、`admin`（`up`/`down` 算一对），另加隐藏的 `internal`。高频的 `send` 例外，保持顶层动词，就像 `git push`。
2. **读写分离**：
   - 名词后面不写动词，就是读（默认 `list` 或 `show`）。写入必须显式写出动词：`add`、`done`、`start`、`pass`……
   - **任何参数都不能把读变成写。** 反例就是现在的 `notifications --take`。
3. **统一的全局参数**：
   - `--project`：托管会话里自动取 `LOOM_PROJECT`，外部则从 cwd 向上查找。仍然要求绝对路径，出错时给出正确写法。
   - `--json`：所有读命令都支持，结构稳定。人读输出默认不超过 20 行，末尾给出“更多：<命令> --all”。
4. **统一的参数含义**：
   - 目标一律写角色别名（leader、auditor、super、w7）或卡号；传入 hc 地址也接受，但会规范化。
   - 时长一律用 `2h`、`30m`，`--due`、`--ttl` 共用同一个解析器。
   - `--reason` 一律是文本，`--evidence` 一律是 `FILE[:LINE]`。
5. **借鉴的做法**：
   - git 的“常用命令 / 底层命令”二分，对应我们公开命令和 `internal` 的划分；
   - kubectl 的 get/describe 读写分开；
   - gh 按名词分组的帮助；
   - docker 改成名词分组命令时，旧的 `docker ps` 一直保留为别名。别名的成本很低，可以长期留。
6. **要避开的反例**：
   - git `checkout` 一词多义，对应我们的 `notifications`；
   - kubectl 的参数蔓延，对应我们的 `spawn`；
   - 用模式参数切换语义，对应我们的 `hist --wave/--grep/--role` 四种形态。
## 3. 逐条映射（旧 → 新）
**消息、待办、状态**
- `send` → 保留。
- `notifications`（peek 或 history）→ `todo [--owner X] [--overdue] [--all]`。
- `notifications --take` → 内部命令。
- `notifications --needs-decision TEXT [--kind/--audit-escalation]` → `todo add --kind decision|audit-escalation "…"`。
- `notifications --resolve-decision ID --reason` → `todo done ID --reason`。
- `notifications --complete TEXT --phase` → `todo add --kind phase-complete --phase ID --owner super "…"`。阶段完成本身就是一件“等 Super 验收”的待办。
- `notifications --gate-complete ID --candidate` → `gate pass ID --candidate SHA`。
- `status` → 保留。
- `tui [--all]` → `status --live [--all]`，`tui` 保留为别名。
- `ls` → 并入 `status`（默认列出角色）。
- `cost` → `status --cost`。
- `accounts` → `admin accounts`。
**卡与 worker**
- `spawn worker --task T --wave W …` → `card start T --wave W [--tier sandbox|integration|host] [--deliver barrier --barrier SET]`。CLI、模型和 effort 一律取 policy 的默认值，高级参数只在 `--help-all` 里出现。
- `assign --resume-attempt` → `card resume <卡>`；`keep`、`release` → `card keep`、`card release`。
- `worker-check` → `card check`，Worker 用。
- `worker-handoff --wip/--passed/--pending` → `card handoff …`，Worker 自己用。
- `worker-handoff <卡> --reason …` → `card reassign <卡> --reason no-progress|fabrication|overreach [--evidence]`，Leader 用。
- `state <target>` → `card show <卡>` 或 `role show <角色>`。
- **STATE-GATE-1 新增**：`card show <卡> [--evidence] [--log [--tail N]] [--diff [PATH]]`。这是 Auditor 取证的一等入口，用来替代大部分 senior-tool 例外。
**门禁与审计**
- `gate pack` → 保留。
- `escalate <gate>` → `gate escalate <gate> --reason … --evidence …`。
- `audit-findings <phase> [...]` → `gate finding <phase> [--id … --category … --evidence … | --regression PATH]`。
- **新增** `gate show <id>`：查看 gate 包、当前候选 SHA、有效裁决版本、缺少的证据。
- **新增** `gate reject <id> --reason`。
**角色与换班**
- `spawn super|leader|auditor` → `role spawn <角色> …`，留给 Super 和用户。
- `stop` → `role stop`。
- `resume <addr>` → `role resume <角色>`。
- `switch` → `role switch`。
- `rotate --self` 和 `rotate --target` → `role rotate self|<角色> [--prepare]`。
- `handover` → 内部命令，由 rotate 调用。
- `rotation-policy` 拆成三处：ruling、correction、constraint、rule-change → `rule add --kind …`；；scope → `rule scope --phase|--goal`；；error、incident、spot-check、audit → `role mark <角色> --kind error|incident|spot-check|audit --evidence …`；；verify 系列和 abort → 内部命令，或者作为 `role rotate --abort`。
- **ROLE-RULES-1 新增**：`rule [list]` 和 `rule show <编号>`：查看裁决账本；；`rule status [--role R]`：每个角色的 ruleVersion 和 rulingsVersion 回执，状态分已送、已标旧、未知。`status` 里也显示一行摘要。
**授权**
- `grant <卡|wave> host …` → `grant host <卡|wave> …`。
- `senior-tool [--retry ID] --file --lines … -- "cmd"` → `grant tool [--retry ID] --file … --lines … --reason … -- "cmd"`。
**活动记录与记忆**
- `hist` 的四种形态 → `log <角色|卡|地址> [--wave W] [--grep KW] [--since …]`，筛选条件可以组合，不再分模式。`hist` 保留为别名。
- `memory search`、`mem search` → `mem search`。
- `mem show` → 保留。
- `mem proposals list/approve/reject` → 保留，只给 Super 和用户看。
- `mem write/update/invalidate` → 内部命令。
**项目、Super 与运维**
- `up` → 保留。
- `up --project` → 只作别名，改用 `project up`。
- `project up` → 保留。
- `recover` → `project recover`，只读。
- `pause`、`pause --clear` → `project pause --reason`、`project unpause`。
- `super --terminal ADDR` → `up --adopt ADDR`。
- `super --close` → `down [--reason]`。
- `daemon`、`upgrade`、`doctor`、`lint` → 放到 `admin` 下，即 `admin daemon|upgrade|doctor|lint`。
- `layout get/adopt` → 内部命令。
**TODO-SLA-1 的落位**
- `todo [--owner] [--overdue] [--all] [--json]`、`todo show ID`、`todo add "<subject>" --owner X --due 2h [--kind K]`（没有 `--due` 就拒绝，Worker 不可用）、`todo done ID --reason`。
- TUI 用 `status --live`，首页读待办表。
- 卡里占位用的 `status --todo`、`status --todo-add`，改为上面这几条。
## 4. 对高级角色的影响
- **skill 要教的命令条数**：Worker 2 条；；Leader 8 条：`send`、`card start/show/resume/reassign`、`gate pack/escalate`、`todo`；；Auditor 7 条：`send`、`card show`、`gate show/pass/reject/finding`、`todo`；；Super 10 条。现行 skill 大约要教 25 种以上的形态。
- **对提示词长度的影响**（估算，未实测）：每个角色核心里的命令段从 15–20 行降到 5–8 行，每份核心少约 300–500 token。参数细节放到 `--help`，不进入提示词。
- **防止调用出错**：
  1. **按角色给帮助。** 托管会话里 `loom help` 只列出本角色可用的命令；`--help-all` 给人看。
  2. **被拒时给出改道提示。** 例如：“你是 Leader，不能直接跑测试；请用 `loom card start <卡> …` 交给 Worker”。退出码统一：2 表示用法错误，3 表示角色不允许，4 表示状态不允许。
  3. **写错时提示最接近的合法写法**（did-you-mean），并原样给出一条完整示例。
  4. **写命令只回一行回执**，形如 `OK todo t-42 owner=super due=2h`，便于模型确认，不必再读一次。
  5. **参数含义全局唯一**：同一个参数名在任何命令里含义都相同。例如 `--to` 现在既指 release 又指换班目标，要拆开：release 用 `--release`。
## 5. 迁移
1. **第 0 批**（与新命令同一个 release）：新旧并存，旧形态作为别名路由到同一处理函数，输出完全一致。
   - 在 TTY 下给人看一行 stderr 提示：“→ 新写法：…”。
   - 托管会话里不打印这行提示，免得正在跑的 pilot 的模型半路自行改写法。改为由 loomd 记录别名使用次数。
2. **第 1 批**：skill 换成新写法，同时升级 ruleVersion。按 ROLE-RULES 的版本机制，正在运行的角色会在下一次正常投递时收到新核心。旧写法仍然可用，pilot 不受影响。
3. **第 2 批**：所有 pilot 连续 7 天别名使用次数为 0，并且每个角色都至少完整换过一次班之后，把旧形态从帮助里隐藏。隐藏后仍然可用。
4. **第 3 批**：连续两个 release 使用次数为 0，才真正删除。`notifications`、`senior-tool`、`rotation-policy` 放在最后删。
- 另外两条保障：`admin lint` 扫描 skill、任务卡和脚本里的旧写法；`admin upgrade --check` 报告目标 release 删除了哪些仍在被使用的别名，有就拒绝升级。**pilot 运行期间永远不删别名。**
