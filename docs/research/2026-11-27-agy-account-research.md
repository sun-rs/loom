# Antigravity CLI (`agy`) 凭证存放、官方额度与切号/原地重载只读调研（2026-11-27）

> **任务卡**：`AGY-ACCT-1-RESEARCH`（对齐 C34 #6、C12、C15、C26）  
> **调研范围与红线**：纯只读调研；未读取任何凭据/令牌/Cookie/钥匙串密文（仅执行无 `-w/-g/-d` 的 Keychain 元数据查询）；未修改任何 `agy` 配置或登录态；零模型请求；未触碰 Claude/CCP 及无关项目目录；`/Users/sun/Code/research/ref-src/*` 按 C36 仅作被动只读数据查阅。  
> **实证基线**：本机 `agy 1.5.18`（`/Users/sun/.local/bin/agy`，Go 原生二进制，228 MB）、macOS 26.6.2（`arm64`）、仓库既有证据（`docs/research/2026-11-26-account-status.md`、`docs/research/2026-11-27-cell-isolation.md`、`tasks/CELL-ISO-1/T0-RESULT.md`、`tasks/CELL-ACCT-4/LIVE-RESULT.md`、`merge/goal4-accounts-v2:docs/ACCOUNTS-SCHEMA.md`）、参考仓只读源码（`cc-switch`、`magpie`）及公开 Google Antigravity ToS 资料。

---

## 执行摘要（TL;DR）

| 调研维度 | 核心结论 |
| --- | --- |
| **凭证存放与多账号隔离** | 默认模式下，官方 OAuth 凭证**不在 `~/.gemini/` 文件中**，而是通过 `zalando/go-keyring` 存于系统钥匙串的**固定全局键名**：macOS `login.keychain-db` 中 `class="genp"`、`service="gemini"`、`account="antigravity"`（本机元数据已实证）。`--gemini_dir` / `ANTIGRAVITY_GEMINI_DIR` / `HOME` 仅隔离配置与会话，**不改变 Keychain 键名**；单 macOS UID 默认强绑定单一账号。二进制内虽存在未公开的 `AGY_CLI_FORCE_FILE_TOKEN_STORAGE` 与 `cliFileTokenStorage` 文件回退机制（主要用于无 Secret Service 的 Linux/容器环境），但未文档化且无法规避同机遥测关联风险。 |
| **官方额度、身份与套餐获取** | **B 类（CLI 自持令牌、零模型回合）**：仅 `agy -p "/usage" --output-format json` 可用，返回最多 5 个真实配额桶，但**完全不含账号邮箱/标识，也不含套餐字段**；`agy 1.5.18` 全部 38 个内置斜杠命令与子命令均**无**类似 `claude auth status --json` 或 `codex account/read` 的只读身份接口。<br>**A 类（被动观测）**：受管会话的自定义 `statusline` 载荷**包含 `plan_tier`**（如 `google_ai_ultra`）与 `quotas[]`，但**仍不含邮箱**。<br>**C 类（读令牌直调后端）**：`cc-switch` 读 Keychain 调 `daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist` + `retrieveUserQuotaSummary` 可拿套餐与额度，但违反 Loom 不读凭据红线，且连 Magpie 的 `agy-cli` 插件（`0.1.140`）都已主动放弃直调、回退到 `agy -p /usage` 以规避 Google 封号。 |
| **切号与原地重载** | **无官方切号命令**（仅 TUI `/logout` 与 `agy acp --login`）。替换 Keychain 条目**无法**让运行中的 `agy` TUI/headless 会话原地重载；更糟的是，旧进程在内存中持有原账号，续期时（`refreshAndSaveStoredToken`）会**把旧账号回写覆盖到全局 Keychain**。Google OAuth 一般不轮换 refresh token（无 Codex 式 `refresh_token_reused` 并发吊销问题），但**Google ToS 明文禁止第三方提取凭据与自动账号轮换**，风控触发即 403 永久封禁。 |
| **C15 架构建议** | **Mac 单机（单 UID）**：严格坚持 **1 Mac / 1 OS 用户 = 1 个 agy 账号**，不做 Keychain 热切号与自动轮换；套餐通过 Loom 会话 `statusline` 被动补齐，账号名由 `.project/policy.json` 的 `accounts.aliases` 标注。<br>**Linux 容器 cell（x86）**：每容器独立文件系统与 `installation_id`、无共享 macOS Keychain，可支持**一容器一账号原地独立登录**，但同样不做跨号自动轮换池，切号须重启容器内 `agy` 进程。 |

