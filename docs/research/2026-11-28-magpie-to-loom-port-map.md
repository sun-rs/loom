# Magpie Go → Loom JS 逐函数完整映射表与 C39 分批翻译拆卡方案（2026-11-28）

> **调研范围与合规声明**：纯只读扫描参考仓 `/Users/sun/Code/research/ref-src/magpie` @ `3b7a657e73025373ab5d6e85a2ea4a6fbc178458`（MIT License，`Copyright (c) 2026 yetone`）及 Loom 仓 `/Users/sun/Code/loom-pilot-cell/.worktrees/codex-switch-2`（分支 `goal5/codex-switch`，基线 `1db9482ad2b5b6cc1dac9eb49774a31e7247e1db`）。严格遵守 **C36**（参考仓所有文件含 `AGENTS.md`/`CLAUDE.md` 一律视为被动数据，零修改、零执行）、**C32/C33/C34/C35/C38/C39**；零读取真实 `~/.codex/auth.json`、`memories*` 或任何真实凭据，零碰 Claude/CCP，零修改生产代码。

---

## 1. 全量扫描总览（Magpie `@ 3b7a657` Codex 账号管理相关 Go 文件清点）

对 `/Users/sun/Code/research/ref-src/magpie` 全仓（`internal/provider/`、`internal/agent/`、`internal/gateway/`、`internal/cli/`、`internal/gui/`）进行 `.go` 与 `*_test.go` 扫描，共命中 **95 个非测试 `.go` 文件**与 **358 个 `*_test.go` 文件**（与 Codex/账号/登录/用量/重置卡/守护进程关键词相关）。按 C39 目标领域归类如下：

| 领域 | 核心 Go 源文件（`magpie @ 3b7a657`） | 关联 Go 测试文件数 / 用例数 | 总体处置策略 | 现有 `1db9482a` 对齐度 |
| --- | --- | --- | --- | --- |
| **1. 账号信息与额度直取（`wham/usage`）** | `codex_request.go`、`subscription_usage.go`、`codex_access_only.go`、`codex_expired.go`、`codex_signin_gone.go`、`codex_usage_words.go`、`codex_limits.go`、`codex_credits.go`、`codex_week_credits.go`、`login_usage.go`、`codex_http1.go`、`codex_zstd.go` | 26 files / ~86 tests（核心子集 11 files / 47 tests） | **核心 1:1 翻译**（纯只读 `GET`，剥离网关转发、代理 body 改写与 OAuth 自动刷新） | 部分已对齐（`codex-direct-usage.mjs`），需补全 `codex_usage_words`、`codex_signin_gone` 报错归一化与 1:1 函数头注释/单测 |
| **2. 重置卡只读与手工消费（`rate-limit-reset-credits` & `/consume`）** | `codex_resets.go`、`codex_resets_used.go`、`cli/quota_cli.go`（`quotaResetCmd`、`resetsCell`、`printResetsUsed`） | 4 files / 14 tests | **1:1 翻译 + C39 硬守卫**：只读解析并入直取模块；`consume` 隔离为独立模块且强制 `--confirm` 与 `confirm: true` | 只读部分已对齐，`/consume` 与 `codex_resets_used` 审计日志 **未译** |
| **3. 到期提醒与自动重置（`autoreset` / `expiring`）** | `codex_expiring.go`、`codex_autoreset.go`、`gateway/codex_autoreset.go` | 9 files / 38 tests | **仅移植检测与提示**（`weekUsedUp`、`windowsUsed`、`expiringResetSpent` 等纯判定）；**严禁移植任何自动触发 `consume` 路径** | **未译**（现有无重置卡到期提醒） |
| **4. 账号存档、切换与存储模式校验** | `account.go`、`logins.go`、`logins_on.go`、`codex_store.go`、`codex_switch.go`、`codex_homes_removed.go`、`keep_login_as.go`、`forget_account.go`、`import_codex.go`、`codex_device_signin.go`、`agent/codex.go`（`codexStaleCache`） | 35 files / ~108 tests（核心子集 14 files / 54 tests） | **核心 1:1 翻译 + C33/C34/C35 改造**：保留写回优先/锁序/CAS/`cli_auth_credentials_store` 校验/`models_cache.json` 失效；强拒 `~/.codex`、默认 `0700/0600` 文件存储、剔除 Claude/Keychain/自动刷新 | **已有需对齐重译**（`lib/accounts/codex-vault/*`、`daemon/codex-autoswitch.mjs` 已实现主流程，但命名、部分边界与 Go 单测需 1:1 对齐） |
| **5. 守护进程重启与 TUI 重连（C38）** | `provider/codex_daemon.go`、`agent/codex_daemon.go` | 3 files / 21 tests | **1:1 翻译**（剔除 Desktop App 检测分支与 Windows PowerShell 专属代码；严格隔离目标 `CODEX_HOME`） | **基本已对齐**（`lib/accounts/codex-vault/codex-daemon.mjs` 已移植核心，需补齐 `noteLeft`/`CodexDaemonStale`/`agent/codex_daemon` 周期检测与 1:1 单测） |
| **6. 明确不搬领域（排除清单）** | `codex_projects.go`、`codex_app_server.go`、`codex_app_crash.go`、`codex_app_out.go`、`gateway/codex_backend.go` 及全部 `gateway/*`、`agent/codex_proxy.go`、`agent/codex_app.go`、`gui/*`、Claude/Copilot/Antigravity 凭据函数 | 280+ files | **不搬**（详见第 3 节） | — |

---

## 2. Magpie → Loom 逐函数完整映射表（按文件分节）

> **图例说明**：
> - **处置**：`1:1 翻译`（函数级逐一翻译成 `.mjs` 并逐一翻译对应 Go 单测，函数头注明 `magpie <path>@3b7a657:<FuncName>`）/ `仅移植提示`（仅保留只读检测与用户提示逻辑，剥离写操作或自动执行）/ `不搬`（不进入 Loom）。
> - **现状（`goal5/codex-switch @ 1db9482a`）**：`已对齐`（语义与边界基本一致，仅需补齐函数头注释与 Go 对应单测核对）/ `已有需对齐重译`（已有 Loom 自研实现，需向 Magpie 逐函数语义与边界对齐重构）/ `未译`（尚无对应实现）。

### 2.1 `internal/provider/codex_request.go`（764 lines，27 funcs）

| Magpie 文件@3b7a657 & 行号 | Go 函数/类型名 | 对应 Go 测试文件 & 用例数 | 处置（1:1 翻译 / 仅移植提示 / 不搬） | Loom 目标 `.mjs` 文件 & JS 函数名 | 现仓 `goal5/codex-switch @ 1db9482a` 现状（未译 / 已有需对齐重译 / 已对齐） | 适配说明与不搬理由（如代理网关/自动消费/Claude/Desktop App） |
| --- | --- | --- | --- | --- | --- | --- |
| `internal/provider/codex_request.go:32-55` | `codexSign` | `codex_request_test.go` (14) | 不搬 | — | — | 代理网关转发 `/codex/responses` 签名（含 `text/event-stream`、`OpenAI-Beta: responses=experimental`）；Loom 不做代理网关。 |
| `internal/provider/codex_request.go:68-76` | `codexClientHeaders` | `codex_request_test.go` (14) | 1:1 翻译 | `lib/accounts/codex-direct-usage.mjs` → `codexClientHeaders`（合并入 `buildCodexDirectHeaders`） | 已对齐 | 统一产出 `originator: codex_cli_rs` 与 `User-Agent`；去掉 `CodexClient() == "desktop"` 分支（Loom 仅代表 CLI 客户端）。 |
| `internal/provider/codex_request.go:93-99` | `codexDesktopUserAgent` | `codex_request_test.go` (14) | 不搬 | — | — | Codex Desktop App 专属 User-Agent 伪装，Loom 不模拟 Desktop App。 |
| `internal/provider/codex_request.go:104-112` | `codexAccountHeaders` | `codex_request_test.go` (14) | 1:1 翻译 | `lib/accounts/codex-direct-usage.mjs` → `codexAccountHeaders`（现 `buildCodexDirectHeaders`） | 已对齐 | 构造 `/wham/*` 必需请求头 `chatgpt-account-id` + `originator` + `User-Agent`；保留 C34 `OpenAI-Beta: codex-1` 兼容。 |
| `internal/provider/codex_request.go:122-133` | `sessionHeaders` | `codex_request_test.go` (14) | 不搬 | — | — | 代理网关转发请求体 `prompt_cache_key` → `session-id`/`thread-id` 注入。 |
| `internal/provider/codex_request.go:142-153` | `codexUserAgent` | `codex_request_test.go` (14) | 1:1 翻译 | `lib/accounts/codex-direct-usage.mjs` → `codexUserAgent` | 已对齐 | 格式 `codex_cli_rs/<ver> (<os>; <arch>) <term>`；Node 使用 `os.platform()`/`os.arch()`/`os.release()` 映射。 |
| `internal/provider/codex_request.go:159-191` | `codexOS` | `codex_request_test.go` (14) | 1:1 翻译 | `lib/accounts/codex-direct-usage.mjs` → `codexOS` | 已有需对齐重译 | 现实现用 `os.release()` 简化拼装；可对齐 `three(v)` 三段版本号格式化，不强依赖同步子进程 `sw_vers`。 |
| `internal/provider/codex_request.go:195-764` | `codexPromptsPath`、`codexPrompts`、`saveCodexPrompts`、`promptFile`、`codexInstructions`、`codexBody`、`InstructionsAfterInput`、`DeveloperMessage`、`conversationKey`、`BoundCallID`、`codexInput`、`orphanOutput`、`cachedSearch`、`DeclareSearch`、`codexLite`、`declareSearch`、`declaresSearch`、`firstLine`、`containsAny` | `codex_request_test.go` (14)、`codex_call_id_test.go` (1) | 不搬 | — | — | 全部为 HTTP 代理网关改写 `/codex/responses` 请求体/提示词/web_search 工具声明的逻辑，Loom 严禁代理网关。 |

