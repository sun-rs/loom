# `loom accounts` 数据契约与刷新协议（Goal 4 v2）

本文档定义 Loom 账号与配额视图的统一数据契约、规范化去重规则、脱敏与别名规则、B 类零模型只读刷新协议及自动低频刷新机制。所有展示端与接口——`loom accounts`、`loom accounts --json`、`loom status`、Status TUI（Cost 面板）以及 daemon RPC（`board.accounts`、`accounts-refresh`）——均以 `lib/accounts/view.mjs` 的 `buildAccountsView` 为单一数据源投影，保持字段与语义完全一致。

---

## 1. 固定四家 CLI 与根对象结构

视图固定输出四家 CLI，顺序为 `codex`、`claude`、`agy`、`opencode`（`REQUIRED_CLIS`）；若存在其他已观测 CLI，附在其后。即使某家 CLI 尚无快照、未登录或 daemon 离线，仍保留一行占位记录并用 `"未知"` 与 `unknownReason` 明确说明原因。

| 根字段 | JSON 类型 | 含义 |
| --- | --- | --- |
| `version` | integer | 契约版本号，当前固定为 `1` |
| `accounts` | array | 规范化去重后的账号列表（一账号一行） |
| `refreshed_at` | timestamp 或省略 | 最近一次主动刷新的 ISO 8601 时间戳（UTC） |
| `outcomes` | object 或省略 | 本次刷新各 CLI 的结果摘要（键为 `cli` 或 `cli:N`，含 `status`、可选 `reason`、`version`、`versionStatus`、`preservedStatus`） |
| `diagnostics` | array 或省略 | 未归属到具体账号行的诊断条目（`unverified-version`、`unsupported-version-shape`、`usage-unavailable`） |
| `resolvedExecutables` | object 或省略 | 刷新时各 CLI 解析到的原生可执行文件绝对路径，或状态码（`rejected`、`not-found`、`invalid-cli-executable`、`not-selected`） |
| `refreshUnavailable` | boolean 或省略 | `--refresh` 显式降级为只读快照时为 `true`（`loomd` 离线时默认执行 standalone 刷新并持久化落盘） |
| `snapshotUnavailable` | boolean 或省略 | 本地 `accounts.json` 损坏或不可读时为 `true` |

---

## 2. 账号字段与窗口字段

### 2.1 账号对象（`accounts[]`）

| 账号字段 | JSON 类型 | 含义 |
| --- | --- | --- |
| `cli` | string | Provider CLI 简称：`codex`、`claude`、`agy`、`opencode` |
| `alias` | string 或 null | 解析后的账号别名（脱敏后），未配置时为 `null` |
| `accountMasked` | string 或 null | 首字符 + `***@` + 域名打码邮箱（如 `s***@example.com`），未识别时为 `null` |
| `displayName` | string | 展示名：优先 `alias` → `accountMasked` → 有 `unknownReason` 时 `"未知（<unknownReason>）"`，已有额度窗口但 CLI 未暴露账号时 `"CLI 未提供账号（可设别名）"` |
| `plan` | string 或 null | 套餐原始展示标签（如 `Pro`、`max_5x`、`google_ai_ultra`、`go`） |
| `planDisplay` | string | 套餐展示值：有 `plan` 取 `plan`，否则有 `unknownReason` 时 `"未知（<unknownReason>）"`，已有额度窗口但 CLI 未暴露套餐时 `"CLI 未提供套餐"` |
| `active` | boolean 或 null | 该账号当前是否正在被 CLI 使用 |
| `resetCredits` | nonnegative integer 或 null | 可用重置卡数量（Codex，向后兼容标量） |
| `resetCreditsEvidence` | object 或省略 | `resetCredits` 的观测来源 `{ source, observedAt }` |
| `resetCards` | object 或省略 | 重置卡只读明细与可用性推导（Codex）：`{ availableCount, canUse, reason, nextExpiresAt, detailsAvailable?, cards: [{ id, resetType, status, grantedAt, expiresAt }] }`；`reason` 为 `available` / `no-cards` / `nothing-to-reset`（严禁自动消耗） |
| `creditsBalance` | object 或省略 | 付费附加 credits 余额（区分于重置卡）：`{ hasCredits, unlimited, balance, overageLimitReached }` |
| `tokenStatus` | string 或省略 | 令牌只读状态（`valid` / `access-token-expired`）；遇本地 JWT 过期或 401/403 时保留上次好快照并标注 `access-token-expired`，绝不调用 `/oauth/token` |
| `expiresAt` | timestamp 或 null | 账号或套餐到期时间（ISO 8601） |
| `expiresAtEvidence` | object 或省略 | `expiresAt` 的观测来源 `{ source, observedAt }` |
| `status` | string 或省略 | 实时故障或刷新状态（`auth-expired`、`quota-wait`、`not-signed-in`、`unsupported`、`timeout`、`error`、`cooldown`） |
| `unknownReason` | string 或 null | 无窗口时的中文缺失原因（如 `"无快照"`、`"未登录"`、`"用量不可用"`、`"快照不可读"`）；存在窗口时为 `null` |
| `source` | string 或 null | 该账号最新有效观测或诊断的来源标识 |
| `observedAt` | timestamp 或 null | 最新观测时间（ISO 8601） |
| `observedAbsolute` | string 或 null | 观测时间本地绝对格式（`YYYY-MM-DD HH:mm`） |
| `nextResetAt` | timestamp 或 null | 该账号所有未到期窗口中最近的重置时间（ISO 8601） |
| `nextResetAbsolute` | string 或 null | 最近重置时间的绝对格式（当日 `HH:mm`，跨日 `MM-DD HH:mm`） |
| `nextResetCountdown` | string 或 null | 最近重置时间的倒计时（如 `2h 26m`、`1d 3h`） |
| `stale` | boolean | 存在窗口且全部窗口均过期时为 `true` |
| `windows` | array | 规范化去重后的配额窗口列表；空数组表示暂无配额快照 |
| `diagnostics` | array 或省略 | 归属该账号的诊断条目（`unverified-version`、`unsupported-version-shape`、`usage-unavailable`） |