---

## 1. agy 登录凭证存放方式与多账号隔离判定

### 1.1 配置目录文件布局（本机只读结构核验）

本机 `/Users/sun/.gemini/` 下存在 3 个核心目录（仅列路径与元数据，未读任何敏感内容）：

- **`~/.gemini/antigravity-cli/`**（CLI 应用数据目录）：
  - `settings.json`（模型显示名、主题、受信工作区、statusline 配置等；**不含官方 OAuth 令牌，也不含第三方 API Key**）
  - `installation_id`（36 字节 UUID，单机安装指纹）
  - `jetski_state.pbtxt`、`jetbox_summaries_proto.pb`
  - `conversation_summaries.db`（含 `-shm` / `-wal`）、`conversations/`、`brain/`（会话与转录日志 `transcript_full.jsonl`）
  - `log/`、`cache/`、`daemon/`、`mcp/`、`plugin_data/`、`presence/`、`builtin/`、`updater/`
- **`~/.gemini/config/`**（与 Antigravity IDE / 桌面版共享的全局定制目录）：`mcp_config.json`、`skills/`、`plugins/` 等。
- **`~/.gemini/antigravity/`**：Antigravity IDE 独立数据目录（本机不存在）。
- **与 Gemini CLI 的区别**：`~/.gemini/oauth_creds.json` 属于 Gemini CLI，`agy` 官方登录**不读写**该文件（经 `agy 1.5.18` 二进制零命中 `oauth_creds` 及 `cc-switch` `keychain.rs:15` 交叉证实）。

### 1.2 系统钥匙串条目名与跨平台存储结构

1. **本机 macOS Keychain 元数据实证**（执行只读命令 `/usr/bin/security find-generic-password -s gemini -a antigravity`，严格无 `-w/-g/-d`，未触碰密文）：
   - 钥匙串路径：`/Users/sun/Library/Keychains/login.keychain-db`
   - 条目类型：`class: "genp"`（Generic Password）
   - **固定键名**：`svce = "gemini"`、`acct = "antigravity"`
   - 元数据时间戳：`cdat = 2026-11-24T20:55:21Z`、`mdat = 2026-11-27T14:44:56Z`（与本机活跃 `agy` 会话续期时间一致）
2. **底层实现与编码格式**（由 `agy 1.5.18` Go 符号表 + `cc-switch` `src-tauri/src/services/agy_account/keychain.rs` 交叉证实）：
   - `agy` 内置 `github.com/zalando/go-keyring`（符号 `keyring.macOSXKeychain.{Get,Set,Delete,DeleteAll}` 与 `keyring.fallbackServiceProvider.*`）。
   - **macOS**：`go-keyring` 调用 `/usr/bin/security` 读写 `login.keychain-db`，值前缀为 `go-keyring-base64:` + Base64 编码的 JSON。
   - **Windows**：Credential Manager 普通凭据，目标名 `gemini:antigravity`、用户名 `antigravity`，值为裸 UTF-8 JSON（受 Windows 2560 字节上限约束）。
   - **Linux**：D-Bus Secret Service（`/org/freedesktop/secrets/collection/login` 或默认 collection），按属性 `service="gemini"`、`username="antigravity"` 匹配，值为裸 UTF-8 JSON。
   - **非敏感 Schema 结构**（据 `cc-switch` `keychain.rs:6,10` 与 `agy 1.5.18` `codeassistclient.StoredToken` struct tags）：
     `{ token: { access_token, token_type, refresh_token, expiry, expires_in }, auth_method, id_token_email }`（`agy 1.5` 起不再写入完整 JWT `id_token`，改写 `id_token_email`）。