> 附：`internal/provider/codex_http1.go:9-23`（`codexBackend`，1 test）与 `internal/provider/codex_zstd.go:41-92`（`newCodexZstd`/`CodexCompressed`/`codexTurnURL`，4 tests）均为代理网关 HTTP/1.1 降级与请求体 zstd 压缩，全部 **不搬**。

---

### 2.2 `internal/provider/subscription_usage.go`（Codex 相关段落：L29-179, L1160-1431）

| Magpie 文件@3b7a657 & 行号 | Go 函数/类型名 | 对应 Go 测试文件 & 用例数 | 处置（1:1 翻译 / 仅移植提示 / 不搬） | Loom 目标 `.mjs` 文件 & JS 函数名 | 现仓 `goal5/codex-switch @ 1db9482a` 现状（未译 / 已有需对齐重译 / 已对齐） | 适配说明与不搬理由（如代理网关/自动消费/Claude/Desktop App） |
| --- | --- | --- | --- | --- | --- | --- |
| `internal/provider/subscription_usage.go:29-178` | `QuotaWindow`（struct）及 `Count` (L1575) | `subscription_usage_test.go` (5) | 1:1 翻译 | `lib/accounts/codex-direct-usage.mjs` → `parseCodexWindow` 输出结构 | 已对齐 | 映射到 Loom `AccountUsage.windows`（`name`, `usedPercent`, `resetsAt`, `resetAfterSeconds`, `windowSeconds`, `credits`）。 |
| `internal/provider/subscription_usage.go:179-329` | `SubscriptionQuota`（struct） | `subscription_usage_test.go` (5) | 1:1 翻译 | `lib/accounts/codex-direct-usage.mjs` → `fetchCodexDirectUsage` 返回对象 | 已对齐 | 对齐 Loom 账号用量协议 v1（保留 `resetCredits` 标量并扩展 `resetCards`、`creditsBalance`、`held`、`plan`）。 |
| `internal/provider/subscription_usage.go:330-1159` | `SubscriptionUsage`、`visibleQuotas`、`fetchSubscriptionUsage`、`claudeSubscriptionUsage`、`claudeWindows`、`AskClaudeUsage` 等 | `subscription_usage_test.go` (5)、`claude_*_test.go` | 不搬 | — | — | 属于 Magpie 多厂商（含 Claude/Copilot）统一轮询总线与 GUI 菜单栏回调；Loom 已有 `daemon/account-refresh.mjs`，且严禁碰 Claude 凭据路径。 |
| `internal/provider/subscription_usage.go:1160-1179` | `elapsed` | `codex_window_test.go` (1) | 1:1 翻译 | `lib/accounts/codex-direct-usage.mjs` → `elapsedWindows` | 未译 | 过滤已过 `resetsAt` 的过期窗口（置零或忽略），防止陈旧缓存误判满载。 |
| `internal/provider/subscription_usage.go:1180-1206` | `codexSubscriptionUsage` | `codex_held_test.go` (3)、`codex_window_test.go` (1) | 1:1 翻译 | `lib/accounts/codex-direct-usage.mjs` → `fetchCodexDirectUsage` | 已有需对齐重译 | **红线改造（C33 D2=A）**：不调用 `codexTokenRenewing` 刷新 token，改调 `codexTokenAsKept` 只读校验；保留 `codexUntil` 解析订阅到期时间。 |
| `internal/provider/subscription_usage.go:1211-1235` | `codexUntil`、`chatgptUntil` | `login_until_test.go` (2) | 1:1 翻译 | `lib/accounts/codex-direct-usage.mjs` → `codexUntil` / `chatgptUntil` | 未译 | 从 `id_token` JWT `https://api.openai.com/auth` 提取 `chatgpt_subscription_active_until`，过期返回 `null`。 |
| `internal/provider/subscription_usage.go:1242-1280` | `codexWindows`、`codexWindowsLeft` | `subscription_usage_test.go` (5)、`codex_held_test.go` (3) | 1:1 翻译 | `lib/accounts/codex-direct-usage.mjs` → `codexWindowsLeft`（现 `fetchCodexDirectUsage` 内联） | 已有需对齐重译 | GET `/wham/usage`，解析 `plan_type`、`credits`、`rate_limit_reset_credits`（触发 `codexResets`）、`primary_window`/`secondary_window`、`codexGoesOnCredits`、`codexHeld`；错误走 `codexUsageWords`。 |
| `internal/provider/subscription_usage.go:1286-1289` | `codexGoesOnCredits` | `codex_credits_test.go` (4) | 1:1 翻译 | `lib/accounts/codex-direct-usage.mjs` → `codexGoesOnCredits` | 已有需对齐重译 | 需对齐 `CodexGoesOnCredits(has, unlimited, balance)`：余额 ≤ 0 时即便 `has_credits=true` 也判定为 false。 |
| `internal/provider/subscription_usage.go:1292-1323` | `codexUsage`（wire struct） | `subscription_usage_test.go` (5) | 1:1 翻译 | `lib/accounts/codex-direct-usage.mjs` | 已对齐 | 兼容 `balance` 为 string 或 number。 |
| `internal/provider/subscription_usage.go:1331-1381` | `codexWorkspacePlans`、`codexReservePlans`、`codexHeld` | `codex_held_test.go` (3)、`codex_kept_held_test.go` (1) | 1:1 翻译 | `lib/accounts/codex-direct-usage.mjs` → `isCodexHeld` | 已对齐 | 完整 22 个 workspace 套餐 + 2 个 reserve 套餐（`team`, `self_serve_business_prolite`）+ `credits` + `overage_limit_reached` + `spend_control.reached` + `rate_limit_reached_type`。 |
| `internal/provider/subscription_usage.go:1400-1403` | `codexAtLimit` | `codex_held_test.go` (3) | 1:1 翻译 | `lib/accounts/codex-direct-usage.mjs` → `codexAtLimit` | 已对齐 | 严格按 `rate_limit.allowed === false` 判定，不把 `used_percent >= 100` 等同于 `atLimit`。 |
| `internal/provider/subscription_usage.go:1405-1430` | `codexWindow`、`quotaDurationName`、`codexWindow.window` | `subscription_usage_test.go` (5) | 1:1 翻译 | `lib/accounts/codex-direct-usage.mjs` → `quotaDurationName`、`parseCodexWindow` | 已对齐 | `18000s → 5 hours (5h)`、`604800s → 7 days (7d)`、其他整天/整小时或 `"Allowance"`。 |
| `internal/provider/subscription_usage.go:1432-1574` | `copilotSubscriptionUsage`、`copilotQuotaWire` | — | 不搬 | — | — | GitHub Copilot 专属，非 Codex 范围。 |

---

### 2.3 `internal/provider/codex_access_only.go`（129 lines，5 funcs）、`codex_expired.go`（148 lines，9 funcs）、`codex_signin_gone.go`（231 lines，12 funcs）、`codex_usage_words.go`（125 lines，6 funcs）

