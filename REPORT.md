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
