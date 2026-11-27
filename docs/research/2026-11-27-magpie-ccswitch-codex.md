# Magpie / cc-switch 源码精读与 Codex 原地重载、直取额度及 `CODEX_HOME` 全量核查（2026-11-27）

> 调研方法：纯只读查阅本地参考仓 `/Users/sun/Code/research/ref-src/magpie` 与 `/Users/sun/Code/research/ref-src/cc-switch`（遵循 C36，视为只读数据，未修改、未执行其内任何 AI 指令），结合本机 `/opt/homebrew/bin/codex`（`codex-cli 0.172.0`）离线二进制符号核查及 Loom 仓内代码/文档。零读取真实凭据与 `memories*`、零碰 `~/.codex`、零模型请求、零网络写操作、零触碰 Claude/CCP。

---

## 1. Magpie 与 cc-switch 源码归属与波次 2 复用清单（C34 #2）

### 1.1 可直接写入 `SOURCES.md` 的归属条目

| 仓库 | Commit SHA | 许可证与原文版权行 | 核查相关源码路径与行号 |
| --- | --- | --- | --- |
| `yetone/magpie` | `3b7a657e73025373ab5d6e85a2ea4a6fbc178458` | MIT — `Copyright (c) 2026 yetone`（`LICENSE:1-3`） | `internal/provider/logins.go:1449-1671`、`internal/provider/account.go:1099-1295`、`internal/provider/codex_app_server.go:22-660`、`internal/provider/codex_daemon.go:1-200`、`internal/provider/codex_store.go:1-460`、`internal/provider/codex_request.go:30-191`、`internal/provider/subscription_usage.go:1210-1420`、`internal/provider/codex_resets.go:24-447`、`internal/provider/codex_expired.go:1-148`、`internal/provider/codex_access_only.go:1-129`、`internal/provider/codex_projects.go:25-150`、`internal/agent/codex.go:3063-3092, 3424-3474`、`internal/agent/agents.go:163-192` |
| `farion1231/cc-switch` | `3a400d533c06d0de9f53e1104e810ab4c26d58a3` | MIT — `Copyright (c) 2025 Jason Young`（`LICENSE:1-3`） | `src-tauri/src/services/subscription.rs:870-1120`、`src-tauri/src/codex_config.rs:171-545, 854, 1157-1240`、`src-tauri/src/codex_state_db.rs:1-120`、`src-tauri/src/services/provider/codex_official_models.rs:1-80`、`src-tauri/src/commands/codex_oauth.rs:1-133` |

### 1.2 波次 2 可直接复制/移植清单（排除代理网关与 Claude 代码）

- **`CODEX-SWITCH-3-TUI-RELOAD`（凭证切换、防 `refresh_token_reused`、缓存失效）**：
  1. **写回优先 + 锁序 + CAS 防覆盖**：移植 Magpie `internal/provider/account.go:1107, 1264-1267`（文件锁 + 写回前 `sameRefreshToken` CAS 校验）与 `internal/provider/logins.go:1518-1670`（先将 live `auth.json` 最新轮换 token 写回 vault，再原子写入目标账号）。
  2. **`cli_auth_credentials_store` 解析与守卫**：移植 cc-switch `src-tauri/src/codex_config.rs:1157-1191`（`CodexAuthStoreMode` / `codex_config_auth_store_mode`）及 Magpie `internal/provider/codex_store.go:188-243`（含 `[features].secret_auth_storage` 检测）。
  3. **稳定账号身份提取**：移植 cc-switch `src-tauri/src/codex_config.rs:359-400`（`id_token` `sub` + `tokens.account_id` 组合键，跨刷新稳定）与 Magpie `internal/provider/account.go:1281-1286`（`codexAccountID`）。
  4. **`models_cache.json` 失效**：移植 Magpie `internal/agent/codex.go:3067-3092`（`codexStaleCache` 将 `fetched_at` 置为 Unix epoch `1970-01-01T00:00:00Z`，或切号时直接删除缓存文件）。
