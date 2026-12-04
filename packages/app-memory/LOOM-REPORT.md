从 loom_new 固定的 main @ 29c0ff923a44a4a11568220039f361f98d8265ff 抽取的独立 agent-memory 模块在原目录和空环境副本中均通过 533 项测试。

## 交付与首检

- 模块目录为 `/Users/sun/Code/exp-relay/agent-memory/`。包为纯 ESM，无第三方依赖，入口、安装和配置见 [README.md](README.md)。
- 托管 CLI `/Users/sun/Code/loom-pilot-cell/.project/loomd/bin/loom card check` 返回 `firstReportCheck.status=verified`、`mismatches=[]`。Worker 基线为 `goal5/codex-switch @ 3fc52498c30c29e0dcd156b4a5c6ad337d260650`。验收前再次检查，源码 main 仍指向固定提交，源码和 Worker 工作树的 `git status --porcelain=v1` 均为空。
- `/Users/sun/.local/bin/loom card check MODULE-MEMORY-1` 返回 `Unknown command card. See loom --help`，随后改用托管 CLI 通过首检。目标目录尚无 Git，按卡面授权直接交付。
- 裁决账本实测 SHA-256 为 `2d04d92261e02817f94df10f1bfff262c05e2959da878825e06ea62837ded30f`，与托管首检和派工基线一致。卡面正文另列 `48d6d7cd60761146c0a4f027636b1532b40862d5a78146c8d1028bd45c80d8dc`。实测账本 R73/C60 明确允许本卡按目标路径抽取和测试。请 Leader 在交审时复核卡面哈希差异并向 Super 转达。
- 一次注入测试迁移命令在执行前被守卫拦截，错误原文为 `The host grant excludes credentials, protected trees and unrelated runtimes.` 原命令为目标目录内运行 `python3 - <<'PY'` 迁移脚本，随后执行 `node --test --test-reporter=dot organizer/memory-injection.test.mjs memory/memory.test.mjs`。完整 here-doc 随本卡工具回执保留。随后采用独立的内存投递夹具和纯启动配置测试。
- 制品由 [MANIFEST.sha256](MANIFEST.sha256) 固定，可在模块根目录执行 `shasum -a 256 -c MANIFEST.sha256` 复核。清单自身的 SHA-256 由门禁在清单生成后计算。

## 接口和实现

- `createMemory({storageDir, project, ...})` 创建实例，提供 `write/update/invalidate`、`get/list`、`search/recall`、`index/rebuild`，以及 `extract`、`proposals`。调用方注入管理身份、存储、附加权限、证据校验、时钟和提取器。角色限制、读授权、CAS、请求去重和回执过期仍在库内执行。
- 老的用户层和项目层规则、Markdown 和索引逻辑、去标识化、提案审批、离线 CAS 缓存、增量和历史 shipper 均有模块内实现和单测。shipper 界面保持内部，仅通过调用方提供的 IO、确认和发送函数工作。
- 模块保留每轮和阶段预算、候选过滤、最小输出余量、跨日恢复及毒丸批次处置。清理后已存用户层条目、Worker 原文、被限制的投递和原始执行错误留在执行器输入之外。自定义分类器追加规则，内置脱敏仍生效。

## 验证

| 执行位置及命令 | 结果 |
| --- | --- |
| `/Users/sun/Code/exp-relay/agent-memory/`，`/opt/homebrew/bin/npm test`（脚本为 `node --test`） | 退出 0。533 通过，0 失败、跳过或待办。 |
| 全新临时目录内复制的模块，`/opt/homebrew/bin/npm test` | 退出 0。533 通过，0 失败、跳过或待办。副本带自身源码与测试，未安装依赖。 |

两次均用 `env -i`，只提供原生工具 PATH、临时 HOME、临时 TMPDIR 和 npm 离线配置。使用 Node v26.13.1、npm 11.20.0。实际执行路径、命令和测试记录见 [TEST-RESULTS.txt](TEST-RESULTS.txt)。

入口测试静态检查模块内源码与测试的导入。外部文件和源码仓库绝对路径命中数为 0。依赖类型只有本包入口、包内相对文件和 Node 内建模块。生产源码不含网络及进程发起能力，测试执行器为本地夹具。运行时状态由 `storageDir` 注入，源码里的 `.project/...` 字样仅用于旧证据元数据和兼容格式。

凭据形态扫描覆盖 JWT、常见 API 密钥、Bearer 值、邮箱和私钥块。使用 `rg -l -g '*.mjs' -g '*.json' -g '*.md' -g '*.txt' -e <各形态正则> .`，只统计路径，不输出匹配内容。结果见本报告后的制品核验记录。

## 旧数据兼容

| 原文件 | 本包目标路径 | 兼容说明 |
| --- | --- | --- |
| 原运行时目录 `memory-v1.json` | `storageDir/memory-v1.json` | JSON 字段、逻辑 Markdown、回执和授权结构兼容。保留原 `project` 值、角色主体和会话 ID 可继续按原作用域去重。 |
| 原运行时目录 `memory-extractor.json` | `storageDir/memory-extractor.json` | 预算、游标、待审提案及可恢复应用计划结构兼容。注册执行器时按原事件 ID 提供已确认历史。 |
| `.project/memory/items/`、`.project/memory/INDEX.md` | `storageDir/legacy/items/`、`storageDir/legacy/INDEX.md` | 保留 frontmatter、正文和逻辑索引路径。提供原项目证据根与证据校验适配器，调用 `rebuild` 可重建索引。 |