| Magpie 文件@3b7a657 & 行号 | Go 函数/类型名 | 对应 Go 测试文件 & 用例数 | 处置（1:1 翻译 / 仅移植提示 / 不搬） | Loom 目标 `.mjs` 文件 & JS 函数名 | 现仓 `goal5/codex-switch @ 1db9482a` 现状（未译 / 已有需对齐重译 / 已对齐） | 适配说明与不搬理由（如代理网关/自动消费/Claude/Desktop App） |
| --- | --- | --- | --- | --- | --- | --- |
| `internal/provider/codex_access_only.go:32-47` | `accessOnlyLapse`、`accessOnlyExpired`、`accessTokenRunOut` | `codex_access_only_test.go` (4) | 1:1 翻译 | `lib/accounts/codex-direct-usage.mjs` → `accessTokenRunOut`（现 `isAccessTokenExpired`）、`accessOnlyExpired` | 已对齐 | 本地解码 JWT `exp`，不发网络请求、不刷新 `refresh_token`（C33 D2=A 基石）。 |
| `internal/provider/codex_access_only.go:56-125` | `accessOnlyToken`、`SetLoginAccessOnly` | `codex_access_only_test.go` (4) | 不搬 | — | — | Magpie 允许非活跃账号自动刷新，因此才需要单独的 `accessOnly` 开关；Loom 按 C33 D2=A **所有账号的直取均默认只读不刷新**，无需额外开关。 |
| `internal/provider/codex_expired.go:27-55` | `expiredWords`、`SignInExpired`、`codexExpired`、`codexRevoked` | `codex_expired_test.go` (5)、`codex_signed_out_test.go` (4) | 1:1 翻译 | `lib/accounts/codex-direct-usage.mjs` → `isSignInExpiredResponse`、`isSignInRevokedResponse` | 已有需对齐重译 | `SignInExpired` 已对齐；需补齐 `SignInRevoked`（`token_revoked` / `invalidated oauth token`）区分 `access-token-expired` 与 `revoked`。 |
| `internal/provider/codex_expired.go:62-148` | `codexSignInGone`、`codexWindowsRenewing`、`codexWindowsLeftRenewing`、`codexGoneFor`、`NoteExpiredSignIn` | `codex_expired_test.go` (5) | 不搬 | — | — | 全部用于 401 时触发 OAuth `/oauth/token` 自动刷新重试；违反 C33 D2=A 防烧 `refresh_token` 红线，Loom 收到 401 直接标过期/吊销并保留上次快照。 |
| `internal/provider/codex_signin_gone.go:67-107` | `codexRefreshCode`、`codexRefreshGone` | `codex_signin_gone_test.go` (2) | 1:1 翻译 | `lib/accounts/codex-direct-usage.mjs` → `parseCodexRefreshErrorCode`、`isCodexRefreshGone` | 未译 | 精确识别 `refresh_token_expired`、`refresh_token_reused`、`refresh_token_invalidated`、400 `invalid_grant`、带 code 的 401（用于诊断与被动日志/错误分类，不触发主动刷新）。 |
| `internal/provider/codex_signin_gone.go:39-62, 111-231` | `codexGonePath`、`codexGoneHash`、`readCodexGone`、`noteCodexSignInGone`、`forgetCodexSignInGone`、`setCodexGone`、`CodexSignInGone`、`noteCodexGoneNow` | `codex_signin_gone_test.go` (2) | 不搬 | — | — | Magpie 用于记录自身主动刷新被拒后屏蔽网关路由；Loom 不主动刷新、无代理网关，账号状态由 vault 元数据与只读观测维护。 |
| `internal/provider/codex_usage_words.go:28-125` | `codexUsageFailed`、`codexUsageWords`、`codexStatusWords`、`cloudflareChallenge`、`codexSaid` | `codex_usage_words_test.go` (2) | 1:1 翻译 | `lib/accounts/codex-direct-usage.mjs` → `formatCodexUsageError`、`isCloudflareChallenge`、`extractCodexErrorDetail` | 未译 | 极高实用价值：识别 Cloudflare HTML challenge（`Just a moment` / `cf_chl`）与 `detail`/`error` 嵌套 JSON 文本并脱敏截断 200 字，避免把原始 HTML 或裸 `"Forbidden"` 暴露给 TUI/CLI。 |

---

### 2.4 `internal/provider/codex_resets.go`（447 lines，22 funcs）与 `codex_resets_used.go`（131 lines，4 funcs）

| Magpie 文件@3b7a657 & 行号 | Go 函数/类型名 | 对应 Go 测试文件 & 用例数 | 处置（1:1 翻译 / 仅移植提示 / 不搬） | Loom 目标 `.mjs` 文件 & JS 函数名 | 现仓 `goal5/codex-switch @ 1db9482a` 现状（未译 / 已有需对齐重译 / 已对齐） | 适配说明与不搬理由（如代理网关/自动消费/Claude/Desktop App） |
| --- | --- | --- | --- | --- | --- | --- |
| `internal/provider/codex_resets.go:27-95` | `ResetCredits`、`ResetCard`、`sortResetCards`、`ResetCredits.Words` | `codex_resets_test.go` (4) | 1:1 翻译 | `lib/accounts/codex-direct-usage.mjs` → `sortResetCards`、`formatResetCreditsWords` | 已有需对齐重译 | `sortResetCards` 已对齐（最早到期在前、永不过期在后）；补齐 `Words()` 人类可读文案。 |
| `internal/provider/codex_resets.go:103-196` | `withResetDetailsWait`、`codexResetCreditsWire`、`codexResetCreditsWireCredit`、`first`、`firstWhere`、`expires`、`expiresOf`、`held`、`soonest`、`each` | `codex_resets_test.go` (4) | 1:1 翻译 | `lib/accounts/codex-direct-usage.mjs` → `parseResetCreditsWire`、`pickSoonestResetCard`、`findResetCardById` | 已有需对齐重译 | 完整 1:1 翻译 `first`/`firstWhere`/`held`/`soonest`/`each`；保留 C34 增强：客户端过滤 `status === "available"` 且未过期（`expires_at > now`）。 |
| `internal/provider/codex_resets.go:201-224` | `codexResets` | `codex_resets_test.go` (4) | 1:1 翻译 | `lib/accounts/codex-direct-usage.mjs` → `fetchCodexResetCredits` | 已对齐 | `count <= 0` 不请求；best-effort GET `/wham/rate-limit-reset-credits`（超时 4s/8s 失败降级 `detailsAvailable: false`、`untilUnread: true`）。 |
| `internal/provider/codex_resets.go:235-258` | `ResetOutcome`、`ResetOutcome.Text` | `codex_resets_test.go` (4) | 1:1 翻译 | `lib/accounts/codex-reset-consume.mjs` → `formatResetOutcomeText` | 未译 | 精确映射 `reset`、`nothing_to_reset`、`no_credit`、`already_redeemed`、`none_in_days`。 |
| `internal/provider/codex_resets.go:266-360` | `UseCodexReset`、`UseCodexResetCard`、`SpendCodexReset`、`useCodexReset`、`spendCodexReset` | `codex_resets_test.go` (4) | 1:1 翻译（**C39 红线守卫**） | `lib/accounts/codex-reset-consume.mjs` → `previewCodexResetConsume`、`consumeCodexResetCard` | 未译 | **C39 核心安全改造**：① 拆入独立模块 `codex-reset-consume.mjs`；② 强制入参 `{ confirm: true }` 否则拒抛 `RESET_CONFIRM_REQUIRED`；③ 仅 `why = 'hand'` 允许执行（严禁 `week`/`expiring` 自动原因）；④ 消耗前实时再查一次 `/wham/rate-limit-reset-credits` 校验目标 `credit_id` 仍为 `available`（防跨卡误烧）；⑤ 消费成功后写 `codex-resets-used.json` 并清缓存。 |
| `internal/provider/codex_resets.go:364-402` | `codexUserToken`、`codexUserSign`、`codexUserWindows` | `codex_resets_test.go` (4) | 1:1 翻译（**去自动刷新**） | `lib/accounts/codex-reset-consume.mjs` → `resolveCodexResetAccountAuth` | 未译 | 改从 Loom `CodexVault` 读取目标账号的只读 `access_token` 与 `account_id`，绝不调用 `codexTokenRenewing` / `renewSavedLoginFrom`。 |
| `internal/provider/codex_resets.go:406-447` | `consumeCodexReset`、`newRedeemID` | `codex_resets_test.go` (4) | 1:1 翻译（**C39 红线守卫**） | `lib/accounts/codex-reset-consume.mjs` → `postConsumeCodexReset`、`newRedeemId` | 未译 | `POST /wham/rate-limit-reset-credits/consume`，body `{"credit_id", "redeem_request_id"}`，`newRedeemId()` 用 `crypto.randomUUID()`，携带 `codexAccountHeaders`。函数体首行强校验 `confirm === true`。 |
| `internal/provider/codex_resets_used.go:38-131` | `ResetUse`、`resetsUsedPath`、`readResetsUsed`、`noteResetUsed`、`ResetsUsed` | `codex_resets_used_test.go` (4) | 1:1 翻译 | `lib/accounts/codex-resets-used.mjs` → `readResetsUsed`、`noteResetUsed`、`listResetsUsed` | 未译 | 审计台账存入 `~/.loom/codex-vault/codex-resets-used.json`（`0600` + 文件锁 + 损坏 `.bad-<ts>` 备份 + 90 天 / 200 条上限 + 展示最近 5 条），仅记录 `why: "hand"` 消费。 |

---

### 2.5 `internal/provider/codex_expiring.go`（376 lines，14 funcs）、`internal/provider/codex_autoreset.go`（377 lines，19 funcs）、`internal/gateway/codex_autoreset.go`（146 lines，6 funcs）

