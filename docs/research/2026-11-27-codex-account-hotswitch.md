# Codex 账号热切换调研与落地方案草案（目标 5 · CODEX-SWITCH-1-RESEARCH）

- **日期**：2026-11-27
- **工作树与基线**：`goal5/codex-switch-research`（基于 `pilot-cell @ a55fd9cc88bf740902564061dec2e3743cd3ee40`）
- **调研方式**：纯只读与离线实测——公开资料检索（`yetone/magpie`、`cc-switch` #2538/#4474、`openai/codex`）、隔离临时 `HOME`/`CODEX_HOME` 离线导出本机 `codex-cli 0.172.0` 的 `app-server` JSON Schema、只读盘点 Loom 现有代码与目标 4（`merge/goal4-accounts-v2`、`main`）契约。**全程未触碰任何真实凭据、未调用登录/登出写接口、未发起任何模型请求、未触碰 Claude 与 CCP。**

---

## 核心结论速览

1. **核心问题判定（Codex `app-server` 能否不重启原地热切换 ChatGPT OAuth 账号）**：**不支持（工程上不可用）**。
   - 本机 `codex-cli 0.172.0` 导出的离线协议中，标准受管 ChatGPT OAuth 模式（`AuthMode = "chatgpt"`）**没有**重新加载 `auth.json` 或切换已存档账号的 RPC；`account/login/start(type: "chatgpt")` 只会启动全新浏览器/设备码登录流程。
   - 虽然 `account/login/start` 存在 `type: "chatgptAuthTokens"` 变体，但官方 schema 明确标注 **`[UNSTABLE] FOR OPENAI INTERNAL USE ONLY - DO NOT USE`**，且只接受 `accessToken`（不接受 `refresh_token`）、仅存内存不写 `auth.json`、遇到 `401` 时通过服务端请求 `account/chatgptAuthTokens/refresh` 要求外部宿主自行刷新令牌——这会迫使 Loom 自造 OAuth 刷新客户端并依赖内部不稳定接口，违反 C32 与章程约束。
   - **落地路线**：采用 C32 规定的备选路径——**空闲排空（无进行中回合）→ 持锁写回当前 `auth.json` → 原子换入目标 `auth.json` → 重启 `app-server` → `thread/resume` 原 `threadId`**，保持 `CODEX_HOME` 与 `sessions/` rollout 文件路径不变。
2. **Magpie（`yetone/magpie`）借鉴结论**：MIT 许可（Copyright 2026 yetone），允许借鉴设计与带归属移植纯逻辑。其 Codex Desktop 切号同样采用**等空闲 + `SIGTERM` 重启 `app-server` + `thread/resume`**；其网关代理模式引发的 `modelProviderMismatch` 缺陷在 Loom 原生直连架构下天然不存在。
3. **C32 硬约束核查**：已覆盖 `cc-switch #2538 / #4474` 的核心事故根因（单次使用 `refresh_token` 被陈旧副本覆盖或未写回），但实盘发现 **4 个必须补齐的并发与崩溃边界**（详见 §1.4 与 §4.2），其中最关键一条是：**`loom accounts --refresh` 绝不能对存档副本离线拷贝运行而不写回，必须与切换共享同一账号级独占锁**。
4. **Loom 现有基线**：Loom 已有完整的 Codex `app-server` 生命周期管理（默认 OAR `session-host.mjs` 与原生管道 `codex-holder.mjs` + `codex-pipe-session.mjs`）、`thread/resume` 恢复能力、以及目标 4 的 `daemon/account-refresh/lock.mjs` 跨进程锁和目标 2 的 `lib/cell/scheduler.mjs` 阈值调度器，目标 5 无需重复造轮子。

---

## 1. Magpie（`yetone/magpie`）实现、许可证与 `cc-switch` 事故调研

### 1.1 开源许可证与源码核查边界

| 项目 | 仓库 / 版本 | 许可证 | 复用边界 |
|---|---|---|---|
| **Magpie** | `github.com/yetone/magpie`（仓库内 Wave 2 浅克隆实核 `bcb136c`，见 `docs/research/2026-11-26-account-status.md`） | **MIT**（Copyright 2026 yetone） | 可借鉴状态机与切号流程设计；若移植纯解析/工具代码须保留 MIT 版权与许可并在 `SOURCES.md` 登记。**绝不借鉴**其本地 HTTP 代理网关接管、直连上游 API 或读取 `.claude.json` 的 C 类路径。 |
| **CC Switch** | 公开 Issue `#2538`、`#4474` | 仅作事故根因参考 | 不复用代码；仅提取 `refresh_token_reused` 教训以校验 C32 完备性。 |

> **核查边界如实说明**：本调研仅通过 `search_web` 检索 `yetone/magpie` 公开仓库信息、Issue 讨论与文档，未在当前工作树克隆 Magpie 源码。仓库内既有文档已实核 `yetone/magpie@bcb136c` 的 `LICENSE`、`internal/provider/claude_usage_cli.go` 与 `internal/provider/subscription_usage.go`；但 Magpie Desktop 中“等待空闲后重启 Codex `app-server`”的具体 Go/TS 源码文件名、行号及精确空闲秒数常量（如是否为硬编码 `10s` 或可配置）**无法通过 `search_web` 行级证实**，下文仅记录可证实的架构机制与公开 Issue 现象。