迁移可在停止原写入方后离线复制。旧文件也可在把路径移回原位置并保持证据可用后由旧实现打开。模块从注入边界重新验证内容，原始 git、会话及投递证据仍由调用方持有。单目录使用一个活动写入实例。

## 后续组装调用点

| 来源文件与行号 | 组装操作 |
| --- | --- |
| `cli/loom.mjs:671,733`、`cli/memory.mjs:7,13,28` | 将 `mem` 操作转交 `write/update/invalidate/get/search/proposals`，在 CLI 层保留命令解析、错误码和 JSON 输出。旧 `memory search` 可保留为迁移期入口，整合存储后映射至 `search`。 |
| `daemon/memory.mjs:31,52,68,103`、`daemon/supervisor.mjs:181,1784,2269,2517,2772` | 用一个实例替换原存储、读写分派和显式记忆监听，认证后传入绑定。用 `extract` 接收已确认回合和账本，使用 `index/rebuild` 导出和重建索引。 |
| `daemon/memory-extractor-input.mjs:83,120`、`daemon/memory-events.mjs:31` | 由宿主归一化历史、工具与送达证明，传给 `extract({rows, readTurns, messages, events, ledger})`。 |
| `daemon/memory-extractor.mjs:170`、`daemon/memory-stage.mjs:16`、`daemon/supervisor.mjs:490,2524,2611` | 注入执行器并在宿主侧解码返回。调用 `extract`，关停时等待进行中的调用。替换旧提取器默认传输，保留经批准的宿主执行策略。 |
| `daemon/supervisor.mjs:2774,3098`、`daemon/memory-proposals.mjs:268` | 提案命令改调 `proposals`，内部审核使用 `strictScope`。由 Auditor 绑定列项目待审项，接回门禁渲染。用户级索引和查看辅助 RPC 保持 Super 检查后调用 `index/get`。 |
| `daemon/sessions.mjs:119,751,760,801,890,904,989`、`daemon/supervisor.mjs:2411,2423` | `recall` 提供启动提示、附件、增量与同轮提醒。宿主继续负责事件触发、送达、重试时复验授权、确认后更新游标。保留旧 Markdown 启动块直到现有数据完成迁移。 |
| `daemon/codex-launch.mjs:8`、`daemon/codex-holder.mjs:20`、`daemon/oar.mjs:25,109,126`、`runtimes/tui/transport.mjs:18,72` | 取 `recall` 的启动提示，复用现有原生隔离配置和压缩事件处理。 |
| `cli/cost.mjs:199,205`、`cli/status.mjs:381,494` | 使用提取指标和索引可读率，运行时轮次、换班和事实遗漏等由宿主继续计量。 |

## 宿主相关留项

- Loom CLI/RPC、会话能力令牌验签、原生会话启动和换班、SQLite/原生历史采集、业务通知与门禁落盘仍属于 Loom。模块测试通过注入的绑定、完成事件和投递记录检查相应记忆规则。
- 供应商传输、认证头、Keychain 读取、OpenCode CLI 及本地转发服务属于旧 `daemon/memory-stage.mjs` 的运行时实现。测试迁移为注入执行器的成功、不可用、瞬态故障和内容故障，保留脱敏、预算、恢复及重试断言。
- `memory/compact-hook.mjs` 的宿主 stdin/stdout 外壳与 `daemon/release.mjs` 的发布扫描器留在 Loom。模块测试直接覆盖压缩事件后的索引和模块文件哈希变更。
- 未运行宿主测试，宿主断言中涉及真实启动进程、会话线程继承、命令退出码、载体传输、原生历史及换班指标的子项留到后续组装验证。迁移测试的逐项对应关系如下。

## 测试迁移对照

入口新增的边界测试在 `index.test.mjs`。下列测试名以源码内的定义表示。模板名称对应原循环的参数化用例，定义下的子测试随主体迁移。

### `memory/memory.test.mjs` → `memory/memory.test.mjs`

| 原定义行 | 原测试 | 模块测试 | 迁移方式 |
| --- | --- | --- | --- |
| 22 | release digest changes when a memory source file changes | package file digest changes when a memory source file changes | 复核模块文件哈希。发布扫描器留在宿主。 |
| 36 | writes bounded Markdown items and rebuilds a one-line-per-item index | 同名（41 行） | 保留原断言。 |
| 54 | checks paths and SHAs at write and filters failed, expired and replaced items | 同名（59 行） | 保留原断言。 |
| 75 | verifies an explicit extensionless project source and rejects external aliases | 同名（79 行） | 保留原断言。 |

### `memory/v1-core.test.mjs` → `memory/v1-core.test.mjs`

