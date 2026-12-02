ROTATION-IMPL-1 已交付独立高级角色影子评估器与一条命令换班编排，模块离线验收通过。

## 本卡基线与授权

- 在 `/Users/sun/Code/loom-pilot-cell` 执行 `"$LOOM_BIN" card check`，退出 0，返回 `verified`，无差项。分支 `pilot-cell`，基线 `304a5c000b9573f280a25b02f4398cbe057d6fc0`，WIP `+1065/-0`，账本 SHA-256 `a3236cb82dcb05e81f7764453fe639e86aada80f3f5e1a5938fbaca57cfcb3d4`。按卡面授权只写本模块。入场的 `MANIFEST.sha256` SHA-256 为 `91ecef979c811ff821be4f200d24ff6221c1efa3d3f2c41c5a0f7ac407867a6a`，逐项校验退出 0。
- 修订口径以卡面转述的 Super 指令 `f04a8042` 为准。设计原件 `docs/research/2026-12-02-rotation-triggers.md` 的 SHA-256 为 `81b296f409a3de41f2772fd8cf168d8de126e3851469c9937c564bc9243349d0`，其中固定的历史源码版本为 `loom_new@982bec1987d3e4c33ebfde8031fb74b8886cf9fc`。使用 `git show <SHA>:<path>` 和 `git grep -n … <SHA> -- daemon cli` 点读；`git show -s --format='%H %s' f04a8042` 在两个本地仓库均退出 128（unknown revision），因此仅作为派卡修订标识引用。核对时 `loom_new` 的 main 为 `74c48fd91fef57e6fc1443838b728c7033b724a4`，相较固定对象，所列接线文件中 `cli/loom.mjs` 与 `daemon/supervisor.mjs` 后续有改动。行号均使用固定对象，未写入 Loom 仓库。

## 历史失败机制及修复

| 历史错误 | 固定对象证据及根因 | 独立模块修复 |
| --- | --- | --- |
| `first-turn-missing-acknowledgement` | `daemon/sessions.mjs:829–845` 将随机确认码附在交接信封尾部。`daemon/supervisor.mjs:654–659,685–705` 先约束完成回合的原生绑定，随后把完整输出的首行与代码逐字比较。前导标题、Markdown 或确认行位置改变时，即使码正确也在 :689 先失败，流程在交接摘要、规则、事实和首项工作核验前退出。`:741–748,796–807` 把该问题直接传给 `failHandover`。`tasks/ROT-PASTE-1/RESULT.md:17` 记录遗漏确认码时前任留任及错误上报。 | 首轮观察以交接投递 ID、继任原生会话 ID 和已完成回合绑定。可用独立行的规范化确认码，也可用宿主核实且绑定简报哈希的首个业务回合。未确认、过时或不匹配的回合继续有界观察。 |
| `self-rotation-overdue` | `daemon/self-rotation.mjs:15–16,107–110` 把 15 分钟阈值套到建单的 `pending.at`。旧模式分支 `:229–245` 先比较该时刻，后检查空闲并启动；排队、等空闲、启动和首轮共享同一个计时。到限会直接调用 `failHandover`、取消并升级，有无真实送达及正在进行的首轮均不改变这条路径。另有 `:190–197` 从信号或上次失败时起，以三个后续完成回合或 15 分钟升级，`:138–145` 生成通知。 | 从确认送达之后开始首轮计时，默认 60 秒加 120 秒宽限，共三次观察同一投递。超过首轮窗口仅中止该次等待。耗尽重试才返回 `first-turn-unconfirmed` 并清理已识别的失败继任者。 |

## 接口与取值

