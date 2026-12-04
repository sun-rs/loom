# agent-cli-render

独立的 Node.js ESM 命令清单、参数解析及 CLI 渲染库。需要 Node ≥24，运行时第三方依赖为零。通用接口从 `@loom/app-cli` 导入，当前 Loom 清单 `loomManifest` 从 `@loom/app-cli/loom-manifest` 导入。测试使用 `npm ci` 和 `npm test`。

## 当前命令

| 入口 | 处置与行为 |
| --- | --- |
| `help`、`--help`、`--help-advanced` | 保留。帮助和纠错建议从当前清单生成。 |
| `skill`、`--skill` | 保留。按 `--role`、`--topic` 浏览同一清单。支持 Markdown 和显式 JSON。 |
| `status` | 改接。`--project`、`--run` 可指定查询范围。默认摘要显示分类计数。`--section deliveries/todos/roles/roster` 支持 `--id` 和 `--offset/--limit`，`--view roster` 是名册查询的同义拼写。 |
| `todo`、`todo list`、`todo show <id>` | 改接。列表支持 `--owner`、`--overdue`、`--all` 和 `--offset/--limit`，可用 `--project`、`--run` 指定范围。 |
| `card start/show/check/handoff/report/accept` | 接入 Task、Dispatch 和 OA 卡。受理不明显示待核实。 |
| `send`、`ask`、`reply` | 同 Run 邮箱和问答，使用消息 ID 重试并查询投递证据。 |

| 后续命令或旧入口 | 处置 |
| --- | --- |
| `todo add/done`、`role show/spawn/stop`、`mem show` | 由后续卡接入对应端口与授权。 |
| `gate show/pack/pass/reject/escalate/finding`、`rule list/show/status/scope/add`、`log/hist`、`mem search/proposals`、投递诊断 | 后续分批改接。 |
| `status --live/--once/--cost/--all`、`--section accounts`、全局配额、`card resume/keep/release/reassign`、`worker resume`、`role resume/switch/rotate/mark`、`up/down`、`project …`、手工投递回执、旧恢复与换班入口 | 延后至相应能力和回执合同具备。 |
| `grant host/tool`、`admin upgrade/daemon`、`internal daemon/upgrade/layout`、个人 launcher、`accounts` 和 `admin accounts` | 舍弃旧运行态实现。 |
| `ls`、`notifications`、`memory search` 等旧兼容路由 | 舍弃旧输入和旧 JSON 分流。 |

## 命令接线

`@loom/app-cli/cli` 导出 `runCli(argv, ports?, terminals?, view?)` 和 `writeCli(argv, ports?, io?, view?)`。`runCli` 返回 `{ stdout, stderr, exitCode }`。`writeCli` 默认写入进程两条流，返回退出码。调用方注入 `ReadPorts` 并负责可信项目、Run 上下文和授权。帮助和技能索引可独立使用。列表端口接收原始十进制分页参数，省略 `offset` 表示从首项开始。

`status` 默认人读摘要控制在 1024 UTF-8 字节内，包含结尾换行。默认 JSON 每个分类给出 `count` 和至多 20 个 `ids`，有剩余时给出 `omitted`。状态明细和待办列表输出 `{ items, nextOffset? }`，单项待办输出 `{ id, text, state?, owner? }`。`skill --json` 输出角色分节、主题和命令索引。显式 JSON 只写一份以换行结尾的文档，stderr 为空。参数错误退出 2，查询失败或待办不存在退出 1。

卡命令端口由宿主传入 `{ card: app.cards(callerEvidence) }`，可和 `ReadPorts` 一同配置。`callerEvidence` 来自当前会话，`--project`、`--run` 只限定查询和操作范围。卡的 JSON 返回原卡路径、Task 和 Dispatch 状态、首检、交接和回执。`card check` 遇到待核实派发时退出 1。

| 命令 | 参数与行为 |
| --- | --- |
| `card start TASK` | 协调 Leader 提供 `--spec`、`--path`、`--cwd`、`--base` 和一个或多个 `--write-path`。路径使用规范绝对路径，基线使用完整提交 SHA。以同一 ID 和相同卡面重试可查询首次派发。 |
| `card show TASK` | 查看当前派发、首检、原卡和交接证据。 |
| `card check [TASK]` | Worker 首检，默认使用当前活跃派发，支持 `--dispatch` 钉住尝试。 |
| `card handoff [TASK]` | Worker 提供 `--dispatch`、`--wip`、`--passed`、`--pending` 及交接制品 `--path`。 |
| `card report TASK` | Worker 提供 `--dispatch` 和一个 `--receipt` 参数，保留 `DONE\|BLOCKED\|FAILED TASK`、一句结论、`Leftovers & deviations: …` 三行。 |
| `card accept TASK` | 原负责人验收已成功的当前结果。 |

邮件端口由宿主传入 `{ mail: app.mail(callerEvidence) }`。目标可用同 Run 的角色槽位 ID、`run:RUN` 或 `dispatch:DISPATCH`。发送者须是当前协调 Leader 或当前派发的 Worker。Worker 只能向自己卡的协调者或可通过同 Run 邮箱联系的卡负责人发问。

| 命令 | 参数与行为 |
| --- | --- |
| `send TARGET TEXT --id ID` | 登记普通消息。 |
| `ask TARGET TEXT --id ID [--wait-ms MS]` | 登记问题。超时结束本次等待，迟到的答复仍可进入 Worker 邮箱。 |
| `reply MESSAGE_ID TEXT --id ID` | 回复本人邮箱里的原消息。对问题提交正式答复，关联原消息的 `replyTo`。 |

重试沿用原 ID、目标和正文。人读和 JSON 均报告持久证据可证明的最高级别 `queued`、`accepted`、`consumed` 或 `turn completed`。JSON 包含 `id`、`runId`、`to`、`status`，回复另含 `replyTo`。等待结果在 `wait` 中，超时以 `timedOut: true` 表示问答命令已登记且本次等待结束，退出 0。答复由自动通道或其他等待者取走时，`wait.deliveryStatus` 保留其交付状态。