| 原定义行 | 原测试 | 模块测试 | 迁移方式 |
| --- | --- | --- | --- |
| 57 | U01 fixed role prompts and memory write decisions | 同名（57 行） | 保留原断言。 |
| 112 | U02 revises one fact in place and forget survives old request replay | 同名（112 行） | 保留原断言。 |
| 152 | U03 enforces the role and scope matrix using session identity | 同名（152 行） | 保留原断言。 |
| 212 | U03 forbids a Leader from forgetting a ruling | 同名（212 行） | 保留原断言。 |
| 227 | U03 rejects another project’s Leader editing or forgetting a local entry by ID | 同名（227 行） | 保留原断言。 |
| 249 | Goal 3f Auditor and Leader cannot create, revise, forget or supersede user entries | 同名（249 行） | 保留原断言。 |
| 278 | U04 reviews candidates at card close and imports legacy rulings | 同名（278 行） | 保留原断言。 |
| 399 | Goal 3e replaying a merge is idempotent and changing its target or body conflicts | 同名（399 行） | 保留原断言。 |
| 457 | Goal 4a write receipts reject changed requests across all write operations | 同名（457 行） | 保留原断言。 |
| 527 | Goal 4a successful retries reserve their new request IDs across restarts | 同名（527 行） | 保留原断言。 |
| 583 | Goal 4a request matching survives reopening from a JSON snapshot | 同名（583 行） | 保留原断言。 |
| 621 | Goal 4a changing a put replay after forget conflicts without leaking the old body | 同名（621 行） | 保留原断言。 |
| 663 | Goal 3e merge redacts the body in the receipt and throughout persisted state | 同名（663 行） | 保留原断言。 |
| 693 | U04 integrated write applies authorization, validation, redaction, dedup and CAS across reads | 同名（693 行） | 保留原断言。 |
| 771 | M1 forgetting a merge target purges the source candidate and its old receipts | 同名（771 行） | 保留原断言。 |
| 803 | Goal 4a changed proposal and merge replays conflict after forgetting merged entries | 同名（803 行） | 保留原断言。 |
| 870 | M1 merge after forgetting the ${forgottenEntry} rejects the ${targetChoice} target with the ${requestIdChoice} request ID | 同名（870 行） | 保留原断言。 |
| 921 | M1 ${role} can forget a ${status} ${kind} candidate | 同名（921 行） | 保留原断言。 |
| 958 | M3 a Leader cannot commit a private lesson | 同名（958 行） | 保留原断言。 |
| 964 | M5 put atomically supersedes an old ruling and removes it from the index | 同名（964 行） | 保留原断言。 |
| 996 | M5 put rolls back when a supersedes target is ${invalidTarget} | 同名（996 行） | 保留原断言。 |
| 1020 | Goal 3a put returns identical errors for foreign and unknown supersedes targets | 同名（1020 行） | 保留原断言。 |
| 1055 | Goal 3b a private ${kind} cannot supersede a shared ruling | 同名（1055 行） | 保留原断言。 |
| 1072 | Goal 4c a stale supersedes revision conflicts after replacement without exposing foreign targets | 同名（1072 行） | 保留原断言。 |
| 1128 | Goal 3b a private ruling can supersede another private ruling | 同名（1128 行） | 保留原断言。 |
| 1145 | Goal 3d put rejects a ${version} supersedes target revision | 同名（1145 行） | 保留原断言。 |
| 1167 | Goal 3d put rejects the whole replacement when only the second target revision is stale | 同名（1167 行） | 保留原断言。 |
| 1187 | M10 fixed role prompts explain citation syntax and show for reading on demand | 同名（1187 行） | 保留原断言。 |
| 1198 | T100 syncLedger automatically retires rulings removed from rulings.md | 同名（1198 行） | 保留原断言。 |
| 1231 | T103 syncLedger guardrails: missing, empty, or unparseable rulings.md retires nothing and non-ledger entries stay active | 同名（1231 行） | 保留原断言。 |
| 1281 | R41 writing rules explicitly state feedback-&gt;lesson and project-&gt;ruling storage mapping boundaries | 同名（1281 行） | 保留原断言。 |
| 1294 | T108 defect 4: store maintain() bounds expiredReceipts and turns by evicting oldest fingerprints | 同名（1294 行） | 保留原断言。 |

### `memory/v1-identity-launch.test.mjs` → `memory/v1-identity-launch.test.mjs`

| 原定义行 | 原测试 | 模块测试 | 迁移方式 |
| --- | --- | --- | --- |
| 43 | U12 stable project keys across roots, remotes, subpaths and worktrees | 同名（43 行） | 保留原断言。 |
| 108 | U13 automatically migrates a unique in-place path-to-Git binding | 同名（108 行） | 保留原断言。 |
| 131 | 'U13 requires a Super decision for ' + name | 同名（131 行） | 保留原断言。 |
| 227 | 'U19 native memory launch overrides for ' + mode | 同名（227 行） | 保留原断言。 |

### `memory/v1-read-auth.test.mjs` → `memory/v1-read-auth.test.mjs`

| 原定义行 | 原测试 | 模块测试 | 迁移方式 |
| --- | --- | --- | --- |
| 27 | U07 启动索引先授权再排序和截断，search 按标题和关键词匹配，show 返回正文 | 同名（27 行） | 保留原断言。 |
| 74 | U08 ACK 丢失时复用批次，确认接管后推进游标 | 同名（74 行） | 保留原断言。 |
| 115 | U08 重试前撤权，只有确认未接管才重新调度 | 同名（115 行） | 保留原断言。 |
| 155 | U09 只统计当轮授权的真实根轮引用，按最后有效使用过期，显式遗忘发布撤回 | 同名（155 行） | 保留原断言。 |
| 217 | U10 各读取入口使用同一角色授权，猜测未授权 ID 与未知 ID 同响应 | 同名（217 行） | 保留原断言。 |
| 281 | Goal 4b/d direct access requires a history classifier for every source and filter | 同名（281 行） | 保留原断言。 |
| 311 | Goal 3f user entries are visible according to role and review-card authorization | 同名（311 行） | 保留原断言。 |
| 352 | Goal 3f Auditor and Leader receive user preference and ruling additions and withdrawals in delta | 同名（352 行） | 保留原断言。 |
| 375 | U11 跨项目共享只读授权受角色、期限、撤销和卡片权限约束 | 同名（375 行） | 保留原断言。 |
| 439 | Goal 4e cross-project grants survive restart and revocation and expiry disable all reads | 同名（439 行） | 保留原断言。 |
| 530 | M2 cross-project grant: ${name} | 同名（530 行） | 保留原断言。 |
| 564 | M4 an Auditor can revise and restore a stale lesson and cannot edit an active lesson | 同名（564 行） | 保留原断言。 |
| 597 | M6 a cross-project Worker attachment uses the receiving card permissions | 同名（597 行） | 保留原断言。 |
| 616 | M8 delta retry reuses the original batch after an entry ages to stale | 同名（616 行） | 保留原断言。 |

