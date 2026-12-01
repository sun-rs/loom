生命周期模块已接入 Loom，宿主全量 1981/1981，候选发布和隔离真机验收通过。

## 候选

- 分支 `assemble/lifecycle`，变基基线 `61fd3e7c`。候选源码 `f7697b9d57a161ecc2152fdaabe512302bc3bd29`。
- Release 位于 `/Users/sun/.loom-cell/releases/f7697b9d`。使用 Node 26.13.1，ABI 147。构建 smoke 4/4，通过 `bin/loomd --self-check`。
- 使用 `/Users/sun/.loom-cell/releases/0e426d65/daemon/release.mjs` 的 `releaseDigest` 实算得到 `77054260159cbf4e43ffc0858db02376e06e0209a2d6867d0b16cf03d9023457`，与候选自检一致。
- `lib/agent-lifecycle` 和模块原件的 22 个清单文件逐项通过 SHA-256 核验。两边的 `MANIFEST.sha256` 相同，本身 SHA-256 为 `91ecef979c811ff821be4f200d24ff6221c1efa3d3f2c41c5a0f7ac407867a6a`。

## 宿主核验

- 固定候选运行 `npm test`，lint 检查 492 个文件通过。全量 1981 通过，失败、跳过、取消均为 0，用时约 462 秒。
- 补充夹具验证了 Leader 可恢复所属未结卡并保留原生 ID，非该卡负责人的 Auditor 得到空计划。真机 Worker 恢复由外部 Super 授权入口执行。真实 Leader 的补充请求在验收时限内没有返回结果。
- 宿主默认组装运行时核对了三个端口的公开接口，Codex headless 与 TUI 启动参数均携带显式 effort。

## 接线和移除

| 路径 | 接线与覆盖 |
| --- | --- |
| 名册 | `daemon/lifecycle-service.mjs` 把作业、卡片、原生会话与运行观测写入持久化名册。CLI 和 TUI 角色行读取名册，旧项目首次观察前可读历史索引。全局 Super 名册单独存于 Loom 全局目录。 |
| 闲置与释放 | 删除 `daemon/supervisor.mjs` 内联的 TTL 到期关闭分支。loomd 的串行节拍提交观测给生命周期模块，沿用项目的 Worker 空闲时限。模块重新确认身份和空闲后走 agent-session 关闭，agent-reminders 对同一代次登记一次提醒。 |
| 续接 | 同卡派发经名册上下文决策优先采用原生续接。删除派发和自动续作直接调用旧唤醒路径的入口，原生启动、关闭和投递仍使用宿主会话端口。空闲回收后的明确同卡续作也走模块。 |
| 换班 | 角色换班由模块建立替代代次和持久化交接单。删除 self-rotation 直接启动后按旧路径关闭前任的分支。宿主继续验证交接首报、见证与别名切换。接班实例失败并已退出时才撤销待确认操作。 |
| 测试孤儿 | 宿主测试根登记创建者、子进程指纹、目录 inode 和随机标记。`loom admin doctor fixtures` 预览，按精确 ID 显式回收。退出请求由已登记的夹具进程核验自身身份后执行，目录先移到私有隔离位置再核对并删除。 |
| 重启 | `loom up` 从全局名册判断 Super 续接。`loom project resume DIR` 恢复 Leader 和 Auditor，`loom worker resume [TASK\|ADDR]` 处理调用者负责的未结卡。保留 `project recover` 只读盘点及单角色恢复命令。 |
| 会话和技能 | 默认 agent-session 按启动和续接参数传入角色 effort，名册记录实际使用的值。操作说明集中在 `references/lifecycle.md`，角色启动核心沿用原文件。 |

## 真机验收

