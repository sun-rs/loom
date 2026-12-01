已找到 hevroncandler434 的 Magpie 文件账号目录，补丁的受影响测试及 lint 通过，实机 TUI 与额度刷新日志确认账号，无头 OAR 回复 OK 但日志未给出账号名。

## 账号槽

`hevroncandler434` 对应 Magpie 私有槽 `f0a2a46746ddca34`，可配置的应用数据目录为 `/Users/sun/.local/state/magpie-agy-bridge/accounts/f0a2a46746ddca34/.gemini/antigravity-cli`。

只读探测使用 agy 1.5.20、临时工作目录、槽自己的 `HOME` 和文件存储环境。账号以 agy 原生 `OAuth: Authenticated successfully as` 日志为准。凭据文件只检查了存在性和修改时间，各槽在自己的探测前后修改时间一致。

| Magpie 槽 | agy 日志账号 | 结果 |
| --- | --- | --- |
| `574c5da5af432b32` | `letoffelamba` | 其他账号 |
| `f0a2a46746ddca34` | `hevroncandler434` | 目标账号 |
| `own466ecc99eb1245716664ece8` | `conquer9799` | 旧账号 |
| `agy-home` 桥接目录 | 无文件登录证据 | 对应应用数据目录缺少 `antigravity-oauth-token` |

本机 Magpie agy 插件 0.1.181 的 `account.mjs` 和 `platform.mjs` 把这个槽的私有 `HOME` 交给 agy 子进程。`index.mjs` 还处理 ACP 进程每小时 OAuth 续期附近的认证失败重试。Magpie 使用此槽时会由原生 agy 续期，和 Loom 共用时可能互相覆盖同一个凭据文件。建议由 Super 决定停用 Magpie 对此槽的使用和续期，或由 Loom 独占。核验期间保留了 Magpie 的原配置。

## 补丁和验证

- 项目配置在 `.project/policy.json` 的 `accounts.profiles` 中指定一条 `cli: "agy"` 的账号记录，以 `configDir` 填上面的绝对目录，以 `authAccount` 填 `hevroncandler434`，并设置 `accountRef` 和适用的 `models`。TUI、OAR 和额度刷新共用 `agyLoginEnvironment`。缺失目录、相对目录和冲突目录会收到明确错误。
- agy 1.5.20 在隔离 `HOME` 下只收到调研约定的三个变量时回报未登录，额外设置 `ANTIGRAVITY_GEMINI_DIR` 也未改变结果。注入函数因此统一设置账号的 `HOME`。标准 `.gemini/antigravity-cli` 布局使用该布局的私有主目录，其他绝对布局使用显式目录作为 `HOME`。`GEMINI_HOME` 取 `configDir` 父目录，`AGY_CLI_FORCE_FILE_TOKEN_STORAGE` 固定为 `1`。
- 原生 TUI 由补丁后的 `openTui` 在独立项目中启动，日志明确认证为 `hevroncandler434`。原生额度刷新经过补丁后的 `refreshAccounts`，日志也确认该账号，并返回四个符合 `/usage` 零模型调用检查的额度观测。
- macOS 受限无头 worker 由补丁后的 `openOar` 启动，实测 OAR 启动的 agy ACP 进程收到同一槽的四项变量和 `--gemini-dir`。唯一模型输入为「只回复 OK」，原生会话正常结束并恰好回复 `OK`。ACP 主进程日志只有启动、worker 及运行诊断，子进程诊断也没有可提取的账号名，因此此入口的独立日志账号核验欠缺。
- 本项目的 `.project/loomd/` 已加入 host 写授权保护清单。授权申请、签发及启动复核拒绝覆盖该目录、父目录、正下方文件和符号链接别名，包含 `host-grants.json`、投递 SQLite 和提醒 SQLite。受限运行的 Seatbelt 也使用同一清单。显式 `--unconfined` 在外层 Seatbelt 之外执行，适用的是授权路径检查。
- 环境回归和授权回归都先在基线上触发失败。最终受影响测试两批分别为 121 项和 22 项通过，`npm run lint` 检查 449 个文件通过，`git diff --check` 通过。
- 追加 2 将 `daemon/hardening.test.mjs` 纳入受影响测试。五个 agy 夹具各补了一条指向临时目录的绝对 `configDir` 账号记录，原断言全部通过。hardening 共 83 项，77 项通过，6 项失败，与下方记录的基线失败逐项一致。其余受影响测试通过 342 项，其中 `daemon/account-wiring.test.mjs` 的进程在合跑时未退出，终止后用 `--test-force-exit` 单独复跑，6 项全部通过。

## 清理

