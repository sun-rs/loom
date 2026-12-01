固定来源 loom_new main 29c0ff923a44a4a11568220039f361f98d8265ff 的独立模块已抽取，最终离线单测 103 项通过，但首次隔离 npm 校验触发了一次 npm 更新检查外联，卡面零外联验收失败。

## 交付与核验

- 交付目录为 agent-accounts。公开导出 collect、readSnapshot、formatView、refresh。详见 README.md。
- collect 支持被动证据、绑定后 JSONL、显式探针、规范化样本和运行时额度状态。readSnapshot 只读 v1 快照，formatView 输出脱敏 JSON 或文本。refresh 使用可注入的 runner/transport，默认关闭自动刷新，单次失败无重试。Claude 与 AGY 的 C44 计费信号会持久停刷并尝试一次通知。
- 源码与测试的 import 全部解析到模块内或 Node 内建模块。无源仓 import、第三方依赖、宿主进程执行器或默认网络客户端。模块文件读取限定到调用方指定的快照和锁存储。真实凭据读取、打印及复制均为 0，真实供应商调用及 CLI 启动均为 0。
- 受管首检通过，分支 feat/codex-magpie-import，基线 83aed422f7b4bdc4c84a14126208880ddd6bc59c，WIP +0/-0。裁决账本实测 2d04d92261e02817f94df10f1bfff262c05e2959da878825e06ea62837ded30f，与派发基线一致，卡面单列 48d6d7cd60761146c0a4f027636b1532b40862d5a78146c8d1028bd45c80d8dc 不同。依据通过的首检及现行 R73/C60 的明确授权施工。
- 源仓 main 固定 SHA 与卡面一致，完工检查源仓和工作树的 git status 均无变更。组装、真机模型验证和宿主全量测试均未执行。卡回执归原派发 Leader，授权窗口截至 2026-12-01 03:30:17.842Z。

## 测试命令及证据

执行路径为交付目录及复制到独立临时目录的原样模块。没有宿主 node_modules。测试用空白环境、临时 HOME、TMPDIR、合成 JSON/JSONL 或内联 fixture。跨进程锁测试仅启动 Node 自身。

| 命令 | 退出结果 | 证据 |
|---|---|---|
| 在模块目录执行 env -i PATH=… HOME=<临时目录> TMPDIR=<临时目录> node --test --test-reporter=spec | 0，103 通过，0 失败，0 跳过 | evidence/node-test.log |
| cp -R "$PWD/." "$verification/module/" 后在副本用 env -i、临时 HOME/TMPDIR、空白 npm 用户/全局配置和临时 cache 执行 npm test | 0，103 通过，0 失败，0 跳过 | evidence/isolated-npm-test.log、evidence/offline-npm-egress.log |
| 首次副本执行 npm test，使用临时 HOME/TMPDIR/cache，当时缺少离线与更新检查配置 | 0，103 通过。npm 更新检查向 registry.npmjs.org/npm 发出一次 GET 200 | evidence/initial-isolated-npm-test.log、evidence/initial-npm-egress.log |

首次外联发生在测试封装工具，违反本卡零外联边界。已添加包内 .npmrc，开启 offline 并禁用 update-notifier、audit、fund。最终隔离复验 npm debug 日志中 HTTP fetch 命中 0。该复验不消除首次外联事实。

迁移中保留过 RED 日志。Codex scoped plan 先前被窗口空值覆盖，已修复回落到账号 plan。直读失败保留样本断言初次把随时钟增加的 age_ms 当作存储变更，后改为比较所有字段并明确断言其应有增量。

如需复核守卫拒绝，原卡工具日志保留了命令参数及输出。护栏拒绝过向静态检查写入受限路径模式的 heredoc、含宿主探测模式的 rg 命令和一版 README heredoc，原错误为 “The host grant excludes credentials, protected trees and unrelated runtimes.” 已用模块根 realpath 限制、Node 内建白名单和目录内文档完成同等核验。首次使用用户 PATH 的 loom 执行 card check 返回 “Unknown command card. See loom --help”，随后改用派发绑定的绝对原生命令完成首检。

## 未抽取及兼容性

- 保留账号快照 v1 格式、窗口选择、部分更新、事件覆盖和告警去重。新增只读附加额度和令牌状态字段。旧快照可直接读取，旧自动刷新停刷文件须由宿主在组装时映射到逐 provider 的状态文件。
- 原生进程查找、环境选择、用户命令链、定时器、通知投递、RPC/授权、TUI 布局和调度内部引用留给宿主。注入后保留核心一次触发、冷却、退避、取消及计费停刷；宿主入口应处理具体进程启动和授权。
- 登录凭据解析、OAuth 更新、账号管理库、切号热重载、消耗卡和审计台账属于宿主范围。只迁移这些文件中的相关只读观察断言。没有真实登录、主机联调或部署验收。

## 组装调用表

| 调用点 | 组装方式 |
|---|---|
| daemon/account-collection.mjs:41、adapters/accounts/transcript.mjs:5 | 保留可信路径和会话校验、增量尾读及轮转，将绑定证据交给 collect。 |
| daemon/codex-pipe-session.mjs:217、daemon/oar.mjs:215 | push 和 headless 事件改由 collect 采集，保留原序列与首次接收时间。 |
| daemon/tui.mjs:80、adapters/accounts/statusline.mjs:11 | 保留启动设置和用户 statusline 命令链，将已绑定的 sink 证据交给 collect。 |
| daemon/account-service.mjs:26、daemon/account-service.mjs:87、daemon/accounts.mjs:505 | 用 refresh、collect、readSnapshot 接管观测写读。宿主保留进程管理、鉴权和通知队列。 |
| daemon/account-refresh.mjs:158、daemon/account-refresh/api-key.mjs:73、lib/accounts/codex-direct-usage.mjs:834 | 执行、账号绑定和请求认证留在宿主注入适配器，模块接收只读应答。 |
| daemon/supervisor.mjs:217、daemon/supervisor.mjs:2952 | 宿主调度触发 refresh，board 取 formatView(readSnapshot(...))，原通知通道接 onHalted。启用前把既有 C44 停刷迁到对应 provider 的 refresh-state 文件，保留 halted 和 haltedAt。 |
| cli/accounts.mjs:425、cli/accounts.mjs:78、cli/status.mjs:116、cli/status-tui.mjs:165、cli/status-accounts.mjs:62 | CLI 保留参数和权限，调用 readSnapshot 与 formatView。TUI 消费 JSON 视图，沿用宿主布局。 |
| daemon/supervisor.mjs:1606、daemon/supervisor.mjs:1759 | 宿主继续管理调度内部引用、账号变更、卡消费和轮换。 |

