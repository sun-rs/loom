# CELL-ACCT-1 账号快照设计

Wave 1 勘察基线为 `323a3eb7`，Wave 2 已补齐 Paseo (`4201a4d`) / Magpie (`bcb136c`) 源码实核与本机 B 类实探并冻结模块契约。来源及 B 类实录见 [账号状态调研](../../docs/research/2026-11-26-account-status.md)。账号额度用于观察和通知；现有会话健康、模型选择和派工决策沿用原路径。

## 快照和落盘

- 每项目一个 `runtimeDirectory(project)/accounts.json`（`.project/loomd/accounts.json`），格式为 `{version:1,snapshots:[],pending_warnings:[]}`。复用 `daemon/io.mjs` 的 `writeState` 和读入校验，由该项目的 loomd 单写。普通 CLI 可只读最近完整文件，缺文件视为空。写失败保留旧状态，源解析失败不影响运行时投递。
- 每条快照最少包含 `cli`、`masked_account`、`plan`、`limit_id`、`bucket`、`used_percent`、`window_minutes`、`resets_at`、`source`、`observed_at`，未知字段为 `null`。时间统一为 UTC ISO 8601，百分比统一 0–100，分钟为已知窗口长度。可选 `scope`（`'account' | 'model' | 'pool' | null`）区分账号、单模型和共享模型池。额度响应缺项只表示无观察值；`0` 是已知值。Codex 的窗口长度由字段决定，`primary` 可能就是周配额；agy 未使用池的 `1970-01-01T00:00:00Z` 归一化为 `resets_at: null`。另可携带 `active`、`reset_credits`、`expires_at` 和 `model`；同一账号下的新观察缺少元数据时保留上次已知值。余额与重置卡独立于用量百分比、告警和会话状态。
- 逻辑主键为 `(cli, account_ref || session_id || generation, plan, limit_id, bucket)`。内部另带项目内 `account_ref` 防止相同打码与同套餐的账号碰撞：优先使用 CLI 已验证的稳定标识计算项目本地带密钥摘要；仅有邮箱时只在内存中计算摘要并掩码，原文不出采集边界。持久化时保留 `account_ref` 作消歧；对外投影按内部身份分组，`readAccounts` 和 `loom accounts --json` 都省略 `account_ref`。未知身份以已绑定会话或启动代际独立分组；不同身份或不同已知套餐不合并。独立 refresh 的账号信息不得贴到所有同 CLI 的存量会话上。
- 生成来源标记：`codex-rollout`、`codex-app-server-push`、`claude-headless`、`claude-transcript`、`claude-statusline`、`agy-statusline`、`codex-app-server`、`claude-cli`、`agy-cli`、`opencode-api`。只由新证据更新被观察的 bucket；用源时间及稳定序号判断新旧，重放保留原时间，拒绝旧重置周期。对同一窗口、同一时刻重复推送幂等。无法定位时间的重放记录不以当前时间补写；在线无源时间的事件使用首次接收时间。局部更新保留其它 bucket；失败、空数组和未知套餐不清除历史可用值。
- 用 `observed_at` 计算数据年龄，默认 1 小时（`3_600_000` ms）标记 `stale: true`，已过 `resets_at` 也标陈旧并保留上次读数。内部读取保留 `stale` / `age_ms`；对外窗口保留观测和重置的 UTC 时间。

## A 类接线

| 来源 | 接入现有路径 |
|---|---|
| Codex rollout | 已绑定的 TUI transcript 经过 `tui/native.mjs` 的 `jsonlTail`；headless 的 `daemon/sessions.mjs` 在确认 `checkedTranscript` 后取得路径。按已验证会话 ID、当前启动绑定和行时间读取 `event_msg.payload.type === 'token_count'` 的 `rate_limits`，与 `adapters/codex/parse.mjs` 的 token 总数计算解耦。不得全局搜索 rollout 或读取 provider home。 |
| Codex app-server push | `daemon/codex-pipe-session.mjs` 的 `receive → notification` 已从 holder pipe 序列回放 JSON-RPC。以该序列与稳定接收时间做幂等，从 `account/rateLimits/updated` 提取窗口；只在正常运行或重放已拥有的流时采集，不为 A 类新建 app-server。 |
| Claude headless | `daemon/oar.mjs` 的 `trackOar` 订阅会话事件，旁听 `rate_limit_event`，通过 OAR 的公开 `rawEvents()` 订阅 `kind: "frame"` 中 `body.native` 的 `rate_limit_event`，校验 `sessionId` 与空 `agentPath`，退出时注销。源利用率的 0–1 比例转成 0–100 百分数；被拒但无 utilization 时保留已知 `resets_at`，与健康事件独立。 |
| Claude transcript | 已绑定 transcript tail 在行级转发 `rate_limit_info`，覆盖顶层事件和嵌套形态。保持现有主会话/侧链过滤（忽略 `isSidechain` / `agent_id` / `parent_tool_use_id`），保留真实行时间。 |
| Claude / agy TUI statusline | `daemon/tui.mjs::openTui` 注入本次启动专用 sink/会话身份，沿 `runtimes/tui/transport.mjs` / `tui/providers.mjs` 传入 provider launch，合并进 `adapters/claude/launch.mjs` 和 `adapters/agy/launch.mjs` 现有启动级 `--settings` JSON。绝不编辑 `~/.claude/settings.json` 或其它全局配置，不改 `holder/`。 |