### `memory/v1-shipper.test.mjs` → `memory/v1-shipper.test.mjs`

| 原定义行 | 原测试 | 模块测试 | 迁移方式 |
| --- | --- | --- | --- |
| 11 | U15 ships complete UTF-8 lines and checkpoints only contiguous ACKs per generation | 同名（11 行） | 保留原断言。 |
| 89 | U16 projects paged OpenCode records once per native ID and version without SQLite reads | 同名（89 行） | 保留原断言。 |
| 141 | U17 publishes and schedules retryable cleanup once after the final raw ACK | 同名（141 行） | 保留原断言。 |
| 193 | U18 rebuilds derived history and reports Git gaps and age or size retention boundaries | 同名（193 行） | 保留原断言。 |

### `memory/v1-validate-cas.test.mjs` → `memory/v1-validate-cas.test.mjs`

| 原定义行 | 原测试 | 模块测试 | 迁移方式 |
| --- | --- | --- | --- |
| 55 | Goal 3c store.write refuses every body-writing operation without a sensitivity classifier | 同名（55 行） | 保留原断言。 |
| 124 | Goal 4b/d store history requires a classifier for raw and persisted records | 同名（124 行） | 保留原断言。 |
| 150 | U05 validates Markdown, deduplicates by layer and rebuilds the index | 同名（150 行） | 保留原断言。 |
| 214 | U06 uses observed provenance and redacts writes, promotions and history | 同名（214 行） | 保留原断言。 |
| 292 | U14 preserves CAS and replay receipts while disconnected writes stay in the outbox | 同名（292 行） | 保留原断言。 |
| 346 | M7 offline show hides a cached body when the local binding is ${name} | 同名（346 行） | 保留原断言。 |
| 367 | M9 merging a candidate records web and MCP observations from the reviewer session | 同名（367 行） | 保留原断言。 |

### `daemon/memory-extractor.test.mjs` → `organizer/memory-extractor.test.mjs`