### 2.2 窗口对象（`accounts[].windows[]`）

| 窗口字段 | JSON 类型 | 含义 |
| --- | --- | --- |
| `id` | string | 窗口稳定标识（存储层为 `limit_id/bucket`，视图层缺省时回退到 `windowCanonicalKey`） |
| `label` | string | 展示标签（如 `5h`、`周`、`Fable 周`、`Claude/GPT 5h`） |
| `kind` | string | `5h`、`weekly` 或 `model` |
| `model` | string 或 null | 可选模型或共享模型池名称（如 `Fable`、`Claude/GPT`） |
| `usedPercent` | number 或 null | 已用配额百分比（`0` 到 `100`）；实时故障或不可用时为 `null` |
| `remainingPercent` | number 或 null | 剩余配额百分比（`Math.round((100 - usedPercent) * 100) / 100`），`usedPercent` 为 `null` 时为 `null` |
| `windowMinutes` | positive integer 或 null | 窗口时长（分钟），如 `300`（5h）、`10080`（7d） |
| `resetsAt` | timestamp 或 null | 窗口重置时间（ISO 8601） |
| `resetAbsolute` | string 或 null | 重置绝对时间（当日 `HH:mm`，跨日 `MM-DD HH:mm`） |
| `resetCountdown` | string 或 null | 重置倒计时（如 `2h 26m`、`已到期`） |
| `source` | string 或 null | 观测来源标识（见下表） |
| `observedAt` | timestamp 或 null | 观测时间（ISO 8601） |
| `observedAbsolute` | string 或 null | 观测绝对时间（`YYYY-MM-DD HH:mm`） |
| `stale` | boolean | 超过 2 小时（`7_200_000ms`）或 `resetsAt <= now` 时为 `true`；带实时故障 `status` 的窗口不标过期 |
| `staleAgeLabel` | string 或 null | 过期时的数据年龄标签（如 `3 小时前`、`12 分钟前`），未过期时为 `null` |
| `unknownReason` | string 或省略 | `usedPercent` 为 `null` 时的原因说明（默认 `"用量不可用"`） |
| `status` | string 或省略 | 实时事件状态（如 `quota-wait`） |
| `versionStatus` | string 或省略 | 结构有效但未在版本白名单内时为 `unverified` |
| `cliVersion` | string 或省略 | `unverified` 窗口对应的原生 CLI 版本号 |