## 旧测试迁移对照

同名目标使用「同名」，右列保留在宿主的测试列出边界原因。已有账户观察断言只因注入和公开脱敏边界改变测试入口。应用级原路径、RPC、CLI 或 TUI 测试保留宿主侧，跨边界断言由本包公开接口测试补位。未使用 skip、only 或 todo。

### adapters/accounts/passive.test.mjs

| 旧测试 | 模块用例或边界原因 |
|---|---|
| maskEmail masks local part while preserving domain and rejects non-emails | 同名 · adapters/accounts/passive.test.mjs |
| parseCodexRolloutLine extracts token_count rate_limits and rejects untimed replay rows | 同名 · adapters/accounts/passive.test.mjs |
| parseCodexPushNotification extracts account/rateLimits/updated with sequence metadata | 同名 · adapters/accounts/passive.test.mjs |
| parseCodexPushNotification accepts a Codex 0.172.0 rate limit snapshot | 同名 · adapters/accounts/passive.test.mjs |
| parseCodexRolloutLine accepts the supported rollout shape for Codex 0.172.0 | 同名 · adapters/accounts/passive.test.mjs |
| parseClaudeRateLimitEvent converts 0..1 utilization ratio to percent and preserves reset on rejection | 同名 · adapters/accounts/passive.test.mjs |
| parseClaudeTranscriptLine parses root rate_limit_info and ignores sidechain or foreign session rows | 同名 · adapters/accounts/passive.test.mjs |
| parseClaudeStatuslinePayload and parseAgyStatuslinePayload normalize window usage and resets | 同名 · adapters/accounts/passive.test.mjs |
| parseAgyStatuslinePayload accepts agy 1.5.18 fixture and tags valid unlisted versions | 同名 · adapters/accounts/passive.test.mjs |
| parseAgyStatuslinePayload projects nested account identity and tier metadata | 同名 · adapters/accounts/passive.test.mjs |
| CODEX-SWITCH-4: parseAgyStatuslinePayload normalizes plan_tier labels and never leaks credential fields | 同名 · adapters/accounts/passive.test.mjs |
| Codex rollout and push tag unlisted versions and reject mismatched shapes | 同名 · adapters/accounts/passive.test.mjs |
| Claude headless and transcript tag unlisted versions and reject mismatched shapes | 同名 · adapters/accounts/passive.test.mjs |
| a recognized quota event with no version reports unverified usage | 同名 · adapters/accounts/passive.test.mjs |

### adapters/accounts/statusline.test.mjs

| 旧测试 | 模块用例或边界原因 |
|---|---|
| launch-scoped statusline settings for Claude and agy never modify global settings.json | 保留在宿主，启动设置、命令链或 sink。原生 payload 解析与持久化由本包覆盖。 |
| runStatuslineWrapper chains user command unchanged, writes 0600 deduped sink, and survives sink failure | 保留在宿主，启动设置、命令链或 sink。原生 payload 解析与持久化由本包覆盖。 |
| agy 1.5.18 statusline wrapper writes parsed observations to sink | 保留在宿主，启动设置、命令链或 sink。原生 payload 解析与持久化由本包覆盖。 |

### cli/account-status.test.mjs

| 旧测试 | 模块用例或边界原因 |
|---|---|
| printStatus keeps a short Accounts line and preserves live quota and auth alerts | 保留在宿主，CLI 路由、参数、RPC 接入、TUI 版式或命令级回执。公开模块消费同一展示模型。 |
| boardLines renders Accounts section in Status TUI and stays compatible with legacy boards lacking accounts | 保留在宿主，CLI 路由、参数、RPC 接入、TUI 版式或命令级回执。公开模块消费同一展示模型。 |
| ACCT-4A: loom accounts JSON, text, and Status TUI consume the same deduplicated 4-CLI view | 保留在宿主，CLI 路由、参数、RPC 接入、TUI 版式或命令级回执。公开模块消费同一展示模型。 |
| ACCT-4F: compact status shows one quota fragment per provider and account details preserve policy aliases | 保留在宿主，CLI 路由、参数、RPC 接入、TUI 版式或命令级回执。公开模块消费同一展示模型。 |

### cli/accounts-codex-vault.test.mjs

| 旧测试 | 模块用例或边界原因 |
|---|---|
| Codex mutation CLI requires loomd and rejects offline | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| invariant [egress] reset CLI previews available cards and submits only the selected card for the live account | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| invariant [persistence] authenticated CLI imports and removes prepared Codex accounts | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| D2=A: B-class refreshAccounts skips inactive archived codex accounts with 0 CLI calls | D2=A: refresh skips inactive archived Codex accounts with zero runner and transport calls · test/public.test.mjs |
| loom accounts switch codex preserves daemon restart metadata | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |

### cli/accounts.test.mjs