| 原定义行 | 原测试 | 模块测试 | 迁移方式 |
| --- | --- | --- | --- |
| 242 | 5e key stays out of state, diagnostics and the gate packet after ${scenario} | 5e fixture marker stays out of state, diagnostics and reviews after ${scenario} | 保留四种成功或失败结果的持久化、诊断和审核边界。认证头由消费方负责。 |
| 290 | 5e ${format}: mandatory redaction with redact:false and senior-turn isolation | 5e ${arrayResult ? 'array' : 'accounted'} extractor results preserve redaction and senior-turn isolation | 将两种供应商协议替换为两个受支持的回调结果形状，逐项核对脱敏和回合范围。 |
| 340 | 5e maxInputBytes: rejects a multibyte turn and accepts a small turn on the same day | 同名（39 行） | 保留模块断言，宿主夹具经注入。 |
| 364 | 8b per-turn extractor skips ' + label + ' without spending quota | 同名（63 行） | 保留模块断言，宿主夹具经注入。 |
| 375 | 8b per-turn extractor still processes substantive Leader and Auditor replies | 同名（74 行） | 保留模块断言，宿主夹具经注入。 |
| 398 | '8b per-turn extractor processes substantive reply: ' + reply | 同名（97 行） | 保留模块断言，宿主夹具经注入。 |
| 406 | 8b per-turn extractor honors a policy call cap above the old default of 40 | 同名（105 行） | 保留模块断言，宿主夹具经注入。 |
| 423 | 8b per-turn extractor spends up to the policy token cap and reports dailyTokens | 同名（122 行） | 保留模块断言，宿主夹具经注入。 |
| 448 | 5e ${limit}: counters survive restart and block requests until the next day | 同名（147 行） | 保留模块断言，宿主夹具经注入。 |
| 472 | 5e failed HTTP turn is never replayed on idle ticks, restart or a new day | 同名（171 行） | 保留模块断言，宿主夹具经注入。 |
| 498 | 5e nonempty turn proposals require scoped review before changing memory | 同名（197 行） | 保留模块断言，宿主夹具经注入。 |
| 578 | 5e OpenCode receives L1 only at gate and phase and routes valid staged proposals | 5e stage extractor receives L1 only at gate and phase and routes valid staged proposals | 用注入的阶段执行器取代原 CLI。 |
| 723 | R23 stage child and upstream history exclude worker file contents | R23 stage callback and serialized request history exclude worker file contents | 分别检查回调输入和序列化请求。 |
| 745 | stage with an empty library preserves a targetless user correction after a failed attempt | 同名（366 行） | 保留模块断言，宿主夹具经注入。 |
| 770 | stage runs with only v1 shared project memory | 同名（391 行） | 保留模块断言，宿主夹具经注入。 |
| 784 | stage fixture traps PATH lookups and pins the child to its stand-in | invariant [egress] defaults keep the extractor offline and still record verified explicit memory | 原 PATH 搜索断言依赖宿主进程。模块测试证明默认为本地处理和零执行器外联。 |
| 798 | synthetic key echoed in a successful ${stage ? 'stage' : 'turn'} proposal is redacted | 同名（407 行） | 保留模块断言，宿主夹具经注入。 |
| 837 | 5f pilot cost measures model overhead, extractor usage, rotation, fact misses and proposal pass rate | 5f module metrics count extractor usage and unreviewed proposals across reopening | 保留提取用量与统计，原进程轮次、换班、事实遗漏指标属于宿主。 |
| 914 | 8f ${surface} teaches the unified durable memory writing rules | 同名（495 行） | 保留模块断言，宿主夹具经注入。 |
| 925 | 6e.2 per-turn DeepSeek request includes the four-type observation and empty-output rules | 同名（506 行） | 保留模块断言，宿主夹具经注入。 |
| 938 | 6e.2 per-turn extractor rejects supported noise and queues a durable observation | 同名（519 行） | 保留模块断言，宿主夹具经注入。 |
| 976 | 8f empty and mixed extractor turns accumulate diagnostics in cost and status across restart | 同名（557 行） | 保留模块断言，宿主夹具经注入。 |
| 1016 | 8f extractor attributes duplicates, noise, and unauthorized candidates to distinct filter reasons | 同名（597 行） | 保留模块断言，宿主夹具经注入。 |
| 1037 | 6e.5 memoryPilot counts readable index rows and computes reviewed proposal acceptance | 同名（618 行） | 保留模块断言，宿主夹具经注入。 |
| 1073 | 8a readable index metrics count titled short IDs with or without a hook | 同名（651 行） | 保留模块断言，宿主夹具经注入。 |
| 1106 | 6e.2 stage upstream receives observation rules and queues nothing for an empty result | 同名（684 行） | 保留模块断言，宿主夹具经注入。 |
| 1121 | 6e.2 stage organizer rejects supported noise even when it names an existing memory | 同名（699 行） | 保留模块断言，宿主夹具经注入。 |
| 1140 | 6b R25: stored user preferences and rulings stay out of turn and stage requests | 同名（718 行） | 保留模块断言，宿主夹具经注入。 |
| 1171 | 6e.3 R25 and R23: synced ledger ruling is indexed locally and never sent to organizers | 同名（749 行） | 保留模块断言，宿主夹具经注入。 |
| 1204 | 6b stage sends worker activity without any raw worker reply lines | 同名（782 行） | 保留模块断言，宿主夹具经注入。 |
| 1229 | 6b reserves the provider input estimate and maximum output within the remaining daily tokens | 同名（807 行） | 保留模块断言，宿主夹具经注入。 |
| 1254 | 6b competing stage requests keep outstanding and settled tokens within the daily limit | 同名（832 行） | 保留模块断言，宿主夹具经注入。 |
| 1310 | 6b stage catches up a daily-cap window at the next boundary exactly once | 同名（888 行） | 保留模块断言，宿主夹具经注入。 |
| 1362 | 6b stage splits a single boundary over maxInputBytes and continues at the next boundary | 同名（940 行） | 保留模块断言，宿主夹具经注入。 |
| 1393 | 6b stage batches an accumulated window over maxInputBytes after consecutive upstream failures | 同名（971 行） | 保留模块断言，宿主夹具经注入。 |
| 1441 | 6b stage warns and skips a single turn over maxInputBytes while processing later history | 同名（1019 行） | 保留模块断言，宿主夹具经注入。 |
| 1472 | 6b stage preserves a normal turn when the ${name} | 同名（1050 行） | 保留模块断言，宿主夹具经注入。 |
| 1518 | 6b stage recovers a failed history window at the next boundary after ${failure} | 6b stage recovers a failed history window at the next boundary after an upstream error；invariant [retry] an unavailable stage executor retains the window for the next boundary | 以注入执行器故障和不可用替换传输及凭据读取。 |
| 1558 | 6b stage never resends a successful window ${queued ? 'after queueing a correction' : 'with an empty library and no correction'} | 同名（1128 行） | 保留模块断言，宿主夹具经注入。 |
| 1588 | R3B extractor only forwards inbox bodies from allowlisted sources | 同名（1617 行） | 保留模块断言，宿主夹具经注入。 |
| 1712 | R3B extractor excludes raw red escalation evidence from outbound requests | 同名（1675 行） | 保留模块断言，宿主夹具经注入。 |
| 1750 | T100 reference pointers are not misclassified as noise while repo source paths remain filtered | 同名（1159 行） | 保留模块断言，宿主夹具经注入。 |
| 1778 | T100 per-turn extractor runs on NOREPLY turns when received includes a Super or user message and skips worker-only NOREPLY | 同名（1187 行） | 保留模块断言，宿主夹具经注入。 |
| 1812 | T103 isNoise filters real repo directories without extensions and allows arbitrary non-repo external pointers without keyword allowlists | 同名（1221 行） | 保留模块断言，宿主夹具经注入。 |
| 1846 | T108 defect 1: stage library trimming prioritizes rulings and newer entries over alphabetical id order | 同名（1255 行） | 保留模块断言，宿主夹具经注入。 |
| 1886 | T108 defect 2a: extractor skips HTTP request when remaining dailyTokens cannot fit minimal valid JSON output | 同名（1295 行） | 保留模块断言，宿主夹具经注入。 |
| 1908 | T108 defect 2b: failed HTTP calls without usage do not permanently lock the pessimistic output reserve in day.charged | 同名（1317 行） | 保留模块断言，宿主夹具经注入。 |
| 1938 | T108 defect 3: stage organizer dead-letters a poison batch after consecutive failures and advances to subsequent healthy history | 同名（1347 行） | 保留模块断言，宿主夹具经注入。 |
| 1979 | T108 defect 4: extractor state bounds turns, stageTurns, boundaries, and days by evicting oldest entries | 同名（1388 行） | 保留模块断言，宿主夹具经注入。 |
| 2025 | T127 r2 case 1: evicting &gt;2000 senior turns in one daemon lifetime does not replay evicted turns on next tick | T127 r2 case 1: evicting &gt;2000 senior turns in one module lifetime does not replay evicted turns on next tick | 注入等价的已完成回合替代写入原生历史。 |
| 2060 | T127 r2 case 2: backlogged stage boundaries count at most 1 failure per batch in a single tick without skipping stageAt | 同名（1458 行） | 保留模块断言，宿主夹具经注入。 |
| 2090 | T127 r2 case 3: dead-letter skipping a poison stage batch after 3 content failures increments diagnostics counter | 同名（1488 行） | 保留模块断言，宿主夹具经注入。 |
| 2117 | T127 r2 case 4: transient 429, 5xx, and ECONNRESET errors across 3 ticks do not dead-letter skip the stage batch | 同名（1515 行） | 保留模块断言，宿主夹具经注入。 |
| 2161 | invariant [retry] a nonzero OpenCode exit for ${stderr} ${contentFailure ? 'dead-letters the batch on tick three' : 'retains the batch'} | invariant [retry] stage executor ${outcome.status ?? outcome.failure} ${contentFailure ? 'dead-letters' : 'retains'} the batch | 保留五种重试与跳过判断，旧 CLI 退出码解码由宿主验证。 |