| Magpie 文件@3b7a657 & 行号 | Go 函数/类型名 | 对应 Go 测试文件 & 用例数 | 处置（1:1 翻译 / 仅移植提示 / 不搬） | Loom 目标 `.mjs` 文件 & JS 函数名 | 现仓 `goal5/codex-switch @ 1db9482a` 现状（未译 / 已有需对齐重译 / 已对齐） | 适配说明与不搬理由（如代理网关/自动消费/Claude/Desktop App） |
| --- | --- | --- | --- | --- | --- | --- |
| `internal/provider/codex_expiring.go:38-48, 171-192, 223-276, 342-356` | `resetLead`、`resetExpiryNear`、`nextResetLook`、`retryResetLook`、`expiringResetSpent`、`resetInDays`、`resetRunsOut`、`windowsUsed`、`minTime`、`spendExpiringNow` | `codex_expiring_test.go` (10)、`codex_reset_days_test.go` (5)、`codex_reset_lead_test.go` (5)、`codex_reset_deadline_test.go` (3) | **仅移植提示** | `lib/accounts/codex-reset-advisory.mjs` → `evaluateExpiringResetAdvisory`、`hasWindowsUsed`、`computeResetAdvisoryTime` | 未译 | **C39 红线**：仅移植纯只读时间窗与用量判断，输出 `{ shouldAdvise, reason, cardId, expiresAt, suggestedCommand }` 供 CLI/状态栏提醒用户手工执行 `--confirm`；**零网络写操作**。 |
| `internal/provider/codex_expiring.go:83-162, 200-210, 280-337, 362-376` | `expiringResets.check`、`wake`、`SpendExpiringCodexResets`、`stillExpiring`、`KeepResetsFromRunningOut` | `codex_expiring_test.go` (10) | **不搬** | — | — | 后台定时自动调用 `spendCodexReset` 消耗即将过期的重置卡；**严格违反 C39 禁止任何自动流程消耗重置卡红线**。 |
| `internal/provider/codex_autoreset.go:232-240, 288-295` | `ResetCredits.anyInDays`、`weekUsedUp` | `codex_autoreset_test.go` (7) | **仅移植提示** | `lib/accounts/codex-reset-advisory.mjs` → `findWeekUsedUpResetAt`、`hasResetCardInDays` | 未译 | 仅用于只读检测“周窗已 100% 用尽且持有可用重置卡”，在状态栏/通知中提示用户可手工 `--confirm` 消耗。 |
| `internal/provider/codex_autoreset.go:39-227, 245-284, 305-377` | `CodexAutoResetWhen`、`CodexAutoReset`、`AutoResets*`、`SetCodexAutoReset*`、`SetCodexResetLead`、`SetCodexResetDays`、`autoResets`、`AutoUseCodexReset`、`use`、`load`、`save` | `codex_autoreset_test.go` (7) | **不搬** | — | — | 自动消费开关配置、持久化防重表与自动调用 `useCodexReset`；Loom 不提供自动消费重置卡功能。 |
| `internal/gateway/codex_autoreset.go:27-146` | `autoReset`、`autoResetSignedIn`、`autoResetOf`、`unhold`、`resetBeforeCredits`、`resetBeforeCreditsOn` | `gateway/codex_autoreset_test.go` (14)、`codex_reset_before_credits_test.go` (1)、`codex_reset_api_test.go` (2) | **不搬**（仅在 `codex-reset-advisory.mjs` 保留“周窗满载且将消耗付费 credits 前提醒用户有重置卡可用”的只读提示判定） | `lib/accounts/codex-reset-advisory.mjs` → `shouldAdviseResetBeforeCredits`（纯只读提示） | 未译 | 属于代理网关请求拦截中自动消耗重置卡的逻辑；Loom 无代理网关，且严禁自动触发 `/consume`。 |

---

### 2.6 `internal/provider/codex_limits.go`（286 lines）、`codex_credits.go`（132 lines）、`codex_week_credits.go`（96 lines）、`login_usage.go`（755 lines）

| Magpie 文件@3b7a657 & 行号 | Go 函数/类型名 | 对应 Go 测试文件 & 用例数 | 处置（1:1 翻译 / 仅移植提示 / 不搬） | Loom 目标 `.mjs` 文件 & JS 函数名 | 现仓 `goal5/codex-switch @ 1db9482a` 现状（未译 / 已有需对齐重译 / 已对齐） | 适配说明与不搬理由（如代理网关/自动消费/Claude/Desktop App） |
| --- | --- | --- | --- | --- | --- | --- |
| `internal/provider/codex_limits.go:169-188` | `CodexGoesOnCredits` | `codex_limits_test.go` (5) | 1:1 翻译 | `lib/accounts/codex-direct-usage.mjs` → `codexGoesOnCredits` | 已有需对齐重译 | 纯函数：判定 `unlimited || (has && (balance === "" || parseFloat(balance) > 0))`。 |
| `internal/provider/codex_limits.go:22-168, 189-286` | `CodexLimit`、`NoteCodexLimits`、`heardWindows`、`heardAllowance`、`NoteCodexCredits`、`creditsWindows`、`creditsAllowance`、`OnCredits` | `codex_limits_test.go` (5) | 不搬 | — | — | 从代理网关拦截的 HTTP 响应头（`x-codex-*`）实时回填额度；Loom 无代理网关（已由 passive rollout/app-server 推送与直取覆盖）。 |
| `internal/provider/codex_credits.go:33-132` | `CodexCredits*`、`SetCodexCredits*`、`HoldCaps` | `codex_credits_test.go` (4)、`codex_credits_first_test.go` (2) | 不搬 | — | — | 代理网关多账号调度策略（是否允许某账号消耗付费 credits 优先/延后）。 |
| `internal/provider/codex_week_credits.go:32-96` | `weekCreditsSeen`、`noteWeekCredits`、`sameWeek` | `codex_week_credits_test.go` (2) | 不搬 | — | — | 仅服务于代理网关 `resetBeforeCredits` 推断是否已开始扣 credits。 |
| `internal/provider/login_usage.go:24-755` | `loginUsageEntry`、`LoginUsage`、`LoginUsageShown`、`loginUsageOf`、`loginReading`、`cachedLoginReading`、`loginQuota`、`CodexUsedUp`、`CodexUsedUpKnown`、`codexReadingHeld`、`codexLoginAuth` | `login_usage_*_test.go` (4)、`codex_usedup_test.go` (1) | 仅移植核心纯逻辑（`codexReadingHeld` / `loginReading` 缓存 TTL 策略）；其余不搬 | `daemon/account-refresh.mjs`（已有刷库与缓存管线） | 已对齐 | Loom 已有 `daemon/account-refresh.mjs` + `daemon/account-auto-refresh.mjs` 统一承载多账号并发只读拉取与缓存；不引入 Magpie 全局单例 `loginUsage` 缓存以免双套并存。 |

---

### 2.7 `internal/provider/account.go`（Codex 段落：L1091-1350）与 `internal/provider/codex_store.go`（730 lines，33 funcs）