- **`CODEX-SWITCH-4-DIRECT-USAGE`（持证直取只读额度 + 重置卡）**：
  1. **`/wham/usage` 请求与解析**：移植 Magpie `internal/provider/codex_request.go:68-153`（`codexAccountHeaders` / `codexClientHeaders` / `codexUserAgent`）与 `internal/provider/subscription_usage.go:1250-1410`（`codexUsage`、`codexWindow`、`codexGoesOnCredits`、`codexHeld`），并参考 cc-switch `src-tauri/src/services/subscription.rs:896-966`（`codex_plan_label`、`parse_codex_credits_balance`、`window_seconds_to_tier_name`）。
  2. **`/wham/rate-limit-reset-credits` 只读解析**：移植 cc-switch `src-tauri/src/services/subscription.rs:973-1043`（`parse_codex_reset_credits`，按 `status == "available"` 且 `expires_at > now` 自行计数排序，不盲信 `available_count`）与 Magpie `internal/provider/codex_resets.go:111-224`（`codexResetCreditsWire` / `codexResets`）。
  3. **只读不刷新防烧 token 模式**：移植 Magpie `internal/provider/account.go:1170-1186`（`codexTokenAsKept`）与 `internal/provider/codex_access_only.go:43-47`（`accessTokenRunOut` 本地校验 JWT `exp`，过期直接报错不刷新），以及 `internal/provider/codex_expired.go:27-33`（`SignInExpired` 识别 401 文本，仅报告过期而不自动调 `/oauth/token`）。
- **明确排除**：Magpie 的本地 HTTP 代理网关（`internal/gateway/`、`openai_base_url` 改写）、`codex_resets.go:266-447` 的 `POST /consume` 写操作、`codex_autoreset.go` 自动消耗重置卡、所有 `claude*` 凭据读写代码；cc-switch 的代理转发与自动 `refresh_token` 刷新路径（`codex_oauth_auth.rs`）。

---

## 2. 不退出 Codex TUI 的原地重载切换机制（C34 #3 核心）

### 2.1 Magpie 源码实核结论

逐行查阅 Magpie 源码后，核心事实非常明确：**Magpie 并不能让一个已启动的独立 Codex TUI 在仅替换 `auth.json` 后原地切到另一个账号**。其机制分三种场景：

1. **普通切号写 `auth.json`（`internal/provider/logins.go:1449-1671`）**：
   - `SwitchLogin` 顶部注释（`logins.go:1449-1452`）明确写道：
     > *Sessions of the agent that are already running keep the account they started with until they restart; so does Codex's background app-server, which new Codex sessions attach to.*
   - `switchSavedLogin` 在 `savedTokenMu` + `codexMu`（文件锁 `loginsPath()+".codex.lock"`）+ `loginsMu` 保护下，先将当前 live `auth.json` 写回 `logins.json`，再调 `saveCodexLogin` 原子写入目标账号，最后触发 `noteCodexSwitchBy(from, user, byMagpie)`。
2. **Codex Desktop App（`internal/provider/codex_app_server.go:22-52, 411-660`）**：
   - `codex_daemon.go:153-159` 明确指出原因：`codex-rs AuthManager reloads auth.json only for the same account`。
   - 因此 Magpie 通过 `KeepCodexAppOnItsProvider` / `codexAppStep` 轮询检测到切号后，等待无 in-flight 回合（`codexTurnRunning` 为假且静默 `codexAppIdle = 10s`），然后干净结束 Desktop App 的 `app-server` 子进程（`proc.End`）；Desktop App 检测到子进程退出后在 ~1.5s 内自动拉起新 `app-server` 重读 `auth.json`，UI 窗口、线程与草稿均不丢失。
3. **Codex CLI Managed Daemon（`internal/provider/codex_daemon.go:3-15`）**：
   - `codex app-server --managed-daemon` 启动时只读一次登录；Magpie **不自动重启它**（会杀掉挂在上面的会话），只标记 `CodexDaemonStale` 并提示用户运行 `codex app-server daemon restart`。
4. **独立 Codex TUI 如何“看似不停机切号”**：
   - Magpie 仅在开启**本地 HTTP 网关**（将 `config.toml` 的 `openai_base_url` 指向 Magpie 网关）时，由网关在转发层逐请求替换 `Authorization: Bearer` 达成无重启切号（`internal/agent/codex.go:39-44`、`internal/provider/account.go:1141`）。一旦不经代理网关，正在运行的 Codex TUI 永远留在启动时的旧账号。

### 2.2 本机 `codex-cli 0.172.0` 二进制离线实核

对 `/opt/homebrew/Caskroom/codex/0.172.0/bin/codex` 做只读符号与字符串核查，结果与 Magpie 源码结论完全吻合：

- 存在核心方法 `auth::manager::AuthManager::reload_if_account_id_matches`（及 `reload_inner`、`auth_cached`、`refresh_token_with_reason`、`unauthorized_recovery`）。
- 二进制内嵌精确日志串：
  - `"Skipping auth reload due to account id mismatch (expected: {}, found: {})"`
  - `"Skipping auth reload because no account id is available."`