### 1.2 Magpie 的 Codex 凭证管理与 Desktop 热切换机制

根据公开资料与 `yetone/magpie` Issue/文档汇总：
- **多账号凭证管理**：Magpie 自身是一个本地多订阅路由网关（Go 后端 `internal/`），在 `~/.config/magpie/logins.json` 中追踪多账号登录态、套餐元数据与 token 刷新状态；对接 Codex CLI / Codex Desktop 时，一方面支持网关接管（改写 base URL 与模型目录），另一方面直接管理/切换 `~/.codex/auth.json`（通过临时文件原子替换降低写坏风险）。
- **Desktop 热切换路径**：Magpie **不调用** `app-server` 的内存原地换号接口，而是：
  1. **空闲等待**：监测当前是否有进行中的流式响应/生成任务，等任务自然进入空闲态再执行切换，避免截断正在进行的回合。
  2. **重启 `app-server`**：向后台 Codex `app-server` 发送 `SIGTERM` 终止并拉起新实例，使新进程干净加载切换后的 `auth.json`。
  3. **原线程恢复**：客户端重连新 `app-server` 后通过 `thread/resume` 恢复既有会话；因 `CODEX_HOME` 与会话历史目录不变，历史文件保持连续。
- **公开 Issue 暴露的踩坑点**（Loom 需引以为戒）：
  - **重启竞态（`websocket_reconnect_thread_resume_failed` / `"Hosted AppServerManager identity is not ready"`）**：重启后若在 `app-server` 完成 `initialize`/`initialized` 握手与身份就绪前就发 `thread/resume`，会导致恢复失败。Loom 必须在 `initialize` → `initialized` 确认就绪后才发 `thread/resume`（现有 `codex-pipe-session.mjs` 已按此阶段机执行）。
  - **`modelProviderMismatch`**：Magpie 在 `magpie` 自定义网关 provider 与 `openai` 原生 provider 之间切换时，旧线程记录的 `modelProvider` 与新环境不匹配。Loom **不走代理网关**、始终使用原生 OpenAI provider，天然规避此类故障。
  - **刷新竞态与套餐缓存漂移**：导入账号或后台刷新 `refresh_token` 时若与活跃进程并发，会导致内部账号池失步或 `planType` 停留在旧值。

### 1.3 Magpie 的额度触发自动切换策略（供步骤 3 参考）

- **多账号故障转移（Multi-Account Rotation）**：跟踪同 provider 下多个账号的额度窗口，当当前账号触达限额/阈值时自动切换到下一个可用账号；原账号窗口重置恢复后重新纳入可用池。
- **路由排序策略**：支持按 `order`（固定顺序）、`usage`（剩余额度优先）、`lowest-window`（短窗口压力最小优先）选择候选账号。
- **锁定开关**：提供显式开关控制是否允许自动切换，关闭时严格固定在当前账号。
- **与 Loom C5 / C10 的对齐**：
  - Magpie 的 **Routing Groups** 支持跨模型/跨 provider（如订阅回退到 API Key），**Loom 依据 C5 明确禁止跨模型/跨 CLI 回退**，只做同模型 Codex 账号切换。
  - Magpie 默认启用自动故障转移，**Loom 依据 C10 必须默认关闭自动切换**，仅在用户显式配置开启时生效。

### 1.4 `cc-switch #2538 / #4474` 根因与 C32 硬约束边界核查

OpenAI ChatGPT OAuth 的 `refresh_token` 为**严格单次使用（Single-Use Rotating Refresh Token）**：一旦某客户端用旧 `refresh_token` 换取新 token，服务端立即签发新的 `refresh_token` 并作废旧值；任何进程若再次提交旧 `refresh_token`，服务端直接返回 `refresh_token_reused`（或 `refresh_token_invalidated`）并吊销整个令牌族，迫使用户重新登录。

- **`cc-switch #2538` 根因**：用户在“OpenAI 官方 Codex”与第三方路由间来回切换时，CC Switch 从自身快照库恢复了**陈旧的 `auth.json`** 覆盖了磁盘上已被 Codex 轮换过的新 token，下次刷新立即触发 `refresh_token_reused`。
- **`cc-switch #4474` 根因**：Codex 在运行中自动轮换了 `~/.codex/auth.json` 的 `refresh_token`，但 CC Switch 的 provider 数据库未同步写回最新令牌，导致 DB 持有过期副本并误报“会话已过期”。
- **`openai/codex` 上游并发问题（如 `#40541`、`#40267`）**：多个本机 Codex 进程（CLI、Desktop、后台 `app-server`）并发读/刷新同一个 `CODEX_HOME/auth.json` 时，缺乏跨进程锁保护，极易相互踩踏引发登出循环。

**C32 硬约束完备性校验（发现 4 个必须补齐的工程边界）**：