关闭并移除了测试 TUI 窗格，释放了 OAR 原生会话并清理对应的会话工件，探测和验证临时项目均已删除。本任务拥有的 agy 进程、测试窗格、会话文件和临时目录残留均为 0。验收未涉及 pilot 的会话、登录状态或项目配置。

---

# 基线投递与提醒组装报告（bee41987）

旧投递兼容和 SLA 路径已物理移除，pilot-2 脱敏迁移与 Claude Haiku 现场已复跑，等待授权分支合并后的验证和构建。

## 提交与构建

分支 `assemble/delivery-reminders`，基线 `29c0ff92`。下列提交覆盖本轮修复、接线和验证。

| 提交 | 内容 |
| --- | --- |
| `ca57dbe7` | RED，仓外原件先补回复先到及写入前崩溃两条夹具 |
| `2f287045` | GREEN，修正原件并同步仓内副本 |
| `ac52353a` | 投递接入，接线点包括 send、角色投递和 worker 结果聚合 |
| `e45960b4` | OA 接入，独立投递、待办命令与紧凑状态 |
| `e7fd561e` | 在途投递及旧逾期待办迁移夹具、原生回执核对 |
| `5221dd45` | 保留未知写入，按新证据规则验证宿主 |
| `70fd9be3` | 删除独立旧投递 CLI |
| `65081199` | 受管无头 steer 通过完整会话绑定及原生转录核对 |
| `35a41bd6` | 无头 steer 转录回归夹具 |

候选 release 为 `/Users/sun/.loom-cell/releases/65081199`，从独立 git worktree 使用 `bin/build-release` 构建。首次冒烟有一个队列恢复时序失败，隔离复跑和随后完整重建均通过 4 项冒烟。重建后用 `0e426d65` 的 `releaseDigest` 实算并逐字比较 `loomd --self-check`。

| 摘要 | 实算及自检 |
| --- | --- |
| full | `cc44b8453124d40002ad533932f6923320dfaaeef87beac12c0f5015ee6b72c6` |
| legacy | `db9aa34b218372766831b8c24c51d2bc2b69eba995e686c9f8cfd0962c62a80b` |

投递原件与仓内副本的源码、自测、清单、锁文件、README 和 REPORT 逐文件字节一致。仓外原件的 REPORT 已补本轮说明。提醒源码与自测逐字一致，依赖清单按仓内宿主适配。原件的测试进程仍受隔离启动守卫约束。

## 设计、迁移和保留

完整调用点、会话绑定、热升级交接、旧路径删除范围、续接保留清单和 T215 映射见 [接线设计](.project/notes/delivery-assemble-1-plan.md)。

- `daemon/main.mjs` 在旧进程退出、候选挂接和交接提交后，让 `supervisor` 创建投递和提醒实例。关闭时先停提醒，等待投递 `close()`，最后交还项目锁。两个模块共享 agent-state。SQLite 双写件被夹具拒绝。
- `loom send` 和角色间投递都通过宿主记录调用 agent-delivery，业务 ID 沿用。wave/continuation 以稳定收件 ID 发送，worker wave 给 Leader，也在有 Auditor 时保留独立收件 ID。HC 发送前复核窗格身份，原生转录按确切会话绑定。未知写入留待核对。明确拒绝 steer 时等可写后按普通队列处理，处于 working 时追加最多一次。
- 旧消息账本同时承担现有业务字段、CLI 等待投影、门禁和续接。排队无尝试者保留原 ID 和载荷入新 journal。旧已发记录有原生证据时补原回执。无法证明的旧尝试放进升级隔离，T215 队尾也需逐项明确处置。保存的证据使用原 ID，零自动重投。迁移夹具使用四条旧形态记录，结果为两条按原 ID 入新队列、一条补原回执、一条隔离后人工撤销。队尾仅在独立 release 后入队。
- 待办 add/done/list/show、status 与 TUI 待办接到 reminders。自动来源为投递放弃、长排队、阻塞及结果滞留。通过 agent-delivery 发送独立消息。历史提醒只显示待办 ID、种类、时长和安全摘要。开放旧待办用原公开 ID 和截止时间映射，历史关闭记录及治理通知保留在旧账本。旧待办夹具的逾期数为 1→1，重启后原 ID 仍可结案，提醒只入一次。
- 已物理删除旧 CLI、投递确认／调度／重试分支、旧原生发送桥接、旧 SLA 时钟和提示词内催办。原有续接保留项按清单校验。门禁、交接、授权和人工隔离仍保留治理记录。
- 生产投递和提醒目录权限均为 0700，两个 SQLite 正文账本均为 0600。账本正文未加入默认 status。两轮现场 status 分别为 453 B / 795 B 和 420 B / 750 B。

## 受影响验证