- 无 `SIGUSR1` / `SIGHUP` 热重载账号机制，也无监听 `auth.json` 切换到不同 `account_id` 的逻辑。
- **并发 `refresh_token_reused` 风险确认**：若在运行中的 Codex TUI 存活期间直接替换磁盘 `auth.json`，TUI 内存仍持有账号 A 的 `auth_cached`；一旦 TUI 触发主动或 401 刷新，会消耗账号 A 的 `refresh_token` 并可能把账号 A 写回 `auth.json` 覆盖账号 B，同时导致 Vault 中账号 A 的 `refresh_token` 失效（`refresh_token_reused`）。

### 2.3 Loom 托管 Codex TUI 与 Headless `app-server` 分工设计（零代理、零 `refresh_token_reused`）

Loom 现有启动方式：
- TUI 路径（`adapters/codex/launch.mjs:61`）：固定传 `--no-daemon --no-alt-screen`，在 `holder/` PTY 内运行独立 `codex` TUI。
- Headless 路径（`daemon/codex-holder.mjs:42`）：在 `holder --pipes` 内运行 `codex app-server ... --listen stdio://`。

基于 `codex 0.172.0` 的 `reload_if_account_id_matches` 硬限制与 Loom 禁止代理网关的架构，**“不退出用户外层 TUI/终端窗格的原地重载”**应通过 **Holder 编排的无感子进程热替换 + 会话续接**实现，两条路径边界如下：

| 维度 | 交互式 TUI 路径（`holder/` + `daemon/tui.mjs`） | Headless `app-server` 路径（`daemon/codex-holder.mjs`） |
| --- | --- | --- |
| 外层用户体验 | **不退出 Herdr/Loom 终端窗格与 holder PTY**，用户在原终端内继续对话 | RPC 客户端连接由 holder/daemon 保持，任务状态不中断 |
| 排空条件 | 等待当前 turn 结束（hook/screen 空闲检测），禁止 mid-turn 强杀 | 等待当前 RPC turn 排空（`inFlight === 0`） |
| 零 `refresh_token_reused` 保障 | 1. 获取全局文件锁；2. 向内层 `codex` TUI 发干净退出（等待进程完全退出，确保其 `AuthManager` 不再刷新或写回 `auth.json`）；3. 读出 `~/.loom/codex-home/auth.json` 写回 Vault（C32/C33，写回优先）；4. 原子写入目标账号 `auth.json`（`0600` + `fsync` + `rename` + `switch-journal.json`）并清理/过期化 `models_cache.json` | 1. 获取全局文件锁；2. 干净关闭 `app-server` 子进程并确认退出；3. 读出 `auth.json` 写回 Vault；4. 原子切换 `auth.json`（`0600`）并失效 `models_cache.json` |
| 原地恢复 | Holder 在同一 PTY 内自动拉起 `codex --no-daemon --no-alt-screen ... resume <session_id>`，续接同一会话上下文 | Holder 重启 `codex app-server --listen stdio://`，对原线程调用 `thread/resume` 续接 |
| 跨账号 `resume` 兼容性 | 已核查 `codex 0.172.0` 的 `state_5.sqlite` `threads` 表：`model_provider` 均为 `"openai"`，`creator_account_id` 仅为记录列（`COALESCE` 写入），不阻断同 provider 跨 ChatGPT 账号的本地 rollout 续接 | 同左；若目标账号套餐模型不可用，需在 `thread/resume` 时按目标账号允许模型降级或提示 |

### 2.5 裁决落地（C38：守护进程重启路线取代 `--no-daemon`）

> **C38 裁决（2026-11-27，覆盖 C37/C35 的“禁用 daemon”建议与 C33 D3=A 的“见 TUI 拒绝切号”）**：用户实测并核对 Magpie `internal/provider/codex_daemon.go`（`CodexDaemonRestart` / `KeepCodexDaemonCurrent`）后确认，新版 Codex 会话均附着在 `CODEX_HOME` 下的后台 `app-server` 守护进程（`app-server-daemon/`、`app-server-control/`）上；重启该守护进程后，所有已打开的 Codex TUI 会自动重连（`reconnecting`）并完整保留对话与线程，无需退出 TUI、无需改 `holder/`、也无需本地代理网关。

落地变更：
1. **撤销 `--no-daemon` 与 `active-codex-daemon` 拒绝**：
   - `adapters/codex/launch.mjs`、`daemon/codex-launch.mjs`、`daemon/supervisor.mjs`（`codexHandoff`）移除默认 `--no-daemon`，使 Loom 托管的 Codex TUI 与 Headless 会话统一连接至 Loom 专用 `CODEX_HOME`（默认 `~/.loom/codex-home`，严禁触碰 `~/.codex`）的后台 `app-server` 守护进程；同时继续保留 `-c features.memories=false` 与 `-c check_for_update_on_startup=false`。
   - `lib/accounts/codex-vault/codex-home.mjs` 撤销 `active-codex-daemon` 报错，改为仅清理死亡残留 PID/socket；`config.toml` 继续强制 `cli_auth_credentials_store = "file"` 与 `features.secret_auth_storage = false`。