- `evaluateRotation` 与 `evaluateRotations` 只返回结构化决策与幂等状态。Claude 固定绝对线 650k/850k，两个同代次相邻完成轮才满足硬线。agy 和 Codex 的默认压缩软硬线均为 3/5。硬线需文件及轮数共同复核，分别默认 6 MB/150 轮及 10 MB/150 轮。agy 压缩未知时采用 12 MB/250 轮的双复核。两次独立核实的事实错误立即形成候选，候选仍受安全窗口约束。评估默认 shadow，所有模式都只有决策记录。
- `lifecycle.rotateRole({project,role}, opts?)` 从名册解析前任、会话标识和完整运行配置。从白名单结构生成 ≤4,096 UTF-8 字节简报。启动及核验继任者、送达和确认、原子切换名册后，才经会话端口按 `graceful` 关闭前任。启动、交接、清理、切换与退休阶段可沿 `planId` 重试，项目锁与持久化计划互斥。旧的分步换班测试及调用协议保留。
- 切换前失败保留前任，已知继任者正常清理；启动结果无法确证时停在 `launching`，由注入端口按本次尝试核实。切换后的关闭失败可在前任仍可验证为在线时回切。若关闭可能已实际发生，则保留已核验的接班者在位，把退休停在 `retiring` 以免指回已退出的前任。这是“所有失败都恢复前任”的可证边界。宿主重启后的原生句柄接管、项目路由屏障和投递幂等由组装层提供，离线以假端口验证。
- 核心只依赖原有的公开端口和注入的窗口、简报、投递、回执及可选启动对账。兄弟包相对导入集中在 `lib/assembly.mjs`。包描述删除了本地路径安装依赖，隔离副本从源码直接测试。Skill 指引只更新按需读取的 reference。

## 组装调用点与未抽取项

以下为 `loom_new@982bec1987d3e4c33ebfde8031fb74b8886cf9fc` 的位置。

| 固定位置 | 后续组装 |
| --- | --- |
| `cli/surface.mjs:113–115`，`cli/loom.mjs:749–752`，`daemon/supervisor.mjs:2896` | 保留命令解析、项目范围及权限检查，显式高级角色命令接 `rotateRole({project,role})`。宿主从自己的权限、卡面及待办组装端口。 |
| `daemon/role-budget.mjs:57–81`，`daemon/supervisor.mjs:481–499,2240` | 把可信业务轮、原生压缩/字节和已核事实投影到 `evaluateRotation(s)`；保留时钟及业务事件调度，用模块的提议键归档影子评估。 |
| `daemon/self-rotation.mjs:55–113,180–281` | 旧版手写交接单、排队时钟和启动参数组装可在新命令迁移后按宿主版本收敛。现有授权、紧急换班、见证及阶段锁保留在宿主。 |
| `daemon/sessions.mjs:655–696,829–847`，`daemon/supervisor.mjs:654–706,733–767,781–808` | 窗口、路由、角色约束、首项业务核实、送达和投递交接适配到模块端口。重叠的确认文本判断及接班后的退休分支按宿主实际入口迁移。 |

原生遥测采集、CLI/daemon RPC、会话原生投递、角色权限、独立见证、业务队列转发与接班能力接管保留在宿主或兄弟模块。固定源码仅用于诊断及接线，未复制旧实现或迁移宿主测试。Loom 组装、真机换班、宿主全量、真实会话目录均在本卡执行范围之外。

## 测试、静态检查与固定对象

| 路径和命令 | 结果 |
| --- | --- |
| 模块根目录，`node --test test/rotation-evaluation.test.mjs test/role-rotation.test.mjs`（施工前，私有临时根和 HOME） | RED，退出 1，17 失败。旧模块缺少两个入口。 [日志](evidence/rotation-red.log) |
| 模块根目录，`node --test test/rotation-evaluation.test.mjs test/role-rotation.test.mjs test/lifecycle.test.mjs test/boundaries.test.mjs`（私有临时根和 HOME） | GREEN，退出 0，35 通过。 [日志及执行路径](evidence/rotation-tests.log) |
| 私有隔离副本，`npm_config_offline=true /opt/homebrew/bin/npm test`，独立 HOME、TMPDIR 和缓存 | 退出 0，42 通过、0 失败、0 跳过。确认无兄弟包及 `node_modules`。 [完整命令与日志](evidence/rotation-isolated.log) |
| 模块根目录，`/opt/homebrew/bin/node scripts/check-contract.mjs` | 退出 0。初版检查器用不允许嵌套花括号的正则定位返回对象，在 agent-state 扩展公开方法后误选辅助函数。现从目标公开工厂中读取完整顶层返回对象，继续验证方法和元数。 [兄弟清单、公开入口和包描述 SHA-256](evidence/rotation-contract.log) |
| 模块根目录，`node --check` 核查换班模块、名册及契约脚本 | 退出 0。 |
| 模块根目录，凭据形态和外联原语扫描 | 各 0 命中。 [命令及退出码](evidence/rotation-scan.log) |