| # | 遗漏/隐蔽风险 | 触发场景 | 目标 5 必须补齐的防护措施 |
|---|---|---|---|
| 1 | **切换前在途刷新竞态** | 某运行中的 `codex app-server` 或后台 `loom accounts --refresh` 正在刷新 `auth.json` 时，切换逻辑恰好读回旧副本并换入新账号 | **先持跨进程独占锁 + 先停止/排空绑定该 `CODEX_HOME` 的所有 Loom Codex 进程**，确认进程退出后再读取并原子写回 `auth.json`。 |
| 2 | **B 类刷新烧毁存档令牌** | 若 `loom accounts --refresh` 为查询非活跃存档账号的额度，把存档 `auth.json` 拷贝到临时目录运行 `codex app-server`，即使传 `refreshToken: false`，只要 `access_token` 过期 Codex 仍可能静默刷新并只写入临时目录，导致存档中的 `refresh_token` 永久失效 | **严禁对存档做“只读拷贝后丢弃”的刷新**。刷新非活跃存档必须持有该账号独占锁，并将进程退出后的 `auth.json`（若内容变化）**原子写回存档**；或者默认仅刷新当前活跃 `CODEX_HOME`。 |
| 3 | **切换中途崩溃（Write-back 与 Swap-in 之间）** | 写回账号 A 后、换入账号 B 前进程崩溃，或写盘中断 | 引入 `switch-journal.json` 意图日志 + `temp -> fsync -> rename -> dir fsync` 原子落盘；**恢复原则：永远以磁盘上较新的 `auth.json` 为准，绝不回滚到已过期的旧 generation**。 |
| 4 | **外部非 Loom Codex 进程共享 `~/.codex`** | 用户在终端或 Codex Desktop 同时直接运行了指向 `~/.codex` 的非 Loom 进程 | 若目标 `CODEX_HOME` 为 `~/.codex`，切换前检测是否存在非 Loom 托管的活跃 `codex` 进程；默认拒绝并提示用户先关闭（提供 `--force` 仅在明确知情时覆盖），或推荐使用 Loom 托管的独立 `CODEX_HOME` 槽位。 |

---

## 2. 本机 Codex CLI 与 `codex app-server` 账号协议实测

### 2.1 离线实测环境与版本

- **绝对路径**：`/opt/homebrew/bin/codex`
- **版本**：`codex-cli 0.172.0`
- **隔离环境**：独立临时 `HOME` 与 `CODEX_HOME`，执行 `codex app-server --help`、`codex app-server generate-json-schema --out "$TMP_ROOT/schema"`、`codex login/exec/resume --help` 后自动清理临时目录。

`codex app-server` 支持子命令：`daemon`、`proxy`、`generate-ts`、`generate-json-schema`，以及 `--listen stdio:// | unix:// | ws://`、`--startup-sign-out` 等选项。

### 2.2 账号与线程恢复核心 Schema 逐条核实

#### (1) `account/read`（`v2/GetAccountParams.json` / `v2/GetAccountResponse.json`）
- **入参**：`{ refreshToken?: boolean }`
  - 官方注释明确说明：
    > *"When `true`, requests a proactive token refresh before returning. In managed auth mode this triggers the normal refresh-token flow. In external auth mode this flag is ignored. Clients should refresh tokens themselves and call `account/login/start` with `chatgptAuthTokens`."*
- **出参**：
  - `requiresOpenaiAuth: boolean`（必填）
  - `userId?: string | null`（ChatGPT user ID）
  - `account: Account | null`，其中 `Account` 为判别联合体：`apiKey`、`chatgpt`（`{ type: "chatgpt", email: string | null, planType: PlanType, workspaceName?: string | null }`）、`amazonBedrock`、`gcp`。
  - `PlanType` 枚举覆盖：`free`、`go`、`plus`、`pro`、`prolite`、`promax`、`team`、`business`、`enterprise`、`edu`、`unknown` 等 20 种值。

#### (2) `account/login/start`、`account/login/cancel`、`account/login/completed`
- **`account/login/start`（`v2/LoginAccountParams.json` → `v2/LoginAccountResponse.json`）**：
  - `type: "apiKey"`：传入 `{ apiKey }` → 返回 `{ type: "apiKey" }`。
  - `type: "chatgpt"`：可选 `appBrand` (`"codex" | "chatgpt"`)、`codexStreamlinedLogin`、`useHostedLoginSuccessPage` → 返回 `{ type: "chatgpt", authUrl, loginId }`（发起浏览器 OAuth）。
  - `type: "chatgptDeviceCode"`：无额外参数 → 返回 `{ type: "chatgptDeviceCode", loginId, userCode, verificationUrl }`（设备码 OAuth）。
  - **`type: "chatgptAuthTokens"`**：
    - 入参：`{ type: "chatgptAuthTokens", accessToken: string, chatgptAccountId: string, chatgptPlanType?: string | null }`（**不含 `refreshToken`**）。
    - 出参：`{ type: "chatgptAuthTokens" }`。
    - **官方警告原文**：
      > `"[UNSTABLE] FOR OPENAI INTERNAL USE ONLY - DO NOT USE. The access token must contain the same scopes that Codex-managed ChatGPT auth tokens have."`
  - `type: "amazonBedrock"` / `"amazonBedrockAccessKeys"`（实验性）。