观测来源（`source`）包括：
- **被动采集**：`codex-rollout`、`codex-app-server-push`、`claude-headless`、`claude-transcript`、`claude-statusline`、`agy-statusline`
- **主动只读刷新**：`codex-app-server`、`codex-wham-direct`（持证只读直取 `/backend-api/wham/usage` 与 `/wham/rate-limit-reset-credits`，零刷新、零消耗）、`claude-cli`、`agy-cli`、`opencode-api`
- **运行时实时事件**：`runtime-error`（用于 `quota-wait` 实时拦截窗口）

所有时间戳采用带显式时区偏移的 ISO 8601 格式；零值（如 `usedPercent: 0`、`resetCredits: 0`）必须保留；严禁将任何凭据、Token 或原始 `account_ref` 写入公开输出。

### 2.3 API 密钥余额与订阅用量

`deepseek`、`kimi-open`、`kimi-code` 在有观测或显式刷新结果时附在四家 CLI 后。前两者的 `kind` 为 `api-key`，`available` 来自 DeepSeek 的 `is_available` 或 Kimi 的 `available_balance > 0`。账号显示稳定的打码密钥指纹。

`balances[]` 按币种保存。每条包含 `currency`、`total`、`source`、`observedAt` 和 `stale`。DeepSeek 另提供 `granted` 和 `toppedUp`，Kimi 提供 `cash` 和 `voucher`。金额是十进制字符串，保留零值和负余额。超过 30 分钟标记过期。