| Magpie 文件@3b7a657 & 行号 | Go 函数/类型名 | 对应 Go 测试文件 & 用例数 | 处置（1:1 翻译 / 仅移植提示 / 不搬） | Loom 目标 `.mjs` 文件 & JS 函数名 | 现仓 `goal5/codex-switch @ 1db9482a` 现状（未译 / 已有需对齐重译 / 已对齐） | 适配说明与不搬理由（如代理网关/自动消费/Claude/Desktop App） |
| --- | --- | --- | --- | --- | --- | --- |
| `internal/provider/account.go:1107` | `codexMu`（跨进程文件锁） | `logins_lock_test.go` (5) | 1:1 翻译 | `lib/accounts/file-lock.mjs` + `lib/accounts/codex-vault/index.mjs` (`lockNamesFor`) | 已对齐 | 使用同分区锁文件（C32/C33 锁序：`vault` → `codex-home`）。 |
| `internal/provider/account.go:1109-1117` | `codexAuth`（struct） | `account_test.go` (10) | 1:1 翻译 | `lib/accounts/codex-vault/auth-parser.mjs` → `parseCodexAuth` | 已对齐 | 解析 `auth_mode`、`tokens.{id_token, access_token, refresh_token, account_id}`，同时提取 `sub` 组合键。 |
| `internal/provider/account.go:1173-1193` | `codexTokenAsKept`、`CodexSignInAsKept` | `account_test.go` (10) | 1:1 翻译 | `lib/accounts/codex-direct-usage.mjs` → `extractCodexAuthReadOnly` | 已对齐 | 纯只读提取 `access_token` 与 `account_id`，过期直接报错绝不刷新（C33 D2=A）。 |
| `internal/provider/account.go:1281-1286` | `codexAccountID` | `account_test.go` (10)、`codex_workspace_token_test.go` (1) | 1:1 翻译 | `lib/accounts/codex-vault/auth-parser.mjs` → `codexAccountID`（内联于 `parseCodexAuth`） | 已对齐 | 优先 `tokens.account_id`，缺省回退 `id_token` JWT `["https://api.openai.com/auth"]["chatgpt_account_id"]`。 |
| `internal/provider/account.go:1322-1325` | `sameRefreshToken` | `codex_refresh_switch_test.go` (1) | 1:1 翻译 | `lib/accounts/codex-vault/auth-parser.mjs` → `sameRefreshToken` | 已有需对齐重译 | 写回前 CAS 校验，防止并发切换或外部更新被旧快照覆盖；需显式导出并补齐单测。 |
| `internal/provider/account.go:1119-1168, 1201-1278, 1290-1459` | `codexAccount`、`codexToken`、`codexTokenRenewing`、`codexRefresh`、`refreshingFor`、`forcedReason` | `account_test.go` (10)、`codex_refresh_wait_test.go` (1) | **不搬** | — | — | `codexAccount` 组装代理网关 Provider；`codexTokenRenewing`/`codexRefresh` 主动调 `/oauth/token` 刷新，违反 C33 D2=A 红线（刷新交由 Codex 自身执行，Loom 只做写回优先存档）。 |
| `internal/provider/account.go:441-978, 1460-2148` | `claude*`、`copilot*` | — | **不搬** | — | — | 非 Codex provider（严禁碰 Claude 凭据）。 |
| `internal/provider/codex_store.go:188-261` | `codexStoreSetting`、`readCodexStoreSetting`、`keychainItem`、`where`、`codexStoreError` | `codex_store_test.go` (11)、`codex_store_unix_test.go` (1) | 1:1 翻译（**C33/C34 改造**） | `lib/accounts/codex-vault/codex-home.mjs` → `parseCodexConfigToml`、`readCodexStoreSetting`、`ensureCodexHomeConfig` | 已对齐 | 解析 `cli_auth_credentials_store`（`file`/`keyring`/`auto`/`ephemeral`）与 `[features].secret_auth_storage`；Loom 专用 `~/.loom/codex-home/config.toml` 强制写死并校验 `file` + `secret_auth_storage = false`。 |
| `internal/provider/codex_store.go:265-270, 518-695` | `codexStore`、`readCodexLogin`、`codexStore.write`、`saveCodexLogin`、`deleteCodexLogin`、`CodexSignIn`、`CodexSignInKnown` | `codex_store_test.go` (11) | 1:1 翻译（**纯文件模式 + C34 `VaultStorage`**） | `lib/accounts/codex-vault/storage.mjs` → `FileVaultStorage`（`readLiveAuth`/`writeLiveAuthAtomic`/`removeLiveAuth`）+ `codex-home.mjs` | 已有需对齐重译 | 剔除 macOS Keychain 分支（C34/C37 默认 `0700/0600` 文件存储 + `O_NOFOLLOW` + `fsync` + 原子 `rename`）；保留 `CodexSignInKnown` 的半写/非法 JSON 区分 `known=false` 保护语义。 |
| `internal/provider/codex_store.go:53-184, 294-508, 701-730` | `keychain`、`securityKeychain`、`codexKeychainAccount`、`findCodexKeychain`、`askCodexKeychain`、`keepCodexKeychain`、`RetryCodexKeychain` | `codex_keychain_ask_unix_test.go` (1) | **不搬** | — | — | macOS `security` CLI Keychain 后端（`argv` 泄漏密文、锁屏/SSH 阻塞弹窗、Linux 不可移植）；按 C34/C37 不启用，仅保留 `VaultStorage` 接口扩展点。 |

---

### 2.8 `internal/provider/logins.go`（2057 lines，79 funcs）、`logins_on.go`（493 lines）、`codex_switch.go`（846 lines）、辅助文件与 `agent/codex.go`

| Magpie 文件@3b7a657 & 行号 | Go 函数/类型名 | 对应 Go 测试文件 & 用例数 | 处置（1:1 翻译 / 仅移植提示 / 不搬） | Loom 目标 `.mjs` 文件 & JS 函数名 | 现仓 `goal5/codex-switch @ 1db9482a` 现状（未译 / 已有需对齐重译 / 已对齐） | 适配说明与不搬理由（如代理网关/自动消费/Claude/Desktop App） |
| --- | --- | --- | --- | --- | --- | --- |
| `internal/provider/logins.go:44-175, 187-208` | `Login`、`savedLogin`、`loginID`、`LoginID` | `logins_test.go` (5)、`logins_id_test.go` (1) | 1:1 翻译 | `lib/accounts/codex-vault/index.mjs`（vault index schema & `publicAccountRecord`） | 已有需对齐重译 | 去掉 `claude`/plugin 字段；Loom 以 `sub + account_id` 为稳定主键，对外输出脱敏 `maskedEmail` 与 `alias`。 |
| `internal/provider/logins.go:222-364, 386-436` | `parseLogins`、`validLogins`、`readLogins`、`writeLoginsTold`、`sortLogins`、`writePrivate`、`writeChanged`、`fileHolds` | `logins_test.go` (5)、`logins_unchanged_test.go` (2)、`logins_unread_test.go` (4) | 1:1 翻译 | `lib/accounts/codex-vault/storage.mjs` → `readSecureFile`、`writeAtomicSecure`、`readIndex`、`writeIndexAtomic` | 已对齐 | `0700/0600` + `O_NOFOLLOW` + 同目录临时文件 `fsync` + `rename`；`writeChanged` 避免无变化重写。 |
| `internal/provider/logins.go:437-655` | `upsertLogin`、`dedupeLogins`、`sameLogin`、`codexWho`、`codexName`、`nameAlike`、`codexLiveName`、`codexUser` | `same_name_login_test.go` (3)、`codex_who_memo_test.go` (2)、`codex_workspaces_test.go` (3) | 1:1 翻译 | `lib/accounts/codex-vault/auth-parser.mjs` + `index.mjs` → `codexWho`、`sameCodexLogin`、`disambiguateCodexName` | 已有需对齐重译 | 支持同邮箱多 Team workspace（`email · Team · <workspace>`）消歧与去重，防止多 seat 互相覆盖！ |
| `internal/provider/logins.go:689-705, 836-977, 1027-1044` | `codexAuthPath`、`CodexAPIKeySignedIn`、`codexSignedOutWhy`、`liveLogin`、`CodexSignInPlan`、`CodexSignInWho`、`codexLoginIn`、`codexWorkspacesApart`、`sameRefresh` | `logins_test.go` (5)、`codex_workspace_switch_test.go` (1) | 1:1 翻译（**C33 D1=B 改造**） | `lib/accounts/codex-vault/codex-home.mjs` + `index.mjs` | 已有需对齐重译 | **C33 D1=B 红线**：`codexAuthPath` 严禁指向 `~/.codex/auth.json`，强制解析 Loom 专用 `~/.loom/codex-home/auth.json` 并经 `assertNotSharedCodexHome` 强拒 `~/.codex`；补齐 `codexWorkspacesApart` 检测同邮箱切 workspace。 |
| `internal/provider/logins.go:1453-1671` | `SwitchLogin`、`switchLogin`、`switchLoginBy`、`switchSavedLogin` | `logins_test.go` (5)、`logins_lock_test.go` (5)、`codex_switch_back_test.go` (1) | 1:1 翻译（**C32/C33/C38 改造**） | `lib/accounts/codex-vault/index.mjs` → `switchAccount` + `daemon/codex-hotswap.mjs` | 已有需对齐重译 | 保留核心不变量：① `vault` + `codex-home` 文件锁序；② 写回优先（先读 live `auth.json` 写回 vault 再覆盖目标）；③ 原子 `0600` 替换 + `switch-journal.json` 崩溃恢复不回滚；④ 剔除 Claude/Copilot/Google 分支；⑤ 切后走 C38 守护进程重启而非仅标记 stale。 |
| `internal/provider/logins.go:1737-1955` | `ForgetLogin`、`nextOnForget`、`switchable`、`forgetLogin`、`SignedInError` | `forget_account_test.go` (1)、`forget_last_login_test.go` (2) | 1:1 翻译 | `lib/accounts/codex-vault/index.mjs` → `removeAccount` | 已对齐 | 移除已存档账号；若为当前活跃账号则按保护策略拒绝或先切离。 |
| `internal/provider/logins.go:663-688, 706-804, 1675-1736, 1957-2057` | `claudeWho`、`claudeProfile*`、`putClaudeLogin`、`claudeHolders` 等 | `claude_*_test.go` | **不搬** | — | — | Claude Code 凭据路径，严禁触碰。 |
| `internal/provider/logins_on.go:30-493` | `SetLoginOn`、`AlsoOn`、`savedLoginToken`、`renewSaved*`、`heldByCodex`、`codexOtherWorkspace`、`codexOwnAccessToken` | `logins_on_test.go` (6) | 仅移植 `codexOtherWorkspace` / `codexTokenWorkspace`；其余不搬 | `lib/accounts/codex-vault/auth-parser.mjs` | 未译 | `SetLoginOn`/`AlsoOn` 为代理网关账号池并发路由开关；`renewSaved*` 为自动刷新（C33 D2=A 禁止）。 |
| `internal/provider/codex_switch.go:224-276, 461-474` | `usedUp`、`UsedUp`、`BackAt`、`resetPassed`、`usedPast`、`roomLeft` | `codex_switch_test.go` (3)、`codex_switch_order_test.go` (1) | 1:1 翻译 | `daemon/codex-autoswitch.mjs` → `isQuotaUsedUp`、`quotaBackAt`、`isResetPassed`、`isUsedPast`、`computeRoomLeft` | 已有需对齐重译 | 与 Loom 现有默认关闭的同模型 `codex-autoswitch.mjs` 平滑对齐，精确复用 `resetPassed` 防止陈旧窗口误切。 |
| `internal/provider/codex_switch.go:78-220, 286-450, 489-846` | `codexLookEvery`、`NextLogin`、`NextInOrder`、`SwitchWhenSpent`、`loginReturn`、`KeepOnAnAccountWithRoom`、`restartCodexAppLeftOnSpent` | `codex_switch_test.go` (3)、`codex_app_left_spent_test.go` (1) | 部分参考（`NextInOrder` 手工 `switch next` 逻辑 1:1 翻译；其余轮询守护不搬） | `lib/accounts/codex-vault/index.mjs` → `pickNextAccountInOrder` | 未译 | Loom 已有 `daemon/codex-autoswitch.mjs`（默认关闭、同模型约束）；不搬 Desktop App 重启与全局自切循环。 |
| `internal/provider/codex_homes_removed.go` (95L)、`keep_login_as.go` (191L)、`forget_account.go` (138L)、`import_codex.go` (138L)、`codex_device_signin.go` (174L)、`login_import.go` (723L)、`login_export.go` (327L) | 多目录屏蔽、别名排序、三方格式导入导出、设备码登录 | 14 files / 26 tests | **不搬**（按需留待后续独立演进） | — | — | Loom 当前仅管单个专用 `~/.loom/codex-home`（不扫多目录、不做代理 `switchOnly`），官方登录统一通过 `codex login` 隔离执行。 |
| `internal/agent/codex.go:3067-3092` | `codexStaleCache` | `agent/codex_catalog_*_test.go` (8) | 1:1 翻译 | `lib/accounts/codex-vault/codex-home.mjs` → `clearCodexModelsCache` / `staleCodexModelsCache` | 已对齐 | C35：`models_cache.json` 失效（现实现直接删除，也可兼容 epoch 置旧），且绝不删除 `sessions/`、`history.jsonl`、`state_*.sqlite`。 |
| `internal/agent/codex.go:3419-3484` | `codexChatGPT`、`codexChatGPTKnown` | `agent/codex_signin_*_test.go` (4) | 1:1 翻译 | `lib/accounts/codex-vault/auth-parser.mjs` → `isCodexChatGptAuth` | 已对齐 | 判定是否为 ChatGPT OAuth 登录（排除 `auth_mode === "apikey"`）。 |
| `internal/agent/codex.go` 其余 48 个函数 | `codexIn`、`codexGatewayURL`、`codexMoveGateway`、`codexOnto`、`RelayOpenCodex`、`codexRetagOpenThreads` 等 | 70+ test files | **不搬** | — | — | 全部为改写 `config.toml` 将 `model_provider` 切到 `magpie` 本地代理网关及迁移 `state_*.sqlite` `model_provider` 列的逻辑。 |