两次合并扫描命令被 PreToolUse 拒绝，报 `Use the allowed provider transport for host egress.`。原命令及错误见本卡工具记录。随后在模块根分别执行本地凭据形态、外部地址及网络 API 扫描，均成功完成。

| 专项 | 测试名 |
| --- | --- |
| Claude 阈值、单轮、双轮、重复、缺失、跳轮及跨代次 | `Claude uses fixed 650k/850k lines and needs two consecutive distinct same-generation turns` |
| agy/Codex 95% 无效、压缩软硬线、双复核、显式 0 与未知区别 | `agy and Codex ignore context percentage; high compaction needs both corroborating readings` |
| 独立核实与代次边界 | `quality requires two independent verified factual errors within one registration` |
| 窗口阻塞、影子无执行、状态去重与冷却 | `invariant [idempotency] shadow assessments never execute and suppress repeated proposals` |
| 自动继承、紧凑简报、Markdown 回执、定序关闭与旧代次观察隔离 | `rotateRole inherits the roster profile, delivers a compact brief, then atomically switches before graceful close` |
| 结构化凭据拦截、在审及阻塞时等待 | `invariant [egress] unsafe summary and incomplete window stop before opening a successor` |
| 慢回执、错原生 ID、首个真实业务回合 | `invariant [retry] waits past one slow turn and accepts verified first real business receipt` |
| 启动、身份、送达、回执、写入与二次窗口错误均保留前任 | `invariant [retry] startup, identity, delivery, receipt, and pre-switch storage errors preserve the predecessor` |
| 并发与清理断点、不可证启动、原子写入结果不明、退休故障 | `invariant [idempotency] concurrent command and cleanup retry never create two pending successors`、`invariant [persistence] ambiguous startup needs scoped launch proof before another attempt`、`invariant [persistence] an ambiguous switch write never cleans the successor already in the roster`、`invariant [persistence] a failed close restores the verified predecessor; an uncertain close preserves the active successor` |

固定对象为 [MANIFEST.sha256](MANIFEST.sha256)，覆盖交付树内其余文件。模块根目录运行 `shasum -a 256 -c MANIFEST.sha256` 校验各项，`shasum -a 256 MANIFEST.sha256` 取得清单自身摘要。自身摘要随原卡回执登记。

## MODULE-LIFECYCLE-1 历史交付记录

MODULE-LIFECYCLE-1 已交付独立生命周期模块，离线测试通过，真机验收脚本交由 Super 的全权限 worker 运行。

## 基线与授权

- 在 `/Users/sun/Code/loom-pilot-cell` 执行 `"$LOOM_BIN" card check`，退出 0，返回 `verified`，无差项。分支 `pilot-cell`，基线 `304a5c000b9573f280a25b02f4398cbe057d6fc0`，WIP `+725/-0`。实际账本 SHA-256 `46ce759ab3604b8f578f3602c657c2866edd83d18005b37566331a00168f7e53`，含追加的 R78/C64，按首检结果施工。派工正文的早期摘要为 `5450669128d06a2b547574f6b7f0a7ece5914d1d8df2d3c43c9a589b882b0bde`。
- PATH 下的 `loom card check` 首次退出 1，报 `Unknown command card. See loom --help`。随后使用受管绝对路径，首检成功后才写模块。
- 含终端来源字面量的 heredoc 和两次文件补丁曾触发工具守卫，要求经项目定向读路径或受管守护进程操作。原调用和错误保留在卡工具记录。生命周期代码直接消费公开状态行中的来源字段。未执行真实终端读取、会话操作或发送。
- 模块、离线夹具、日志和测试用副本在 `/Users/sun/Code/exp-relay/agent-lifecycle/`。早期两次 npm 调用沿用环境的默认缓存设置，是否生成宿主 npm 日志未核。最终复制验收显式使用隔离缓存。`loom_new` 仅点读固定提交的接线位置。Loom 集成、宿主全量测试和真机执行均未做。

## 交付接口