- **`account/login/cancel`**：入参 `{ loginId }` → 出参 `{ status: "canceled" | "notFound" }`。
- **`account/login/completed`（服务端通知）**：`{ success: boolean, loginId?: string | null, error?: string | null, onboardingEntrypoint?: "life_sciences" | null }`。

#### (3) `account/chatgptAuthTokens/refresh`（服务端请求 `ServerRequest.json`）
- 仅在外部注入模式（`chatgptAuthTokens`）下触发：
  - `ChatgptAuthTokensRefreshParams`：`{ reason: "unauthorized", previousAccountId?: string | null }`（当后端返回 `401 Unauthorized` 时由 `app-server` 回调宿主）。
  - `ChatgptAuthTokensRefreshResponse`：`{ accessToken: string, chatgptAccountId: string, chatgptPlanType?: string | null }`。

#### (4) `account/logout`、`account/updated`、`account/rateLimits/read`、`account/rateLimits/updated`
- **`account/logout`**：入参 `null`，出参 `{}`（清除受管登录态）。
- **`account/updated`（服务端通知）**：`{ authMode: AuthMode | null, planType: PlanType | null, reason: "workspaceRoutingReady" | "unknown" | null }`。
  - `AuthMode` 枚举中明确对比了两种 ChatGPT 模式：
    - `"chatgpt"`：*"ChatGPT OAuth managed by Codex (tokens persisted and refreshed by Codex)."*
    - `"chatgptAuthTokens"`：*"[UNSTABLE] FOR OPENAI INTERNAL USE ONLY - DO NOT USE. ChatGPT auth tokens are supplied by an external host app and are only stored in memory. Token refresh must be handled by the external host app."*
- **`account/rateLimits/read`** 与 **`account/rateLimits/updated`**：返回/推送 `RateLimitSnapshot`（含 `limitId`、`primary`/`secondary` 窗口、`credits`、`planType`、`rateLimitReachedType`）及 `rateLimitsByLimitId`、`rateLimitResetCredits`。

#### (5) `thread/resume`、`thread/list`、`turn/start`、`turn/interrupt`
- **`thread/resume`（`v2/ThreadResumeParams.json` → `v2/ThreadResumeResponse.json`）**：
  - 必填 `threadId: string`，可选 `cwd`、`model`、`modelProvider`、`approvalPolicy`、`sandbox`、`config`、`excludeTurns` 等。
  - 官方注释：
    > *"There are three ways to resume a thread: 1. By thread_id: load the thread from disk by thread_id and resume it... Prefer using thread_id whenever possible."*
  - 返回 `thread`（含 `id` 与 rollout 文件 `path`）、`model`、`modelProvider`、`cwd`、`approvalPolicy`、`sandbox`、`reasoningEffort`。
- **`turn/start`**（必填 `threadId`, `input`）与 **`turn/interrupt`**（必填 `threadId`, `turnId`）：提供完整的回合状态控制与中断原语。
- **rollout 路径连续性**：Codex 将会话历史持久化在 `$CODEX_HOME/sessions/**/rollout-<stamp>-<threadId>.jsonl`。只要 `CODEX_HOME` 目录路径不变、仅原子替换 `$CODEX_HOME/auth.json`，重启 `app-server` 后以原 `threadId` 调用 `thread/resume` 会直接续写同一 rollout 文件，历史完全不断裂。

### 2.3 核心判定：能否不重启原地热切换？

| 维度 | 方案 A：`account/login/start(chatgptAuthTokens)` 原地注入 | 方案 B（推荐）：空闲排空 + 原子换 `auth.json` + 重启 `app-server` + `thread/resume` |
|---|---|---|
| **协议支持度** | **官方明文禁用**（`[UNSTABLE] FOR OPENAI INTERNAL USE ONLY - DO NOT USE`） | **100% 稳定公开协议**（`initialize` + `thread/resume` + 受管 `auth.json`） |
| **`auth.json` 与 `refresh_token`** | 仅存内存、不写 `auth.json`、不自动刷新；401 时要求 Loom 自行实现 OAuth 刷新 | 由 Codex 原生受管刷新并写回 `auth.json`；Loom 绝不自造 OAuth client |
| **回合中断风险** | 理论上可不停进程，但随时可能因接口变更或 401 刷新竞态失败 | 仅在空闲（无进行中 turn）时重启，零回合截断；重启 + `thread/resume` 耗时约秒级 |
| **会话历史连续性** | 连续 | **完全连续**（`CODEX_HOME/sessions/` 不变，`threadId` 与 rollout 文件不变） |
| **判定** | **不可用 / 拒绝采用** | **采用（唯一合规且稳健的方案）** |

### 2.4 非 `app-server` 形态（`codex exec` / `codex resume` / TUI）的 `auth.json` 行为