C 卡在 supervisor 创建项目唯一的账号 store，并向 `ownedSessions` 提供 `observeAccounts(observations)`。A 卡通过会话接线将它传至各被动入口；测试使用的 `sessionOptions.open` 和正式入口共享被动订阅和入库路径。已接收的 Claude 原始帧经解析后直接交给该回调，由真实 store 落盘。接线红测从 supervisor 创建 headless 会话并注入录制帧，随后启动当前工作树的 CLI 读取该文件。测试替换未走到的 OAR 启动、Codex 分类器和 TUI 依赖，保留 loomd 的会话跟踪。

版本拒收走独立接线。C 向 `ownedSessions` 注入 `observeAccountDiagnostics(diagnostics)`，直接转交 `createAccountStore(...).observeDiagnostics(diagnostics)`。参数为脱敏诊断数组，每项为 `{ cli, status: 'unsupported', reason: 'unsupported-version-shape', cliVersion, source, observedAt, accountRef?, sessionId?, generation? }`。身份按 `(cli, accountRef || sessionId || generation)` 归组，至少有一个已绑定的内部身份键。保留已知的 CLI 版本字符串，无法确认时用 `null`。使用来源白名单和 UTC ISO 8601 时间，不带额度、邮箱或原始载荷。

A 的被动解析器从 `ctx.cliVersion` 取已绑定的版本证据，在识别到额度事件但版本未知或结构不符时返回 `[]`，并调用 `ctx.observeAccountDiagnostics([diagnostic])`。无关行及无法定位时间的重放行仍跳过。Claude headless 测试从注入的 `session.cliVersion` 取证，正式入口从会话已绑定的版本证据取值。A 不为被动验证启动 CLI。启动级 statusline 用 `createStatuslineSettings` 透传 `cliVersion`，`runStatuslineWrapper` 用相同字段写诊断 JSON 行，使用启动绑定的 `sessionId`/`generation` 和该次接收时间。loomd 读取后校验启动绑定，补上已知 `accountRef`，再调用同一回调。

C 将失败结果存入 `accounts.json` 的 `diagnostics[]`，旧文件缺该字段时视为空。被动诊断通过 `observeDiagnostics` 写入，B 的失败结果沿刷新结果路径保存。既有快照及各自的来源和观测时间保持原值。对外诊断省略内部身份键。被动版本拒收生成 `account-version-unsupported` 项目通知，带 `reason`、`cli`、`cliVersion` 和脱敏文本。通知沿 `pendingWarnings` → `projectNotifications.add` → supervisor 的 Super 路由交付并确认。

Statusline wrapper 接收原始 stdin 后，向项目受控目录的 0600 非跟随路径写白名单 JSON 行（同值去重）；即使 sink 写入失败，仍将原始字节、工作目录和环境透传给已授权的用户下游 `statusLine` 命令，保持原有 stdout、stderr 和退出码。

## B 类调用、CLI 和展示