2. **移植 Magpie `codex_daemon.go` 至 `lib/accounts/codex-vault/codex-daemon.mjs`**：
   - 移植 `parsePidFile`（兼容裸整数与 JSON `PidRecord`）、`isManagedDaemon`、`isCodexClient`、`splitExe`、`findCodexDaemon`（严格隔离目标 `CODEX_HOME`，绝不误杀全局 `~/.codex` 或其他目录守护进程）、`stopCodexDaemon`（`SIGTERM` 等待退出 + 清理残留 PID/socket/lock）、`restartCodexDaemon`（`codex app-server daemon restart` + 就绪等待 + 新账号核验）与 `keepCodexDaemonCurrent`，并在 `SOURCES.md` 登记精确源码行号与 MIT 归属。
3. **C38 + C32 原子切号状态机（`daemon/codex-hotswap.mjs` + `daemon/supervisor.mjs`）**：
   - 阶段顺序：`checking` → `draining`（暂停投递，等待 TUI + Headless 进行中回合自然空闲）→ `stopping-daemon`（仅停止目标 `CODEX_HOME` 后台守护进程及旧独立非 daemon headless 进程，**全程不杀任何 TUI 进程**）→ `swapping`（确认守护进程彻底退出后执行 C32 写回旧 `auth.json` + `0600` 原子换入新 `auth.json` + 清理 `models_cache.json` + 保留 `sessions/`）→ `restarting-daemon`（重启守护进程并核对新账号生效；若 `swapping` 失败仍尝试重启守护进程以恢复原账号连接）→ `reconnecting`（核实 TUI 存活重连 `reconnectedTuiSessions`、恢复投递队列，返回 `mode: 'daemon-restart'`、`tuiKeptAlive: true`、`daemonRestarted: true`、`sessionsUntouched: true`）。

---

## 3. 持证直取 Codex 官方只读额度与重置卡（C34 #5 核心）

### 3.1 官方只读接口契约

结合 Magpie（`codex_request.go:68-153`、`subscription_usage.go:1250-1410`、`codex_resets.go:111-224`）、cc-switch（`services/subscription.rs:870-1120`）与 `codex 0.172.0` 二进制字符串（`/wham/usage`、`/wham/rate-limit-reset-credits`）交叉验证：

| 接口 | 方法 | 精确 URL | 只读性 |
| --- | --- | --- | --- |
| 主额度快照 | `GET` | `https://chatgpt.com/backend-api/wham/usage` | **100% 只读** |
| 重置卡明细 | `GET` | `https://chatgpt.com/backend-api/wham/rate-limit-reset-credits` | **100% 只读**（建议仅当 `/wham/usage` 返回 `rate_limit_reset_credits.available_count > 0` 时再请求，或并行弱依赖查询失败返回 `null`） |
| ~~消耗重置卡~~ | ~~`POST`~~ | ~~`https://chatgpt.com/backend-api/wham/rate-limit-reset-credits/consume`~~ | **写操作，Loom 严禁调用** |

**必需请求头**：
- `Authorization: Bearer <access_token>`（来自 `auth.json` 的 `tokens.access_token`）
- `ChatGPT-Account-Id: <account_id>`（优先取 `tokens.account_id`，缺省时解码 `tokens.id_token` JWT 的 `["https://api.openai.com/auth"]["chatgpt_account_id"]`）
- `Accept: application/json`
- `User-Agent`: 推荐与 Codex CLI 一致，如 `codex_cli_rs/<codex_ver> (<OS>; <arch>) <term>`（Magpie `codex_request.go:74-75, 142-153`）或 `codex-cli`（cc-switch `subscription.rs:1026, 1078`）
- `originator: codex_cli_rs`（Magpie `codex_request.go:74, 104-112` 实证 Codex 0.16x+ 所有 `/wham/*` 调用均携带）
- `OpenAI-Beta: codex-1`（cc-switch `subscription.rs:1028` 在 `/wham/rate-limit-reset-credits` 附加）

### 3.2 完整响应 JSON 结构与字段映射

#### (1) `GET /backend-api/wham/usage`