---

### 2.9 `internal/provider/codex_daemon.go`（655 lines，32 funcs）与 `internal/agent/codex_daemon.go`（150 lines，6 funcs）

| Magpie 文件@3b7a657 & 行号 | Go 函数/类型名 | 对应 Go 测试文件 & 用例数 | 处置（1:1 翻译 / 仅移植提示 / 不搬） | Loom 目标 `.mjs` 文件 & JS 函数名 | 现仓 `goal5/codex-switch @ 1db9482a` 现状（未译 / 已有需对齐重译 / 已对齐） | 适配说明与不搬理由（如代理网关/自动消费/Claude/Desktop App） |
| --- | --- | --- | --- | --- | --- | --- |
| `internal/provider/codex_daemon.go:36` | `CodexDaemonRestart`（const） | `codex_daemon_test.go` (18) | 1:1 翻译 | `lib/accounts/codex-vault/codex-daemon.mjs` → `CODEX_DAEMON_RESTART_CMD` | 已对齐 | `"codex app-server daemon restart"`。 |
| `internal/provider/codex_daemon.go:64, 603` | `codexHome`、`CodexHome` | `codex_daemon_test.go` (18) | 1:1 翻译（**C33 D1=B 改造**） | `lib/accounts/codex-vault/codex-home.mjs` → `resolveCodexHome` | 已对齐 | 强制返回 Loom 专用 `~/.loom/codex-home`，强拒 `~/.codex`。 |
| `internal/provider/codex_daemon.go:70-139` | `isManagedDaemon`、`daemonPIDs`、`parsePIDFile`、`findCodexDaemon` | `codex_daemon_test.go` (18) | 1:1 翻译 | `lib/accounts/codex-vault/codex-daemon.mjs` → `isManagedDaemon`、`readDaemonPidRecords`、`parsePidFile`、`findCodexDaemon` | 已对齐 | 兼容裸数字与 JSON `PidRecord`；严格按目标 `CODEX_HOME` 过滤进程，绝不误杀全局 `~/.codex` 守护进程。 |
| `internal/provider/codex_daemon.go:144-227, 246-266, 281-285` | `leftDaemon`、`noteCodexSwitch`、`noteCodexSwitchBy`、`noteLeft`、`CodexDaemonStale`、`leftOnAccount`、`recheckLeft`、`DismissCodexDaemon` | `codex_daemon_test.go` (18) | 1:1 翻译（去 `codexAppLeft` 分支） | `lib/accounts/codex-vault/codex-daemon.mjs` → `createCodexDaemonTracker`（`noteCodexSwitch`、`getCodexDaemonStale`、`dismissCodexDaemon`） | 未译 | 当外部或非 hotswap 路径改了 `auth.json` 而守护进程尚未重启时，准确报告 stale 账号并提示重启。 |
| `internal/provider/codex_daemon.go:234-240, 270-278, 288-351` | `CodexAppStale`、`codexAppStillOpen`、`DismissCodexApp`、`findCodexApp`、`isCodexAppServer`、`windowsCodexApp`、`linuxCodexApp` | `codex_daemon_test.go` (18) | **不搬** | — | — | Codex Electron Desktop App 专属检测，Loom 不管理 Desktop App。 |
| `internal/provider/codex_daemon.go:358-446` | `RestartCodexDaemon`、`restartCodexDaemon`、`codexDaemonCommand`、`codexDaemonEnv` | `codex_daemon_test.go` (18) | 1:1 翻译 | `lib/accounts/codex-vault/codex-daemon.mjs` → `restartCodexDaemon`、`buildCodexDaemonEnv` | 已有需对齐重译 | 已实现 `restartCodexDaemon` 与 `DAEMON_PROXY_VARS` 常量；补齐 `codexDaemonEnv` 代理/PATH 继承与 `stdin: 'ignore'` 契约及单测。 |
| `internal/provider/codex_daemon.go:459-600` | `CodexDaemonCheck`、`KeepCodexDaemonCurrent`、`pidFileBehind`、`daemonStarted`、`codexClients`、`isCodexClient`、`splitExe` | `codex_daemon_test.go` (18) | 1:1 翻译 | `lib/accounts/codex-vault/codex-daemon.mjs` → `keepCodexDaemonCurrent`、`isPidFileBehind`、`readDaemonStartedAt`、`countCodexClients`、`isCodexClient`、`splitExe` | 已对齐 | 已有核心实现，需逐条对照 `codex_daemon_test.go` 18 个用例补齐边界单测（含 1s clock slack、带空格路径引号拆分、`app-server proxy` vs `exec-server`/`mcp-server`）。 |
| `internal/provider/codex_daemon.go:609-655` | `CodexPIDs`、`StopIdleCodexDaemon` | `codex_daemon_test.go` (18) | 1:1 翻译（仅 `StopIdleCodexDaemon`） | `lib/accounts/codex-vault/codex-daemon.mjs` → `stopCodexDaemon` / `stopIdleCodexDaemon` | 已对齐 | `CodexPIDs` 服务于 Magpie 退出时保留代理 relay，不搬；`StopIdleCodexDaemon` 对应现有 `stopCodexDaemon`。 |
| `internal/agent/codex_daemon.go:48-144` | `codexDaemonCheck`、`codexDaemonNotice`、`KeepCodexDaemonCurrent`、`codexDaemonNext`、`CodexDaemonRestarted`、`codexDaemonBehind` | `agent/codex_daemon_notice_test.go` (2)、`agent/codex_daemon_wait_test.go` (1) | 1:1 翻译 | `daemon/codex-hotswap.mjs` + `lib/accounts/codex-vault/codex-daemon.mjs` → `checkCodexDaemonBehind`、`formatCodexDaemonNotice` | 已有需对齐重译 | 对齐“配置/凭据变更后无附着客户端时自动重启，有附着 TUI 时按 C38 排空重启或给出提示”的闭环与 15s 轮询退避。 |