1. `cli/loom.mjs` 注册 `accounts [--project DIR] [--json] [--refresh]`，由 `cli/accounts.mjs` 实现。无 `--refresh` 时直接只读快照，绝不触发 RPC 或启动任何 CLI；daemon 离线时亦可展示存量快照。`--refresh` 通过 Unix RPC `accounts-refresh` 进入 `daemon/supervisor.mjs::handle`，单项目同批去重，每个来源至多调一次；daemon 离线时报告 `refreshUnavailable: true` 并返回存量快照。
2. `daemon/account-refresh.mjs` 只接收已验证的绝对路径 executable（由 `daemon/executables.mjs::resolveCliExecutable` 校验，拒绝相对路径与非法参数），无轮询，不扫描 provider home，不传凭据 env，限制超时与输出字节。任一 provider 失败不影响其它 provider 入库；错误结果只保留白名单状态（`ok` / `not-signed-in` / `unsupported` / `timeout` / `error`）与打码摘要，不透传原始 stdout/stderr。
3. **Codex**：独立有界 stdio caller（或经验证无重发的 OAR Codex runtime），依次发送 `initialize`、`initialized`、`account/read {refreshToken:false}`、单次无参 `account/rateLimits/read`，按 JSON-RPC `id` 乱序匹配。成功的当前账号为 `active: true`。使用响应的 `rateLimitResetCredits.availableCount` 作为 `reset_credits`，保留零值；rollout 中的通用余额与重置卡各自处理。绝不调用 `account/rateLimitResetCredit/consume`；失败不重试。
4. **Claude**：单次 `auth status --json` 取打码邮箱、`subscriptionType`/`planTier`、`loggedIn` 和 `loginExpiresAt`（`expires_at`）；单次 `-p "/usage" --no-session-persistence --output-format json`（Wave 2 已在 2.1.331 实证 `num_turns:0`、`duration_api_ms:0`、`total_cost_usd:0`、`local_command:"usage"`）解析各窗口（`Current session`→`five_hour`/300m，`Current week (all models)`→`seven_day`/10080m，`Current week (<model>)`→`seven_day_<model>`/10080m）百分比与带时区重置时间。按模型的窗口保留模型名，例如 `Fable`。若 `num_turns > 0` 则视为异常拒绝采纳。
5. **agy**：单次 `-p "/usage" --output-format json`（Wave 2 已在 1.5.17 实证 `status:"SUCCESS"`、`num_turns:0`、`usage.total_tokens:0`），解析 `command.data.groups[].buckets[]`，将共享池名称（如 `Gemini Models`、`Claude and GPT models`）写入各窗口的 `model`，`used_percent = round((1 - remaining_fraction) * 100, 2)`，`window === '5h'`→300m、`window === 'weekly'`→10080m；`reset_time === '1970-01-01T00:00:00Z'` 归一化为 `null`。不额外调 `models`/`credits`。
6. **OpenCode**：单次 `--standalone api GET /api/experimental/usage/limits`；`data: null`（Wave 2 已在 v2.3.0 实证）或非 Go/Console 返回 `unsupported`，有明确未登录证据时返回 `not-signed-in`；有有效窗口结构时正常映射。
7. **`loom status` 与 Status TUI**：`cli/status.mjs::projectStatus` 返回 `accounts` 摘要，`printStatus` 输出 `Accounts · ...` 短行并完整保留原有 `Quota and authentication` 实时 `quota-wait`/`auth-expired` 段。`cli/status-tui.mjs::boardLines` 渲染 `board.accounts`（缺失时向下兼容旧 board），TUI 刷新只读快照不触发 B 类请求。

## 对外账号契约与终端呈现

遵循章程「目标 1 补充」。与 main 侧 TUI-STATUS-2 的 `docs/ACCOUNTS-SCHEMA.md` 对齐，发现分歧报 Super。Wave 2 r2 以章程定义编写测试，等待该草案可用后核对。

- `loom accounts --json` 在顶层输出 `accounts[]`。每项含 `cli`、`accountMasked`、`plan`、`active`、`resetCredits`、`expiresAt` 和 `windows[]`。同一 CLI 可有多个账号，即使掩码和套餐相同也按内部身份分行。使用可靠的账号证据设置 `active`，分别用 `true`、`false` 和 `null` 表达在用、已知未在用及未知；其余未知元数据用 `null`。重置卡数为 Codex 的非负整数或 `null`。按身份合并元数据时保留零值与 `false`，较旧或缺项的观察不覆盖已知值。
- 每个窗口含稳定 `id`、可读 `label`、`kind`（`5h | weekly | model`）、`model`、`usedPercent`、`windowMinutes`、`resetsAt`、`source` 和 `observedAt`。账号窗口按实际时长确定 `5h` / `weekly`，有模型或共享池的用 `model`，并带真实窗口长度。例如 Claude Fable 周为 10080 分钟，agy 的 Gemini 和 Claude/GPT 两个池各保留 300 与 10080 分钟的独立窗口。OpenCode 的其它周期保留真实长度，待 TUI-STATUS-2 草案核定对应窗口种类。已知用量为零时输出 `0`。时间使用 UTC ISO 8601。
- `readAccounts` 同时提供供内部使用的已脱敏 `snapshots` 和分组的 `accounts`。CLI 和刷新 RPC 使用分组投影，公开 CLI JSON 保留 `ok` 与可选刷新结果。无快照时 `accounts` 为 `[]`。
- 文本每个账号一行，包括 `CLI · 套餐`、打码邮箱、最近的未来重置倒计时及本地时间、有效期日期和已知重置卡数。已知在用者标记「使用中」。为每个窗口显示标签、一根计量条及已用百分比；例如用方括号包住由 `█`、`░` 和时间标记 `│` 组成的条。条的填充来自 `usedPercent`，标记位置来自 `clamp(1 - (resetsAt - now) / windowDuration, 0, 1)`。缺少重置或长度数据时标记时间进度未知。时间标记覆盖一个单元，填充与标记分别计算。
- 距观测超过新鲜度阈值或已过重置时间时保留上次读数并显示「数据 N 小时前」等实际年龄及「用 --refresh 刷新」。无快照时显示「暂无快照」和刷新提示。所有邮箱在进入存储或文本/JSON 输出前统一打码。