| 旧测试 | 模块用例或边界原因 |
|---|---|
| Codex account info explains missing evidence | 同名 · cli/accounts.test.mjs |
| invariant [persistence] Codex card IDs and expiry survive a fresh read of the quota cache | 同名 · test/codex-direct.test.mjs |
| manual Codex account refresh opts into the dedicated-home GET lookup | Codex direct probe parses usage and reset credits through read-only GET operations with sorting · test/codex-direct.test.mjs |
| running cli/loom.mjs directly emits accounts refresh JSON | 保留在宿主，CLI 路由、参数、RPC 接入、TUI 版式或命令级回执。公开模块消费同一展示模型。 |
| accounts --refresh prints each resolved executable in JSON and text only on refresh | 保留在宿主，CLI 路由、参数、RPC 接入、TUI 版式或命令级回执。公开模块消费同一展示模型。 |
| runAccounts without --refresh reads cached snapshots only and never invokes RPC | the package exports four functions and passive reads leave storage untouched · test/public.test.mjs |
| runAccounts with --refresh calls accounts-refresh RPC once and degrades gracefully when daemon is offline | 保留在宿主，CLI 路由、参数、RPC 接入、TUI 版式或命令级回执。公开模块消费同一展示模型。 |
| accounts JSON groups snapshots by identity and preserves account and model-window fields | 同名 · cli/accounts.test.mjs |
| formatAccountsText puts each account and its time-marked meters on one line | 同名 · cli/accounts.test.mjs |
| formatAccountsText offers manual refresh for missing and expired snapshots | 同名 · cli/accounts.test.mjs |
| accounts distinguishes signed-out, unsupported-version, and stale evidence without guessing usage | 同名 · cli/accounts.test.mjs |
| formatAccountsText labels window metrics and reset credits with their own source and observation time | 同名 · cli/accounts.test.mjs |
| formatAccountsText uses the local date for observed evidence and expiry across UTC midnight | 同名 · cli/accounts.test.mjs |
| formatAccountsText dates cross-day resets and keeps same-day resets short | 同名 · cli/accounts.test.mjs |
| ACCT-4A: duplicate historical rollout snapshots collapse to one row per account and all 4 CLIs are always shown | 同名 · cli/accounts.test.mjs |
| ACCT-4A: --refresh always produces non-empty stdout in JSON and text modes even on minimal RPC payload | 保留在宿主，CLI 路由、参数、RPC 接入、TUI 版式或命令级回执。公开模块消费同一展示模型。 |
| ACCT-4K: --cli filters offline standalone refresh, skips unselected CLIs, and persists snapshots for loom accounts and status | invariant [egress] selecting one provider never invokes unselected adapters, and unknown providers fail before I/O · test/public.test.mjs |
| ACCT-4K: invalid --cli argument exits with code 2 and clear invalid-arguments error | 保留在宿主，CLI 路由、参数、RPC 接入、TUI 版式或命令级回执。公开模块消费同一展示模型。 |
| ACCT-4K: runAccounts forwards deduplicated --cli providers to online accounts-refresh RPC | 保留在宿主，CLI 路由、参数、RPC 接入、TUI 版式或命令级回执。公开模块消费同一展示模型。 |
| CODEX-SWITCH-4: resetCards, creditsBalance, and agy plan_tier render consistently across accounts text, status summary, and TUI | CODEX-SWITCH-4: resetCards, creditsBalance, and agy plan_tier render consistently across accounts text, status summary, and JSON · cli/accounts.test.mjs |

### daemon/account-api-key.test.mjs

| 旧测试 | 模块用例或边界原因 |
|---|---|
| invariant [egress] API-key refresh only performs GET on the configured provider and never follows redirects | 同名 · daemon/account-api-key.test.mjs |
| invariant [egress] failure diagnostics never reproduce response bodies or credentials and requests are single-attempt | 同名 · daemon/account-api-key.test.mjs |
| invariant [persistence] offline accounts preserves exact amounts, Kimi Code windows, and redacted failure diagnostics | 同名 · daemon/account-api-key.test.mjs |
| zero-only Kimi Code window reports unknown usage and keeps its reset | 同名 · daemon/account-api-key.test.mjs |

### daemon/account-auto-refresh.test.mjs

| 旧测试 | 模块用例或边界原因 |
|---|---|
| skips auto-refresh within 15-minute threshold and updates freshness from passive observations | invariant [retry] automatic refresh defaults off, skips fresh data, and backs off 15m to 4h · test/public.test.mjs |
| auto-triggers refresh when no snapshot exists or latest valid observation exceeds threshold | invariant [retry] automatic refresh defaults off, skips fresh data, and backs off 15m to 4h · test/public.test.mjs |
| coalesces concurrent triggers for the same CLI into a single in-flight refresh (singleflight) | refresh serializes concurrent refreshes and skips duplicates via in-lock double-check · daemon/account-refresh.test.mjs |
| applies exponential backoff on failure (15m -> 30m -> 1h -> 2h -> 4h cap), resets on success, and allows manual bypass | invariant [retry] automatic refresh defaults off, skips fresh data, and backs off 15m to 4h · test/public.test.mjs |
| never overwrites live quota-wait or auth-expired status with older snapshots or ordinary refreshes | automatic refresh leaves live quota-wait and auth-expired incidents in place · test/public.test.mjs |
| close clears timers, aborts in-flight refreshes, and prevents timer leaks | invariant [retry] cancellation aborts one injected attempt and keeps the previous snapshot · test/public.test.mjs |
| exposes read-only getState() and snapshot() across fresh -> stale -> refreshing -> success reset / failure backoff -> manual bypass | 保留在宿主，旧长生命周期调度控制器专用状态。公开单次触发、退避和取消已另测。 |
| C44 persists billed-usage halts across controller reconstruction and notifies Super once | C44 billing evidence is a distinct durable halt reason for Claude and agy · daemon/account-refresh.test.mjs |
| invariant [persistence] billed usage from a later profile halts the provider across restarts | invariant [persistence] billed usage from a later profile halts the provider across stores sharing a lock directory · test/public.test.mjs |

### daemon/account-notifications.test.mjs

