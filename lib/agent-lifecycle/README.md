# agent-lifecycle

Node.js 24+ 独立 ESM 模块。持久化角色名册、回收闲置 worker、选择同卡续接、协调换班、筛查 Loom 测试孤儿，并分层恢复重启前的角色。组装方持有项目授权、卡片事实和运行时资源。

```js
import { createLifecycle, formatRoster } from 'agent-lifecycle';

const lifecycle = createLifecycle({ rosterPath, session, state, reminders });
const roster = lifecycle.query({ project: 'example' });
console.log(formatRoster(roster));
const idlePlan = await lifecycle.reclaimIdle();
const resumeChoice = lifecycle.decideResume({ project: 'example', cardId: 'card-42' });
```

## 公开接口

下面的 `identity` 形如 `{ project, role, id }`。`role` 取 `super`、`leader`、`auditor`、`worker`。时间戳用 Unix 毫秒，间隔用毫秒。修改接口异步返回，参数、持久化和前置核验错误通过异常的 `code` 返回。批量回收及恢复中的单项错误留在各项结果内。

| 入口 | 输入、返回及副作用 |
| --- | --- |
| `createLifecycle(options)` | 注入绝对 `rosterPath`，以及 `session`、`state`、`reminders` 公开接口对象。构造时不读写名册。可注入 `clock`、`thresholds`、`refreshState()`、`confirmPreviousExit(record)`、`confirmHandover(receipt, handover)` 和 `atomicRename(from, to)`。后三个涉及状态刷新、宿主观察证据和回执。`atomicRename` 是同步文件替换注入点。 |
| `createDefaultLifecycle(options)` | 缺省端口从三个 `file:` 包的公开工厂创建。相应的 `sessionOptions.stateDir`、`stateOptions.directory`、`reminderOptions.directory` 均须绝对，`reminderOptions.delivery` 由宿主注入。返回 `{ lifecycle, session, state, reminders, dispose }`。可传三种端口复用宿主持有的实例。`dispose()` 释放本工厂持有的订阅和提醒实例。 |
| `lifecycle.register(record)` | 登记角色及其当前实例。输入含 `identity` 字段、下层 `session` 记录，选填 `worktree`、`effort`、`cardId`、`cardActive`、`startedAt`、`lastActivityAt`、`runtimeMs`、`status`、`liveSince`、`offlineReason`、`resumable` 和 `context`。返回持久化的记录。同键冲突报 `record-already-exists`，两个同时在线记录不可复用同一个启动 ID 或地址。 |
| `lifecycle.update(identity, changes)` | 更新卡归属、卡是否在跑、最后活动、续接能力和上下文。当前有未决操作时报 `pending-operation`。未提供卡时 `cardActive` 默认 `false`；有卡且运行状态不明确时保留 `null`，跳过闲置回收。 |
| `lifecycle.query({ project?, role?, offset?, limit?, detail? })` | 返回 `{total,nextOffset,items}`。默认 10 条，每条只给项目、角色、短 ID、状态、卡；人读页 ≤1 KB，JSON 页 ≤4 KB。`detail: true` 每页可取 100 条，返回精确 ID、会话信息、历史累计 `runtimeMs`、含本次启动的 `elapsedRuntimeMs`、`pending` 和 `idleNotice`。 |
| `formatRoster(page)` | 把名册页渲染为紧凑文本。交互命令使用详情里的完整标识。 |
| `lifecycle.reclaimIdle({ execute?, targets? })` | 默认 `would_release` 或 `skip`；`execute: true` 经身份及状态二次检验后正常关闭，返回 `released`、`skip` 或 `error`。`targets` 可限制到明确的 `identity` 清单。 |
| `lifecycle.startIdleReclaim({ execute?, onResult?, onError? })` / `lifecycle.dispose()` | 宿主启动定期检查，默认干跑。定时器单实例且跳过重叠检查，错误通过回调反馈。`dispose()` 退订并停止后续检查。已经提交的回收操作完成后写结果。 |
| `lifecycle.release(identity, { execute?, expectedLaunchId? })` | 预览返回当前 `launchId`。正式调用可传回 `expectedLaunchId`，变更时返回 `session-changed`。验证实例后调用正常关闭，记录 `offline`、原因及累计时长，保留原生会话 ID。主动释放由宿主授权。 |
| `decideResume(records, {project, cardId, workerId?}, {now, ...thresholds})` / `lifecycle.decideResume(card)` | 纯函数要求显式时刻，封装方法使用注入时钟。仅选择同项目、同卡、明确离线且可续接、上下文证据有效的 worker。返回 `{ action: 'resume', workerId, reason }` 或 `{ action: 'spawn_new', reason, rejected }`。 |
| `lifecycle.resumeCard(card, {execute?, placement?})` | 默认只返回决策。执行时在写入互斥下重新决策，调用 `session.resume`，核验原生 ID、配置和 cwd，再切换名册实例。`placement` 可覆盖 `channel`、`space`、`tab`。结果为 `resumed`、`spawn_new`、`retry`、`reconcile` 或 `blocked`。 |
| `lifecycle.beginRotation(identity, {card?, overrides?})` | 由现有名册及卡面 `{id,ref,revision,state}` 生成交接单，返回旧会话、替代代次、项目、角色、工作树、配置和卡面引用。默认复用 `cli/model/effort`，可显式覆盖三者及 `space/tab`。验证旧会话和新会话，持久化待确认交接。 |
| `lifecycle.rotationHandover(identity)` | 读取已核验且待确认的持久化交接单。恢复投递时沿同一替代代次，查询不到可投递单据时返回 `null`。 |
| `lifecycle.confirmRotation(identity, {receiptId,replacementLaunchId,cardId})` | 宿主投递交接单，并把接班者的回执映射给 `confirmHandover`。验证回执与实例后关闭旧会话并切换名册。无卡时明传 `cardId: null`。返回 `rotated` 或 `already_rotated`；前置检查失败时旧会话继续运行。 |
| `lifecycle.reconcile(identity, {status,session?,launchId,proof})` | 对实际实例核实后修复中断操作。必须提供旧代次 `launchId`，以及返回 `true` 的宿主证明回调。登记 `live` 时校验实际会话及所期望的原生 ID；登记 `offline`、`closed` 时由证明回调确认已退出。 |
| `planRecovery(records, {projects?,openCards?})` / `lifecycle.recoveryPlan(scope)` | 纯计划，依赖顺序为 `super`、`senior`、`worker`。显式传 `projects` 与 `openCards: [{project,cardId,workerId?}]` 可包含名册外的预期角色或卡。缺失、主动永久关闭和已知失效项返回 `spawn_new`，待对账项返回 `reconcile`。 |
| `lifecycle.recover(plan, {execute?,placementFor?,activeSuper?})` | 默认返回计划。执行按层调用 `session.resume`，逐项返回 `recovery` 和 `detail`。`activeSuper` 是用户已启动并由会话端口核验的 Super 的 `launchId`。对重启前名册仍标在线的代次，应提供 `confirmPreviousExit(record)`。Super 未就绪时后续项报告阻塞；用同一计划重试会验证并跳过已恢复的代次。 |
| `createOrphanReclaimer(options)` | 注入临时目录根、当前 UID、可信夹具注册、进程库存、时钟和执行适配器。调用 `list()` 得到 `{status,candidates}`；随后 `reclaim(ids,{execute?})` 只处理最近一次列出的精确 ID，默认干跑。详见下方证据协议。 |
| `defaults` | 冻结的默认阈值，单位同上。可按实例传入覆盖。 |