### 1.3 环境变量、CLI Flag 与多账号隔离判定（对照 C12/C15）

从 `agy 1.5.18` 二进制符号与 `cc-switch` / `magpie` 源码核实以下控制面：

| 机制 / 变量 | 实际作用 | 能否隔离 macOS Keychain 官方登录？ |
| --- | --- | --- |
| `--gemini_dir` / `--gemini-dir` / `ANTIGRAVITY_GEMINI_DIR` | 切换 `.gemini` 根目录（`settings.json`、会话、缓存）；`cc-switch` 用于第三方 API Key 卡隔离 | **不能**。官方登录仍读写固定 Keychain `("gemini", "antigravity")`。 |
| `--app-data-dir` / `ANTIGRAVITY_APP_DATA_DIR` / `HOME` | 切换 `antigravity-cli` 数据目录或用户主目录 | **不能**（默认模式）。macOS `login.keychain-db` 绑定当前 OS UID，不随 `HOME` 切换。 |
| `AGY_ACCOUNT` | **非 Google 账号切换**。二进制上下文证实其用于沙箱内插件/CLI 工具多账号前缀（如 `AGY_ACCOUNT=account-2 gh api user`） | **不能**（无关机制）。 |
| `AGY_CLI_FORCE_FILE_TOKEN_STORAGE` + `cliFileTokenStorage` / `compositeTokenStorage` | `agy 1.5.18` 内部存在 `codeassistclient.(*compositeTokenStorage)`（含 `detectEnvironment`、`isUseFileStatic`、`fileTokenStorage`）与 `auth.NewCLITokenStorage` / `auth.(*cliFileTokenStorage)`，在无系统钥匙串环境（如 headless Linux 容器）或显式强制文件存储时回退落盘 | **理论可能，但未文档化且不推荐在 Mac 上用**：本轮因零登录态修改红线未实机验证；属内部实现细节，版本升级可随时移除；且仍共享同机指纹与出口 IP，不满足 C15 防关联要求。 |

**明确判定（核实 C12/C15）**：
> 在**单 macOS 系统用户（单 UID）**下，**默认模式的 `agy` 强绑定单一全局钥匙串条目 `("gemini", "antigravity")`**，无法通过常规环境变量切换配置目录实现多账号隔离；`docs/research/2026-11-27-cell-isolation.md` 中“单 UID 下 agy 只能一个账号”的判断**完全成立**。

---

## 2. agy 官方额度/余量与账号身份/套餐获取方式

### 2.1 现有实测缺口回顾（`ACCT-4E` / `LIVE-RESULT.md`）

目标 4 宿主机实测（`tasks/CELL-ACCT-4/LIVE-RESULT.md`）显示：
- `agy -p "/usage" --output-format json` 可返回 4 组真实配额窗口（`Gemini Models` 5h/weekly、`Claude and GPT models` 5h/weekly；Pro 档还可能出现 `gemini-argon-wtu-weekly`，共最多 5 桶），且实证零模型回合（`num_turns: 0`、`usage.total_tokens: 0`）。
- 但在输出中，**`agy` 显示为 `套餐 未知（无套餐信息） · 未知（未识别账号）`**。原因不是 Loom 解析器漏取，而是 `/usage` 的 JSON 契约（`printmode.quotaJSON` / `groups[].buckets[]`）**本身就不包含邮箱、账号 ID 或套餐字段**。

### 2.2 全渠道可行性矩阵（严格区分 A / B / C 三类）