## 清单格式

清单是 JSON 兼容对象 `{ program, roles, commands }`。字段名区分大小写。命令、别名、角色、主题和长选项使用小写连字符命名。根条目使用空数组 `path: []`，每个多级命令的父路径都有自己的条目。

| 命令字段 | 类型与语义 |
| --- | --- |
| `path` | 必填。规范路径的 token 数组，例如 `["card", "show"]`。 |
| `summary` | 必填。单行说明，用于帮助与 skill 索引。 |
| `aliases` | 可选。每项含非空 `path`、可选 `target` 路径、`discoverability` 与 `rewrite`。默认指向声明该别名的命令，可链到另一别名。按最长前缀匹配。 |
| `aliases[].rewrite` | 可选。`prepend` 在参数前插入 token，`rename` 把旧长选项名映射为新名，`drop` 删除列出的裸长开关。三者按别名链执行。长选项重命名保留内联值与分开的值，参数终止符之后的内容保持原样。 |
| `roles` | 可选。帮助、匹配提示和 skill 索引的展示角色。省略时对所有角色可见。身份与业务权限由接入方校验。 |
| `discoverability` | `public`（默认）、`advanced`、`internal`。别名默认 `advanced`。 |
| `effect` | `read`（默认）、`write`、`dangerous`。模糊纠错排除 `dangerous` 与 `internal` 项。 |
| `params` | 位置参数列表。每项有 `name`、`summary`，可选 `required`、`rest`、`values`、`format`。必填在前，`rest` 仅可用于末项，返回数组。其他参数返回字符串。 |
| `options` | 路由内选项列表。每项有 `name`、`type`（`string` 或 `boolean`）、`summary`，可选 `short`、`required`、`advanced`。`valueName`、`multiple`、`values`、`format` 用于字符串选项。 |
| `conditions` | 每项有 `kind` 和 `options`（去掉 `--` 的选项名列表）。`exclusive` 至多一项，`one-of` 恰好一项，`requires` 要求全部，`forbids` 排除每项。可用 `when: { option, equals? }` 限定触发条件，后两种必填。省略 `equals` 时以选项出现为条件。可加 `rule` 引用错误规则。 |
| `examples` | 每项有相对本路径的 `args`，可选 `summary`、`advanced`。首个可见示例用于纠错，优先放参数最少的成功调用。 |
| `output` | `{ human, json? }`。两者都是接入方的渲染或契约标识。默认 `{ human: "text" }`。声明 `json` 即允许显式 `--json` 成功输出，并允许条件引用 `json`。 |
| `errorRules` | 以规则名为键，每项含 `message`，可选 `code`、`exitCode`。可覆盖解析规则或由条件引用。它提供诊断元数据，既有机器错误文档由调用方传入。 |
| `skillTopics` | 可选。该命令归属的主题名列表。 |
| `dispatch` | 可选。调用方使用的路由标识，默认可用规范路径作为分派键。分组带 `dispatch` 时允许执行分组自身。 |
| `subcommandsOnly` | 可选。将第一个未匹配的位置词识别为分组内的未知动作。分组无 `dispatch` 时要求选择一个子命令。 |

`values` 是字符串枚举。`format` 支持 `absolute-path`、`positive-integer`、`nonblank`。模块保留原始字符串值。内置帮助接受 `help [path]`、`-h`、`--help`、`--help-all`、`--help-advanced`。两种高级拼写与 `--help --all` 都扩展当前角色的视图。内部条目由调用方注入 `includeInternal: true` 后展示。普通调用里的 `--all` 由当前路由自行声明。

内置解析规则为 `unknown-command`、`unknown-option`、`missing-command`、`missing-parameter`、`extra-parameter`、`missing-option`、`invalid-option`、`invalid-value`、`condition`、`hidden-help`、`invalid-help`、`unsupported-output`。默认解析错误码为 `invalid-arguments`、退出码为 2。位置参数终止符后的 `--json` 是正文。字符串选项可用 `--option=--json` 传入同名值，独立布尔开关 `--json` 才选择机器输出。

## 公共接口

| 签名 | 结果与错误 |
| --- | --- |
| `validateManifest(value)` | 合格时返回 `true`。结构、重复路径、路径碰撞、别名目标或环、未知字段和无效条件引用抛 `TypeError`，消息含对应条目。 |
| `loadManifest(source)` | 接受对象或 JSON 字符串，校验并返回深度冻结的副本。非法 JSON 抛 `SyntaxError`，不合规清单抛 `TypeError`。 |
| `parseInvocation(manifest, argv, view?)` | 用已加载清单解析不含程序名的 argv。返回 `kind: "command" \| "help" \| "error"`、`entry`、`view`、`mode`、参数重写后的 `args` 和匹配的 `aliases`。成功命令有 `values`、`params`、`positionals`。错误有 `error: { code, message, rule }`、`exitCode`，可能有 `suggestion` 或 `optionSuggestion`。argv 实参类型错误抛 `TypeError`。 |
| `renderHelp(manifest, path?, view?, terminal?)` | 返回带结尾换行的帮助字符串。path 是规范 token 路径，默认根。未知或不可见路径抛 `RangeError`。别名先经 `parseInvocation` 取 `entry.path`。 |
| `renderSkillIndex(manifest, { role?, topic?, all? }?)` | 返回按角色、主题渲染的 Markdown。省略角色遍历清单中的角色，未知角色抛 `RangeError`。索引供按需读取。 |
| `renderList({ title?, columns, rows, empty? }, terminal?)` | 返回人读表格。列数不足时改用带字段名的列表，每行按显示列数折行。非空字符串列名与等长数组行是必填，形状错误抛 `TypeError`。 |
| `renderOutput(manifest, invocation, result?, terminals?)` | 返回 `{ stdout, stderr, exitCode }`，供外层统一写流。人读成功从 `result.human` 接收文本或列表，`warnings` 是可选的人读警告数组，`error: { message }` 是可选运行时错误。调用方可传 `exitCode`（0–255），解析错误优先用解析退出码。 |
| `displayWidth(text)` | 返回显示列数，忽略 ANSI 控制序列。 |
| `wrapText(text, width)` | 返回折行后的纯文本行数组。宽度必须为正安全整数。极窄时用省略号表示单个无法容纳的宽字形。 |