```jsonc
{
  "plan_type": "pro",                         // free|go|plus|prolite|pro|promax|team|business|enterprise...
  "rate_limit": {
    "allowed": true,                          // false 表示额度被限制（结合 credits 判断是否真阻断）
    "limit_reached": false,
    "primary_window": {                       // 通常为 5h（18000s）；部分账号可能为 null
      "used_percent": 24.5,                   // 0-100；剩余 = 100 - used_percent
      "limit_window_seconds": 18000,          // 18000=5h, 604800=7d, 2592000=30d
      "reset_at": 1795810000,                 // Unix 秒时间戳
      "reset_after_seconds": 12400
    },
    "secondary_window": {                     // 通常为 7d（604800s）
      "used_percent": 58.0,
      "limit_window_seconds": 604800,
      "reset_at": 1796300000,
      "reset_after_seconds": 502400
    }
  },
  "credits": {                                // 付费附加 credits（非重置卡！）
    "has_credits": true,
    "unlimited": false,
    "balance": "1234.5",                      // 实测可为字符串或数字，需兼容解析
    "overage_limit_reached": false
  },
  "spend_control": { "reached": false },
  "rate_limit_reached_type": { "type": "rate_limit_reached" },
  "rate_limit_reset_credits": {
    "available_count": 2                      // 重置卡粗计数（须以明细接口二次校验）
  }
}
```

#### (2) `GET /backend-api/wham/rate-limit-reset-credits`

```jsonc
{
  "available_count": 2,
  "credits": [
    {
      "id": "rc_01...",
      "reset_type": "all",                    // 厂商重置类型（若返回窗口维度可用于展示）
      "status": "available",                  // 仅 "available" 且未过期计入可用
      "granted_at": "2026-11-01T00:00:00Z",
      "expires_at": "2026-12-01T00:00:00Z"    // 可为 null（永不过期）
    }
  ]
}
```

#### (3) 重置卡可用性（`canReset` / eligibility）推导规则（只读展示）

两份源码均证实：**官方只读接口不返回单独的 `can_reset` 布尔值或冷却期字段**；客户端按以下确定性规则推导“当前能否使用重置卡”供 UI 展示（绝不调用 `/consume`）：
1. **有效张数计算**：过滤 `credits[]` 中 `status === "available"` 且（`expires_at === null` 或 `Date.parse(expires_at) > now`），按 `expires_at` 升序排列（`null` 排最后）；若明细接口超时/失败，降级使用 `/wham/usage` 的 `rate_limit_reset_credits.available_count` 并标 `detailsAvailable: false`。
2. **可用性判定（`canUse` / `eligibility`）**：
   - `availableCount === 0` → `canUse: false`, `reason: "no-credit"`
   - `availableCount > 0` 且所有已知窗口 `used_percent === 0` → `canUse: false`, `reason: "nothing-to-reset"`（Magpie `codex_resets.go:248-249` 实证此时服务端会拒回 `nothing_to_reset`）
   - `availableCount > 0` 且存在窗口 `used_percent > 0` → `canUse: true`（若 `rate_limit.allowed === false` 或周窗 `used_percent >= 100`，可进一步标注 `recommended: true`）。

### 3.3 严格只读与防烧 `refresh_token` 约束（对齐 C33 D2=A）

OpenAI ChatGPT OAuth 的 `refresh_token` 是**单次轮换（rotating）**的。若 Loom 在拉取额度时擅自对非活跃存档账号或正在运行的活跃账号调用 `/oauth/token` 刷新：
- 对非活跃存档账号：一旦写回失败或并发双刷，直接烧毁 `refresh_token`；
- 对活跃账号：与运行中的 Codex 进程竞争刷新，必触发 `refresh_token_reused` 导致强行登出。

**Loom 强制约束**：
1. 额度直取模块**严禁持有任何 `/oauth/token` 刷新能力**（纯只读 `GET`）。
2. 请求前本地解析 `access_token` JWT 的 `exp`（Magpie `codex_access_only.go:44-47`）：已过期则直接返回 `credentialStatus: "access-token-expired"`，不发网络请求，保留上次好快照。
3. 收到 `HTTP 401`（匹配 `token_expired` / `token_revoked`）或 `403` 时：**绝不重试刷新**，直接标记 `credentialStatus: "access-token-expired"`（或 `"revoked"`），保留上次好快照；活跃账号由 Codex 自身正常回合续期，非活跃存档账号在下次切入激活由 Codex 或显式单锁登录命令续期。

### 3.4 接入账号用量协议 v1 的 Schema 扩展建议

对照 `main:docs/research/2026-11-27-account-usage-protocol.md` 与 `merge/goal4-accounts-v2:docs/ACCOUNTS-SCHEMA.md`，保持根 `version: 1` 完全向后兼容：保留现有标量 `resetCredits`（number | null，零值保留），新增可选对象 `resetCards`（挂载在 `AccountUsage.extras.resetCards` 及视图账号对象上），新增观测来源 `source: "codex-wham-direct"`：