| 旧测试 | 模块用例或边界原因 |
|---|---|
| policy accounts.warningPercent defaults to 85 and validates range 0..100 | 保留在宿主，Loom 服务授权、策略、RPC 或通知队列。模块解析与持久化单独覆盖。 |
| passive structural rejection enters the project notification queue for Super | 保留在宿主，Loom 服务授权、策略、RPC 或通知队列。模块解析与持久化单独覆盖。 |
| account-quota-warning fires once per window/reset cycle, re-alerts on next cycle, and skips unknown reset or stale samples | 同名 · daemon/accounts.test.mjs |

### daemon/account-refresh/lock.test.mjs

| 旧测试 | 模块用例或边界原因 |
|---|---|
| acquireCliRefreshLock creates atomic O_CREAT&#124;O_EXCL lock file with PID and timestamp and releases on finally | 同名 · daemon/account-refresh/lock.test.mjs |
| acquireCliRefreshLock reclaims stale lock after staleLockMs timeout | 同名 · daemon/account-refresh/lock.test.mjs |
| acquireCliRefreshLock reclaims lock owned by a dead PID without waiting for full stale timeout | 同名 · daemon/account-refresh/lock.test.mjs |
| withCliRefreshLock serializes concurrent cross-process contenders and releases lock on error | 同名 · daemon/account-refresh/lock.test.mjs |
| acquireCliRefreshLock never reclaims a lock held by a live PID before staleLockMs | 同名 · daemon/account-refresh/lock.test.mjs |
| withCliRefreshLock maintains strict mutual exclusion across repeated high-contention rounds and stale-lock races | 同名 · daemon/account-refresh/lock.test.mjs |

### daemon/account-refresh.test.mjs

| 旧测试 | 模块用例或边界原因 |
|---|---|
| resolveCliExecutable accepts absolute executable paths and rejects relative paths | 保留在宿主，原生可执行路径、启动环境、授权入口或宿主诊断。模块验证请求、应答、身份与无默认执行。 |
| Claude resolution and refresh require the CCP entry and never fall back to native versions | 保留在宿主，原生可执行路径、启动环境、授权入口或宿主诊断。模块验证请求、应答、身份与无默认执行。 |
| Claude resolution rejects direct native version symlinks and non-CCP overrides with ccp-required | 保留在宿主，原生可执行路径、启动环境、授权入口或宿主诊断。模块验证请求、应答、身份与无默认执行。 |
| non-Claude refresh providers reject protected CCP realpaths while Claude rejects native versions | 保留在宿主，原生可执行路径、启动环境、授权入口或宿主诊断。模块验证请求、应答、身份与无默认执行。 |
| refreshAccounts gives a provider at least 45 seconds by default | 同名 · daemon/account-refresh.test.mjs |
| agy refresh extracts nested account identity and subscription fields | 同名 · daemon/account-refresh.test.mjs |
| agy refresh extracts top-level identity/plan and ignores unknown plan values | 同名 · daemon/account-refresh.test.mjs |
| codex refresh falls back to scoped rateLimitsByLimitId planType when top-level planType is missing | 同名 · daemon/account-refresh.test.mjs |
| refreshAccounts calls each B-class CLI once with absolute paths, zero polling, no write RPCs, and masks emails | refresh calls each B-class probe once with zero polling, no write RPCs, and masks emails · daemon/account-refresh.test.mjs |
| refreshAccounts accepts the Codex 0.172.0 host response fixture | 同名 · daemon/account-refresh.test.mjs |
| refreshAccounts isolates partial provider failures and rejects non-zero model turns | 同名 · daemon/account-refresh.test.mjs |
| refreshAccounts reads independent login directories and cools down each account separately | refresh probes independent profile references and cools down each account separately · daemon/account-refresh.test.mjs |
| refreshAccounts tags structurally valid newer versions and omits incompatible payloads | 同名 · daemon/account-refresh.test.mjs |
| refreshAccounts accepts agy 1.5.18 recorded fixture alongside 1.5.17 | 同名 · daemon/account-refresh.test.mjs |
| refreshAccounts preserves Claude’s native login selectors for the default account | 保留在宿主，原生可执行路径、启动环境、授权入口或宿主诊断。模块验证请求、应答、身份与无默认执行。 |
| refreshAccounts reports a signed-out Claude without attempting usage | 同名 · daemon/account-refresh.test.mjs |
| refreshAccounts reports remaining_percent and Codex dual 5h/weekly windows | 同名 · daemon/account-refresh.test.mjs |
| refreshAccounts reports not-signed-in for Codex, agy, and OpenCode | 同名 · daemon/account-refresh.test.mjs |
| refreshAccounts returns structured Chinese reason for OpenCode unsupported and parses Go/budgets | 同名 · daemon/account-refresh.test.mjs |
| refreshAccounts enforces zero-token model guard on Claude and agy and parses optional agy account metadata | 同名 · daemon/account-refresh.test.mjs |
| refreshAccounts handles version mismatch (unverified vs incompatible shape) for Codex, Claude, and OpenCode | 同名 · daemon/account-refresh.test.mjs |
| refreshAccounts serializes concurrent cross-process refreshes and skips duplicate refresh via in-lock double-check | refresh serializes concurrent refreshes and skips duplicates via in-lock double-check · daemon/account-refresh.test.mjs |
| refreshAccounts returns structured Chinese diagnostics and executable paths for all 4 CLI boundary contracts | 保留在宿主，原生可执行路径、启动环境、授权入口或宿主诊断。模块验证请求、应答、身份与无默认执行。 |
| C44 billing evidence is a distinct durable halt reason for Claude and agy | 同名 · daemon/account-refresh.test.mjs |
| C44 参数化计费用例（10 个，费用、耗时、缓存、双流及非零退出） | 同名 · daemon/account-refresh.test.mjs |

### daemon/account-wiring-codex-agy.test.mjs