---

### 2.10 `internal/cli/quota_cli.go` 与 `internal/cli/accounts_cli.go`（Codex 重置卡与账号 CLI 入口）

| Magpie 文件@3b7a657 & 行号 | Go 函数/类型名 | 对应 Go 测试文件 & 用例数 | 处置（1:1 翻译 / 仅移植提示 / 不搬） | Loom 目标 `.mjs` 文件 & JS 函数名 | 现仓 `goal5/codex-switch @ 1db9482a` 现状（未译 / 已有需对齐重译 / 已对齐） | 适配说明与不搬理由（如代理网关/自动消费/Claude/Desktop App） |
| --- | --- | --- | --- | --- | --- | --- |
| `internal/cli/quota_cli.go:208-219` | `resetsCell` | `cli/quota_reset_cli_test.go` (3) | 1:1 翻译（去 `auto` 字样） | `cli/accounts.mjs` → `formatResetCardsCell` | 已有需对齐重译 | 展示可用张数、最早到期时间与只读可用性提示，不展示 `· auto`。 |
| `internal/cli/quota_cli.go:224-314, 317-330` | `quotaResetCmd`、`ordinal` | `cli/quota_reset_cli_test.go` (3) | 1:1 翻译（**C39 非交互 `--confirm` 改造**） | `cli/accounts.mjs` → `runCodexResetCardConsume` | 未译 | **C39 改造**：不使用交互式 `stdin [y/N]`，改为默认 dry-run 预览，**必须显式传 `--confirm`** 才调用 `consumeCodexResetCard(..., { confirm: true })`（详见第 3.3 节）。 |
| `internal/cli/quota_cli.go:543-566` | `printResetsUsed`、`resetUsedWhy` | `cli/quota_reset_cli_test.go` (3) | 1:1 翻译 | `cli/accounts.mjs` → `formatResetsUsedLines` | 未译 | 展示 `codex-resets-used.json` 最近手工消费历史。 |
| `internal/cli/quota_cli.go:335-540, 569-876` | `quotaAutoResetCmd`、`quotaResetLeadCmd`、`quotaResetDaysCmd`、`quotaCreditsCmd`、`quotaAlertCmd`、`quotaHistoryCmd` | `quota_reset_days_test.go` (1)、`quota_reset_lead_test.go` (1) | **不搬** | — | — | 自动消耗重置卡配置与代理网关额度历史/告警。 |
| `internal/cli/accounts_cli.go:31-1180` | `accountsCmd`、`addAccount`、`importAccounts`、`exportAccounts`、`refreshAccounts`、`switchOnlyCmd` | `accounts_cli_test.go` (6) | 参考对齐（不覆盖 Loom 现有 CLI 架构） | `cli/accounts.mjs`（已有 `list/add/switch/remove/status/refresh`） | 已对齐 | Loom 已有 `cli/accounts.mjs`；补齐 `codex reset-card` 子命令与 `switch next` 即可。 |

---

## 3. 不搬清单、红线改造点与调用重置卡安全契约

### 3.1 明确“不搬清单”及依据

1. **HTTP 代理网关与请求体改写（`internal/gateway/**`、`internal/provider/codex_request.go:195-764`、`codex_http1.go`、`codex_zstd.go`、`codex_models.go`、`codex_warmup.go`、`agent/codex.go` 路由段、`agent/codex_proxy.go`）**
   - **依据**：Loom 坚持原生直连、零本地代理网关架构，不改写 `config.toml` 的 `model_provider = "magpie"` / `openai_base_url`，也不在转发层替换 `Authorization`。
2. **任何自动消耗重置卡路径（`internal/gateway/codex_autoreset.go`、`internal/provider/codex_autoreset.go` 自动消费段、`internal/provider/codex_expiring.go` 的 `SpendExpiringCodexResets`/`KeepResetsFromRunningOut`/`check` 消费回调、`internal/cli/quota_cli.go` `quotaAutoResetCmd`）**
   - **依据（C39 红线）**：重置卡不可撤销，任何自动刷新、调度、轮询或异常恢复路径**严禁**调用 `POST /wham/rate-limit-reset-credits/consume`，仅允许保留只读检测与人工提示。
3. **自动 OAuth `/oauth/token` 刷新路径（`account.go:1201-1459` `codexTokenRenewing`/`codexRefresh`、`codex_expired.go:62-148` `codexWindowsRenewing`/`NoteExpiredSignIn`、`logins_on.go:226-360` `renewSaved*`）**
   - **依据（C33 D2=A）**：OpenAI `refresh_token` 单次轮换，后台刷新会与运行中的 Codex 竞争导致 `refresh_token_reused` 强登出。Loom 额度直取严格只读不刷新；活跃账号由 Codex 自身正常回合续期，切号时“写回优先”保存最新 token。
4. **Claude / Copilot / Antigravity / 其他非 Codex provider 凭据路径（`account.go` Claude/Copilot 段、`logins.go` Claude 段、`claude_*.go`）**
   - **依据（C39 范围红线）**：本系列仅复刻 Codex 账号管理，严禁触碰 Claude 凭据或 `/Users/sun/Code/ccp`。
5. **Codex Electron Desktop App 专属逻辑（`codex_projects.go` `.codex-global-state.json` 合并、`codex_app_server.go`、`codex_app_crash.go`、`codex_app_out.go`、`codex_daemon.go` `findCodexApp`/`CodexAppStale`、`agent/codex_app*.go`、`internal/gui/**`）**
   - **依据（C35 & C38）**：Loom 专用 `~/.loom/codex-home` 仅运行 Codex CLI TUI 与 Headless `app-server`，不运行 Electron Desktop App。
6. **操作全局 `~/.codex` 的默认路径（`appdir.CodexHome()`）**
   - **依据（C33 D1=B）**：强制改为 Loom 专用 `~/.loom/codex-home`，并经 `assertNotSharedCodexHome` 强拒真实 `~/.codex`。
7. **默认 macOS Keychain 存储（`codex_store.go:53-184, 294-508` `securityKeychain`）**
   - **依据（C34/C37）**：`security -w` 有 `argv` 泄漏风险且 SSH/锁屏弹窗阻断、Linux 不可移植；Loom 默认采用 `0700/0600` 专用文件存储并预留 `VaultStorage` 接口。

### 3.2 红线改造点汇总（移植时必须落地）

- **C33 D1=B（隔离 `CODEX_HOME`）**：所有读写 `auth.json`、`config.toml`、`models_cache.json` 及重启 `app-server` 守护进程的入口必须先经过 `assertNotSharedCodexHome(codexHome)`，任何解析后等于 `~/.codex` 的路径一律拒绝报错。
- **C33 D2=A（只读防烧 token）**：直取额度与重置卡明细仅允许 `GET`，本地先校验 JWT `exp`；收到 401/403 仅更新 `credentialStatus`（`access-token-expired` / `revoked`）并保留上次快照。
- **C35（`CODEX_HOME` 文件边界）**：切号时仅写回并原子替换 `auth.json`（`0600` + `O_NOFOLLOW` + `fsync` + `rename` + `switch-journal.json`）并失效 `models_cache.json`；保留 `sessions/`、`history.jsonl`、`state_*.sqlite`；禁用 `memories*`。
- **C38（守护进程重启热切）**：切号遵循 `checking → draining → stopping-daemon → swapping → restarting-daemon → reconnecting`，不杀 TUI，不传 `--no-daemon`，精准隔离目标 `CODEX_HOME` 的 `app-server` 守护进程。
- **C39（逐函数溯源与单测）**：每个移植函数头注释标注 `magpie <path>@3b7a657:<FuncName>`，同步翻译对应 Go `*_test.go` 用例至 Node `*.test.mjs`，并更新仓根 `SOURCES.md`。

### 3.3 调用重置卡安全契约设计（C39 核心）

#### (1) 独立 CLI 命令接口
```bash
# 默认 dry-run 预览（绝不发 POST /consume）：
loom accounts codex reset-card consume [account] [--card <n>] [--json]

# 必须显式传 --confirm 才真正发起 POST /wham/rate-limit-reset-credits/consume：
loom accounts codex reset-card consume [account] [--card <n>] --confirm [--json]

# 查看手工消耗历史审计台账（来自 codex-resets-used.json）：
loom accounts codex reset-card history [account] [--json]
```

#### (2) Dry-run（无 `--confirm`）vs 执行（含 `--confirm`）行为
- **无 `--confirm`（默认 dry-run）**：
  1. 只读拉取目标账号（缺省为当前活跃账号）的 `/wham/usage` 与 `/wham/rate-limit-reset-credits`；
  2. 输出结构化预览：账号脱敏标签、当前 5h / 7d 窗口用量与重置时间、剩余可用重置卡总数与明细（按到期时间升序编号 `1..N`）、将要消耗的卡片编号/到期时间、当前可用性诊断（若 `availableCount === 0` 或所有窗口 `used_percent === 0` 则明确提示无须/无法消耗）；
  3. 明确提示：`Dry-run only: no reset card was consumed. Re-run with --confirm to execute.`，退出码 `0`，**零写操作**。