| 能力 | 接口 |
| --- | --- |
| 原子名册、紧凑输出及中断对账 | `register`、`update`、`query`、`formatRoster`、`reconcile` |
| 自动闲置回收、一次提醒和定点释放 | `startIdleReclaim`、`reclaimIdle`、`release` |
| 同卡原生续接及拒绝原因 | `decideResume`、`resumeCard` |
| 新会话与交接回执核对、旧会话关闭 | `beginRotation`、`rotationHandover`、`confirmRotation` |
| 测试孤儿证据、候选列表与定点回收 | `createOrphanReclaimer().list/reclaim` |
| Super、项目高级角色、未结卡 worker 分层恢复 | `planRecovery`、`recoveryPlan`、`recover` |
| 三个兄弟包的可注入组装 | `createDefaultLifecycle` |

完整接口、阈值及证据协议见 [README.md](README.md)。按需读取的 Skill 命令导航见 [references/lifecycle.md](references/lifecycle.md)。

## 验证与固定对象

| 路径和命令 | 结果 |
| --- | --- |
| 模块根目录，`TMPDIR="$PWD/.scratch" node --test test/*.test.mjs` | 退出 0，22 通过、0 失败、0 跳过。[原始日志](evidence/node-test.log) |
| 本卡的临时副本，`npm test`，配置专用 HOME、TMPDIR 和 npm 缓存 | 退出 0，22 通过、0 失败、0 跳过。无兄弟包和 `node_modules`。[命令及日志](evidence/isolated-npm-test.log) |
| 模块根目录，`node scripts/check-contract.mjs` | 退出 0，静态核对工厂公开导出、接口参数数量及最少参数数、事件字段与假端口函数元数。第一次误数 `add` 解构参数为 7 个，退出 1；修正后识别为一个可选参数。[原始结果](evidence/contract.log) |
| 模块根目录，针对 JWT、API 密钥形态、鉴权头、邮箱和私钥块运行 `rg` | `rg` 退出 1，0 命中。[扫描命令及结果](evidence/credential-scan.log) |
| 模块根目录，`node --check scripts/live-accept.mjs` 和 `test -x scripts/live-accept.mjs` | 均退出 0。 |

`agent-session` 和 `agent-state` 在核对时缺少 `MANIFEST.sha256`，以 `package.json` 与公开入口哈希固定所见契约。

| 兄弟模块 | 清单 SHA-256 | 公开入口 SHA-256 | 包描述 SHA-256 |
| --- | --- | --- | --- |
| `agent-session` | 未提供 | `3649f61978939edf2e7fd3d34512e2ea09d873832113d16c6a33d241089aba58` | `d412040f9e0e57f6b68a161ed0cd9ab1a7050e589a5c8204d534ea54962b2a31` |
| `agent-state` | 未提供 | `6d21c805534c53a63e4829aa38bf867771809fb3d2e479f528e09d52b39444de` | `bc1eabe592071487bbdd46eaba2abbd7317096ec575df8ee58329c8b89ebfa92` |
| `agent-reminders` | `ecccafc7f1e420a85653142a0919c86dfe91c4c1f20562ca19555a5d6d9088cb` | `ec568ccb88ca4406ce00a196a65f7d9d1f5f91ea5a15524f123c6cab60e00e80` | `86a10a6acf76fbf790ac54ad0d8605db92af6f5ce257c5c17ab538a6e6abc36b` |

固定对象为 [MANIFEST.sha256](MANIFEST.sha256)。从模块根目录执行 `shasum -a 256 MANIFEST.sha256` 取其自身哈希，以 `shasum -a 256 -c MANIFEST.sha256` 校验所有制品。