`kimi-code` 的 `kind` 为 `subscription`，5 小时和 7 天配额使用 `windows[]`。云接口尚未验证，输出 `versionVerified: false`。零比例可能来自已知的计数异常，窗口保留重置时间并将用量标记为未知。[Kimi Code issue #3908](https://github.com/MoonshotAI/kimi-code/issues/3908)

---

## 3. 一账号一行规范化去重规则

为防止同一账号因被动采集（无邮箱/仅有 `session_id`）与主动刷新（有 `account_ref` 或 `masked_account`）并存而分裂为多行，系统在**存储层**与**视图层**同时执行规范化去重：

1. **存储层压缩（`daemon/accounts.mjs`：`buildCanonicalResolver` + `canonicalAccountKey` + `compactState`）**：
   - 同一 `cli` 下优先以 `ref:<account_ref>` 归一化；
   - 无 `account_ref` 但有 `masked_account` 时，若该打码邮箱在同 `cli` 中唯一对应一个 `ref:<account_ref>`，则归入该 `ref`，否则归为 `email:<masked_account>`；
   - 匿名记录（既无 `account_ref` 又无 `masked_account`）：当同 `cli` 仅有一个已识别账号时并入该账号；当存在多个已识别账号且仅有唯一 `active: true` 账号时并入活跃账号；其余归入 `default`。
   - `compactState` 在写入与读取前按 `(cli, canonicalKey, limit_id, bucket)` 压缩窗口并补全同账号组的 `account_ref`、`masked_account`、`plan`：同重置周期内新鲜被动观测优先于主动刷新，同时在 `refresh_fallbacks` 中保留新鲜主动刷新快照，待被动观测过期时自动回退。
2. **视图层归并（`lib/accounts/view.mjs`：`buildAccountsView`）**：
   - 按 `alias` → `accountMasked` 将同 `cli` 条目归并为一账号一行，匿名条目遵循相同的单账号/唯一活跃账号归并规则；
   - 窗口按 `windowCanonicalKey`（`model:<model>:<durationKey>`、`kind:5h`、`kind:weekly`、`id:<id|label>`）去重，`pickBetterWindow` 优先级为：实时故障窗口（`quota-wait`/`auth-expired`） > 有有效 `usedPercent` > 较晚 `resetsAt` > 较新 `observedAt`。

---

## 4. 账号名、别名与脱敏规则（C26 ②）

账号名可在 `.project/policy.json` 中配置，系统按以下优先级决定 `displayName`：

1. **显式别名（`alias`）优先**：
   - `.project/policy.json` 的 `accounts.profiles[].alias`：绑定 `cli:accountRef`，由存储层在内部匹配后写入 `account.alias`（登记的 Claude 槽位在额度视图中另显示 `accountRef`）；
   - `.project/policy.json` 的 `accounts.aliases`：按 `cli:<ref>` → `<ref>` → `cli:<masked>` → `<masked>` → 同 CLI 单账号时的 `<cli>` 依次匹配（支持大小写归一化）。
2. **邮箱首字母 + 域名打码（`accountMasked`）**：
   - 格式为首字符 + `***@` + 域名（例如 `s***@example.com`），所有文本字段与别名均通过 `redactText` / `redactAccountText` 清理控制字符并脱敏内联邮箱。
3. **缺失兜底**：
   - 既无别名也无邮箱时：若存在 `unknownReason` 输出 `"未知（<unknownReason>）"`；若已获取到有效额度窗口但 CLI 只读接口未暴露账号名（如 `agy -p /usage`），输出 `"CLI 未提供账号（可设别名）"`（区别于“未登录”，提示可在 `.project/policy.json` 配置 `accounts.aliases`）。

---

## 5. 缺失字段与诊断原因映射

| 条件 / `status` / `reason` | 视图展示原因（`unknownReason` / 诊断文案） |
| --- | --- |
| `reason: "unverified-version"` 或 `versionStatus: "unverified"` | `unverified version <cliVersion>`（保留有效数值） |
| `reason: "unsupported-version-shape"` | `该版本暂不支持解析 <cliVersion>`（不产生新窗口） |
| `reason: "usage-unavailable"` | `用量不可用` |
| `status: "not-signed-in"` | `未登录` |
| `status: "unsupported"` | `暂不支持` |
| `status: "timeout"` | `刷新超时` |
| `status: "error"` | `刷新失败` |
| `status: "cooldown"` | `刷新冷却中` |
| `status: "quota-wait"` / `"auth-expired"` | `quota-wait` / `auth-expired` |
| `snapshotUnavailable: true` | `快照不可读` |
| 无快照且无其他诊断 | `无快照` |

---

## 6. B 类零模型请求只读刷新协议（C26 ①）与 Claude CCP 入口策略

### 6.1 四家 CLI 只读查询协议

主动刷新（`daemon/account-refresh.mjs` + `daemon/account-refresh/providers.mjs`）严格采用 **B 类零模型请求只读协议**，不读取任何凭据文件，仅透传基础环境变量及各 CLI 对应的配置目录（`CODEX_HOME`、`CLAUDE_CONFIG_DIR`、`ANTIGRAVITY_APP_DATA_DIR`/`GEMINI_HOME`、OpenCode XDG 目录）：

| CLI | `source` | 只读查询命令 / 协议 | 零模型守卫（C26 ①） |
| --- | --- | --- | --- |
| `codex` | `codex-app-server` | 启动原生 `codex app-server`，仅发 JSON-RPC `initialize`、`account/read`、`account/rateLimits/read` | 纯控制面 RPC，不创建对话或推理请求 |
| `claude` | `claude-cli` | `claude auth status --json` + `claude -p /usage --no-session-persistence --output-format json` | 强校验 `local_command === "usage"`、`num_turns === 0`、`duration_api_ms === 0`、`total_cost_usd === 0` 且所有 token 为 `0`，否则以 `unsupported / unsupported-version-shape` 拒收 |
| `agy` | `agy-cli` | `agy -p /usage --output-format json` | 强校验 `command.name === "usage"`、`num_turns === 0`、`usage.total_tokens === 0` 且所有 token 字段为 `0`，否则以 `unsupported / unsupported-version-shape` 拒收 |
| `opencode` | `opencode-api` | `opencode --standalone api GET /api/experimental/usage/limits` | 只读 HTTP GET；`data: null` 或无启用预算时返回 `unsupported / usage-unavailable` |

### 6.2 Claude CCP 入口策略（取代已作废的旧 C4“强拒 CCP”）

按 2026-11-27 最新用户裁决，旧 C4“强拒 CCP、仅允许原生 `versions` 目录”规定已作废：
- **Claude 仅经 CCP 入口 `/Users/sun/.local/bin/claude` 调用**，严禁脱离 CCP 直接调用原生 Claude 二进制；
- **代码层面待 `main` 的 `CCP-ROUTE-1` 合入后对齐**（当前分支 `daemon/executables.mjs` 的路径校验暂保持基线实现，待 `CCP-ROUTE-1` 合入后再统一切换为 CCP 入口白名单）；
- 其他 CLI 仍禁止通过 `PATH` 模糊发现，仅接受显式绝对路径（`LOOM_<CLI>_BIN` / `OAR_<CLI>_BIN`）或固定安装路径，非法路径返回 `status: "error"`、`reason: "invalid-cli-executable"`。

### 6.3 `--cli` 过滤与离线 standalone 刷新持久化

- `loom accounts --refresh` 支持通过 `--cli <cli[,cli...]>` 过滤本次刷新的提供商，支持逗号分隔（如 `--cli codex,agy,opencode`）与重复传参（如 `--cli codex --cli agy`）。可选值为 `codex`、`claude`、`agy`、`opencode` 及 §6.4 的 API 提供商。非法值返回 `invalid-arguments`（退出码 `2`）。
- 仅解析与启动被选中的 CLI；未选中的 CLI 在 `resolvedExecutables[cli]` 中标记为 `"not-selected"`（文本模式显示 `本次未选中`），且**绝不解析或启动其可执行文件**。该行为同时适用于在线 `loomd` RPC（`accounts-refresh` 透传 `providers`）与离线 standalone 刷新。
- 当 `loomd` 离线时，`loom accounts --refresh` 自动执行本地 standalone 只读刷新（遵循相同原子文件锁与可执行文件策略；Claude CCP 入口待 `main` 的 `CCP-ROUTE-1` 合入后对齐），并将观测与诊断原子持久化写入项目快照文件（`.project/loomd/accounts.json`），使后续 `loom accounts`、`loom accounts --json`、`loom status` 与 Status TUI 立即读取到最新快照。

### 6.4 API 密钥只读查询

| `--cli` | GET | 密钥环境变量 | macOS Keychain 服务名 |
| --- | --- | --- | --- |
| `deepseek` | `https://api.deepseek.com/user/balance` | `DEEPSEEK_API_KEY` | `loom-usage-deepseek` |
| `kimi-open` | `https://api.moonshot.ai/v1/users/me/balance`（国际，USD）或 `https://api.moonshot.cn/v1/users/me/balance`（中国，CNY） | `MOONSHOT_API_KEY` 或 `KIMI_API_KEY` | `loom-usage-kimi-open` |
| `kimi-code` | `https://api.kimi.com/coding/v1/usages` | `KIMI_CODE_API_KEY` | `loom-usage-kimi-code` |

不带 `--cli` 手动刷新时，自动加入在刷新进程环境中已配置密钥的提供商。使用 `--cli deepseek,kimi-open,kimi-code` 可按需查询，macOS 上环境变量缺失时查找账号为 `loom` 的相应 Keychain 项。在线刷新使用 daemon 环境，standalone 刷新使用当前命令环境。Kimi 开放平台地区用 `MOONSHOT_API_REGION` 选择，默认 `intl`，中国平台设为 `cn`。凭据只发往所选地区，禁止重定向。请求失败时保留最近的有效快照并提供诊断。

---

## 7. 自动低频刷新、并发锁与实时故障保护（C21）

`daemon/account-auto-refresh.mjs`、`daemon/account-refresh/lock.mjs`、`daemon/account-service.mjs` 与 `daemon/supervisor.mjs` 协同实现低频、安全、跨进程串行化的刷新机制：

1. **15 分钟陈旧阈值与低频轮询**：
   - 默认陈旧阈值 `DEFAULT_STALE_THRESHOLD_MS = 15 * 60_000`（15 分钟），周期检查间隔 `DEFAULT_POLL_INTERVAL_MS = 60_000`（60 秒）；
   - 仅当某 CLI 最新观测（含被动采集与持久化快照）距今 `>= 15 分钟` 或缺失时才触发自动刷新，否则返回 `status: "fresh"`；
   - 主动刷新层另设 `minRefreshIntervalMs = 60_000` 防抖（冷却期内返回 `cooldown / min-refresh-interval`）。
2. **进程内 Singleflight**：
   - `account-auto-refresh.mjs` 按 `cli` 维护 `inFlight` 表，同一 CLI 的周期轮询、按需 `ensureFresh`（`accounts-refresh { auto: true }`）与手动 `accounts-refresh` 并发到达时合并复用同一个在途 Promise，绝不重复起进程。
3. **跨进程 `O_CREAT | O_EXCL` 原子文件锁（C21）**：
   - `daemon/account-refresh/lock.mjs` 按 CLI 创建独占锁文件 `refresh-<cli>.lock`（目录优先级：`lockDir` → `LOOM_ACCOUNT_LOCK_DIR` → `XDG_STATE_HOME`/`XDG_CONFIG_HOME`/`HOME/.loom-account-refresh-locks`）；
   - 支持死进程 PID 检测与 120 秒（`DEFAULT_LOCK_STALE_MS`）过期锁自动清理；
   - **锁内二次检查**：持锁后通过 `readLatestObservedAt` 读取当前项目 `accounts.json` 的最新观测。已有新鲜观测时返回 `fresh / fresh-after-lock` 或 `cooldown / fresh-after-lock`。两个项目共用并发锁、失败退避和停刷状态，各自维护成功快照的冷却。
4. **指数退避**：
   - 连续失败（`timeout`、`error`、`not-signed-in`、`unsupported` 等非 `cooldown` 结果）按 `15m → 30m → 1h → 2h → 4h` 指数退避（`backoffBaseMs = 15 * 60_000`，`backoffMaxMs = 4 * 60 * 60_000`）；
   - 任一次成功即清零计数与退避窗口；手动 `loom accounts --refresh`（`force: true`）可绕过退避与 15 分钟阈值。
6. **C44 停刷与默认关闭**：
   - `/usage` 出现 `num_turns`、token、`total_cost_usd` 或 API 耗时等非零计费迹象时，结果使用独立原因 `billed-usage-detected`，不归入 `unsupported-version`。
   - 自动刷新立即将该 CLI 的 `halted`、`reason`、`haltedAt` 与 `notifiedSuper` 写入 `.project/loomd/account-auto-refresh-state.json`，重启后继续停刷，且仅向 Super 通知一次，永不自动恢复。
   - loomd 生产默认不启动自动刷新，因为同机各项目共用同一套 CLI 登录，各刷一遍是重复查询。仅 `LOOM_ACCOUNT_AUTO_REFRESH=1` 或 policy 中 `accounts.autoRefresh.enabled === true` 显式开启。
5. **不覆盖实时故障状态**：
   - `mergeAccountStatus` 与存储层事件模型保证：活跃的 `quota-wait`（`now < resetsAt`）与 `auth-expired` 状态不会被普通刷新或较旧快照覆盖；仅在收到明确 `recovered` 事件或 `quota-wait` 重置时间到期后恢复正常展示。

---

## 8. 展示与 JSON 示例

进度条填充表示已用配额，`│` 标记当前窗口已流逝时间比例（`pace = 1 - (resetsAt - now) / (windowMinutes * 60_000)`）。`loom status` 复用 `accountSummaryLines`（单行摘要），Status TUI 的 Cost 面板复用 `accountRows`（含 `R` 键触发刷新）。

```json
{
  "version": 1,
  "accounts": [
    {
      "cli": "codex",
      "alias": "主力 Codex",
      "accountMasked": "s***@example.com",
      "displayName": "主力 Codex",
      "plan": "Pro",
      "planDisplay": "Pro",
      "active": true,
      "resetCredits": 3,
      "expiresAt": "2026-11-28T14:00:00.000Z",
      "unknownReason": null,
      "source": "codex-app-server",
      "observedAt": "2026-11-26T13:56:00.000Z",
      "observedAbsolute": "2026-11-26 13:56",
      "nextResetAt": "2026-11-26T16:22:00.000Z",
      "nextResetAbsolute": "16:22",
      "nextResetCountdown": "2h 26m",
      "stale": false,
      "windows": [
        {
          "id": "codex/primary",
          "label": "5h",
          "kind": "5h",
          "model": null,
          "usedPercent": 59,
          "remainingPercent": 41,
          "windowMinutes": 300,
          "resetsAt": "2026-11-26T16:22:00.000Z",
          "resetAbsolute": "16:22",
          "resetCountdown": "2h 26m",
          "source": "codex-app-server",
          "observedAt": "2026-11-26T13:56:00.000Z",
          "observedAbsolute": "2026-11-26 13:56",
          "stale": false,
          "staleAgeLabel": null
        }
      ]
    },
    {
      "cli": "claude",
      "alias": null,
      "accountMasked": null,
      "displayName": "未知（无快照）",
      "plan": null,
      "planDisplay": "未知（无快照）",
      "active": null,
      "resetCredits": null,
      "expiresAt": null,
      "unknownReason": "无快照",
      "source": null,
      "observedAt": null,
      "observedAbsolute": null,
      "nextResetAt": null,
      "nextResetAbsolute": null,
      "nextResetCountdown": null,
      "stale": false,
      "windows": []
    }
  ]
}
```