```jsonc
{
  "resetCredits": 2,                          // 向后兼容：有效可用张数（含 0）
  "resetCards": {
    "availableCount": 2,                      // 经 status=="available" && !expired 过滤后的准确张数
    "canUse": true,                           // 只读推导：当前是否满足使用条件（availableCount > 0 && 有已用窗口）
    "eligibilityReason": "eligible",          // "eligible" | "no-credit" | "nothing-to-reset" | "unknown"
    "nextExpiresAt": "2026-12-01T00:00:00Z",  // 最快到期卡时间，永不过期或未知为 null
    "detailsAvailable": true,                 // /wham/rate-limit-reset-credits 是否成功返回
    "cards": [
      {
        "id": "rc_01...",                     // 脱敏/仅内部标识，公开视图可省略或截断
        "resetType": "all",
        "grantedAt": "2026-11-01T00:00:00Z",
        "expiresAt": "2026-12-01T00:00:00Z"
      }
    ]
  },
  "creditsBalance": {                         // 区分于重置卡的附加付费 credits（可选）
    "hasCredits": true,
    "unlimited": false,
    "balance": 1234.5,
    "overageLimitReached": false
  }
}
```

---

## 4. C35 `CODEX_HOME` 全量文件与配置键逐项核查对照表

> 核查依据：Magpie 源码、cc-switch 源码、`codex-cli 0.172.0` 二进制符号与 SQLite DDL、Loom `daemon/codex-launch.mjs`。零触碰真实 `~/.codex` 与 `memories*`。