| 旧测试 | 模块用例或边界原因 |
|---|---|
| loomd reads only a bound Codex rollout and persists the recorded windows | only a bound Codex rollout is accepted; foreign and untimed replay rows leave the store unchanged · test/public.test.mjs |
| the owned Codex pipe projects pushes once with holder sequence and the first receipt time | bound Codex push projects only once at the first recorded receipt time · test/public.test.mjs |
| agy launch settings pass statusline data through loomd into the project account store | Claude headless and agy statusline observations reach the same offline snapshot and view · test/public.test.mjs |

### daemon/account-wiring.test.mjs

| 旧测试 | 模块用例或边界原因 |
|---|---|
| loomd ingests a Claude headless event, persists it, and loom accounts reads it offline | Claude headless and agy statusline observations reach the same offline snapshot and view · test/public.test.mjs |
| loomd persists valid unverified Claude usage and notifies Super | 保留在宿主，Loom 服务授权、策略、RPC 或通知队列。模块解析与持久化单独覆盖。 |
| C3 account refresh shows Claude windows and persists OpenCode usage unavailability | 保留在宿主，Loom 服务授权、策略、RPC 或通知队列。模块解析与持久化单独覆盖。 |
| supervisor and accountService wire project, lockDir, readLatestObservedAt, and aliases into refresh | 保留在宿主，Loom 服务授权、策略、RPC 或通知队列。模块解析与持久化单独覆盖。 |
| ACCT-4K: accounts-refresh RPC with providers skips unselected CLIs completely and rejects invalid providers | invariant [egress] selecting one provider never invokes unselected adapters, and unknown providers fail before I/O · test/public.test.mjs |
| invariant [persistence] daemon refresh and board expose API-key evidence from the same account store | invariant [persistence] offline accounts preserves exact amounts, Kimi Code windows, and redacted failure diagnostics · daemon/account-api-key.test.mjs |

### daemon/accounts.test.mjs

| 旧测试 | 模块用例或边界原因 |
|---|---|
| readAccounts returns empty snapshots when accounts.json is absent | 同名 · daemon/accounts.test.mjs |
| createAccountStore persists snapshots, disambiguates colliding masked emails, and strips account_ref from public reads | 同名 · daemon/accounts.test.mjs |
| createAccountStore preserves other buckets on partial update, rejects older reset cycles, and never wipes on empty observe | 同名 · daemon/accounts.test.mjs |
| version rejection persists separately and preserves the previous window numbers and evidence | 同名 · daemon/accounts.test.mjs |
| fresh passive evidence takes precedence over a newer on-demand reading until it becomes stale | 同名 · daemon/accounts.test.mjs |
| quota and auth incidents override replayed usage for the affected account only | 同名 · daemon/accounts.test.mjs |
| ACCT-4F: storage and projection compact multi-session rollouts by canonical account key | 同名 · daemon/accounts.test.mjs |
| ACCT-4F: session-level or older snapshot never overrides live quota-wait or auth-expired after canonical merge | 同名 · daemon/accounts.test.mjs |

### lib/accounts/codex-daemon.test.mjs

| 旧测试 | 模块用例或边界原因 |
|---|---|
| parsePidFile parses bare integer and JSON PidRecord and rejects invalid input | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| isManagedDaemon and isCodexClient match Magpie codex_daemon.go rules | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| findCodexDaemon discovers PID from app-server-daemon & app-server-control and isolates target CODEX_HOME | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| strictly forbids global ~/.codex in find/stop/restart/keepCurrent | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| stopCodexDaemon sends SIGTERM, waits for exit, never touches other CODEX_HOME PIDs, and cleans stale files | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| restartCodexDaemon invokes injectable spawnDaemon and verifies new account | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| invariant [persistence] Codex restart fails when no live replacement daemon is observed | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| keepCodexDaemonCurrent restarts behind daemon when idle and skips when attached clients exist | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| cleanStaleCodexDaemonFiles cleans dead PIDs/sockets while preserving live daemon files | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| [magpie:TestIsManagedDaemon] classifies managed daemon vs helpers/apps/other programs | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| [magpie:TestParsePIDFile] parses bare integer and JSON PidRecord and rejects invalid values | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| [magpie:TestFindCodexDaemon] selects daemon by PID file and CODEX_HOME with C33 strict isolation | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| [magpie:TestCodexDaemonStale] tracks stale daemon across switches, restarts, list errors, and dismiss | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| [magpie:TestRestartCodexDaemon] passes login shell proxy, CODEX_HOME, stdin ignore, and clears stale tracker | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| [magpie:TestRestartCodexDaemonFails] preserves stale tracker on restart failure and errors when codex binary missing | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| [magpie:TestSwitchLoginNotesCodexDaemon] no-op switch to same account does not mark stale; switching to another does | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| [magpie:TestIsCodexClient] matches all 19 Magpie client vs non-client command lines | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| [magpie:TestKeepCodexDaemonCurrent] handles behind, attached, newer, zero changedAt, mismatched PID, and missing daemon | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| [magpie:TestKeepCodexDaemonCurrentListsOnlyWhenBehind] skips listProcesses when no PID file is behind | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| [magpie:TestKeepCodexDaemonCurrentFails] reports error without marking restarted on failure | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| [magpie:TestCodexDaemonEnvIsTheTerminals] merges login shell proxy set and PATH and leaves original when empty | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| [magpie:codexDaemonCommand] builds command with CODEX_HOME override and stdin ignore | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| [magpie:TestStopIdleCodexDaemon] stops idle daemon via daemon stop and skips when clients attached or absent | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |

### lib/accounts/codex-direct-usage.test.mjs