### `daemon/memory-injection.test.mjs` → `organizer/memory-injection.test.mjs`

| 原定义行 | 原测试 | 模块测试 | 迁移方式 |
| --- | --- | --- | --- |
| 208 | 5d live spawn: Claude disables native memory in the child environment | 5d launch configuration disables Claude native memory | 检查环境配置。原生进程与会话 ID 由宿主验证。 |
| 217 | 5d live resume: Codex reopens the same thread with native memory disabled | 5d resume configuration disables Codex native memory | 使用纯 resume 构造器。宿主线程和进程继承在集成时验证。 |
| 228 | 5d live switch: the successor Codex process disables native memory | 5d switch configuration disables Codex native memory | 使用纯 switch 构造器。宿主线程和交接关系留在集成。 |
| 244 | 5c live spawn: Claude system index filters by role and respects the ${budget} budget | 5c launch config: Claude system index filters by role and respects the ${budget} budget | 保留行数和字节数两条用例，使用纯注入配置。 |
| 268 | 5c live compact: Claude under CCP omits settings hooks and keeps startup system index | 5c Claude launch config keeps the startup system index without settings hooks | 检查注入索引与配置，无原生 CLI。 |
| 289 | 5c ${provider}: startup index goes in the native system instructions | 同名（115 行） | 保留模块断言，宿主夹具经注入。 |
| 294 | 6e.1 ${provider} ${role} startup system instructions teach memory writing | 同名（120 行） | 保留模块断言，宿主夹具经注入。 |
| 299 | 6e.1 R22 ${provider} Worker startup omits memory writing rules | 同名（125 行） | 保留模块断言，宿主夹具经注入。 |
| 351 | 6e.1 agy ${role} first briefing teaches memory writing | 同名（177 行） | 保留模块断言，宿主夹具经注入。 |
| 362 | 5c agy: the first existing briefing contains the authorized startup index | 同名（188 行） | 保留模块断言，宿主夹具经注入。 |
| 378 | 5c R18 and R22: startup visibility and user-layer write authorization | 同名（204 行） | 保留模块断言，宿主夹具经注入。 |
| 407 | 5c startup: ${name} budget counts the entire index and reports the exact omission count | 同名（233 行） | 保留模块断言，宿主夹具经注入。 |
| 423 | 5c startup: reference-note guidance is scoped to non-rulings | 同名（249 行） | 保留模块断言，宿主夹具经注入。 |
| 435 | 5c delta: ${budget} ceiling, ordered revisions and withdrawal on existing sends | 同名（261 行） | 保留模块断言，宿主夹具经注入。 |
| 470 | 7b delta renders ${count} superseded memories in one readable withdrawal line | 同名（296 行） | 保留模块断言，宿主夹具经注入。 |
| 500 | 7b delta summarizes 105 withdrawals and delivers additions and revisions in the same send | 同名（326 行） | 保留模块断言，宿主夹具经注入。 |
| 549 | '8a delta renders readable add lines for ' + label | 同名（375 行） | 保留模块断言，宿主夹具经注入。 |
| 581 | 7b delta keeps forgotten and unreadable titles out of individual and grouped withdrawals | 同名（407 行） | 保留模块断言，宿主夹具经注入。 |
| 617 | 5c Claude under CCP omits SessionStart hook from --settings and reinjects via compaction events | 5c Claude launch config omits the settings flag | 直接调用纯启动配置。压缩事件由同文件的四套参数化测试覆盖。 |
| 623 | 5c ${cli}: a completed compaction restores the current index once on the next send | 同名（449 行） | 保留模块断言，宿主夹具经注入。 |
| 644 | 5c R22: worker spawn attaches deterministic path, topic and keyword matches | 同名（470 行） | 保留模块断言，宿主夹具经注入。 |
| 678 | 6e.4 ${role} startup renders readable, ruling-first short-ID rows within both budgets | 同名（504 行） | 保留模块断言，宿主夹具经注入。 |
| 727 | 7c startup index ${name} | 同名（553 行） | 保留模块断言，宿主夹具经注入。 |
| 739 | 5c R22: a worker can show an attachment and cannot search or directly maintain entries | 同名（565 行） | 保留模块断言，宿主夹具经注入。 |
| 752 | 5d MEM-ISO-1: daemon Codex launch carries all three overrides | 5d MEM-ISO-1: Codex launch arguments carry all three overrides | 同样校验三个覆盖参数，去掉宿主启动。 |
| 761 | 5d MEM-ISO-1 ${mode}/${provider}: launch-only isolation preserves user and repo files | 同名（585 行） | 保留模块断言，宿主夹具经注入。 |