`view` 为 `{ role?, all?, includeInternal? }`。`terminal` 为 `{ width?, columns?, isTTY?, env?: { NO_COLOR?, TERM? } }`。`terminals` 为 `{ stdout?: terminal, stderr?: terminal }`。显式 `width` 优先，TTY 再使用有效的 `columns`，其余采用 80 列。TTY 着色受注入的 `NO_COLOR`（含空值）和 `TERM=dumb` 控制。非法显式宽度抛 `RangeError`。

机器模式要求传入 `result.jsonDocument`，类型为原始字符串或 UTF-8 `Buffer`。内容必须是单份完整 JSON，保留原字节、所有字段、顺序、空白与尾部换行。非法 JSON 抛 `SyntaxError`，错误类型或无效 UTF-8 抛 `TypeError`。该模式的 stderr 恒为空。人读错误由清单生成多行诊断、用法和可见例子，输出到 stderr。全部接口同步、无写流副作用，也不要求存储、时钟、进程、真实环境或服务注入。

## 接入步骤

1. 在外层读取角色与两个流的终端设置，调用 `parseInvocation`。处理帮助和参数错误后再决定是否调用现有 handler。
2. 按 `entry.path` 或 `entry.dispatch` 分派。路由粒度、运行时约束与现有授权由接入层和 daemon 处理。保留原 argv 以选择兼容命令的旧机器 DTO。
3. 把人读 DTO 转成 `renderOutput` 接受的文本或列表。显式 JSON 分支仍由兼容生产者提供原序列化文档和退出码。为解析失败使用原 JSON 错误构造器，避免把新的人读纠错写进旧机器字段。
4. 将返回的 stdout、stderr 和退出码交给 CLI 边缘写出。迁移隐式 JSON 消费者到显式开关后，再切换相应默认输出。
5. 按需调用 `renderSkillIndex` 生成使用者索引；运行时角色 core 和 module 注入继续由原调用方处理。集成时按固定样本复核每条显示、路由和显式 JSON 协议。

## 原 Loom 清单迁移台账

本节记录原始迁移对照。源码台账固定于 `2ca40899ec5c471f890d75d206f299714495afe2`。运行态调用和测试来源见 [来源与许可](PROVENANCE.md)。本表以固定版审查 `commands.json` 的 302 行为序，文件 SHA-256 为 `aae34e2c7093e96ebdffbf51432ed46da644c12f83b2aee66edc3724906b84c9`。顶层帮助 61 条公开用法（含 `status --live`）和 29 条展示别名已逐行标记，其余 212 条也逐行列出。

已入清单 168 条，暂不迁移 18 条，内部入口 27 条，兼容别名 89 条。