| 范围 | 结果 |
| --- | --- |
| 仓外投递原件及仓内投递自测 | 14 项 |
| OA 原件自测 | 9 项 |
| 组装、交接、迁移和 steer 夹具 | 8 项 |
| 扫描 lint | 449 文件，0 错 |
| `5221dd45` 的受影响集合 | 436 项，430 通过、6 个基线已有失败 |
| 候选时间线的 hardening 和 upgrade 复跑 | 88 项，82 通过、相同 6 个基线失败 |
| CLI 删除旧入口后单独复跑 | 40 项全过 |
| 候选冒烟 | 隔离复跑 4 项全过 |
| T215 冻结不变量 | 升级隔离与 Super 处置、R59 窗口只读、保护队首与跟随项均通过，现场 R59 为 ok |

基线 `29c0ff92` 的原始选定集合为 411 项，405 通过，6 项失败。失败都在 `daemon/hardening.test.mjs` 的 SIGKILL 组，具体是 `watch-stuck before`、`watch-stuck after`、`watch-stuck torn`、`notification before`、`notification after` 及其父用例 `watch and handover recover published records across daemon SIGKILL`。另一次早期入库构建的并发 status 耗时用例有一次超阈值，基线与当时入库构建均以 3 次各自隔离复跑通过，后续完整选定集合也通过。只跑受影响测试及 lint。

恢复夹具覆盖回复先于/晚于 HC 回合帧，原生写入前 SIGKILL 后有证据的有界重试，已发送后带原生证据的持久化恢复，非空队列正常关停交接与两个 SQLite 单写入。宿主 hardening 的投递、注册、聚合和历史事务 SIGKILL 组整体通过。

## 隔离现场

使用独立临时项目，Leader 和全部 Worker 均为 Codex `gpt-6.2-sol` low。起初隔离的 HC core 与 Herdr App 的 Status tab 地址不一致，改用无头 Codex 完成场景。各行从关停后的 SQLite 和绑定到测试 Leader 的原生会话转录核对，统计采用原生 user input，支持 Codex 的 `response_item` 格式。

| 场景 | 投递 ID | journal 终态 | 原生写入及回执 |
| --- | --- | --- | --- |
| 可写 done，idle 等价 | `3e3975b9-5440-7fca-ba0b-8fc4f824905f` | delivered，状态证据 | 1 次，Leader 原生最终回执 NOREPLY |
| working 排队 | `a4f0969e-ac55-39ca-dd7d-b72143f0865f` | delivered，状态证据 | busy 时入队，18,455 ms 后发出，1 次，Leader NOREPLY |
| offline 后恢复 | `1004b5e4-56c9-f423-942c-b9af04bf3def` | delivered，状态证据 | 暂断独立 Leader holder socket，status 见 offline，结果先排队。恢复后 1 次，Leader NOREPLY |
| 两分钟预定 | `agent-reminders:00996646-51ab-440f-bcd2-af241dedfe51` | delivered，状态证据 | 到期后 4 ms 入队，8 ms 写回提醒进度。等 Leader 可写后独立发送 1 次，待办 `a706e18702b041ef` 已 done |
| 人工注入已知拒绝 | `9e44e492-9946-4221-9b1b-c6643c808ea3` | abandoned | 独立 holder 代理拒绝三次，原生写入 0 |
| 放弃产生的提醒 | `agent-reminders:988a7700-620d-48ae-8fc2-2df7f4ea48bd` | delivered，状态证据 | 负责人 Leader，第一条单独写入 1 次。保持待办开放以验证退避，15 分钟后的独立再次提醒 `agent-reminders:c6317eb4-df6c-4ad0-9524-c37ffe6df5a5` 也 delivered，单条 1 次 |
| 结果滞留 | `agent-reminders:9ad42b13-dd0b-40ef-8b61-787a73de24bc` | delivered，状态证据 | 隔离项目把阈值调到 3.5 秒。提醒原生写入 1 次，Leader 活动后待办 `452ff2c64da2cd4f` 自动 done |
| 非空队列热升级 | `4acd97f4-c4e8-48d4-976b-62ea00395fd2` | delivered，状态证据 | `e45960b4 → e7fd561e` 交接提交后命中等待可写的 T215 隔离，检查报告保护 1。Super release 后写入 1 次，原生回执 DONE UPGRADE，R59 ok |
| steer 短窗口对照 | `653f3a00-9079-4cf7-a137-192bdbe76d1f` | pending | 窗口设为 500 ms，原生输入迟于窗口，实际写入 1 次，无第二次追加 |
| steer | `0d26c282-07ee-4599-90ed-b31037dfab6b` | delivered，转录证据 | 最终候选使用 15 秒窗口，working 时原文与标记匹配，1 次 |
| interrupt | `2d3a6f90-f6a0-475f-b939-dd0fbabfdd18` | delivered，状态证据 | 有回合保护的中断后写入 1 次，回执 DONE ASSEMBLE-INTERRUPT-7721 |
| 最终候选回执 | `e365229d-3208-4fad-a778-e6267434066c` | delivered，状态证据 | `e7fd561e → 65081199` 交接提交，`loom send --wait` 得到 DONE RELEASE-65081199，原生写入 1 次 |