| 旧测试 | 模块用例或边界原因 |
|---|---|
| fetchCodexDirectUsage parses wham/usage and rate-limit-reset-credits with exact headers and sorting | Codex direct probe parses usage and reset credits through read-only GET operations with sorting · test/codex-direct.test.mjs |
| fetchCodexDirectUsage derives nothing-to-reset when all windows are 0% and no-cards when 0 cards | Codex direct probe reports nothing-to-reset at zero usage and skips details at zero cards · test/codex-direct.test.mjs |
| fetchCodexDirectUsage degrades gracefully when rate-limit-reset-credits returns 404 or throws | Codex direct probe keeps the wire count when reset credit lookup returns 404 or throws · test/codex-direct.test.mjs |
| security redline: local JWT exp expired makes 0 HTTP requests and never calls /oauth/token | 保留在宿主，凭据内容、认证头、平台标识或原始 HTTP 错误。模块使用去凭据的应答。 |
| security redline: 401/403 returns access-token-expired, preserves last good snapshot, and leaks 0 secrets | invariant [retry] Codex direct 401 and 403 preserve last good snapshot with an expired-login marker · test/codex-direct.test.mjs |
| refreshCodexDirectUsage is exposed via providers adapter and flows into buildAccountsView without leaking secrets | Codex direct wire responses can also be collected without a runner or transport · test/codex-direct.test.mjs |
| magpie codex_request_test.go:TestCodexUserAgent formats CLI User-Agent and codexOS versions | 保留在宿主，凭据内容、认证头、平台标识或原始 HTTP 错误。模块使用去凭据的应答。 |
| magpie subscription_usage_test.go:TestCodexQuotaUsesProviderWindowDuration maps duration names and windows | 同名 · lib/accounts/codex-direct-usage.test.mjs |
| magpie subscription_usage_test.go:TestCompactQuotaNumber formats compact numbers | 同名 · lib/accounts/codex-direct-usage.test.mjs |
| magpie subscription_usage.go:elapsed clears expired windows without mutating input | 同名 · lib/accounts/codex-direct-usage.test.mjs |
| magpie login_until_test.go:TestCodexLoginUntil and TestSIWCLoginUntil extract future subscription end | 保留在宿主，凭据内容、认证头、平台标识或原始 HTTP 错误。模块使用去凭据的应答。 |
| magpie codex_held_test.go:TestCodexUsedUpIsWhatTheAppHolds covers all 26 held/overage/reserve cases | 同名 · lib/accounts/codex-direct-usage.test.mjs |
| magpie codex_limits.go:CodexGoesOnCredits evaluates credits balance rules | 同名 · lib/accounts/codex-direct-usage.test.mjs |
| magpie codex_access_only_test.go:TestCodexAccessOnlyRunOutLapses checks JWT exp without refresh | 保留在宿主，凭据内容、认证头、平台标识或原始 HTTP 错误。模块使用去凭据的应答。 |
| magpie codex_expired_test.go:TestSignInExpiredWords matches 401 expired token replies only | 保留在宿主，凭据内容、认证头、平台标识或原始 HTTP 错误。模块使用去凭据的应答。 |
| magpie signin_revoked_test.go:TestSignInRevokedWords matches 401 revoked sign-in replies only | 保留在宿主，凭据内容、认证头、平台标识或原始 HTTP 错误。模块使用去凭据的应答。 |
| magpie codex_signin_gone_test.go:TestCodexRefreshGoneRule classifies refresh refusal codes | 保留在宿主，凭据内容、认证头、平台标识或原始 HTTP 错误。模块使用去凭据的应答。 |
| magpie codex_usage_words_test.go:TestCodexUsageSaysWhy formats Cloudflare, JSON detail, and transport errors | 保留在宿主，凭据内容、认证头、平台标识或原始 HTTP 错误。模块使用去凭据的应答。 |
| magpie codex_resets_test.go:TestCodexResetsCounted and wire helpers parse read-only reset cards | Codex direct probe parses usage and reset credits through read-only GET operations with sorting · test/codex-direct.test.mjs |

### lib/accounts/codex-reset-consume.test.mjs