| 来源级别 | 通道 / 接口 | 令牌持有方 | 可得字段 | 缺失字段 | 耗时与前提 | Loom 合规性 |
| --- | --- | --- | --- | --- | --- | --- |
| **B 类（CLI 自持令牌只读接口）** | `agy -p "/usage" --output-format json` | `agy` CLI 自身 | `groups[].buckets[]`（`id`/`window`/`remaining_fraction`/`reset_time`；未使用桶 `1970-01-01T00:00:00Z` 归一化为 `null`） | **无邮箱/身份、无套餐** | ~7–8s（冷启 CLI + 内置 LS）；零模型回合 | **合规（现行主路）** |
| **B 类（CLI 自持令牌只读接口）** | 其他子命令 / 斜杠命令（经 `agy 1.5.18` 符号穷举） | `agy` CLI 自身 | 存在 `/credits`（`GetG1Credits`，Google One 信用点）与 `agy models`；**不存在** `/status`、`/whoami`、`/account` 或 `agy auth status` | **无邮箱/身份、无套餐** | `/credits` 未实探（零网络红线），且仅涉 G1 credits 而非订阅套餐/邮箱 | **无法补齐邮箱与套餐** |
| **A 类（被动零成本观测）** | `agy` 自定义 `statusline`（通过 `--settings` 包装透传，`store.BuildStatusLineData`） | `agy` CLI 自身 | **`plan_tier`**（如 `google_ai_ultra`）+ `quotas[]`（`id`/`display_name`/`window`/`used_percentage`/`reset_time`） | **无邮箱/身份** | 零额外请求；需至少有一次 Loom 受管会话触发 statusline 渲染 | **合规（推荐用于补齐套餐）** |
| **C 类（需持有/读令牌直调官方接口）** | 读 Keychain `("gemini","antigravity")` + 直调 `https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist` 与 `v1internal:retrieveUserQuotaSummary`（+ 可选 Google `userinfo`） | 外部宿主读取/持有 OAuth 令牌 | **账号邮箱/sub**（`id_token_email` 或 `userinfo`）、**套餐**（`paidTier` / `currentTier`）、`cloudaicompanionProject`、使用资格/锁区原因、全部配额桶 | 无（最全） | ~1s；需伪装 UA 含 `antigravity/cli/<ver>`（>=1.2.0 才返 Gemini 组），且必须打 `daily-cloudcode-pa`（`cloudcode-pa` 的 Gemini 桶数据不一致） | **不合规（违反 C26/不读凭据红线 + Google ToS 封号风险）** |

### 2.3 生态参考对比（Magpie vs cc-switch）

- **`cc-switch`**（`services/agy_account/quota.rs`、`oauth.rs`、`subscription_agy.rs`）：
  - 支持双路径：桌面端有 Keychain 权限时走 **C 类**（读 Keychain 令牌 → 必要时用 `agy` 内置 OAuth 客户端 `1071006060591-...` 刷新 → `loadCodeAssist` 拿 `paidTier`/`project` → `retrieveUserQuotaSummary` 拿桶，约 1s）；无法识别凭据或平台不支持时降级走 **B 类** `agy --print /usage --output-format json`（约 7–8s，且明确 `plan_name: None`）。
- **`magpie`**（`internal/provider/agy_move.go:37-40`）：
  - 早期内置/旧 Antigravity 插件走 C 类直调；但新插件 `@magpie-community/opencode-agy-cli-auth` 在 **`0.1.140` 明确放弃了拿存储令牌直调 Google 额度接口**，改为**一律经 `agy -p /usage` 读取**。这是一个极强的现实信号：在 Google 收紧 OAuth 客户端风控后，C 类直调已具备显著封号风险。

**阶段结论**：在 Loom 坚持“不读凭据（禁 C 类）”的边界下，**`agy` 的套餐应通过 A 类 `statusline` 被动采集补齐，而账号名（邮箱）无法通过官方只读接口自动获得，只能继续由 `.project/policy.json` 的 `accounts.aliases` 显式标注**（与 `ACCT-4L` 设计一致）。