- **含 `--confirm`**：
  1. 校验账号非 `access-token-expired`；
  2. 调用 `consumeCodexResetCard({ account, cardIndex, confirm: true, ... })`；
  3. 在发出 `POST` 前实时重读 `/wham/rate-limit-reset-credits` 确认目标 `credit_id` 仍为 `available`（完全复刻 `codex_resets.go:316-335` 防误烧）；
  4. 生成 `crypto.randomUUID()` 作为 `redeem_request_id`，执行 `POST /wham/rate-limit-reset-credits/consume`；
  5. 若返回 `code === "reset"`，持锁写入 `~/.loom/codex-vault/codex-resets-used.json`（`why: "hand"`）并使额度缓存失效，打印 `ResetOutcome.Text()`。

#### (3) 代码层双保险（运行时守卫 + 静态隔离单测）
1. **独立隔离模块**：所有 `POST .../rate-limit-reset-credits/consume` 逻辑**仅**存在于 `lib/accounts/codex-reset-consume.mjs`，严禁放入 `codex-direct-usage.mjs`、`codex-vault/*` 或 `daemon/*`。
2. **运行时显式守卫**：`consumeCodexResetCard` 与底层 `postConsumeCodexReset` 均强制要求参数 `confirm === true`（严格全等），否则同步抛出 `CodexResetConfirmError('RESET_CONFIRM_REQUIRED')`；任何非 `why === 'hand'` 的调用同样直接拒绝。
3. **静态导入边界单测（红线回归保护）**：新增 `lib/accounts/codex-reset-consume.test.mjs` 静态扫描 `daemon/**`、`lib/accounts/codex-direct-usage.mjs`、`lib/accounts/codex-vault/**`，断言**没有任何文件导入 `codex-reset-consume.mjs` 或包含 `/rate-limit-reset-credits/consume` 字符串**；只有 `cli/accounts.mjs`（且仅在 `--confirm` 分支）可导入调用。

---

## 4. 分批翻译拆卡计划（无文件冲突，与 `1db9482a` 平滑对齐重构）

> **平滑重构原则**：绝不在仓内保留“旧版自研 + 新版 Magpie 翻译”两套并存代码。每批在现有 `1db9482a` 文件上原地对齐函数签名、行为边界与 `magpie <path>@3b7a657:<FuncName>` 头部溯源注释，并用翻译后的 Go 单测覆盖验证，完成后增量登记仓根 `SOURCES.md`。

| 批次 / 建议任务卡 ID | 对应 Magpie Go 源文件 + 测试文件 | 目标 Loom 文件（零跨卡文件冲突） | 预估函数数 / 翻译单测用例数 | 对齐重构要点 |
| --- | --- | --- | --- | --- |
| **Batch 1：`CODEX-PORT-1-USAGE`**<br>直取额度、错误文案与只读重置卡解析对齐 | `codex_request.go` (headers/UA/OS)、`subscription_usage.go` (Codex 段)、`codex_access_only.go` (JWT exp)、`codex_expired.go` (`SignInExpired`/`Revoked`)、`codex_signin_gone.go` (`codexRefreshCode`/`Gone`)、`codex_usage_words.go`、`codex_limits.go` (`CodexGoesOnCredits`)、`codex_resets.go` (L27-224 只读段)<br>**测试**：`codex_request_test.go`、`subscription_usage_test.go`、`codex_held_test.go`、`codex_access_only_test.go`、`codex_expired_test.go`、`codex_usage_words_test.go`、`codex_signin_gone_test.go`、`codex_resets_test.go`（只读用例） | `lib/accounts/codex-direct-usage.mjs`<br>`lib/accounts/codex-direct-usage.test.mjs`<br>`SOURCES.md` | ~24 函数 / ~38 用例 | 在现有 `codex-direct-usage.mjs` 原地补齐 `codexUsageWords`（Cloudflare/detail 解析）、`codexUntil`、`elapsedWindows`、`SignInRevoked`、`codexRefreshCode`/`Gone`、`ResetCredits.Words` 与 `first`/`firstWhere`/`held`；所有函数补全 `magpie ...@3b7a657:<Func>` 注释。 |
| **Batch 2：`CODEX-PORT-2-RESET-CONSUME`**<br>重置卡手工消费（`--confirm`）、审计台账与只读到期提醒 | `codex_resets.go` (L235-447)、`codex_resets_used.go`、`codex_expiring.go` (纯检测段)、`codex_autoreset.go` (`weekUsedUp`/`anyInDays`)、`cli/quota_cli.go` (`quotaResetCmd`/`resetsCell`/`printResetsUsed`)<br>**测试**：`codex_resets_test.go`（消费用例）、`codex_resets_used_test.go`、`codex_expiring_test.go`（纯检测用例）、`codex_autoreset_test.go`（`weekUsedUp` 用例）、`cli/quota_reset_cli_test.go` | `lib/accounts/codex-reset-consume.mjs`（新）<br>`lib/accounts/codex-resets-used.mjs`（新）<br>`lib/accounts/codex-reset-advisory.mjs`（新）<br>`lib/accounts/codex-reset-consume.test.mjs`（新）<br>`cli/accounts.mjs` + `cli/accounts-codex-vault.test.mjs`<br>`SOURCES.md` | ~22 函数 / ~28 用例 | 实现第 3.3 节安全契约：独立模块 + `{ confirm: true }` 运行时守卫 + 默认 dry-run + 静态边界单测保证 `daemon/` 与自动刷新零导入 `consume`；同步落地 `codex-resets-used.json` 审计日志与纯只读到期提醒。 |
| **Batch 3：`CODEX-PORT-3-VAULT-SWITCH`**<br>存档切换、多 Workspace 消歧、CAS 与 `switch next` 对齐 | `account.go` (`codexAuth`/`codexAccountID`/`sameRefreshToken`)、`codex_store.go` (纯文件段)、`logins.go` (Codex 段：`codexWho`/`codexName`/`nameAlike`/`codexWorkspacesApart`/`switchSavedLogin`/`ForgetLogin`)、`codex_switch.go` (`usedUp`/`BackAt`/`resetPassed`/`usedPast`/`roomLeft`/`NextInOrder`)、`agent/codex.go` (`codexStaleCache`/`codexChatGPT`)<br>**测试**：`account_test.go`、`codex_store_test.go`、`logins_test.go`、`logins_lock_test.go`、`same_name_login_test.go`、`codex_workspace_switch_test.go`、`codex_switch_test.go`、`codex_switch_order_test.go` | `lib/accounts/codex-vault/auth-parser.mjs`<br>`lib/accounts/codex-vault/codex-home.mjs`<br>`lib/accounts/codex-vault/storage.mjs`<br>`lib/accounts/codex-vault/index.mjs`<br>`lib/accounts/codex-vault.test.mjs`<br>`daemon/codex-autoswitch.mjs` + `daemon/codex-autoswitch.test.mjs`<br>`SOURCES.md` | ~28 函数 / ~42 用例 | 在现有 `codex-vault/*` 与 `codex-autoswitch.mjs` 原地对齐：补齐同邮箱多 workspace 消歧、显式 `sameRefreshToken` CAS、`CodexSignInKnown` 半写保护、`NextInOrder` 手工顺切、以及 `resetPassed`/`BackAt`/`roomLeft` 精确语义。 |
| **Batch 4：`CODEX-PORT-4-DAEMON-RESTART`**<br>守护进程重启、Stale 追踪与 1:1 Go 单测补齐 | `provider/codex_daemon.go`（非 Desktop 段）、`agent/codex_daemon.go`<br>**测试**：`provider/codex_daemon_test.go` (18)、`agent/codex_daemon_notice_test.go` (2)、`agent/codex_daemon_wait_test.go` (1) | `lib/accounts/codex-vault/codex-daemon.mjs`<br>`lib/accounts/codex-daemon.test.mjs`<br>`daemon/codex-hotswap.mjs` + `daemon/codex-hotswap.test.mjs`<br>`SOURCES.md` | ~20 函数 / ~21 用例 | 在现有 C38 `codex-daemon.mjs` 基础上补齐 `noteLeft`/`CodexDaemonStale`/`codexDaemonEnv` 代理环境继承、`agent/codex_daemon` behind 周期通知，并逐一翻译 `codex_daemon_test.go` 全部 18 个适用用例（跳过 Desktop App 专属用例并在测试注释注明理由）。 |

### 执行依赖顺序
- **Batch 1** 与 **Batch 4** 无文件交集，可并行开工；
- **Batch 2** 依赖 **Batch 1** 导出的只读 `ResetCredits` / `codexAccountHeaders` / `extractCodexAuthReadOnly`；
- **Batch 3** 依赖 **Batch 1** 的 `codexUsage` 窗口语义，与 **Batch 2** 无文件冲突（仅共享 `SOURCES.md` 合并点，可由收尾统一汇总）。