- **`codex exec`**：单次非交互进程（也支持 `--remote <ADDR>` 连接外部 `app-server`），启动时读取 `$CODEX_HOME/auth.json`，需要刷新时直接回写该文件；单次执行结束后退出，下次启动自然读到新的 `auth.json`。
- **`codex resume` / TUI（`codex --no-daemon`）**：启动时读取 `$CODEX_HOME/auth.json`，会话期间按需刷新并回写。结合上游 `openai/codex` 已知并发刷新问题，**运行中的 TUI/CLI 进程不能被外部直接热替换 `auth.json` 而不重启**——若需对 TUI 会话换号，同样应等其空闲后优雅退出，换盘后再用 `codex resume <sessionId>` 恢复原线程。

---

## 3. Loom 现有代码基线盘点（只读核查）

### 3.1 Loom 当前驱动 Codex 的三种形态

| 形态 | 核心源码路径 | 底层协议 | `CODEX_HOME` 来源 | `threadId` / rollout 位置 | 空闲重启与 `resume` 现状 |
|---|---|---|---|---|---|
| **1. Headless 默认（OAR + session-host）** | `daemon/sessions.mjs` → `daemon/session-host.mjs` → `daemon/oar.mjs`（`openOar`）→ `@botiverse/oar` `codexRuntime` | `codex app-server`（由 OAR 托管） | `workerProviderEnvironment`（默认 `~/.codex`）+ `accountEnvironment('codex', account)`（`CODEX_HOME: account.configDir`） | `row.sessionId` = `session.id`；`session-host.mjs` 落盘 `ended.json` 含 `sessionId`、`transcriptPath` | `session-host.mjs` 已有 `close({ idleStream })` 校验 `idleForRelease`（L149-155）；`openOar` 已支持 `{ resume: row.sessionId }`（L128） |
| **2. Headless 原生管道（codex-holder）** | `daemon/codex-holder.mjs` + `daemon/codex-pipe-session.mjs`（当 `useCodexHolder` 为真，如 `LOOM_TEST_CODEX_PIPES=1` 或 `transport === 'holder-pipes'`） | 直连 `codex app-server --listen stdio://`（经 C holder 托管） | 同上（`codex-holder.mjs` L35-36 注入 `workerProviderEnvironment` 与 `accountEnvironment`） | `state.threadId`、`state.transcriptPath` 持久化在 `rpc.json`；事件流记 `stream-opened` | `codex-pipe-session.mjs` 已有完整 `thread/resume` 握手（L356-361，传 `threadId: row.sessionId, excludeTurns: true`），并订阅 `account/rateLimits/updated`（L211-220） |
| **3. TUI 托管面板** | `daemon/tui.mjs`（`openTui`）+ `adapters/codex/launch.mjs` | `codex --no-daemon --no-alt-screen ...` | `workerProviderEnvironment` + `accountEnvironment`（`tui.mjs` L52-58） | `job.plannedNativeId` / `adapters/codex/locate.mjs` 扫描 `$CODEX_HOME/sessions/` 的 `rollout-*-<threadId>.jsonl` | 需通过 TUI 优雅退出 + `codex resume <sessionId>` 重拉（相比 headless 延迟与交互成本更高） |

> **关键路径守卫注意**：`daemon/codex-launch.mjs` L12-14 与 `daemon/oar.mjs` L40 禁止 `CODEX_HOME` 或 transcript 路径包含 `provider-homes`、`memories`、`.env`、`auth.json`。因此目标 5 的账号库目录名**必须避开**这些保留模式（例如采用 `$XDG_STATE_HOME/loom/codex-vault` 或 `~/.loom/codex-vault`）。

### 3.2 与目标 4（`merge/goal4-accounts-v2`）及目标 2 的现有契约盘点

1. **统一视图契约（Goal 4 v2）**：
   - `lib/accounts/view.mjs` 的 `buildAccountsView` 是所有展示端（`loom accounts`、`loom status`、Status TUI）的单一投影数据源（契约见 `merge/goal4-accounts-v2:docs/ACCOUNTS-SCHEMA.md`）。
   - `accounts[]` 已有 `cli`、`alias`、`accountMasked`、`active`、`plan`、`resetCredits`、`windows[]`、`status`（`quota-wait` / `auth-expired` 等实时故障不被旧快照覆盖）。
   - 目标 5 的 Codex 账号库只需把**脱敏元数据**（`accountRef`、`alias`、`accountMasked`、`active`、`plan`、`configDir`）供给 Goal 4 视图与刷新流程，**绝不向 `accounts.json` 或视图泄漏任何 token 字段**。
2. **跨进程文件锁（Goal 4 v2）**：
   - `merge/goal4-accounts-v2:daemon/account-refresh/lock.mjs` 已实现基于 `link`/`O_CREAT|O_EXCL` 的跨进程原子锁、死 PID 回收、120s stale 回收与目录解析（`LOOM_ACCOUNT_LOCK_DIR` → `XDG_STATE_HOME` / `XDG_CONFIG_HOME` / `HOME/.loom-account-refresh-locks`）。目标 5 应直接复用该锁模块（按 `codex-vault` / `codex-home:<sha256>` / `refresh-codex` 分层加锁）。