---

## 3. agy 切账号与原地重载可行性评估

### 3.1 官方切号能力核查

经 `agy --help`、`agy acp --help` 及 `agy 1.5.18` 全部 38 个内置斜杠命令符号核查：
- **无官方切号命令**：不存在 `agy auth switch`、`agy profile` 或多账号切换子命令。
- 仅提供：TUI 内 `/logout`（登出当前账号）、`agy acp --login`（交互式浏览器登录）。

### 3.2 底层凭证替换与运行中会话“原地重载”评估

1. **运行中 `agy` TUI / headless 会话能否原地重载？—— 不能。**
   - `agy` 启动时通过 `keyringAuth.TryAuth` / `compositeTokenStorage.LoadStoredToken` 将凭据加载到进程内存的 `TokenSource` / `cloudSession`；即使外部用 `security -i`（`add-generic-password -U -s gemini -a antigravity`）原地替换了 Keychain，运行中的 `agy` 进程**不会**切换账号，必须重启新进程才生效（经 `cc-switch` `commands/agy_account.rs:12`、`services/agy_account/mod.rs:823` 真机实践证实）。
   - **反向写回污染风险（高危）**：若切换 Keychain 时仍有旧账号的 `agy` 进程在运行，旧进程内存中的 access token 过期触发 `auth.refreshAndSaveStoredToken` 时，会**将旧账号续期后的凭据写回全局 Keychain `("gemini", "antigravity")`**，直接覆盖刚切过去的新账号，导致后续新启进程全部串回旧号（这正是 `cc-switch` 专门实现 `agy_account_is_running()` 并在切号前告警用户的原因）。
2. **内存缓存、Refresh Token 轮换与并发刷新风险**：
   - **与 Codex 的本质差异**：Codex（OpenAI）采用一次性轮换（rotating）refresh token，同号并发刷新会触发 `refresh_token_reused` 导致整族令牌吊销；而 **Google OAuth 默认不轮换 refresh token**（`cc-switch` `oauth.rs:237`、`mod.rs:14` 实证：同一 refresh token 多次刷新产出的多个 access token 同时有效，不会因并发续期立即触发令牌族吊销）。
   - **但仍存在两类风险**：① 同 UID 跨账号并发/残留进程互写 Keychain（上文已述）；② **Google ToS 反滥用风控**（Google Antigravity Additional Terms of Service 明确禁止第三方工具提取/代理消费级 OAuth 凭据及通过自动化脚本轮换多账号规避配额，触发即返回 `HTTP 403 PERMISSION_DENIED` 永久停用账号，且通常仅允许 1 次申诉）。

### 3.3 结合 C15 的 Mac 单机 vs Linux 容器 Cell 路线评估

| 部署形态 | 凭证隔离能力 | 切号/重载可行性 | C15 遥测关联与 ToS 风险 | 推荐路线 |
| --- | --- | --- | --- | --- |
| **macOS 单机（单 UID = 单 cell）** | **极差**（默认共享单一 `login.keychain-db` 键 `("gemini", "antigravity")` 与 `~/.gemini/antigravity-cli/installation_id`） | 不可热重载；替换 Keychain 存在旧进程续期覆盖风险，必须先停尽全部 `agy` 进程再切 | **极高**（同机指纹 + 同出口 IP + 凭据替换 + 违反 Google ToS 自动轮换禁令） | **不做 agy 切号与多号轮换**。严格 **1 Mac（或 1 独立 OS 用户）= 1 个 agy 账号**，原生原地登录；额度耗尽时等待重置或由人手工切换任务到其他独立 cell/其他 CLI。 |
| **Linux 容器 cell（x86 Linux）** | **较好**（每容器独立根目录、`HOME`、`installation_id`；无共享 macOS Keychain，走容器内独立文件回退存储） | 仍**不可原地热重载**，但因凭据卷按容器隔离，切号（或换 cell）不会出现跨容器 Keychain 互写污染 | **中～高**（容器虽隔离本地文件与 `installation_id`，但若在同出口 IP 下对多账号做高频自动轮换，仍会触发 Google 服务端反滥用风控） | **一容器 cell = 一账号原地独立登录**，不复制 token 文件跨机分发，不做跨号自动轮换池；若确需换号，整容器停机重建后原地登录。 |