| 文件/配置键 | 是否与账号绑定 | Magpie 实际处理 | cc-switch 实际处理 | Loom 专用 `CODEX_HOME` 建议动作（换/清/保留/守卫） | 依据与风险说明 |
| --- | --- | --- | --- | --- | --- |
| `auth.json` | **强绑定**（单账号 OAuth tokens / `account_id` / `id_token`） | 切号时在 `savedTokenMu`+`codexMu`+`loginsMu` 锁下先写回 live 到 `logins.json`，再原子替换（`logins.go:1518-1670`） | 切号时做 `id_token` `sub` 归属核验与 `write_codex_live_atomic` 原子写入（`codex_config.rs:359-545, 854`） | **换**（写回优先 + `0600` 原子 `rename` + `switch-journal.json`） | 核心凭据文件；必须确认旧进程退出且加互斥锁后先写回再覆盖，避免 `refresh_token_reused` |
| `config.toml` 之 `cli_auth_credentials_store`（及 `[features].secret_auth_storage`） | **决定凭据存储位置**（不直接存账号，但控制 Codex 读 `auth.json` 还是 Keychain） | `codex_store.go:188-243` 解析 `file`/`keyring`/`auto`/`ephemeral` 与 `secret_auth_storage`；`keyring`/`auto` 时读写 macOS Keychain `"Codex Auth"` | `codex_config.rs:1157-1191` 解析 `CodexAuthStoreMode`；非 `file` 时拒绝按文件假设覆盖 | **守卫**（Loom 专用 `CODEX_HOME/config.toml` 强制写死 `cli_auth_credentials_store = "file"` 且 `features.secret_auth_storage = false`，切号前校验） | 若为 `keyring`/`auto`，Codex 会读写系统钥匙串并可能删除 `auth.json`，导致 Loom 文件切号完全失效或串号 |
| `models_cache.json` | **弱绑定（按套餐/账号裁剪）**（Plus/Pro/Team/Enterprise 可见模型列表不同） | `agent/codex.go:3067-3092`（`codexStaleCache`）将 `fetched_at` 置为 `1970-01-01T00:00:00Z` 强制下次启动重拉 | `codex_official_models.rs:12-13` 明确不信任其内容（“无法证明是哪个账号写的”），仅读 `client_version`；自有缓存按 `workspace_id\|sub` 隔离 | **清**（切号时删除 `models_cache.json` 或将 `fetched_at` 置为 epoch） | 若保留旧账号缓存，Pro→Plus 切号后 TUI 会展示目标账号无权使用的模型并触发 404/权限报错；删除/置旧后 Codex 自动按新账号重拉 |
| `app-server-control/` 与 `app-server-daemon/` | **运行时实例绑定**（存 `app-server.pid`、`daemon.pid`、`app-server-control.sock`、`loaded-threads.json`、`app-server-startup.lock`；daemon 内存锁死启动时的账号） | `codex_daemon.go:84-190` 只读 `app-server-daemon/*.pid` 检测陈旧 daemon 并提示用户重启，不直接删文件 | `tool_lifecycle_command.rs` / `codex_client_catalog.rs` 仅识别路径与宽限期，切号不修改 | **守卫 + 禁用**（Loom TUI 固定 `--no-daemon`，headless 用独立 `--listen stdio://`，专用 `CODEX_HOME` 内若出现残留 daemon PID/socket 须先停机并清理） | `codex 0.172.0` 的 `managed-daemon` 启动后锁死初始账号；放任其驻留会导致切号后新会话仍走旧账号 |
| `mcp-oauth-locks/` | **MCP 服务器 OAuth 锁目录**（与 ChatGPT 账号无关，但切号并发/重启时可能留锁） | 未触碰 | 未触碰 | **保留**（Loom host/worker 场景本身按需传 `mcp_servers={}`；不主动删除，防破坏正在使用的 MCP OAuth 刷新） | `codex 0.172.0` 二进制确认为 MCP OAuth 并发刷新锁目录，不绑定 ChatGPT 账号 |
| `internal_storage.json` | **非 CLI 0.172.0 文件**（`codex 0.172.0` 二进制检索 0 命中；系旧版/其他客户端遗留） | 未触碰 | 未触碰 | **保留 / 忽略**（专用 `CODEX_HOME` 下不会生成；若意外存在不碰） | `codex 0.172.0` 二进制无任何 `internal_storage` 引用，无账号绑定风险 |
| `installation_id` | **设备/安装级遥测 UUID**（`runtime-agent-instance/src/installation_id.rs`，随 `x-codex-turn-metadata` 与 `appcast` 请求上报） | 仅在网关日志/测试样本中解析 `x-codex-turn-metadata.installation_id`，切号未改 | 未触碰 | **保留（单机稳定）+ 隐私守卫**（切号不轮换以免被误判异常设备；但禁用 `check_for_update_on_startup=false` 且按 C15 不向远端额外暴露） | `codex 0.172.0` 二进制证实其作为 `x-codex-turn-metadata` 的 `installation_id` 上报；属实例标识而非账号凭据，同机切号保留即可 |
| `.codex-global-state.json` | **强绑定（仅 Codex Desktop App 使用）**（`electron-account-renderer-state-v1` 按 `sha256(JSON.stringify([chatgpt_user_id, chatgpt_account_id]))` 分区存项目与侧边栏状态；`codex-cli 0.172.0` 二进制 0 命中） | `codex_projects.go:25-150` 在 Desktop App 关闭时跨身份合并共享项目列表，防止切号“项目消失” | 未触碰 | **忽略 / 守卫**（Loom 专用 `CODEX_HOME` 不跑 Codex Desktop App，不会生成此文件；严禁将真实 `~/.codex/.codex-global-state.json` 软链或拷入） | 仅 Electron Desktop App 读写；Loom 隔离专用 `CODEX_HOME` 后天然不存在，零风险 |
| `memories*`（`memories/`、`memories_1.sqlite`、`memories_v2*`） | **与账号/会话内容强相关（隐私敏感）** | 未直接读内容（仅在 `config.toml` 识别 `[memories]` 模型键） | 仅在 `live/floor.rs` 识别 `[memories]` 模型配置键，不碰数据文件 | **禁用 + 守卫**（延续 Loom `daemon/codex-launch.mjs:15` 的 `-c features.memories=false` 与路径拒绝正则，专用 `CODEX_HOME` 禁止开启 memories，切号不读取、不迁移） | `codex 0.172.0` 含 `memories_1.sqlite` / `memories_v2`；禁用后避免跨账号记忆污染与隐私外泄 |
| `sessions/`、`history.jsonl`、`state_*.sqlite`（`state_5.sqlite`） | **会话级存储，不阻断跨号 `resume`**（`state_5.sqlite` `threads` 表虽有 `creator_user_id`/`creator_account_id` 列，但 `COALESCE` 仅作元信息；`resume` 强校验的是 `model_provider`） | `agent/codex.go:3102-3130` 仅在切换 `model_provider`（如 `magpie`↔`openai`）时重标 `threads.model_provider`；同为 `openai` 切 ChatGPT 账号时原样保留 | `codex_state_db.rs:1-72` 与 `codex_history_migration.rs` 同样仅按 `model_provider` 迁移，不按账号清库 | **保留**（切号严禁删除或清空；确保 `model_provider` 始终为默认 `"openai"`，以便切号后无缝 `codex resume` / `thread/resume`） | `codex 0.172.0` DDL 证实 `threads` 主键为 `id`，`creator_account_id` 为后加可选列；只要 `model_provider` 一致即可跨账号续接历史 |
| `logs_*.sqlite` 与 `queue_1.sqlite`（核查发现的额外条目） | **本地运行日志与队列**（不存凭据） | `agent/codex.go:3485-3500` 仅只读 `logs_*.sqlite` 诊断路由 | 未触碰 | **保留**（可按需设 `log_dir` 至 `TMPDIR`，如 `codex-launch.mjs:18` 已做） | 仅本地调试日志与任务队列，无跨号阻断 |