| 行 | 旧命令或分支 | 顶层展示 | 状态 | 清单位置与组装说明 |
| ---: | --- | :---: | --- | --- |
| 1 | `(root)` | — | 已入清单 | `(root)`，独立条目。 |
| 2 | `help` | — | 已入清单 | 解析器内置帮助入口。 |
| 3 | `up` | 是 | 已入清单 | `up`，独立条目。 |
| 4 | `down` | 是 | 已入清单 | `down`，独立条目。 |
| 5 | `status` | 是 | 已入清单 | `status`，独立条目。snapshot、live、cost 共用条目。 |
| 6 | `status --live` | 是 | 已入清单 | `status`，`--live` 选项分支。交互由原 TUI handler 分派。 |
| 7 | `send` | 是 | 已入清单 | `send`，独立条目。 |
| 8 | `todo` | 是 | 已入清单 | `todo`，独立条目。 |
| 9 | `todo show` | 是 | 已入清单 | `todo show`，独立条目。 |
| 10 | `todo add` | 是 | 已入清单 | `todo add`，独立条目。 |
| 11 | `todo done` | 是 | 已入清单 | `todo done`，独立条目。 |
| 12 | `card check` | 是 | 已入清单 | `card check`，独立条目。 |
| 13 | `card handoff` | 是 | 已入清单 | `card handoff`，独立条目。 |
| 14 | `card start` | 是 | 已入清单 | `card start`，独立条目。 |
| 15 | `card show` | 是 | 已入清单 | `card show`，独立条目。 |
| 16 | `card resume` | 是 | 已入清单 | `card resume`，独立条目。 |
| 17 | `card keep` | 是 | 已入清单 | `card keep`，独立条目。 |
| 18 | `card release` | 是 | 已入清单 | `card release`，独立条目。 |
| 19 | `card reassign` | 是 | 已入清单 | `card reassign`，独立条目。 |
| 20 | `gate show` | 是 | 已入清单 | `gate show`，独立条目。 |
| 21 | `gate pack` | 是 | 已入清单 | `gate pack`，独立条目。 |
| 22 | `gate escalate` | 是 | 已入清单 | `gate escalate`，独立条目。 |
| 23 | `gate pass` | 是 | 已入清单 | `gate pass`，独立条目。 |
| 24 | `gate reject` | 是 | 已入清单 | `gate reject`，独立条目。 |
| 25 | `gate finding` | 是 | 已入清单 | `gate finding`，独立条目。 |
| 26 | `role show` | 是 | 已入清单 | `role show`，独立条目。 |
| 27 | `role spawn` | 是 | 已入清单 | `role spawn`，独立条目。 |
| 28 | `role stop` | 是 | 已入清单 | `role stop`，独立条目。 |
| 29 | `role resume` | 是 | 已入清单 | `role resume`，独立条目。 |
| 30 | `role switch` | 是 | 已入清单 | `role switch`，独立条目。 |
| 31 | `role rotate` | 是 | 已入清单 | `role rotate`，独立条目。 |
| 32 | `role mark` | 是 | 已入清单 | `role mark`，独立条目。 |
| 33 | `rule` | 是 | 已入清单 | `rule`，独立条目。 |
| 34 | `rule show` | 是 | 已入清单 | `rule show`，独立条目。 |
| 35 | `rule status` | 是 | 已入清单 | `rule status`，独立条目。 |
| 36 | `rule scope` | 是 | 已入清单 | `rule scope`，独立条目。 |
| 37 | `rule add` | 是 | 已入清单 | `rule add`，独立条目。 |
| 38 | `grant host` | 是 | 已入清单 | `grant host`，独立条目。 |
| 39 | `grant tool` | 是 | 已入清单 | `grant tool`，独立条目。 |
| 40 | `log` | 是 | 已入清单 | `log`，独立条目。 |
| 41 | `mem search` | 是 | 已入清单 | `mem search`，独立条目。 |
| 42 | `mem show` | 是 | 已入清单 | `mem show`，独立条目。 |
| 43 | `mem proposals` | 是 | 已入清单 | `mem proposals`，独立条目。 |
| 44 | `project up` | 是 | 已入清单 | `project up`，独立条目。 |
| 45 | `project recover` | 是 | 已入清单 | `project recover`，独立条目。 |
| 46 | `project pause` | 是 | 已入清单 | `project pause`，独立条目。 |
| 47 | `project unpause` | 是 | 已入清单 | `project unpause`，独立条目。 |
| 48 | `admin accounts` | 是 | 已入清单 | `admin accounts`，独立条目。人读数据用列表；旧账号数据生产方继续负责脱敏。 |
| 49 | `admin accounts add codex` | 是 | 已入清单 | `admin accounts add codex`，独立条目。 |
| 50 | `admin accounts remove codex` | 是 | 已入清单 | `admin accounts remove codex`，独立条目。 |
| 51 | `admin accounts switch agy` | 是 | 已入清单 | `admin accounts switch agy`，独立条目。 |
| 52 | `admin accounts switch codex` | 是 | 已入清单 | `admin accounts switch codex`，独立条目。 |
| 53 | `admin accounts codex reset-card consume` | 是 | 已入清单 | `admin accounts codex reset-card consume`，独立条目。 |
| 54 | `admin accounts codex magpie import` | 是 | 已入清单 | `admin accounts codex magpie import`，独立条目。 |
| 55 | `admin accounts codex magpie reconcile` | 是 | 已入清单 | `admin accounts codex magpie reconcile`，独立条目。 |
| 56 | `admin accounts codex magpie export` | 是 | 已入清单 | `admin accounts codex magpie export`，独立条目。 |
| 57 | `admin accounts codex magpie ack` | 是 | 已入清单 | `admin accounts codex magpie ack`，独立条目。 |
| 58 | `admin accounts codex reset-card history` | 是 | 已入清单 | `admin accounts codex reset-card history`，独立条目。 |
| 59 | `admin daemon` | 是 | 已入清单 | `admin daemon`，独立条目。 |
| 60 | `admin delivery` | 是 | 已入清单 | `admin delivery`，独立条目。 |
| 61 | `admin doctor` | 是 | 已入清单 | `admin doctor`，独立条目。 |
| 62 | `admin lint` | 是 | 已入清单 | `admin lint`，独立条目。 |
| 63 | `admin upgrade` | 是 | 已入清单 | `admin upgrade`，独立条目。 |
| 64 | `card` | — | 已入清单 | `card`，独立条目。 |
| 65 | `gate` | — | 已入清单 | `gate`，独立条目。 |
| 66 | `role` | — | 已入清单 | `role`，独立条目。 |
| 67 | `grant` | — | 已入清单 | `grant`，独立条目。 |
| 68 | `mem` | — | 已入清单 | `mem`，独立条目。 |
| 69 | `project` | — | 已入清单 | `project`，独立条目。 |
| 70 | `admin` | — | 已入清单 | `admin`，独立条目。 |
| 71 | `status --all` | — | 已入清单 | `status`，`--all` 选项分支。 |
| 72 | `status --cost` | — | 已入清单 | `status`，`--cost` 选项分支。 |
| 73 | `status --section deliveries` | — | 已入清单 | `status`，`--section` 选项分支。 |
| 74 | `status --section todos` | — | 已入清单 | `status`，`--section` 选项分支。 |
| 75 | `status --section roles` | — | 已入清单 | `status`，`--section` 选项分支。 |
| 76 | `status --section accounts` | — | 已入清单 | `status`，`--section` 选项分支。 |
| 77 | `status --live --once` | — | 已入清单 | `status`，`--live`、`--once` 选项分支。单次绘制仍由原 TUI handler 执行。 |
| 78 | `up --adopt` | — | 已入清单 | `up`，`--adopt` 选项分支。 |
| 79 | `up --resume` | — | 已入清单 | `up`，`--resume` 选项分支。 |
| 80 | `up --fresh` | — | 已入清单 | `up`，`--fresh` 选项分支。 |
| 81 | `todo list` | — | 已入清单 | `todo list`，独立条目。 |
| 82 | `card resume --tier` | — | 已入清单 | `card resume`，`--tier` 选项分支。 |
| 83 | `card show --evidence` | — | 已入清单 | `card show`，`--evidence` 选项分支。 |
| 84 | `card show --log` | — | 已入清单 | `card show`，`--log` 选项分支。 |
| 85 | `card show --diff` | — | 已入清单 | `card show`，`--diff` 选项分支。可选文件与 diff 内容交由原卡证据适配器。 |
| 86 | `gate pack --reuse` | — | 已入清单 | `gate pack`，`--reuse` 选项分支。 |
| 87 | `gate finding --id` | — | 已入清单 | `gate finding`，`--id` 选项分支。 |
| 88 | `gate finding --regression` | — | 已入清单 | `gate finding`，`--regression` 选项分支。 |
| 89 | `role spawn --resume-session` | — | 已入清单 | `role spawn`，`--resume-session` 选项分支。 |
| 90 | `role rotate self` | — | 已入清单 | `role rotate`，位置参数分支。 |
| 91 | `role rotate --prepare` | — | 已入清单 | `role rotate`，`--prepare` 选项分支。 |
| 92 | `role rotate --abort` | — | 已入清单 | `role rotate`，`--abort` 选项分支。 |
| 93 | `role mark --kind error` | — | 已入清单 | `role mark`，`--kind` 选项分支。 |
| 94 | `role mark --kind incident` | — | 已入清单 | `role mark`，`--kind` 选项分支。 |
| 95 | `role mark --kind spot-check` | — | 已入清单 | `role mark`，`--kind` 选项分支。 |
| 96 | `role mark --kind audit` | — | 已入清单 | `role mark`，`--kind` 选项分支。 |
| 97 | `rule list` | — | 已入清单 | `rule list`，独立条目。 |
| 98 | `rule add --kind ruling` | — | 已入清单 | `rule add`，`--kind` 选项分支。 |
| 99 | `rule add --kind correction` | — | 已入清单 | `rule add`，`--kind` 选项分支。 |
| 100 | `rule add --kind constraint` | — | 已入清单 | `rule add`，`--kind` 选项分支。 |
| 101 | `rule add --kind rule-change` | — | 已入清单 | `rule add`，`--kind` 选项分支。 |
| 102 | `rule scope --phase` | — | 已入清单 | `rule scope`，`--phase` 选项分支。 |
| 103 | `rule scope --goal` | — | 已入清单 | `rule scope`，`--goal` 选项分支。 |
| 104 | `grant host --standing` | — | 已入清单 | `grant host`，`--standing` 选项分支。 |
| 105 | `grant host --revoke` | — | 已入清单 | `grant host`，`--revoke` 选项分支。 |
| 106 | `grant host --request` | — | 已入清单 | `grant host`，`--request` 选项分支。 |
| 107 | `grant host --unconfined` | — | 已入清单 | `grant host`，`--unconfined` 选项分支。 |
| 108 | `grant tool --retry` | — | 已入清单 | `grant tool`，`--retry` 选项分支。 |
| 109 | `log --wave` | — | 已入清单 | `log`，`--wave` 选项分支。 |
| 110 | `log --grep` | — | 已入清单 | `log`，`--grep` 选项分支。 |
| 111 | `log --level L1` | — | 已入清单 | `log`，`--level` 选项分支。 |
| 112 | `log --level L2` | — | 已入清单 | `log`，`--level` 选项分支。 |
| 113 | `mem proposals list` | — | 已入清单 | `mem proposals list`，独立条目。 |
| 114 | `mem proposals approve` | — | 已入清单 | `mem proposals approve`，独立条目。 |
| 115 | `mem proposals reject` | — | 已入清单 | `mem proposals reject`，独立条目。 |
| 116 | `project recover --all-projects` | — | 已入清单 | `project recover`，`--all-projects` 选项分支。 |
| 117 | `admin accounts refresh` | — | 已入清单 | `admin accounts refresh`，独立条目。 |
| 118 | `admin accounts list` | — | 已入清单 | `admin accounts list`，独立条目。 |
| 119 | `admin accounts list codex` | — | 已入清单 | `admin accounts list codex`，独立条目。 |
| 120 | `admin accounts add` | — | 已入清单 | `admin accounts add`，独立条目。 |
| 121 | `admin accounts remove` | — | 已入清单 | `admin accounts remove`，独立条目。 |
| 122 | `admin accounts switch` | — | 已入清单 | `admin accounts switch`，独立条目。支持的 provider 各有叶子声明。 |
| 123 | `admin accounts switch claude` | — | 暂不迁移 | 固定版后端无成功路由，待账号模块确认是否启用。 |
| 124 | `admin accounts codex` | — | 已入清单 | `admin accounts codex`，独立条目。 |
| 125 | `admin accounts codex reset-card` | — | 已入清单 | `admin accounts codex reset-card`，独立条目。 |
| 126 | `admin accounts codex magpie` | — | 已入清单 | `admin accounts codex magpie`，独立条目。 |
| 127 | `admin daemon start` | — | 已入清单 | `admin daemon start`，独立条目。 |
| 128 | `admin daemon stop` | — | 已入清单 | `admin daemon stop`，独立条目。 |
| 129 | `admin daemon restart` | — | 已入清单 | `admin daemon restart`，独立条目。 |
| 130 | `admin daemon status` | — | 已入清单 | `admin daemon status`，独立条目。 |
| 131 | `admin delivery mark-delivered` | — | 已入清单 | `admin delivery mark-delivered`，独立条目。 |
| 132 | `admin delivery cancel` | — | 已入清单 | `admin delivery cancel`，独立条目。 |
| 133 | `admin delivery release` | — | 已入清单 | `admin delivery release`，独立条目。 |
| 134 | `admin delivery check` | — | 已入清单 | `admin delivery check`，独立条目。 |
| 135 | `admin doctor fix` | — | 已入清单 | `admin doctor fix`，独立条目。 |
| 136 | `admin doctor --prompts` | — | 已入清单 | `admin doctor`，`--prompts` 选项分支。 |
| 137 | `admin lint --source-only` | — | 已入清单 | `admin lint`，`--source-only` 选项分支。 |
| 138 | `admin upgrade --release` | — | 已入清单 | `admin upgrade`，`--release` 选项分支。 |
| 139 | `admin upgrade --release --check` | — | 已入清单 | `admin upgrade`，`--release`、`--check` 选项分支。 |
| 140 | `admin upgrade --rollback` | — | 已入清单 | `admin upgrade`，`--rollback` 选项分支。 |
| 141 | `admin upgrade --status` | — | 已入清单 | `admin upgrade`，`--status` 选项分支。 |
| 142 | `admin upgrade --post-check` | — | 已入清单 | `admin upgrade`，`--post-check` 选项分支。 |
| 143 | `send --mode queue` | — | 已入清单 | `send`，`--mode` 选项分支。 |
| 144 | `send --mode steer` | — | 已入清单 | `send`，`--mode` 选项分支。 |
| 145 | `send --mode interrupt` | — | 已入清单 | `send`，`--mode` 选项分支。 |
| 146 | `send --expect-reply` | — | 已入清单 | `send`，`--expect-reply` 选项分支。 |
| 147 | `send --wait` | — | 已入清单 | `send`，`--wait` 选项分支。 |
| 148 | `send --next-card` | — | 已入清单 | `send`，`--next-card` 选项分支。 |
| 149 | `internal` | — | 内部入口 | `internal`，独立条目。 |
| 150 | `internal notifications` | — | 内部入口 | `internal notifications`，独立条目。 |
| 151 | `internal notifications --take` | — | 内部入口 | `internal notifications`，`--take` 选项分支。 |
| 152 | `internal layout` | — | 内部入口 | `internal layout`，独立条目。 |
| 153 | `internal layout get` | — | 内部入口 | `internal layout get`，独立条目。 |
| 154 | `internal layout adopt` | — | 内部入口 | `internal layout adopt`，独立条目。 |
| 155 | `internal handover` | — | 内部入口 | `internal handover`，独立条目。 |
| 156 | `internal handover leader` | — | 内部入口 | `internal handover leader`，独立条目。 |
| 157 | `internal handover auditor` | — | 内部入口 | `internal handover auditor`，独立条目。 |
| 158 | `internal handover super` | — | 内部入口 | `internal handover super`，独立条目。 |
| 159 | `internal rotation-policy` | — | 内部入口 | `internal rotation-policy`，独立条目。 |
| 160 | `internal rotation-policy verify` | — | 内部入口 | `internal rotation-policy verify`，独立条目。 |
| 161 | `internal rotation-policy verify-note` | — | 内部入口 | `internal rotation-policy verify-note`，独立条目。 |
| 162 | `internal rotation-policy verify-decision` | — | 内部入口 | `internal rotation-policy verify-decision`，独立条目。 |
| 163 | `internal rotation-policy abort` | — | 内部入口 | `internal rotation-policy abort`，独立条目。 |
| 164 | `internal rotation-policy profile` | — | 内部入口 | `internal rotation-policy profile`，独立条目。 |
| 165 | `internal mem` | — | 内部入口 | `internal mem`，独立条目。 |
| 166 | `internal mem write` | — | 内部入口 | `internal mem write`，独立条目。 |
| 167 | `internal mem update` | — | 内部入口 | `internal mem update`，独立条目。 |
| 168 | `internal mem invalidate` | — | 内部入口 | `internal mem invalidate`，独立条目。 |
| 169 | `internal daemon` | — | 内部入口 | `internal daemon`，独立条目。 |
| 170 | `internal daemon start` | — | 内部入口 | `internal daemon start`，独立条目。 |
| 171 | `internal daemon start --foreground` | — | 内部入口 | `internal daemon start`，`--foreground` 选项分支。 |
| 172 | `internal upgrade` | — | 内部入口 | `internal upgrade`，独立条目。 |
| 173 | `internal upgrade --holder` | — | 内部入口 | `internal upgrade`，`--holder` 选项分支。 |
| 174 | `notifications` | 是 | 兼容别名 | `todo`，最长别名前缀。旧 JSON 仍由通知账本生产者返回字节。 |
| 175 | `tui` | 是 | 兼容别名 | `status`，声明参数重写。 |
| 176 | `ls` | 是 | 兼容别名 | `status`，最长别名前缀。旧 JSON 仍由 ls DTO 生产者返回字节。 |
| 177 | `cost` | 是 | 兼容别名 | `status`，声明参数重写。 |
| 178 | `accounts` | 是 | 兼容别名 | `admin accounts`，最长别名前缀。 |
| 179 | `spawn` | 是 | 暂不迁移 | 目标 `card start`。无单一规范目标，原适配器按角色分流。显式且可确定的角色入口见下表。 |
| 180 | `assign` | 是 | 兼容别名 | `card resume`，声明参数重写。 |
| 181 | `keep` | 是 | 兼容别名 | `card keep`，最长别名前缀。 |
| 182 | `release` | 是 | 兼容别名 | `card release`，最长别名前缀。 |
| 183 | `worker-check` | 是 | 兼容别名 | `card check`，最长别名前缀。 |
| 184 | `worker-handoff` | 是 | 兼容别名 | `card handoff`，最长别名前缀。 |
| 185 | `state` | 是 | 兼容别名 | `card show`，最长别名前缀。 |
| 186 | `escalate` | 是 | 兼容别名 | `gate escalate`，最长别名前缀。 |
| 187 | `audit-findings` | 是 | 兼容别名 | `gate finding`，最长别名前缀。 |
| 188 | `stop` | 是 | 兼容别名 | `role stop`，最长别名前缀。 |
| 189 | `resume` | 是 | 兼容别名 | `role resume`，最长别名前缀。 |
| 190 | `switch` | 是 | 兼容别名 | `role switch`，最长别名前缀。 |
| 191 | `rotate` | 是 | 兼容别名 | `role rotate`，最长别名前缀。 |
| 192 | `handover` | — | 兼容别名 | `internal handover`，最长别名前缀。 |
| 193 | `rotation-policy` | 是 | 暂不迁移 | 目标 `rule add`。旧首位置为多态分流，由明确的子路由承接。 |
| 194 | `senior-tool` | 是 | 兼容别名 | `grant tool`，最长别名前缀。 |
| 195 | `hist` | 是 | 兼容别名 | `log`，最长别名前缀。 |
| 196 | `memory` | 是 | 暂不迁移 | 目标 `mem search`。旧裸入口和 search 的现场分派需组装适配。 |
| 197 | `recover` | 是 | 兼容别名 | `project recover`，最长别名前缀。 |
| 198 | `pause` | 是 | 兼容别名 | `project pause`，最长别名前缀。 |
| 199 | `super` | 是 | 暂不迁移 | 目标 `down`。裸入口的现场语义保留在原适配器，显式 --terminal/--close 已列。 |
| 200 | `daemon` | 是 | 兼容别名 | `admin daemon`，最长别名前缀。 |
| 201 | `upgrade` | 是 | 兼容别名 | `admin upgrade`，声明参数重写。 |
| 202 | `doctor` | 是 | 兼容别名 | `admin doctor`，最长别名前缀。 |
| 203 | `lint` | 是 | 兼容别名 | `admin lint`，最长别名前缀。 |
| 204 | `layout` | — | 兼容别名 | `internal layout`，最长别名前缀。 |
| 205 | `up --project` | — | 兼容别名 | `project up`，最长别名前缀。 |
| 206 | `grant task host` | — | 暂不迁移 | 目标 `grant host`。旧目标位于动词之前，保留原 host grant 参数提取。 |
| 207 | `mem write` | — | 兼容别名 | `internal mem write`，最长别名前缀。 |
| 208 | `mem update` | — | 兼容别名 | `internal mem update`，最长别名前缀。 |
| 209 | `mem invalidate` | — | 兼容别名 | `internal mem invalidate`，最长别名前缀。 |
| 210 | `spawn worker` | — | 暂不迁移 | 目标 `card start`。旧 --task、wave 与 prompt 转换保留在 launch 适配器。 |
| 211 | `spawn leader` | — | 兼容别名 | `role spawn`，声明参数重写。 |
| 212 | `state worker` | — | 兼容别名 | `role show`，声明参数重写。 |
| 213 | `resume --tier` | — | 暂不迁移 | 目标 `card resume`。旗标决定目标族且带值，保留旧分流适配器。 |
| 214 | `worker-handoff TASK` | — | 暂不迁移 | 目标 `card reassign`。旧首位置决定原卡交接或 Leader 重派，由原适配器区分。 |
| 215 | `pause --clear` | — | 兼容别名 | `project unpause`，最长别名前缀。 |
| 216 | `super --terminal` | — | 兼容别名 | `up`，声明参数重写。 |
| 217 | `super --close` | — | 兼容别名 | `down`，最长别名前缀。 |
| 218 | `daemon start --foreground` | — | 兼容别名 | `internal daemon start`，声明参数重写。 |
| 219 | `upgrade --holder` | — | 暂不迁移 | 目标 `internal upgrade`。holder 与目标选项共同决定内部路由，保留升级适配器。 |
| 220 | `notifications --take` | — | 兼容别名 | `internal notifications`，声明参数重写。 |
| 221 | `notifications --peek` | — | 兼容别名 | `todo`，最长别名前缀。旧账本 JSON 仍由通知生产者返回字节。 |
| 222 | `notifications --history` | — | 兼容别名 | `todo`，声明参数重写。旧账本 JSON 仍由通知生产者返回字节。 |
| 223 | `notifications --gate-complete` | — | 兼容别名 | `gate pass`，最长别名前缀。 |
| 224 | `notifications --resolve-decision` | — | 兼容别名 | `todo done`，最长别名前缀。 |
| 225 | `notifications --complete` | — | 暂不迁移 | 目标 `todo add`。旧 phase 完成回执与普通待办形状不同，由通知生产者转换。 |
| 226 | `notifications --needs-decision` | — | 暂不迁移 | 目标 `todo add`。旧 decision 回执与普通待办形状不同，由通知生产者转换。 |
| 227 | `notifications --audit-escalation` | — | 暂不迁移 | 目标 `todo add`。须与旧 decision 标志组合，保留通知生产者。 |
| 228 | `rotation-policy scope` | — | 兼容别名 | `rule scope`，最长别名前缀。 |
| 229 | `rotation-policy verify` | — | 兼容别名 | `internal rotation-policy verify`，最长别名前缀。 |
| 230 | `rotation-policy verify-note` | — | 兼容别名 | `internal rotation-policy verify-note`，最长别名前缀。 |
| 231 | `rotation-policy verify-decision` | — | 兼容别名 | `internal rotation-policy verify-decision`，最长别名前缀。 |
| 232 | `rotation-policy abort` | — | 兼容别名 | `internal rotation-policy abort`，最长别名前缀。 |
| 233 | `rotation-policy profile` | — | 兼容别名 | `internal rotation-policy profile`，最长别名前缀。 |
| 234 | `rotation-policy error` | — | 暂不迁移 | 目标 `role mark`。旧 --target 需提取成位置参数，由 policy 适配器转换。 |
| 235 | `rotation-policy incident` | — | 暂不迁移 | 目标 `role mark`。旧 --target 需提取成位置参数，由 policy 适配器转换。 |
| 236 | `rotation-policy spot-check` | — | 暂不迁移 | 目标 `role mark`。旧 --target 需提取成位置参数，由 policy 适配器转换。 |
| 237 | `rotation-policy audit` | — | 暂不迁移 | 目标 `role mark`。旧 --target 需提取成位置参数，由 policy 适配器转换。 |
| 238 | `rotation-policy ruling` | — | 兼容别名 | `rule add`，声明参数重写。 |
| 239 | `rotation-policy correction` | — | 兼容别名 | `rule add`，声明参数重写。 |
| 240 | `rotation-policy constraint` | — | 兼容别名 | `rule add`，声明参数重写。 |
| 241 | `rotation-policy rule-change` | — | 兼容别名 | `rule add`，声明参数重写。 |
| 242 | `layout get` | — | 兼容别名 | `internal layout get`，最长别名前缀。 |
| 243 | `layout adopt` | — | 兼容别名 | `internal layout adopt`，最长别名前缀。 |
| 244 | `memory search` | — | 兼容别名 | `mem search`，最长别名前缀。受管会话与本地旧生产者由接入方选择。 |
| 245 | `accounts list` | — | 兼容别名 | `admin accounts list`，最长别名前缀。 |
| 246 | `accounts list codex` | — | 兼容别名 | `admin accounts list codex`，最长别名前缀。 |
| 247 | `accounts add codex` | — | 兼容别名 | `admin accounts add codex`，最长别名前缀。 |
| 248 | `accounts remove codex` | — | 兼容别名 | `admin accounts remove codex`，最长别名前缀。 |
| 249 | `accounts switch agy` | — | 兼容别名 | `admin accounts switch agy`，最长别名前缀。 |
| 250 | `accounts switch codex` | — | 兼容别名 | `admin accounts switch codex`，最长别名前缀。 |
| 251 | `accounts switch claude` | — | 兼容别名 | `admin accounts switch`，最长别名前缀。 |
| 252 | `accounts codex reset-card consume` | — | 兼容别名 | `admin accounts codex reset-card consume`，最长别名前缀。 |
| 253 | `accounts codex reset-card history` | — | 兼容别名 | `admin accounts codex reset-card history`，最长别名前缀。 |
| 254 | `accounts codex magpie import` | — | 兼容别名 | `admin accounts codex magpie import`，最长别名前缀。 |
| 255 | `accounts codex magpie reconcile` | — | 兼容别名 | `admin accounts codex magpie reconcile`，最长别名前缀。 |
| 256 | `accounts codex magpie export` | — | 兼容别名 | `admin accounts codex magpie export`，最长别名前缀。 |
| 257 | `accounts codex magpie ack` | — | 兼容别名 | `admin accounts codex magpie ack`，最长别名前缀。 |
| 258 | `daemon start` | — | 兼容别名 | `admin daemon start`，最长别名前缀。 |
| 259 | `daemon stop` | — | 兼容别名 | `admin daemon stop`，最长别名前缀。 |
| 260 | `daemon restart` | — | 兼容别名 | `admin daemon restart`，最长别名前缀。 |
| 261 | `daemon status` | — | 兼容别名 | `admin daemon status`，最长别名前缀。 |
| 262 | `upgrade --status` | — | 兼容别名 | `admin upgrade`，声明参数重写。 |
| 263 | `upgrade --post-check` | — | 兼容别名 | `admin upgrade`，声明参数重写。 |
| 264 | `upgrade --to` | — | 兼容别名 | `admin upgrade`，声明参数重写。 |
| 265 | `upgrade --rollback` | — | 兼容别名 | `admin upgrade`，声明参数重写。 |
| 266 | `doctor --fix` | — | 兼容别名 | `admin doctor fix`，最长别名前缀。 |
| 267 | `doctor --prompts` | — | 兼容别名 | `admin doctor`，最长别名前缀。 |
| 268 | `status --live --all` | — | 已入清单 | `status`，`--live`、`--all` 选项分支。 |
| 269 | `todo --overdue` | — | 已入清单 | `todo`，`--overdue` 选项分支。 |
| 270 | `todo add --kind decision` | — | 已入清单 | `todo add`，`--kind` 选项分支。 |
| 271 | `todo add --kind phase-complete` | — | 已入清单 | `todo add`，`--kind` 选项分支。 |
| 272 | `card keep --clear` | — | 已入清单 | `card keep`，`--clear` 选项分支。 |
| 273 | `role spawn super` | — | 已入清单 | `role spawn`，位置参数分支。 |
| 274 | `role spawn leader` | — | 已入清单 | `role spawn`，位置参数分支。 |
| 275 | `role spawn auditor` | — | 已入清单 | `role spawn`，位置参数分支。 |
| 276 | `role spawn worker` | — | 已入清单 | `role spawn`，位置参数分支。 |
| 277 | `role rotate --passive` | — | 已入清单 | `role rotate`，`--passive` 选项分支。 |
| 278 | `grant host --wave` | — | 已入清单 | `grant host`，`--wave` 选项分支。 |
| 279 | `log super` | — | 已入清单 | `log`，位置参数分支。 |
| 280 | `log leader` | — | 已入清单 | `log`，位置参数分支。 |
| 281 | `log auditor` | — | 已入清单 | `log`，位置参数分支。 |
| 282 | `log worker` | — | 已入清单 | `log`，位置参数分支。 |
| 283 | `admin accounts --cli` | — | 已入清单 | `admin accounts`，`--cli` 选项分支。 |
| 284 | `admin accounts --offline` | — | 已入清单 | `admin accounts`，`--offline` 选项分支。 |
| 285 | `admin daemon start --foreground` | — | 已入清单 | `admin daemon start`，`--foreground` 选项分支。旧兼容拼写可能改走 internal daemon start。 |
| 286 | `admin upgrade --rollback --check` | — | 已入清单 | `admin upgrade`，`--rollback`、`--check` 选项分支。 |
| 287 | `send --mode steer --urgent` | — | 已入清单 | `send`，`--mode`、`--urgent` 选项分支。 |
| 288 | `send --batch` | — | 已入清单 | `send`，`--batch` 选项分支。 |
| 289 | `internal upgrade --holder --check` | — | 内部入口 | `internal upgrade`，`--holder`、`--check` 选项分支。 |
| 290 | `internal upgrade --holder --rollback` | — | 内部入口 | `internal upgrade`，`--holder`、`--rollback` 选项分支。 |
| 291 | `keep --clear` | — | 兼容别名 | `card keep`，最长别名前缀。 |
| 292 | `rotate --self` | — | 兼容别名 | `role rotate`，声明参数重写。 |
| 293 | `rotate --target` | — | 兼容别名 | `role rotate`，最长别名前缀。 |
| 294 | `accounts --refresh` | — | 兼容别名 | `admin accounts refresh`，最长别名前缀。 |
| 295 | `accounts --cli` | — | 兼容别名 | `admin accounts`，最长别名前缀。 |
| 296 | `audit-findings --id` | — | 兼容别名 | `gate finding`，最长别名前缀。 |
| 297 | `audit-findings --regression` | — | 兼容别名 | `gate finding`，最长别名前缀。 |
| 298 | `spawn super` | — | 兼容别名 | `role spawn`，声明参数重写。 |
| 299 | `spawn auditor` | — | 兼容别名 | `role spawn`，声明参数重写。 |
| 300 | `state leader` | — | 兼容别名 | `role show`，声明参数重写。 |
| 301 | `daemon --foreground` | — | 暂不迁移 | 目标 `internal daemon`。缺少 start 时需保留旧解析错误。 |
| 302 | `upgrade --check` | — | 兼容别名 | `admin upgrade`，声明参数重写。 |