---

## 4. 已实证事实 vs 未核实边界清单

### 4.1 已实证事实（源码 / 文档 / 本机只读实测）

1. **本机 Keychain 元数据**（无 `-w/-g/-d`）：`/Users/sun/Library/Keychains/login.keychain-db` 存在 `class="genp"`、`svce="gemini"`、`acct="antigravity"` 条目，且 `mdat` 随本机 `agy` 活跃会话更新。
2. **本机 `agy 1.5.18` 目录与二进制结构**：`~/.gemini/antigravity-cli/` 无 OAuth 凭据文件；二进制内置 `zalando/go-keyring`、`codeassistclient.(*compositeTokenStorage)`、`auth.(*cliFileTokenStorage)`、`AGY_CLI_FORCE_FILE_TOKEN_STORAGE`、`store.BuildStatusLineData`（含 `plan_tier`）及全部 38 个内置斜杠命令（无 `/status`/`/whoami`/`/account`/`/login`/`/switch`）。
3. **B 类与 A 类额度契约**：`agy -p "/usage" --output-format json` 零模型回合但无账号名与套餐（`LIVE-RESULT.md`、`2026-11-26-account-status.md`）；自定义 `statusline` 含 `plan_tier` 与 `quotas[]`（`adapters/accounts/passive.mjs` 与二进制符号）。
4. **C 类直调与生态演进**：`cc-switch` 完整实现了 Keychain 读写 + `daily-cloudcode-pa` `loadCodeAssist`/`retrieveUserQuotaSummary` 路径及运行中进程写回告警；`magpie` 的 `agy-cli` 插件 `0.1.140` 已退回纯 `agy -p /usage`；Google Antigravity ToS 明文禁止第三方 OAuth 凭据代理与自动轮换。

### 4.2 尚待宿主机只读复核或刻意未测的边界

| 未核实项 | 原因（红线约束） | 如需 Super 决定补查时的最小安全动作 |
| --- | --- | --- |
| `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1` + 独立 `--gemini_dir` 在 macOS/Linux 下的实际文件落盘路径与 Keychain 脱离程度 | 严禁修改 `agy` 登录态或发起登录流 | 仅当未来要在 Linux 容器 cell 落地 `agy` 时，在隔离临时容器内测试一次，**不建议在宿主机 Mac 上测试或依赖此未公开变量**。 |
| `agy -p "/credits" --output-format json` 的实际返回结构 | 本轮零额外网络请求红线 | 仅涉及 Google One AI credits，不补齐邮箱与套餐，当前无必要补查。 |
| `authclient.(*AuthClient).syncWithStoredToken` 在外部替换 Keychain 时的精确运行时行为 | 严禁改动 Keychain | 无论其是否主动报错，运行中进程均不支持无感切换新号且存在旧进程续期回写风险，不影响“不支持热切号”的架构结论。 |
| 宿主机全量 Keychain 条目名元数据复核（确认除 `gemini`/`antigravity` 外无其他 agy 关联条目） | 本轮已精准查核 `gemini`/`antigravity`；未全量 dump | 如 Super 需二次确认无其他隐藏条目，可在宿主机执行无 `-d/-w/-g` 只读命令：<br>`/usr/bin/security find-generic-password -s gemini -a antigravity`<br>`/usr/bin/security dump-keychain \| grep -E '"(svce\|acct)"' \| grep -iE 'gemini\|antigravity'` |