- 隔离项目和全局记录使用独立临时根。原生模型为 `gpt-6.2-sol`，显式 effort 为 `low`。Herdr 演示使用专用空间，hc 包装器只为 Herdr CLI 选择正确的本地 Core。
- `IDLE-1` 先返回 `DONE`，之后名册记录 `offline / idle-reclaimed`。agent-reminders 账本中恰有一条生命周期待办，送达次数 1，agent-delivery 状态为 `delivered`。再次执行 `card start IDLE-1` 得到 `dispatch=revived`，原生会话 ID 相同。
- 停止隔离 loomd 并按已核验的身份结束三个隔离会话宿主，模拟重启前的进程都已退出。`loom up --resume` 恢复同一原生会话的 Super，`loom project resume DIR` 返回 Leader 和 Auditor 均为 `resumed`，`loom worker resume OPEN-2` 返回未结卡 Worker 为 `resumed`，名册确认原生 ID 相同。
- 使用真实宿主的进程与文件句柄库存，给独立测试夹具的年龄时钟前移 61 分钟。先按候选 ID 让已登记的孤儿进程退出，再按新目录候选 ID 删除其目录，两次回执均为 `reclaimed`。
- 验收结束对照原生会话回执，清理主场景持久化的 5 条 Codex 会话及补充场景的 2 条。按隔离 cwd 查询当前和归档会话均为 0，已知原生转录路径残留 0。逐个复核隔离会话宿主、loomd、Herdr 终端和空间，残留均为 0。

## 核验说明

- 原件的静态契约脚本对照独立兄弟模块通过。把该脚本指向主仓的 agent-state 时，其文本匹配受导出排版影响。主仓接线由受影响测试、候选全量和真机验收核对。
- 第一轮全量中识别出换班失败的待确认记录、旧 Super 记录缺面板地址、参考入口配额和边跑边改造成的 release 摘要不一致。固定候选后重新运行全部门禁。代码候选与交付报告各自提交，release 由代码候选构建。

---

## 既有验收记录

已修复两个 pilot 的历史待办复活、Leader 的 404 提醒漏报，并在按需卡面模板补齐默认允许事项。

## 历史待办

RED 为 `63081559`，GREEN 为 `bf64f0f0`。在 `b2804514` 上，用两个 pilot 的通知、义务表、归档、inbox 及 SQLite 账本副本启动隔离 loomd，五条 `todo done` 均退出 0，开放列表当下及重启后都仍显示五条。只读原件保存在 `/private/tmp/loom-leftovers.dxyzKn/snapshots/`，启动时使用可写工作副本，仅将 JSON 中的项目根映射到隔离目录。仓库回归夹具从这批副本提取五条记录的真实结构，正文已脱敏。

旧版把结案写进 `agent-reminders/reminders.sqlite` 和 `notifications-active.json`，遗漏了 `obligations.json` 中同 ID 的开放行。开放查询先按状态过滤提醒行，已结项从提醒侧消失，随后合并时又纳入了义务表里的开放副本。启动时从 `todos.json` 导入迁移提醒，旧版也缺少对已结通知、提醒库及义务表的反向对账。因此 pilot-cell 的 `super-inbox` 同样受影响，即使来源通知已经结案。旧测试分别覆盖了手工提醒和迁移门禁，缺少同一决策 ID 同时出现在 SQL 提醒与义务表的现场形态。

修复版启动时把已有结案证据对账到义务表，跳过已结归档的再次登记，并在实时结案时同步持久结果。合并开放列表时对迁移 ID 保持唯一。重复 `done` 保留结案人、时间和理由。CLI 的 `--all` 保留已有历史查询语义，每个 ID 只返回一条已结记录，开放列表为零。历史门禁仍按既有权限和转换证据处理。

| Pilot | 现场 ID | 基线结案前 | 基线重复结案及重启 | 修复版升级交接后 | 修复版重启后 |
| --- | --- | --- | --- | --- | --- |
| pilot-2 | `9534b8bd-daad-42f0-a27d-40ed2de81a8f` | 开放 | 开放 | 已结 | 已结 |
| pilot-2 | `d9a38fe7-0dde-40ca-8308-b51fef520475` | 开放 | 开放 | 已结 | 已结 |
| pilot-2 | `5372fdbf-7839-4064-b7c5-5e7440e3a79f` | 开放 | 开放 | 已结 | 已结 |
| pilot-2 | `c36e1b55-884e-49e9-a90f-86e020e7a19e` | 开放 | 开放 | 已结 | 已结 |
| pilot-cell | `super-inbox:d4e4c166-8718-4a97-99eb-040f6f2dc345` | 开放 | 开放 | 已结 | 已结 |