### 名册与下层契约

名册版本 1 使用 JSON。写入先刷盘临时文件，再原子替换并刷盘目录。相邻 SQLite 文件仅持有跨进程写互斥，避免外部副作用与另一写入并发。同实例排队，跨实例遇繁忙交给宿主重试。损坏时报 `roster-corrupt`；首次写尝试另保留 `.corrupt` 副本。持久化只保留显式字段，账号、登录信息、环境、转录和提示不进入名册或交接单。下线状态采用 `offline`（可单独评估续接）或 `closed`（明确退役）。

`session` 方法为 `open(spec)`、`resume(record, overrides)`、`verifyIdentity(record, expected)`、`close(record, {mode})`。核验要求 `ok: true` 且无差异；关闭要求 `closed: true` 且 `remainingPids: []`。`mode` 始终传 `graceful`，底层可能按自身正常关闭超时策略清理本实例。Codex 启动或续接固定 `gpt-6.2-sol`。默认 `agent-session` 使用调用方传入的角色 effort。宿主也可注入自己的运行时端口，`open/resume` 必须回读确认 `effort`，不一致时阻止换班切换或标记续接待对账。

`state` 提供 `subscribe(listener)` 和 `snapshot()`。回收需要一次明确且新鲜的 `idle`/`done`，近期无冲突、无断流、无在跑卡，身份通过后再看一次状态。宿主在派卡及卡结束时用 `update` 保存 `cardActive`，在原生活动时推进 `lastActivityAt`。没有状态更新的来源超过观测时限会被跳过；组装方可在 `refreshState` 中等待一次该来源主动刷新后的公开快照。

`reminders` 提供 `add`、`done`、`list`，可使用公开 `onEvent` 观察 `due`、`reminded`、`escalated`、`closed`，也可接收 `onDeliveryEvent`。默认工厂给回收提醒创建禁止重发和升级的专用实例。借用端口时由宿主提供同样的一次性语义。名册以角色键和该次启动 ID 派生去重键，发起 `add` 前先记录尝试，失败保留在 `idleNotice`；关闭不依赖 Leader 响应。崩溃发生在登记尝试和提交提醒之间时，`attempted` 留供对账，避免重复发送。