3. **B 类只读刷新（已有）**：
   - `daemon/account-refresh/process.mjs` 的 `readCodex` 已通过 `codex app-server --listen stdio://` 依次发 `account/read { refreshToken: false }` 与 `account/rateLimits/read`；`providers.mjs` 已提取 `email`、`identity: limits.accountId`、`plan`、`resetCredits` 与窗口列表。
4. **目标 2 阈值与同模型调度模块（已有）**：
   - `cli/policy.mjs` 已定义 `accounts.warningPercent`（默认 85）、`accounts.scheduling.{maxUsedPercent, nearResetMs}` 与 `accountScheduling.enabled`（默认 `false`，符合 C10）。
   - `lib/cell/scheduler.mjs` 的 `selectAccount` 已实现：按同 `cli` + 同 `model` 过滤（符合 C5，不跨模型/跨 CLI 回退），综合 `auth-expired` / `quota-wait` / `threshold` / `reset-near` 评分并选择剩余额度最充裕的候选账号。

---

## 4. 符合 C32 硬约束的目标 5 落地方案草案（面向步骤 2–4）

### 4.1 凭证存档目录与元数据结构

- **目录位置（用户级、项目外、权限 `0700`）**：
  - 优先级：`LOOM_CODEX_VAULT_DIR`（仅测试/显式覆盖，须为绝对路径且不在 git 仓库内）→ `${XDG_STATE_HOME}/loom/codex-vault` → `~/.loom/codex-vault`。
  - 启动时校验目录属主为当前 UID、非符号链接、权限为 `0700`；所有凭据与索引文件权限强制 `0600`（`O_NOFOLLOW`），严禁写入项目目录、git、日志、证据卡、通知或 `accounts.json`。
- **目录布局**：
  ```text
  ~/.loom/codex-vault/              (0700)
  ├── vault.json                    (0600, 仅存脱敏元数据，不含任何 token)
  ├── switch-journal.json           (0600, 崩溃恢复意图日志，切换完成即删)
  ├── locks/                        (0700, 跨进程独占锁目录)
  └── accounts/                     (0700)
      ├── <accountKey>/             (0700)
      │   └── auth.json             (0600, 单一现行存档副本)
      └── ...
  ```
- **`vault.json` 元数据结构（零明文凭据）**：
  ```json
  {
    "version": 1,
    "activeBindings": {
      "<realpath(CODEX_HOME)>": {
        "accountKey": "acct_8f3a1c2d...",
        "boundAt": "2026-11-27T14:00:00.000Z",
        "generation": 4
      }
    },
    "accounts": [
      {
        "accountKey": "acct_8f3a1c2d...",
        "accountRef": "<hmac-sha256(secret, codexAccountId)>",
        "alias": "主力Pro",
        "emailMasked": "s***@example.com",
        "plan": "pro",
        "authSha256": "<sha256 of archived auth.json>",
        "generation": 4,
        "addedAt": "2026-11-27T12:00:00.000Z",
        "lastWriteBackAt": "2026-11-27T14:00:00.000Z",
        "status": "ready"
      }
    ]
  }
  ```
  - **账号唯一键 `accountKey`**：优先取 `account/rateLimits/read` 返回的 `accountId`（或 `account/read` 的 `userId` + workspace）经 HMAC-SHA256 派生的稳定不透明 ID；不把原始邮箱或 `accountId` 明文暴露在日志和文件名中。
  - **独占约束（C32 #2）**：`activeBindings` 保证同一 `accountKey` 在同一时刻最多只出现在一个 `CODEX_HOME` 的绑定中；试图把已绑定到 `CODEX_HOME_A` 的账号切入 `CODEX_HOME_B` 时，必须先解除/写回 `CODEX_HOME_A` 或直接拒绝。

### 4.2 原子切换状态机（Write-back-before-swap，防 `refresh_token_reused`）

```mermaid
flowchart TD
    A["1. 获取跨进程锁: vault + target CODEX_HOME + refresh-codex"] --> B["2. 检查外部非Loom codex进程(若为~/.codex默认拒绝)"]
    B --> C["3. 排空绑定该CODEX_HOME的所有Loom会话(等待idle后close/stop)"]
    C --> D["4. 写入 switch-journal.json (phase=writeback, from=A, to=B)"]
    D --> E["5. 原子写回: 读 live auth.json -> 写入 accounts/A/auth.json.tmp -> fsync -> rename -> dir fsync"]
    E --> F["6. 校验账号A sha256 与 generation++ 落盘; journal phase=swap"]
    F --> G["7. 原子换入: 读 accounts/B/auth.json -> 写入 live auth.json.tmp -> fsync -> rename -> dir fsync"]
    G --> H["8. 更新 vault.json activeBindings -> B; 删除 switch-journal.json"]
    H --> I["9. 释放锁; 按需重启原会话并 thread/resume 原 threadId"]
```