五条 SQLite 项均只有原记录，状态为 `done`，计数为 1，提醒次数为 0。另验证了三条现场迁移 gate、普通 gate 缺证据和非 Super 结案拒绝。见 `replay-red-final.log`、`replay-green.log`、`replay-handoff-verified.log`。

## Leader 404

pilot-cell 的 `t44y` holder 原始片段 `pty-i9zKTU/events-000000000000002b` 记录了 agy 的 working、普通 error 和回到 idle 的状态帧。error 原文为「NOT_FOUND (code 404): Requested entity was not found.」，没有额度标记。投递账本记录了在此期间排队的五条消息，恢复后的首条投递基线为 17:18:10 的 idle。从最后一条已知的 done 到该 idle 相隔 50 分 23 秒，holder 片段没有逐帧时戳。现场保留的 agent-state checkpoint 已更新到后续的 done。通过生产 HC 解析器重放原始状态帧得到 `error` 且 `kind=null`，并用相同绑定进入监督器。状态输入在代码路径中受支持，故障当时的 checkpoint 已被后续状态覆盖，无法从它单独核验当次落盘。

追加 21 已实现，TUI 的 HC 和 OAR 共用同一提醒源。旧普通错误路径要求先取得送达观察，错误还需落在同一回合、同一会话的默认 8 秒短窗口。长排队旧路径只检查 `working`。当时的提醒库里没有该 404 的待办，投递库也没有该错误的提醒条目。现有账本无法进一步判定旧短回合条件中的哪一项没有满足。配额、鉴权、同项目多角色和 provider 停摆有各自路由。

补齐普通运行错误后，已确认的短回合保留原文案并即时触发。其余错误有正常投递排队时过 2 分钟通知，无排队时过 10 分钟通知。对方按项目角色在实际投递时解析当前会话，Super 有受管会话时走独立投递，没有时走 `externalOnly` 通知账本。两位高级角色同时异常时由 Super 接手。本次使用原始 404 状态序列与实际五条排队时差，用可调时钟检查阈值前静默、阈值后只提醒一次、重启不重发、恢复可写后自动结案。监督器集成回放验证 Auditor 的实际原生输入与 Super 的外部账本抄送各一条，`loom status` 的要处理区只汇总一条 Leader error。外部抄送验证止于持久账本，宿主桌面弹窗未调用。

## 卡面与边界

只给 `skills/loom/references/card.md` 增加 8 行。四角色核心、启动注入和预算差异均为 0。macOS 隔离实跑确认工作树可以写入，授权外路径和项目运行时账本写入被拒，读取合成的受保护凭据文件也被拒。模块原件已同步到 `/Users/sun/Code/exp-relay/agent-reminders`，逐文件比对和两处 `MANIFEST.sha256` 校验通过。

## 测试与发布

证据目录为 `/private/tmp/loom-leftovers.dxyzKn/`。

- 首轮受影响集合覆盖 `supervisor`、`hardening`、`lifecycle-resume`、`memory-*`、`agent-status`、`upgrade`、迁移、通知、状态 CLI、权限边界、提醒和投递模块。557/558 通过。发现旧短回合标题兼容问题后保留原文案，最终相关专项 11/11 通过。日志为 `affected.log` 和 `green-final-target.log`。
- `npm run lint -- --all` 检查 474 个文件并通过。CLI 技能预算 9/9，权限边界 8/8，提醒原件 21/21。日志为 `lint-final.log`、`skill-budget-and-boundaries.log`、`agent-reminders-original-final.log`。
- 候选 release 为 `/Users/sun/.loom-cell/releases/bf64f0f0`，源码 SHA 为 `bf64f0f093ea9fb61387c3906cda3b8df5873e92`。构建通过，release smoke 4/4，候选 `bin/loomd --self-check` 通过。
- 用 `/Users/sun/.loom-cell/releases/0e426d65/daemon/release.mjs` 的 `releaseDigest` 独立实算。完整摘要为 `0c1b033ed623222f43aa51c040e8bfa26254dae265e24c82d1ba2dd742c7e67f`，兼容摘要为 `156de9c62e7053ee71236cee46fb5886c7e3ceb2d8fbe679a7f8ef88ac2e1f33`，均与候选自检逐字一致。日志为 `build-final.log`、`self-check-final.json`、`digest-final.json`。