| 安全验收项 | 测试名片段 |
| --- | --- |
| 5–6，原子落盘、并行写、实际进程异常退出、损坏及摘要上限 | `atomic roster reload`、`failed replace leaves prior roster`、`concurrent store instances`、`writer process exit before rename` |
| 7、9–11，角色豁免、干跑、身份检查、正常关闭、通知去重与失败 | `idle automatic reclaim closes only unassigned workers`、`idle identity mismatch fails closed` |
| 8，未知、冲突、过期、不可读、断流、关闭前状态变化 | `idle rejects missing, stale, conflicting, unknown and unavailable state` |
| 12–13，同卡决策、上下文阈值、换班先确认及显式覆盖 | `pure resume decisions`、`rotation keeps the old session`、`rotation launch, proposed profile and identity failures`、`rotation uses an explicit effort override` |
| 14–17，可信夹具、精确选择、父进程与句柄、PID 复用、路径替换和审计 | `orphan dry run only selects trusted`、`orphan requires absent parent`、`orphan process requires matching identity`、`orphan refuses execution without scoped mutation` |
| 19，Super 屏障、需新开、幂等、断点对账 | `recovery stops behind Super`、`interrupted close persists intent`、`recovery verifies a user-started Super` |
| 21、23–24，静态边界、脚本安全及假端口闭环 | `only the default factory imports sibling packages`、`live script read-only path`、`live script requires each confirmation`、`live exercise performs scoped native-ID close` |

## 真机验收脚本

由 Super 的全权限 worker 执行 [scripts/live-accept.mjs](scripts/live-accept.mjs)。依赖须已可按包名解析。`SPACE` 为获准的单一终端空间，`SCRATCH` 为当前 UID 独占的规范化绝对目录，权限为 `0700`。`TERMINAL_READER` 为获准读取器的绝对路径。

1. 只读盘点。执行 `./scripts/live-accept.mjs --roster "$ROSTER" --space "$SPACE" --scratch "$SCRATCH" --terminal-reader "$TERMINAL_READER"`。可追加 `--project ID --card ID` 定点预览。预期首条 `scope` 固定范围，随后 `reconcile` 按原生 ID 或地址与 CLI 对账，`idle-dry-run` 给候选或跳过原因，`resume-decision` 给续接或新开建议，`orphan-plan` 和 `recovery-plan` 给只读计划。只在独立 scratch 子目录保存观察数据。
2. 隔离会话闭环。先用本机 Codex app-server 的 `account/read` 核验付费套餐，再追加 `--exercise-session --confirm CLOSE-OWNED-CANARY`。`canary-scope` 打印独立目录和 `gpt-6.2-sol`。脚本登记 worker，等待 50 ms 闲置阈值，验证正常关闭和隔离收件箱回执，然后按原生 ID 续作、核验换班交接与新会话，并读取重启恢复计划。预期 `canary` 显示 `released-resumed-rotated-released` 和 `sameNativeId: true`。脚本尝试关闭本次创建的会话进程，`canary-native` 提供宿主删除原生会话的精确 ID。取证后由宿主按独立目录、原生 ID 和进程回执核对并回收验收目录及会话记录。
3. 孤儿盘点或定点回收。追加 `--orphan-provider "$SCRATCH/orphan-provider.mjs"`，文件须导出基于可信注册和完整库存的 `orphan`。`orphan-plan` 只列有凭证的候选；没有可靠适配器时显示 `inventory-unconfigured`。确定一个目录后追加 `--reclaim-directory ID --confirm-directory DELETE-SELECTED-FIXTURE`，先见 `confirmed-directory` 的精确对象，再见 `directory-result`。已执行的目录清理不可逆，证据变化时保留对象并跳过。此脚本的进程候选只读列出。

## 组装调用点及未抽取项

只读来源固定为 `loom_new` 提交 `b28045144e9c0cbcf8a96d1c94b3bcd9965374b5`，核对时 main 同一提交。旧逻辑未复制，旧测试无迁移替代关系。

| 现有位置 | 后续接线及改动 |
| --- | --- |
| `daemon/supervisor.mjs:1303`、`cli/status.mjs:101`、`cli/status-summary.mjs:182`、`cli/status-tui.mjs:81` | 角色注册和活动接 `register/update`，名册角色行改用 `query/formatRoster`。宿主保留其他状态栏及访问控制。 |
| `daemon/supervisor.mjs:1415`、`daemon/worker-retention.mjs:172`、`daemon/sessions.mjs:1425` | 闲置调度接 `startIdleReclaim`，显式释放接 `release`，迁除重复闲置关闭分支。宿主继续维护卡状态和投递。 |
| `daemon/resume-capabilities.mjs:64`、`daemon/worker-retention.mjs:49`、`daemon/sessions.mjs:1532` | 用已有原生能力与上下文证据填名册，同卡续接选择迁至 `decideResume/resumeCard`。 |
| `daemon/self-rotation.mjs:22`、`daemon/self-rotation.mjs:180`、`daemon/worker-handoff.mjs:59`、`daemon/sessions.mjs:1386` | 接换班方法及回执验证，迁除重复的关闭旧实例和登记替换。宿主保留投递、权限与别名切换。 |
| `daemon/processes.mjs:42`、`daemon/processes.mjs:85`、`daemon/processes.mjs:90`、`daemon/worker-environment.mjs:41`、`cli/status.mjs:164` | 接可信测试夹具注册和完整库存。宿主保留生产残余进程指标，按平台提供测试删除与信号适配器。 |
| `cli/loom.mjs:586`、`daemon/recover.mjs:87`、`daemon/recover.mjs:194`、`daemon/global-registry.mjs:243`、`daemon/super-up.mjs:69` | 保留用户启动 loomd 与 Super 的入口，项目注册与未结卡输入分层计划。迁除重复恢复排序。 |