### `daemon/memory-wiring.test.mjs` → `organizer/memory-wiring.test.mjs`

| 原定义行 | 原测试 | 模块测试 | 迁移方式 |
| --- | --- | --- | --- |
| 173 | subprocesses inherit temporary HOME and Git global config | subprocesses inherit an explicitly isolated home and Git config | 显式只传隔离环境，不启动任何供应商或 Loom 子进程。 |
| 178 | 5a · daemon restart preserves v1 item and receipt, with project-local reads and writes | 5a · module restart preserves v1 item and receipt, with project-local reads and writes | 按原断言重开模块实例。 |
| 196 | 5a · CLI search is an index, show expands, concurrent updates use CAS, invalidate withdraws | 同名（55 行） | 保留模块断言，宿主夹具经注入。 |
| 223 | Auditor can write project preferences and receives the Leader route for lessons | 同名（82 行） | 保留模块断言，宿主夹具经注入。 |
| 240 | 7a CLI proposals list shows pending project and user proposals with identifying details | 同名（99 行） | 保留模块断言，宿主夹具经注入。 |
| 264 | 7a CLI proposals ${action} enforces the R32 role and scope matrix | 同名（123 行） | 保留模块断言，宿主夹具经注入。 |
| 288 | 7a CLI approval materializes memory and rejection updates proposal metrics | 同名（147 行） | 保留模块断言，宿主夹具经注入。 |
| 324 | 8c Auditor-approved project proposals reach Leader and Auditor startup indexes and add deliveries | 同名（183 行） | 保留模块断言，宿主夹具经注入。 |
| 385 | 7a memory review rejects any second decision on an approved or rejected proposal without altering metrics | 同名（244 行） | 保留模块断言，宿主夹具经注入。 |
| 424 | 6e.4 CLI mem ${action} accepts an eight-character ID prefix | 同名（283 行） | 保留模块断言，宿主夹具经注入。 |
| 441 | 6e.4 CLI mem ${action} reports an ambiguous eight-character ID prefix | 同名（300 行） | 保留模块断言，宿主夹具经注入。 |
| 467 | 6e.4 CLI mem ${action} accepts an eight-character event hash prefix | 同名（326 行） | 保留模块断言，宿主夹具经注入。 |
| 485 | 6e.4 CLI mem ${action} reports ambiguity for two visible event hashes sharing a prefix | 同名（344 行） | 保留模块断言，宿主夹具经注入。 |
| 501 | 3a · CLI mem ${action} resolves a visible event hash despite a private collision | 同名（360 行） | 保留模块断言，宿主夹具经注入。 |
| 527 | 3a · CLI mem show returns the same error for a private-only and an absent short ID | 同名（386 行） | 保留模块断言，宿主夹具经注入。 |
| 546 | 5a · R18 user rulings are read-only for Auditor and Leader; R22 denies Worker search and writes | 同名（405 行） | 保留模块断言，宿主夹具经注入。 |
| 564 | 5a · CLI denies Worker ${action} of project memory | 同名（423 行） | 保留模块断言，宿主夹具经注入。 |
| 576 | 5a · CLI hides unattached project memory from Worker show | 同名（435 行） | 保留模块断言，宿主夹具经注入。 |
| 587 | 5a · CLI denies Auditor update of a known foreign ID and preserves foreign state | 同名（446 行） | 保留模块断言，宿主夹具经注入。 |
| 600 | 5a · missing classifier fails closed through CLI | 同名（459 行） | 保留模块断言，宿主夹具经注入。 |
| 606 | 5a · redaction stays on and multiline private blocks never appear in entries or replay | 同名（465 行） | 保留模块断言，宿主夹具经注入。 |
| 651 | 6b L8 · store maintenance prunes full receipts and rejects changed expired replay | 同名（510 行） | 保留模块断言，宿主夹具经注入。 |
| 659 | 6b L8 · identical replay after 30 days never creates a second entry | 同名（518 行） | 保留模块断言，宿主夹具经注入。 |
| 668 | 6b L8 · expired receipt conflicts persist across daemon tick and restart | 6b L8 · expired receipt conflicts persist across module maintenance and restart | 直接运行同一持久化快照的维护。 |
| 737 | 8f ${sender} ${scenario} appends the memory reminder to the same native delivery | 同名（598 行） | 保留模块断言，宿主夹具经注入。 |
| 768 | 8f ordinary ${sender} ${scenario} is delivered without a memory reminder | 同名（628 行） | 保留模块断言，宿主夹具经注入。 |
| 787 | 8f a Super correction and REJECT delivered to a Worker never add a memory reminder | 同名（647 行） | 保留模块断言，宿主夹具经注入。 |
| 809 | 8f gate ${verdict} ${verdict === 'REJECT' ? 'appends' : 'does not append'} a memory reminder | 同名（1125 行） | 保留模块断言，宿主夹具经注入。 |
| 853 | 8f ordinary Worker DONE is delivered without a memory reminder | 同名（667 行） | 保留模块断言，宿主夹具经注入。 |
| 895 | R45a ${sender} -&gt; ${recipient} ${scenario} appends in-turn write reminder with 0 extra requests | 同名（711 行） | 保留模块断言，宿主夹具经注入。 |
| 932 | R45a negative (${sender} -&gt; ${recipient} ${scenario}) never appends a write reminder | 同名（747 行） | 保留模块断言，宿主夹具经注入。 |
| 957 | R45a r2 gate REJECT keeps the softer legacy memory reminder without the R45a write directive | 同名（1132 行） | 保留模块断言，宿主夹具经注入。 |
| 1005 | 5a · REMEMBER extracts senior final lines only and never promotes Worker reply lines | 同名（783 行） | 保留模块断言，宿主夹具经注入。 |
| 1023 | 5b · Super-recorded user ruling produces one sourced ruling across ticks | 同名（800 行） | 保留模块断言，宿主夹具经注入。 |
| 1039 | 6e.3 rulings ledger sync preserves the dated quotes and supersession chain across restarts | 同名（816 行） | 保留模块断言，宿主夹具经注入。 |
| 1077 | 6e.3 partial ledger replacements keep the original rulings active and indexed | 同名（854 行） | 保留模块断言，宿主夹具经注入。 |
| 1095 | 6e.3 ledger sync keeps R27 and R28 continuations verbatim alongside the originals | 同名（872 行） | 保留模块断言，宿主夹具经注入。 |
| 1120 | 7c ledger removes every wholly superseded ruling and its continuations from the index | 同名（897 行） | 保留模块断言，宿主夹具经注入。 |
| 1166 | 7c index clips a long single-line ledger ruling and does not restart its title in the hook | 同名（943 行） | 保留模块断言，宿主夹具经注入。 |
| 1206 | '8a startup index keeps complete title and hook boundaries for R' + number | 同名（983 行） | 保留模块断言，宿主夹具经注入。 |
| 1239 | 8a startup index renders short rulings without a hook or placeholder | 同名（1016 行） | 保留模块断言，宿主夹具经注入。 |
| 1253 | 7c index puts rulings first, then higher importance and newer rulings | 同名（1030 行） | 保留模块断言，宿主夹具经注入。 |
| 1286 | 6e.3 ${action} keeps the Auditor conclusion in hist without creating memory | completion stays in history without creating memory: REJECT；completion stays in history without creating memory: APPROVE | 结论从注入历史读取。门禁路由由宿主验证。 |
| 1309 | 6e.3 completed card result stays in hist without creating memory | completion stays in history without creating memory: DONE FIXTURE | 注入已完成回合。卡片结果投递属于宿主。 |
| 1323 | 6e.3 acknowledged handover stays in the briefing and hist without creating memory | completion stays in history without creating memory: HANDOVER-ACK | 检查历史及记忆隔离。交接简报属于宿主。 |
| 1352 | 6e.3 migration withdraws legacy escalations, cards, gates and handovers once and preserves legitimate memory | 同名（1060 行） | 保留模块断言，宿主夹具经注入。 |