---

## 5. 保存方式评估：macOS Keychain vs `0700/0600` 文件存储（C34 #4）

在严格遵守 C32/C33（单一现行凭证、写回优先、原子切盘、崩溃恢复不回滚、专用目录 `0700/0600`）的前提下，结合 Magpie `internal/provider/codex_store.go:44-170, 272-460` 的一线踩坑记录，逐项对比如下：

| 对比维度 | `0700/0600` 专用文件存储（`~/.loom/vault/codex/`） | macOS Keychain（`security` CLI / Security.framework） |
| --- | --- | --- |
| **安全性** | 依赖操作系统用户权限隔离（目录 `0700`、文件 `0600`、`O_NOFOLLOW` 防符号链接攻击、磁盘 FileVault 全盘加密）；同 UID 其他进程可读（与 `~/.ssh`、`~/.codex/auth.json` 安全模型一致） | 静态加密在登录钥匙串中，可设单应用 ACL；但若通过 `security add-generic-password -w <secret>` 写入（如 Magpie `codex_store.go:135`），**密文会短暂暴露在进程 `argv` 中**（`ps` 可见），除非改用 C/Swift/Node N-API 直调 `SecItemAdd` |
| **SSH / 后台无界面 / 锁屏表现** | **100% 稳定无阻断**，无弹窗、不依赖 Aqua GUI 会话 | **极差（高风险）**：锁屏、SSH 登录或 LaunchAgent 后台运行时，登录钥匙串锁定直接报 `errSecInteractionNotAllowed` / `errSecAuthFailed`（exit 51）或卡死等待 GUI 弹窗（Magpie 被迫给 `find-generic-password` 设了 `2 分钟` 超时与 10 分钟拒绝冷却缓存，`codex_store.go:74-89, 313`） |
| **原子写回与 `switch-journal.json` 协同** | **原生支持**：写同目录临时文件 → `fsync(fd)` → 原子 `rename` → `fsync(dir)`，配合 `switch-journal.json` 崩溃恢复状态机零中间态 | **不支持跨项原子替换**：Keychain 无文件系统 `rename` 语义，也无法与磁盘 `switch-journal.json` 做同事务同步；写回失败与状态漂移更难恢复 |
| **并发读写限制** | 文件锁（`flock` / `O_EXCL` lockfile）清晰可控，跨进程互斥简单可靠 | 并发读未授权项会触发多个重复 GUI 弹窗（Magpie 需额外维护进程内 `codexKeychainAsks` singleflight + `mdat` 属性缓存，`codex_store.go:282-439`） |
| **`VaultStorage` 抽象接口适配成本** | 极低（纯 Node `node:fs`，零原生依赖，单测可在临时目录 100% 确定性跑通） | 高（需维护 macOS 专用原生绑定或 `security` 封装、错误码映射、非交互环境降级，且难以在 CI/沙箱测真实钥匙串） |
| **Linux x86（C12/C15）可移植性** | **100% 原生跨平台**（macOS / Linux x86 / 容器行为完全一致） | **不可移植**：Linux 需另接 `libsecret` / `gnome-keyring`（无桌面环境的 SSH 服务器通常根本没有运行 D-Bus keyring daemon） |

### 明确推荐结论

1. **默认且主推：`0700/0600` 专用文件存储**（位于 Loom 专用目录，如 `~/.loom/codex-vault/`，与 `~/.loom/codex-home/auth.json` 同文件系统分区以确保 `rename` 原子性，严格遵守 `O_NOFOLLOW` + `fsync` + `switch-journal.json` + 文件锁）。这是唯一同时满足 **SSH/后台守护进程零弹窗、原子写回、零 `argv` 泄漏、Linux x86（C12/C15）100% 可移植**的方案。
2. **抽象预留**：在波次 2 中定义极简 `VaultStorage` 接口（`read(id)` / `writeAtomic(id, bytes)` / `list()` / `remove(id)`），默认实现为 `FileVaultStorage`。
3. **macOS Keychain 定位**：**不作为默认存储**；仅在未来有明确桌面安全合规诉求时，作为可选的 opt-in 后端（且必须通过原生 `SecItem*` 而非 `security -w` 命令行实现，并在检测到 SSH/无 GUI/锁屏时明确拒绝或提示解锁，绝不静默卡死）。