- **崩溃恢复规则（绝不回滚旧 `refresh_token`）**：
  - 每次加锁后若发现残留 `switch-journal.json`：
    - 若 `phase === "writeback"`：live `auth.json` 仍属账号 A 且可能已刷新，继续完成 A 的写回并清理 journal，**不覆盖 live**。
    - 若 `phase === "swap"`：检查 live `auth.json` 的 `sha256`：若匹配 B 说明换入已成功，补齐 `vault.json` 绑定；若匹配 A 说明换入未发生，保持绑定 A 并清理 journal；若两者均不匹配（极少数外部刷新），将 live 视为权威现行副本并标为 `needs-reconcile`，**绝不用旧存档覆盖 live**。
- **与 `loom accounts --refresh` 的并发互斥**：
  - `refreshAccounts` 刷新 Codex 时必须获取 `refresh-codex` 锁（Goal 4 已有）；切换流程同时获取 `refresh-codex` 锁与 `vault` 锁（按固定字典序加锁防死锁），确保刷新与切换严格串行。

### 4.3 同 Cell 多 Worker 共享 `CODEX_HOME` 的排空与批量 Resume 协调

在同 cell（C15）场景下，若多个 headless Codex worker 共享同一 `CODEX_HOME`：
1. **排空期（Draining）**：`loomd` 将目标 `CODEX_HOME` 标记为 `switching`，暂停向该槽位派发新回合（新消息入队等待，不报错）。
2. **等待空闲**：对每个绑定该 `CODEX_HOME` 的运行中会话：
   - **Headless OAR（`session-host.mjs`）**：等待当前回合结束（或达到配置超时如 120s），调用已有 `close({ idleStream })` 原子确认空闲并优雅关闭 `app-server`，保留 `row.sessionId` 与 `ended.json`。
   - **Headless 原生管道（`codex-holder.mjs`）**：等待 `!state.active && !state.pendingPrompt`，调用 `retire('account-switch')` 优雅停止 `app-server` 并保留 `row.sessionId`。
   - **TUI 会话**：若用户显式要求连带切换，提示或等待当前回合空闲后退出并以 `codex resume <sessionId>` 重拉；默认在排空阶段若检测到活跃 TUI 占锁则提示冲突（避免静默打断人工终端）。
3. **执行原子换盘**（§4.2 步骤 4–8，耗时 < 50ms）。
4. **批量恢复**：按原会话列表重新拉起 `app-server` 并调用 `thread/resume`（原 `row.sessionId`），确认 `initialize` → `initialized` → `thread/resume` 成功后解除 `switching` 标记，放行排队消息。
5. **取消与超时**：若等待空闲超时，取消本次切换并解除 `switching`，**不强杀进行中的模型回合**（除非用户显式传入 `--interrupt` 先发 `turn/interrupt`）。

### 4.4 CLI 与模块边界（与 Goal 4 零重复造轮子）

| 子命令 | 行为与约束 |
|---|---|
| `loom accounts add codex [--alias <name>]` | 在隔离临时 `CODEX_HOME` 中拉起**官方** `codex login`（或 `--device-auth`），登录成功后通过 `readCodex` 读取打码邮箱、`accountId`、`plan`，将 `auth.json` 原子归档至 `codex-vault/accounts/<accountKey>/auth.json`（`0600`），销毁临时目录。**绝不自造 OAuth client**。 |
| `loom accounts list`（复用 Goal 4 `loom accounts`） | 在现有 `buildAccountsView` 中展示已存档的 Codex 账号列表（别名、打码邮箱、套餐、各窗口额度、当前 `使用中` 标记），不暴露任何凭据或路径。 |
| `loom accounts remove codex <alias\|accountKey>` | 持锁校验该账号未被任何活跃 `CODEX_HOME` 绑定（若绑定中须先切走或 `--force`），安全删除存档与索引条目。 |
| `loom accounts switch codex <alias\|accountKey\|next> [--wait\|--interrupt]` | 执行 §4.2 原子切换与 §4.3 排空/恢复；`next` 复用 `lib/cell/scheduler.mjs` 的 `selectAccount` 逻辑选出剩余额度最高且未触阈值的下一个同模型 Codex 账号。 |

- **额度触发自动切换（步骤 3，默认关闭）**：
  - 配置项沿用 `policy.json`：`accounts.autoSwitch.codex`（默认 `false`，严格遵循 C10）+ 复用 `accounts.scheduling.maxUsedPercent`（默认 85%）与 `nearResetMs`。
  - 触发源：被动采集到 `codex-rollout` / `codex-app-server-push` 的 `used_percent > maxUsedPercent` 或 `quota-wait` 实时事件时，在**当前回合结束后（空闲边界）**自动触发 `switch codex next`，仅同模型换 Codex 账号（C5），并写入脱敏通知（含打码原/新账号、原因与时间戳）。