若关闭或启动的结果不确定，持久化操作意图防止重试开出重复实例。明确的原生 ID 不存在会永久清除该条的 `resumable`，返回 `spawn_new`。其他运行时错误按证据返回 `retry` 或 `reconcile`，组装方汇总一次处理。绑定错误常见为 `invalid-record`、`invalid-session`、`identity-mismatch`、`session-changed` 或 `handover-unconfirmed`。

### 默认策略

| 策略 | 默认 | 覆盖字段 |
| --- | --- | --- |
| 闲置时长 | 超过 30 分钟，限无在跑卡的 worker | `thresholds.idleMs` |
| 状态观测时效 | 60 秒 | `thresholds.stateMaxAgeMs` |
| 自动检查间隔 | 60 秒 | `thresholds.sweepMs` |
| 同卡上下文观测时效 | 24 小时，也接受更早的证据过期时间 | `thresholds.contextMaxAgeMs` |
| 同卡上下文占用和压缩 | 最多 85%，最多 1 次压缩 | `thresholds.maxUsedPercent`, `thresholds.maxCompactions` |
| 测试孤儿年龄 | 超过 60 分钟 | `minAgeMs` |

上下文证据形如 `{observedAt,usedPercent,compactions,expiresAt?}`。`resumable` 必须明确为 `true`；组装方从原生可用性或有效续接记录提供这个事实。

### 测试孤儿证据

夹具创建时在规范化的 `tempRoot` 下创建私有 `lw-*` 或 `lt-*` 直属目录，记录 `{path,dev,ino,marker,createdAt,parent:{pid,startedAt},child?}`，并在 `.loom-test-fixture` 写一行 `loom-test-v1 <marker>`，用 LF 结尾。`marker` 是独立生成的 32 字节随机夹具标识，编码为 64 字符小写十六进制。只有掌握原始可信注册的宿主才能提供 `receipts`。目录名、孤立标记文件和命令名都不能单独作为凭证。

`inventory()` 返回 `{complete,processes}`。每个存活进程行带 `pid` 和 `references`（它的 cwd 与打开句柄对应的规范化绝对路径）；测试子进程行还带 `ppid,uid,startedAt,commandFeature`，后者是可信执行器记录的公开命令特征的 SHA-256。不要收集进程环境或原始命令行。父 PID 必须已消失。若存在子进程，只有已被接管、启动指纹匹配，且无后代、无其他进程引用夹具时才可选。目录只有在原子登记的子进程也已退出、所有 cwd/句柄均无引用时才可选。

`protectedPaths` 可为项目和工作树额外设置保护路径。扫描拒绝仓库、管控目录、符号链接、跨设备节点、硬链接和非当前 UID 文件。正式操作需注入 `audit(entry)`，以及 `removeDirectory(evidence)` 或 `signalProcess(evidence)`。适配器须把路径身份或进程启动身份重新绑定到操作，确保最终执行时没有替换竞态，且仅在确认后返回 `true`。普通 PID 字符串或基于路径的盲删不符合执行契约。模块进行选择和多次复核；平台专用的执行原语由有授权的宿主提供。未确认全量库存时返回 `inventory-incomplete`。旧夹具没有可信注册时保留原状。

## 组装和验收

宿主组装时接 `status` 和 TUI 的角色行到 `query`，接 worker 调度与 `card release` 到 `startIdleReclaim` 和 `release`，接原生续接到 `decideResume` 和 `resumeCard`，接 role handover 到两个换班方法，接测试夹具清理到孤儿筛查，接 `project resume` 和 `worker resume` 到分层计划和执行。既有调用点的固定 SHA 及行号列于 [REPORT.md](REPORT.md)。

Skill 侧组装命令包括 `loom status --view roster`、`loom card resume CARD`、`loom card release CARD` 和 `loom project resume DIR`、`loom worker resume`。详细操作放在 [references/lifecycle.md](references/lifecycle.md)，在相关场景按需读取。

模块离线测试用 `npm test`，静态核对已存在的兄弟公开接口用 `npm run test:contract`。真机脚本支持只读盘点、显式隔离会话闭环与按 ID 回收有凭证的目录。命令、预期输出和故障处置见 [REPORT.md](REPORT.md)。

宿主也可以用 `observeSessions(inputs)` 批量写入从已验证作业绑定取得的观测。待对账条目保留，已结束或更新的代次累计时长。`readRoster(path, options)` 提供无副作用查询。`idleMsFor(record)` 允许宿主应用项目及 CLI 的 TTL。

`resumeKnown(identity)` 用于已经明确选定的同一 Worker 原生续作。自动卡片派发用 `resumeCard` 核对上下文证据。`cancelRotation(identity, { replacementLaunchId, proof })` 在接班实例已经退出且前任尚未被取代时清掉待确认记录。`recover(..., { delegatedLayer })` 由宿主验证调用者权限后，仅执行 `senior` 或 `worker` 层。