### 混合宿主套件中的记忆用例

| 原测试入口 | 模块对应 |
| --- | --- |
| `cli/loom.test.mjs:82` 的 Markdown 搜索 | `memory/memory.test.mjs` 同名测试及入口异常参数测试。CLI JSON 和退出码由宿主校验。 |
| `daemon/supervisor.test.mjs:229` 的启动提示 | `memory/memory.test.mjs` 的旧式提示预算测试与 `organizer/memory-injection.test.mjs` 的角色边界、启动索引测试。启动角色提示的宿主拼接仍属集成。 |
| `daemon/socket-auth.test.mjs:96,219,222,227` 中的记忆 RPC | `index.test.mjs` 的缺少绑定、受限角色及权限注入，以及 `organizer/memory-wiring.test.mjs` 的原角色限制。能力令牌鉴权留在宿主。 |
| `cli/consolidate.test.mjs:266–294` 的记忆别名 | `memory/memory.test.mjs` 与 `organizer/memory-wiring.test.mjs` 的原语映射。旧 CLI 别名、帮助和弃用警告由宿主维护。 |
| `daemon/cli-skill-budget.test.mjs:37,55` 的命令清单及投递 | `organizer/memory-wiring.test.mjs` 的零额外请求提示测试。命令分组和技能打包留在宿主。 |

## 定向开发验证与制品核验

- `node --test memory/memory.test.mjs` 初次 5 通过、1 失败。旧启动提示用例的迁移夹具额外带关键词，导致示例超过原 200 token 条目上限。还原该用例原字段后，与注入测试合跑 68 通过。
- `node --test organizer/memory-extractor.test.mjs` 初次 27 通过、36 失败。回合执行器调用缺少第三参数时的默认选项。补上默认值并使用归一化回合作为夹具后，原迁移组 63 通过。
- `node --test organizer/memory-wiring.test.mjs` 初次 91 通过、4 失败。新历史夹具把字符串传给正则断言，改为精确匹配原文后通过。提取和接线合跑 171 通过。
- `node --test index.test.mjs` 8 通过，包含自定义路径、包入口、CAS、恢复、读取策略、脱敏和零跨包导入。
- 交付扫描执行 `rg -l -g '*.mjs' -g '*.json' -g '*.md' -g '*.txt' -e "$memory_scan_pattern" .`。表达式检查三段式 JWT、常见密钥前缀、Bearer 值、邮件地址和私钥起始行。退出 1，命中路径 0，未输出匹配文本。