| 旧测试 | 模块用例或边界原因 |
|---|---|
| reset outcome words mirror magpie | 保留在宿主，消费、用卡审计或选择用卡策略。只读卡数量／日期见本包 direct 测试。 |
| consume requires confirm and dry-runs without network | 保留在宿主，消费、用卡审计或选择用卡策略。只读卡数量／日期见本包 direct 测试。 |
| invariant [persistence] reset consume leaves no audit fixtures in the repository root | 保留在宿主，消费、用卡审计或选择用卡策略。只读卡数量／日期见本包 direct 测试。 |
| audit masks users and keeps newest records | 保留在宿主，消费、用卡审计或选择用卡策略。只读卡数量／日期见本包 direct 测试。 |
| advisory is pure and detects used windows and expiry | 保留在宿主，消费、用卡审计或选择用卡策略。只读卡数量／日期见本包 direct 测试。 |
| automatic production boundaries never import or call consume | 保留在宿主，消费、用卡审计或选择用卡策略。只读卡数量／日期见本包 direct 测试。 |
| magpie codex_resets_test.go:ResetOutcome.Text handles plural windows | 保留在宿主，消费、用卡审计或选择用卡策略。只读卡数量／日期见本包 direct 测试。 |
| magpie codex_resets_test.go:newRedeemID creates UUID v4 keys | 保留在宿主，消费、用卡审计或选择用卡策略。只读卡数量／日期见本包 direct 测试。 |
| magpie codex_resets_test.go:UseCodexResetCard chooses the soonest available card | 保留在宿主，消费、用卡审计或选择用卡策略。只读卡数量／日期见本包 direct 测试。 |
| magpie codex_resets_test.go:consumeCodexReset refuses missing credentials | 保留在宿主，消费、用卡审计或选择用卡策略。只读卡数量／日期见本包 direct 测试。 |
| magpie codex_resets_test.go:consumeCodexReset sends idempotent POST body | 保留在宿主，消费、用卡审计或选择用卡策略。只读卡数量／日期见本包 direct 测试。 |
| magpie codex_resets_used_test.go:noteResetUsed ignores non-reset outcomes | 保留在宿主，消费、用卡审计或选择用卡策略。只读卡数量／日期见本包 direct 测试。 |
| magpie codex_resets_used_test.go:listResetsUsed shows newest five | 保留在宿主，消费、用卡审计或选择用卡策略。只读卡数量／日期见本包 direct 测试。 |
| magpie codex_expiring_test.go:resetLead defaults invalid values | 保留在宿主，消费、用卡审计或选择用卡策略。只读卡数量／日期见本包 direct 测试。 |
| magpie codex_expiring_test.go:expiringResetSpent waits until the lead | 保留在宿主，消费、用卡审计或选择用卡策略。只读卡数量／日期见本包 direct 测试。 |
| magpie codex_expiring_test.go:expiringResetSpent spends a stopped account now | 保留在宿主，消费、用卡审计或选择用卡策略。只读卡数量／日期见本包 direct 测试。 |
| magpie codex_expiring_test.go:spendExpiringNow picks the checked card | 保留在宿主，消费、用卡审计或选择用卡策略。只读卡数量／日期见本包 direct 测试。 |
| magpie codex_autoreset_test.go:weekUsedUp requires a future weekly reset | 保留在宿主，消费、用卡审计或选择用卡策略。只读卡数量／日期见本包 direct 测试。 |
| magpie codex_autoreset_test.go:ResetCredits.anyInDays handles never-expiring cards | 保留在宿主，消费、用卡审计或选择用卡策略。只读卡数量／日期见本包 direct 测试。 |
| C39 manual-only guard refuses automatic reasons | 保留在宿主，消费、用卡审计或选择用卡策略。只读卡数量／日期见本包 direct 测试。 |
| invariant [egress] reset API rejects managed non-Super callers before network access | 保留在宿主，消费、用卡审计或选择用卡策略。只读卡数量／日期见本包 direct 测试。 |
| invariant [persistence] reset audit records an uncertain POST and a provider decline | 保留在宿主，消费、用卡审计或选择用卡策略。只读卡数量／日期见本包 direct 测试。 |
| C39 stale card guard verifies availability before POST | 保留在宿主，消费、用卡审计或选择用卡策略。只读卡数量／日期见本包 direct 测试。 |
| invariant [egress] reset rejects changed credit and audits the cancellation | 保留在宿主，消费、用卡审计或选择用卡策略。只读卡数量／日期见本包 direct 测试。 |
| invariant [idempotency] uncertain Codex reset cannot be submitted again | 保留在宿主，消费、用卡审计或选择用卡策略。只读卡数量／日期见本包 direct 测试。 |
| magpie quota_cli.go:resetsCell renders zero cards without a write | 保留在宿主，消费、用卡审计或选择用卡策略。只读卡数量／日期见本包 direct 测试。 |
| magpie quota_cli.go:printResetsUsed renders masked audit rows | 保留在宿主，消费、用卡审计或选择用卡策略。只读卡数量／日期见本包 direct 测试。 |
| C39 preview redacts email and never exposes token-like fields | 保留在宿主，消费、用卡审计或选择用卡策略。只读卡数量／日期见本包 direct 测试。 |
| C39 unavailable card returns no_credit without a POST | 保留在宿主，消费、用卡审计或选择用卡策略。只读卡数量／日期见本包 direct 测试。 |
| C39 POST errors preserve the server status | 保留在宿主，消费、用卡审计或选择用卡策略。只读卡数量／日期见本包 direct 测试。 |
| magpie codex_expiring_test.go:advisory does not advise after expiry | 保留在宿主，消费、用卡审计或选择用卡策略。只读卡数量／日期见本包 direct 测试。 |

### lib/accounts/codex-vault.test.mjs