## 验收缺口

- Auditor 要求用现场旧投递与待办台账副本实跑并核对条数。现有证据为仓内旧格式回放及新增迁移夹具。尚未拿到独立的脱敏现场副本。两个 pilot 的会话、终端和状态文件一直按红线隔离。
- 旧 inbox 和旧 OA/SLA 的兼容代码仍有源码留存，不能宣称完成整块删除。待删除范围、续接保留位置及现有验证映射均在设计说明。
- 角色间及 Auditor 收件的生产入口已接线，尚缺独立的 Auditor 真机往返和 blocked→Leader/Super 的真机记录。三个 blocked 类型及自动结案在模块夹具覆盖。现场没有启动真实 agy、CCP 或 Solars。
- 结果滞留仍依据状态和回合推断。观察回调用于刷新界面，重启从表重建。HC 的 agy 定时器、OpenCode 完整界面以及 done 无条件发送竞态仍在上游。

## 回收

隔离项目的 Codex 会话和守护进程已关闭。测试空间、状态终端、隔离 HC core、6 份测试转录、临时目录和中间构建 worktree 已回收。最终 `hc ls --all --json` 中测试终端为 0，进程检查中任务夹具及 `lw-*` 残留均为 0。最终 release 和本报告保留。

`main` 仍为 `29c0ff92`，未推送，`TASK-ASSEMBLE.md` 未提交。两阶段暂无完成回执，避免将主链路演示表述为整体验收。

## pilot-2 现场账本迁移复跑

经 Super 授权，只读复制 `.project/inbox/state.json` 与 `.project/loomd/{todos,notifications,upgrade}.json`。incoming 快照为空。副本落盘前替换正文并映射目标地址，在临时项目单独运行候选迁移。四份源文件复制前后 SHA-256 一致。现场未挂接任何模型或目标。

| 对象 | 原始条数 | 处置 |
| --- | --- | --- |
| 投递已结束 | 1,020 | 已送达 994、载荷异常 4、目标已结束 7、拒绝 15，保持历史记录 |
| 投递排队 | 105 | 热升级：保护停滞队首 1，其后 104 按原顺序隔离。冷接管对照：105 条保留原 ID 进入 journal |
| 投递待确认 | 0 | 现场没有这类记录。迁移夹具另覆盖 1 条有证据补原回执、1 条不明确时隔离 |
| 开放待办 | 113 | 原公开 ID 导入，投递 105、门禁 2、换班核对 2、裁决 4。候选迁移计算 113 条到期，隔离环境下等待接收人 |
| 已关闭待办 | 1,472 | 留在历史账本 |
| 历史通知 | 1,925 | 留档 |

热、冷两种复跑各关闭并重开一次，处置、条数和迁移后投递账本字节一致。两种均为 0 原生写入、0 journal 尝试、0 提醒投递。

## Claude Haiku 额外角色现场

同一隔离范围内使用候选源码运行 Claude Auditor，固定入口 `/Users/sun/.local/bin/claude`。启动收据记录选定 `haiku`，运行期间核对该项目 cwd 对应的原生进程带 `--model haiku`。Leader 和 Worker 使用 Codex `gpt-6.2-sol` low。第一次收到定时提醒，但现有 Auditor 唤醒政策拦住 worker 回报副本。补 RED 用例并限定仅接受 relay 已标注来源的结果后重新起独立项目，两条记录均核对到原生输入和最终回复。

| 用例 | 投递 ID | journal 与原生回合 |
| --- | --- | --- |
| worker 回报给 Claude Auditor | `01b5c11f-d7c3-1b06-ffa4-11750f91d718` | delivered，state 证据，1 次，原生回合 2 completed，有绑定回复 |
| 待办 `47406642f55c614b` 到期提醒 | `agent-reminders:6f771a4a-aa55-49e0-8c9a-e936a3e5bb17` | delivered，state 证据，1 次，原生回合 3 completed，有绑定回复 |

同一 worker 回报给 Leader 的独立投递 `ed088439-c66d-bcb5-5ffc-aab6b6181763` 为 delivered。agy 角色按授权未新拉，仍为现场覆盖缺口。