## 通知与护栏

- `cli/policy.mjs::readPolicy` 支持可选 `accounts: { warningPercent }`（0–100，默认 85），导出 `accountWarningPercent(project)`。
- 首个新鲜样本达到或超过阈值且 `resets_at` 已知时，生成 `account-quota-warning`，稳定 ID 为 `account-quota-warning:${cli}:${account_ref ?? 'anon'}:${limit_id}:${bucket}:${resets_at}`。同一窗口同一重置周期只告警一次；新重置周期可再次告警；过期数据、旧周期、重放与未知 `resets_at` 不告警。
- 快照与 `pending_warnings` 原子落盘，交 `daemon/notifications.mjs::projectNotifications.add` 入账后清待发；进程重启重放不丢不重。
- 护栏：旧快照绝不覆盖实时 `quota-wait`/`auth-expired`；读取/刷新失败不制造会话健康事件；不因额度自动换模型或调用额度消费接口。

## 可靠性要求

1. **账号隔离**。B 使用现有多登录管理提供的账号身份与独立目录，通过子进程环境设置相应的 `CODEX_HOME`、`CLAUDE_CONFIG_DIR` 等。保留原来的活动账号和会话环境，禁止调用登录、登出或切换账号命令。每个账号单独绑定观察，`active` 取自现有活动账号证据。
2. **状态如实呈现**。官方接口明确未登录时用 `not-signed-in`，已确认无法获取可靠读数时用 `unsupported`，历史窗口超过新鲜度或重置时间时用 `stale: true`。未知数字用 `null`，不生成百分比或计量条。过期的已知读数保留原值并标记「过期」，文本有颜色时变灰。
3. **按 CLI 版本校验结构**。A 和 B 各自校验来源的受支持版本及结构，优先 JSON，每个受支持的版本有录制样本。B 可用已验证的协议版本信息或绝对路径 CLI 的只读 `--version`。版本未知或结构不匹配时拒收该次数字。A 按「A 类接线」交付诊断，B 通过刷新结果交付含相同状态和原因、保留已知 `version` 的脱敏结果。C 在展示中标注「该版本暂不支持解析」并上报 Super。失败结果与既有快照分别保存，既有数字仍标自己的来源和时效。
4. **来源顺序和冷却**。同账号同窗口且处于有效重置周期时，新鲜的被动快照优先于按需刷新，即使刷新时间更新；被动值缺失或过期时可采纳新鲜的刷新值。C 为 B 提供项目级刷新尝试记录，B 按账号在发起调用前检查并记录冷却，失败同样计入。只有显式请求触发刷新，无轮询。绑定到同一账号的实时额度或认证报错优先于数字，额度错误优先使用报错提供的重置时间，隐藏受影响窗口的用量；认证失效隐藏该账号用量。报错归一化为 `quota-wait` 或 `auth-expired`，按真实重置或可信健康恢复解除。旧快照及重放无法解除报错，无法可靠绑定的报错保留在实时会话健康段。
5. **数字的来源与观测时间**。每个窗口带 `source`、`observedAt` 和 `stale`，其用量、窗口长度和重置时间共用该窗口的证据。重置卡可由不同事件更新，对外以 `resetCreditsEvidence: { source, observedAt }` 保留自己的证据；有效期沿用账号元数据的来源和观测时间。文本在对应读数旁显示来源、观测时间及过期标记。

## Wave 2 冻结的模块接口清单