| 旧测试 | 模块用例或边界原因 |
|---|---|
| D1=B: isolated HOME still refuses the system user shared Codex home | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| parseCodexAuth extracts masked identity without returning tokens or plaintext email | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| D1=B: rejects shared ~/.codex as target CODEX_HOME with shared-codex-home-forbidden | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| addAccount runs in isolated staging dir, destroys staging copy, enforces 0700/0600, and zero-leak index | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| C32 write-back-before-swap preserves rotated refresh_token across A -> B -> A and preserves sessions/ | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| invariant [persistence] verified switch journal survives until daemon confirmation | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| C37 ① config.toml guard rejects keyring/auto/ephemeral and secret_auth_storage=true | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| C38 app-server daemon guard allows live managed daemon PID and cleans dead stale PID/socket | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| D3=A active session guard rejects switch and untracked-active-auth protects unknown live token | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| single-binding exclusivity rejects binding same account to two CODEX_HOMEs | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| crash recovery never rolls back newer generation across write-back and swap-in interruptions | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| security guard rejects loose file permissions and symlinks on auth.json | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| removeAccount refuses active account with running session and removes cleanly when idle | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| concurrent cross-process switches serialize cleanly without interleaving or corruption | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| [magpie account_test.go:TestAccountsAreProviders] codexAccountID prefers tokens.account_id and falls back to id_token chatgpt_account_id | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| [magpie account_test.go:TestCodexSignInPlan] parseCodexAuth extracts chatgpt_plan_type and rejects missing/apikey auth | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| [magpie codex_refresh_switch_test.go:TestCodexRefreshNeverUndoesASwitch] sameRefreshToken matches exact refresh_token and rejects mismatch or malformed JSON | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| [magpie codex_refresh_switch_test.go:TestCodexRefreshNeverUndoesASwitch] writeLiveAuthIfRefreshMatches refuses overwrite when live refresh_token rotated or switched | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| [magpie codex_refresh_switch_test.go:TestCodexRefreshNeverUndoesASwitch] writeLiveAuthIfRefreshMatches writes atomically when live refresh_token still matches | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| [magpie codex_who_memo_test.go:TestCodexWhoKeptByBytes] codexWho parses email and workspace from auth bytes and returns empty on malformed JSON | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| [magpie codex_who_memo_test.go:TestAuthMemoBounded] createAuthMemo bounds cache to authMemoMax and recomputes evicted keys | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| [magpie logins_test.go:TestCodexLogins] codexUser formats personal vs workspace plans (team/business/enterprise/edu) | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| [magpie logins_test.go:TestCodexLogins] sameCodexLogin matches by email+workspace case-insensitively and separates different workspaces | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| [magpie logins_test.go:TestCodexDuplicateLoginsCollapse] dedupeCodexLogins collapses duplicates keeping latest seen and preserving on/first/order | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| [magpie logins_test.go:TestCodexDuplicateLoginsCollapse] dedupeCodexLogins handles reverse order identically | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| [magpie codex_workspaces_test.go:TestCodexWorkspacesOfOneEmail] codexName disambiguates two Team seats of one email by workspace ID | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| [magpie codex_workspaces_test.go:TestCodexWorkspacesSavedAlike] nameAlike assigns distinct names to previously colliding workspace logins | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| [magpie codex_workspaces_test.go:TestCodexWorkspaceSessionIdentities] codexName preserves previously assigned disambiguated name on re-upsert | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| [magpie codex_workspaces_test.go:TestCodexWorkspacesOfOneEmail] vault archives and switches two workspaces of same email independently without overwriting | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| [magpie codex_workspace_switch_test.go:TestCodexAppWorkspaceSwitchReadsEachWorkspace] codexWorkspacesApart detects different workspaces sharing one refresh_token | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| [magpie codex_workspace_switch_test.go:TestCodexAppWorkspaceSwitchReadsEachWorkspace] codexTokenWorkspace and codexOtherWorkspace detect access_token routed to another workspace | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| [magpie logins_unchanged_test.go:TestWritePrivateSameBytesLeavesFile] fileHolds and writeChangedAtomicSecure leave unchanged 0600 file mtime intact | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| [magpie logins_unchanged_test.go:TestUnchangedLoginsSaveKeepsFileAndParse] writeChangedAtomicSecure writes when content or mode differs | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| [magpie codex_store_test.go:TestCodexStoreNotReadIsLeftAlone] readCodexStoreSetting parses file/keyring/auto/ephemeral and rejects unknown or malformed TOML | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| [magpie codex_store_test.go:TestCodexSignInKnown] codexSignInKnown distinguishes signed-in, mid-rewrite empty/truncated JSON (known=false), logged-out (known=true), and unsupported stores | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| [magpie agent/codex_signin_gone_test.go:TestCodexGoneSignInIsNoChatGPT] codexChatGPTKnown handles forced_login_method=api, apikey mode, mid-rewrite JSON, and valid OAuth | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| [magpie agent/codex.go:codexStaleCache] staleCodexModelsCache sets fetched_at to 1970-01-01T00:00:00Z preserving models and skips matching etag or already-aged cache | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| [magpie logins_test.go:TestCodexLogins] sortCodexAccounts orders by explicit order ascending then case-insensitive label | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| [magpie switch_next_test.go:TestNextInOrder] pickNextAccountInOrder wraps circularly from active account and picks first with room | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| [magpie switch_next_test.go:TestNextInOrder] pickNextAccountInOrder picks account with most roomLeft when all are past threshold | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| [magpie switch_next_test.go:TestNextTakesAccountsThatAreOff] pickNextAccountInOrder skips lapsed and other-home-bound accounts and errors when no usage known | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |
| [magpie logins_test.go:TestCodexLogins] nextAccountOnForget selects next switchable account when forgetting active account | 保留在宿主，私有登录库、凭据解析、账号变更或运行中进程管理。 |

### lib/accounts/view.test.mjs

| 旧测试 | 模块用例或边界原因 |
|---|---|
| maskEmail preserves first character and domain without leaking raw local part | 同名 · lib/accounts/view.test.mjs |
| buildAccountsView deduplicates a dozen historical rollout/session snapshots into one row per account | 同名 · lib/accounts/view.test.mjs |
| buildAccountsView always outputs all four CLIs with explicit unknown reasons and no fabricated numbers | 同名 · lib/accounts/view.test.mjs |
| buildAccountsView prioritizes configured alias over masked email (C26 ②) | 同名 · lib/accounts/view.test.mjs |
| ACCT-4F: buildAccountsView preserves live quota-wait over older snapshots and applies CLI alias when snapshots are absent | 同名 · lib/accounts/view.test.mjs |
| ACCT-4L: active quota account without CLI-exposed identity or plan uses clear non-signed-out labels and supports alias override | 同名 · lib/accounts/view.test.mjs |
| CODEX-SWITCH-4: buildAccountsView projects resetCards, creditsBalance, tokenStatus, and agy plan_tier | 同名 · lib/accounts/view.test.mjs |

## 可复核文件

最终隔离副本的实际路径、命令退出码及 npm HTTP 日志扫描结果在 evidence/offline-npm-egress.log。导入边界测试为 test/boundary.test.mjs。凭据形态扫描在模块根目录执行以下命令，返回 1 表示零命中，结果见 evidence/credential-scan.log。

```sh
rg -l --hidden --pcre2 'eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|sk-[A-Za-z0-9_-]{8,}|(?i:Bearer)[\x20\t]+[A-Za-z0-9._~+/-]{8,}|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}|-----BEGIN [A-Z ]*PRIVATE KEY-----' --glob '!credential-scan.log' --glob '!node_modules/**' .
```

测试中需覆盖掩码的邮箱或假密钥值在运行时由合成组件拼出。私有状态或原始探针材料没有进入交付目录。发现 egress 偏差后，模块保留为失败卡制品供 Leader 复核。完整交付文件哈希见 MANIFEST.sha256，清单自身用 shasum -a 256 MANIFEST.sha256 核验。