原生 CLI/TUI、状态采集、提醒投递、项目权限和平台清理执行器由宿主及下层负责。默认会话模块尚未落实显式 effort，默认工厂会拒绝该操作。此类续接及换班需要支持 effort 的运行时端口。真机对账、真实兄弟模块联调及本机库存完整性留给 Super 的全权限 worker 验收。

## 真机验收

2026-12-01 在本机执行。两次通过 `account/read` 核验本机 Codex 0.172.0 为 Pro，验收只输出套餐名。使用 Node.js 25.9.0、OAR 0.130.1、`gpt-6.2-sol` 和私有临时目录。先对隔离空名册运行默认只读入口，再追加 `--exercise-session --confirm CLOSE-OWNED-CANARY`。记录见 [真机回执](evidence/live-accept.log)。

| 验收项 | 结果 |
| --- | --- |
| 只读干跑 | 退出 0，输出名册对账、闲置预览、续接决策、孤儿配置状态及恢复计划。干跑未创建名册。 |
| 名册和闲置回收 | 真实 Codex 完成首轮后登记 `live`。宿主把已完成的首轮映射为 `done`。超过 50 ms 后仅对该 worker 预览并执行，结果为 `released`。 |
| 正常关闭和提醒 | 复跑的 3 次 `agent-session` 关闭均为 `graceful`、`forced=false`，`checkClosed` 分别复核到 0 个残留 PID。`agent-reminders` 实际投递 1 条，收件人为隔离的 Leader 收件箱。 |
| 同卡续接 | 原生 ID 相同，启动 ID 更新，Codex 完成独立的续作回合。 |
| 换班 | 持久化交接单包含原会话、卡片及替代代次。新 Codex 会话完成启动回合，原生 ID 不同。隔离宿主回执确认后关闭旧会话并切换名册。 |
| 整机重启恢复计划 | 以重新加载落盘名册模拟启动，使用测试 Super、Leader、Auditor 和真实 worker 的最新代次核对分层。顺序为 Super → Leader/Auditor → 未结卡 worker。 |

孤儿盘点使用 `/private/tmp` 直属 `lw-*`、`lt-*` 目录元数据和 `lsof` 的 PID、文件引用。扫描未发现 `.loom-test-fixture` 标记，本轮也无可信历史夹具登记，因此没有可核实为 Loom 测试的遗留对象。按证明门槛执行定点回收。

| 孤儿类型 | 可证实属于 Loom 测试 | 满足定点回收条件 | 已回收 |
| --- | --- | --- | --- |
| 进程 | 0 | 0 | 0 |
| 目录 | 0 | 0 | 0 |

真机脚本此前仅覆盖主动关闭和同 ID 续接。先调整回归断言并验证旧脚本失败，再在原脚本补齐闲置预览与回收、提醒投递、续作回合、换班、恢复计划及关闭复核。离线测试 22 项通过，兄弟模块契约核对与脚本语法检查通过。

两次闭环共生成 4 条原生 Codex 会话。用回执 ID、隔离 cwd 和模型核对后，经 app-server `thread/delete` 清理 4 条。原生查询、数据库、转录及会话附属文件的残留均为 0。复核本轮测试进程、HC 测试终端和空间、临时目录均为 0。两次闭环均采用无头通道。本报告及脱敏验收回执作为交付证据保留。