- 宿主机在固定源码上执行 `npm test`，退出 0，1950/1950 通过，0 失败、0 跳过。覆盖本卡要求的全部回归。用候选与夹具路径复核进程，残留 0。见 `full-final.log`、`full-final.exit`、`process-residue.json`。

## 变基与真机

- `assemble/cli-launch` 无冲突变基到 `ca83edca`。`git range-diff` 确认原四个提交的补丁逐一一致。`6e279836` 补齐 `LOOM_HOST_GUARD`、`LOOM_HOST_EXPIRES`、`LOOM_HOST_CARD_GRANT`、`LOOM_WORKER_HC_BIN`、`LOOM_WORKER_HC_SPACE` 的启动环境清理，从 `os.homedir()` 定位默认 CCP Claude 入口，并在 README 和命令帮助说明手动会话中的 `hc get` 需要显式终端 ID。三项回归检查修复前均失败，修复后通过。
- 固定 Node `26.13.1`。`bin/loom-node test-support/run.mjs` 运行 `cli/launch`、`cli/loom`、`cli/consolidate`、`daemon/cli-skill-budget`、`lib/host-tool-guard`、`lib/agent-session` 与 `lint/project`，共通过 205/205。`npm run lint` 检查 476 个文件并通过。验收脚本通过 `sh -n` 和 `--help` 检查。
- 两次前置真机运行都在首个 Codex 回执处超时，清理结果均为 `remaining=0`。第二次在超时前确认回执文件已落盘。`d87bc32c` 改用仓内 `until` 在原有 25 秒限时内直接读取原子落盘的回执，保留信号中断处理。
- 候选源码为 `d87bc32cae496d554a12a43136fc1a8103381c92`，release 位于 `/Users/sun/.loom-cell/releases/d87bc32c`。`bin/build-release` 的 smoke 通过 4/4，候选 `bin/loomd --self-check` 退出码为 `0`。用 `/Users/sun/.loom-cell/releases/0e426d65/daemon/release.mjs` 的 `releaseDigest` 独立实算，完整 `releaseDigest` 为 `1ac033961c137e48ccf82b5137f5d764e251f4bd44ed510a48ff57b3174d0ade`，兼容 `digest` 为 `abf5f0be2e33b2a7db665d461d0986588462bed4e7f07576e0553173987999cf`，两者均与自检逐字一致。
- 从 hc 外执行候选 `scripts/verify-cli-launch-1.sh`。临时项目使用 `/Users/sun/Code/loom-pilot2/.project/policy.json` 的 `accounts.activeProfiles.agy` 所选档案，并为 Codex 配置临时主目录。六次探测的用户参数均为 `--version`，无模型输入。Claude 入口校验通过，AGY 两侧账号状态均为 `unverified`。脚本退出码为 `0`，输出 `remaining=0`。另外复查了前置运行、诊断和最终验收创建的终端，相关终端、进程和临时空间残留均为 `0`。

| 原生 CLI | hc 外退出码 | hc 内退出码 |
| --- | ---: | ---: |
| Codex | 0 | 0 |
| Claude | 0 | 0 |
| AGY | 0 | 0 |

证据目录为 `/tmp/loom-cli-launch.O9pvkzyg/`。专项和 lint 见 `targeted-final.log`、`lint-final.log`，构建和摘要见 `build-final.log`、`self-check-final.json`、`digest-final.json`。脱敏原始真机输出与清理记录见 `verification.log`、`cleanup.json`、`residue-check.json`。前置运行留在 `verification-first.log` 和 `verification-second.log`。