- **模块边界**：
  - 新增 `daemon/codex-vault.mjs`（存档管理、元数据读写、原子 write-back-before-swap、崩溃恢复）与 `daemon/codex-switch.mjs`（会话排空、锁协调、批量 `thread/resume`）。
  - 直接复用 `daemon/account-refresh/lock.mjs`（锁）、`daemon/account-refresh/process.mjs`（`readCodex`）、`lib/accounts/view.mjs`（视图）、`lib/cell/scheduler.mjs`（候选评分）。
  - **零触碰**：Claude 仍只经 CCP、Loom 不碰 Claude 凭据；agy 另议。

---

## 5. 待用户 / Super 确认的关键设计决策

| # | 决策项 | 备选方案 | 推荐方案与理由 |
|---|---|---|---|
| **D1** | **默认目标 `CODEX_HOME` 策略** | A. 直接管理并热切换用户的 `~/.codex/auth.json`（与用户日常终端/Desktop 同步）；<br>B. Loom 使用独立托管目录 `~/.loom/codex-home/`，不改 `~/.codex`；<br>C. 默认采用 B（隔离防外部并发刷新），提供 `--target-home ~/.codex` 可选。 | **推荐 A（带外部进程检测守卫）或 C，需用户拍板**：若用户希望 `loom accounts switch codex` 同时切换自己本机的 Codex 体验则选 A（必须加外部 `codex` 进程检测防 `refresh_token_reused`）；若仅限 Loom 托管 worker/会话且追求零外部竞争则选 C。 |
| **D2** | **非活跃存档账号的额度刷新策略** | A. `loom accounts --refresh` 仅刷新当前活跃 `CODEX_HOME`，非活跃存档保留切走前最后一次观测值（标陈旧时间）；<br>B. 允许按需刷新非活跃存档，但必须在独占锁下把运行后可能轮换的 `auth.json` 原子写回存档。 | **推荐阶段 2 先做 A，阶段 3 视需要补 B**：A 彻底消除后台刷新烧毁存档 `refresh_token` 的风险；切走前本身刚有新鲜观测，且额度重置时间已知，足够支撑 `switch next` 排序。 |
| **D3** | **切换时遇到运行中 TUI 会话的处理** | A. 默认仅排空并自动 `thread/resume` Headless 会话；若同 `CODEX_HOME` 存在活跃 TUI 则拒绝并提示用户先退出 TUI；<br>B. 自动发退出信号给 TUI 并在换号后重拉 `codex resume`。 | **推荐 A**：TUI 通常有人工交互或未提交输入，强行退出重拉体验突兀且容易竞态；Headless worker 全自动排空 + `thread/resume` 最稳健。 |
| **D4** | **Vault 存档路径与权限模型** | A. `~/.loom/codex-vault/`（`0700` 目录 + `0600` 文件）；<br>B. macOS Keychain 存 `auth.json` 密文，索引放 `~/.loom/codex-vault/vault.json`。 | **推荐阶段 2 采用 A（符合 C32“0600 专用目录或钥匙串”），接口层预留存储后端抽象**：A 跨平台、无 macOS Keychain 弹窗阻塞 headless daemon、易于原子 `rename` + `fsync`；后续可平滑增加 Keychain 后端。 |

---

## 6. 步骤 2–4 拆卡建议

1. **CODEX-SWITCH-2-VAULT（凭证库 + 原子切换引擎 + CLI 基础命令）**
   - 实现 `daemon/codex-vault.mjs`：目录/权限守卫（`0700`/`0600`）、`vault.json` 索引、复用 Goal 4 `lock.mjs` 的跨进程锁、Write-back-before-swap 状态机与 `switch-journal.json` 崩溃恢复。
   - 实现 `loom accounts add codex`（官方 `codex login` 隔离登录归档）、`remove codex`、`switch codex <id|next>`（无活跃会话时的冷/热切换基础路径）及 Goal 4 `buildAccountsView` 只读接入。
   - 单测覆盖：token 轮换后写回不丢新值、模拟中途崩溃绝不回滚旧 token、重复绑定独占拒绝、日志/视图/git 零凭据泄漏。
2. **CODEX-SWITCH-3-HOTSWAP（运行中会话排空 + 重启 `app-server` + `thread/resume`）**
   - 实现 `daemon/codex-switch.mjs`：对接 `daemon/sessions.mjs`、`session-host.mjs`（OAR）与 `codex-holder.mjs` / `codex-pipe-session.mjs`，实现同 `CODEX_HOME` 多 worker 排空、空闲等待/超时取消、换盘、批量重启 `app-server` 并 `thread/resume` 原 `threadId`。
   - 集成测试（fake `app-server` + 真实隔离临时目录）：验证切换前后 `threadId` 与 `sessions/` rollout 文件路径完全一致、进行中回合不被截断、外部进程冲突保护生效。
3. **CODEX-SWITCH-4-AUTOSWITCH（额度触发自动切换，默认关闭）**
   - 复用 `cli/policy.mjs` 与 `lib/cell/scheduler.mjs`（同模型优先剩余额度），接入被动 `rate_limits` / `quota-wait` 观测，在回合空闲边界自动触发 `codex-switch`（C10 默认关闭、C5 只换 Codex 账号不换模型），补齐脱敏通知与防抖冷却（防乒乓切换）。