Wave 2 红测直接锚定以下模块导出，Wave 3 三张实现卡按此实现且文件严格互斥：

1. **A 卡接口**
   - `adapters/accounts/passive.mjs`：`maskEmail(email)`、`parseCodexRolloutLine(row, ctx)`、`parseCodexPushNotification(msg, ctx)`、`parseClaudeRateLimitEvent(event, ctx)`、`parseClaudeTranscriptLine(row, ctx)`、`parseClaudeStatuslinePayload(payload, ctx)`、`parseAgyStatuslinePayload(payload, ctx)`
   - `adapters/accounts/statusline.mjs`：`createStatuslineSettings({ cli, sinkPath, sessionId, generation, userCommand, wrapperScript })`、`runStatuslineWrapper({ stdin, sinkPath, cli, sessionId, generation, userCommand, cwd, env })`
   - `adapters/claude/launch.mjs` / `adapters/agy/launch.mjs`：接收可选 `statusLine` 启动级透传参数，仅写入本次 `--settings` JSON，绝不修改全局配置。
2. **B 卡接口**
   - `daemon/executables.mjs`：`resolveCliExecutable(cli, { env })`
   - `daemon/account-refresh.mjs`：`refreshAccounts({ executables, env, timeoutMs, now, providers, accounts, lastAttempts, minRefreshIntervalMs })` -> `{ ok: true, refreshed_at, outcomes, observations }`。可选 `accounts` 提供 `{ cli, accountRef, configDir, active }` 列表，观察保留对应的 `account_ref`；不传时沿用每来源一次的调用。显式账号的冷却以 CLI 和账号身份为键，由 supervisor 跨请求保存 `lastAttempts`，并采用非零最小间隔。
3. **C 卡接口**
   - `daemon/accounts.mjs`：`accountsPath(project)`、`readAccounts(project, { now, staleMs })`、`createAccountStore(project, { now, staleMs, secret })`（含 `observe`、`observeIncidents`、`read`、`pendingWarnings`、`ackWarnings`、`formatBoardSummary`）。`observeIncidents` 接收 `cli`、`account_ref`、`status`、`observed_at` 及已知额度窗的 `limit_id`、`bucket` 和 `resets_at`。对外的额度窗口以 `runtime-error` 标记错误来源；认证失效状态挂在账号上。
   - `cli/policy.mjs`：`accountWarningPercent(project)` 及 `readPolicy` 对 `accounts.warningPercent` 的校验
   - `cli/accounts.mjs`：`formatAccountsText(data, { now, timeZone })`、`runAccounts({ project, json, refresh }, deps)`
   - `cli/status.mjs` / `cli/status-tui.mjs`：`projectStatus` / `printStatus` / `boardLines` 展示账号摘要并与实时 `quota-wait`/`auth-expired` 共存

## Wave 3 并行实现卡文件边界（无文件重叠）

| Wave 3 卡 | 独占实现文件 | 对应 Wave 2 红测与夹具 |
|---|---|---|
| [**CELL-ACCT-1-A**](CELL-ACCT-1-A.md)（被动采集与启动级 statusline） | `adapters/accounts/passive.mjs`、`adapters/accounts/statusline.mjs`、`adapters/{claude,agy}/launch.mjs`、`daemon/{sessions,oar,codex-pipe-session,tui}.mjs`、`runtimes/tui/transport.mjs`、`tui/{providers,native}.mjs`（如需扩展原生行解码仅限 `adapters/{codex/transcript,claude/parse}.mjs`） | `adapters/accounts/passive.test.mjs`、`adapters/accounts/statusline.test.mjs`、`adapters/accounts/fixtures/*`；与 C 共跑 `daemon/account-wiring.test.mjs` |
| [**CELL-ACCT-1-B**](CELL-ACCT-1-B.md)（B 类按需刷新与路径校验） | `daemon/account-refresh.mjs`、`daemon/account-refresh/*`、`daemon/executables.mjs` | `daemon/account-refresh.test.mjs`、`daemon/account-refresh/fixtures/*` |
| [**CELL-ACCT-1-C**](CELL-ACCT-1-C.md)（快照存储、告警、CLI 与 Status/TUI） | `daemon/{accounts,supervisor,notifications,rpc}.mjs`、`cli/{loom,accounts,status,status-tui,policy}.mjs` | `daemon/accounts.test.mjs`、`daemon/account-notifications.test.mjs`、`cli/accounts.test.mjs`、`cli/account-status.test.mjs`、`daemon/account-wiring.test.mjs`（与 A 共跑） |
