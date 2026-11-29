# Goal 6 · Antigravity CLI 账号、登录存储与额度调研

2026-11-29 · GOAL6-AGY-RESEARCH-R2 · C36、C40、C48③

## 给 Super 的五条摘要

- Magpie 已退役内置 `antigravity` 订阅并停止向新用户提供旧直连插件。新登录交给市场中的 `@magpie-community/opencode-agy-cli-auth`，由本机 `agy` 执行 ACP 请求和额度查询。宿主源码记录插件自 0.1.140 移除令牌直查额度。
- cc-switch 为官方账号保存本地凭据副本，用户切号时写回一个共享系统存储槽。它能按账号直查套餐和额度，运行中的 `agy` 仍可能持有并回写旧登录。第三方 Gemini API Key 卡的目录隔离是另一条路径。
- macOS 默认 Keychain、默认应用目录的文件回退、指定应用目录的文件回退可以指向三个登录态。建议先用受管会话做被动观测，再由 Super 决定是否对一个 Loom 登录目录验证并启用版本固定的强制文件模式。
- 额度和套餐优先取当前受管会话的 statusline。匿名 `/usage` 只作已验证存储上的显式后备，发现计费迹象就锁停自动刷新。基线解析器还需适配 Google 公开的对象型 `quota`，其中 `plan_tier` 可缺省，公开文档还列有本轮未实机核验的 `email`。
- Mac 同一系统用户维持一个原生登录，暂缓热切号。若确有并行隔离需求，先评估 Linux cell 各自原生登录与重启恢复。内部 Code Assist 接口和第三方凭据复制仅作生态证据。

## 证据版本与边界

| 引用 | 版本和路径 |
| --- | --- |
| M | `/Users/sun/Code/research/ref-src/magpie` · `yetone/magpie@3b7a657e73025373ab5d6e85a2ea4a6fbc178458` |
| C | `/Users/sun/Code/research/ref-src/cc-switch` · `farion1231/cc-switch@3a400d533c06d0de9f53e1104e810ab4c26d58a3` |
| P27 | `pilot-cell@304a5c000b9573f280a25b02f4398cbe057d6fc0:docs/research/2026-11-27-agy-account-research.md` |
| P28 | `78130526384b26aa35a7d8abaf31d39af787c7b4:docs/research/2026-11-28-agy-usage-stale.md` |
| L | 本工作树的派工基线 `78130526384b26aa35a7d8abaf31d39af787c7b4` |

参考仓仅按静态数据读取。运行时结论来自既有 1.5.18 证据和署名的上游报告。本轮未打开真实凭据、配置或用户日志，未运行 `agy`、登录、退出、查询额度或变更会话。市场包在独立仓库，宿主锁定版本以 M 为准。下文标注的市场 `main` 源码是补充观察，具体实现不能回溯归给 0.1.145。

## Magpie

| 机制 | 行为与证据 |
| --- | --- |
| 内置订阅 | 内置 Google OAuth 原在 Magpie 的 `logins.json` 保存、更新凭据，按账号走 `loadCodeAssist`、`fetchAvailableModels` 和 `retrieveUserQuotaSummary`。`antigravity` 已标为退役，`googleLogins` 为该 provider 返回空，测试有临时重新启用开关。M `internal/provider/logins.go:208`、`internal/provider/google.go:214–245,616–629,1043–1104,1310–1385`、`internal/provider/migrate.go:290–342`。 |
| 旧市场插件 | `@magpie-community/opencode-antigravity-auth` 的 provider ID 仍为 `antigravity`。Magpie 维护者记载 Google 会暂停以 Antigravity 客户端身份直接访问 Code Assist 的账号。已有安装可保留，新安装默认拒绝并指向 `agy-cli`。M `internal/plugin/withdrawn.go:27–33,65–79`、`docs/subsystems/provider-plugins.md:18–31`。 |
| 当前市场入口 | `magpie accounts add antigravity` 在缺包时安装 `@magpie-community/opencode-agy-cli-auth`，随后对 `agy-cli` 调用插件登录。`MoveToAgy` 检查插件的导入能力，最低 0.1.145，按需安装本机 CLI 并提交旧账号给插件校验，保留原存档。M `internal/cli/accounts_cli.go:485–524`、`internal/provider/agy_move.go:17–47,58–103,162–206`。 |
| 宿主接口 | 插件登录状态以 OpenCode auth 结构保存在 Magpie 设置目录的 `plugin-auth.json`，键为 provider ID 或 `id#slot`。`auth.import(texts, { signal })` 返回逐条登录结果。`auth.usage(getAuth, provider)` 是 Magpie 扩展，可返回 `plan`、`user` 和限额窗口，宿主按账号键调用并归一化。M `internal/plugin/store.go:145`、`internal/plugin/providers.go:286,1276–1328`、`internal/plugin/host.js:2959–2968,3395–3413`、`internal/provider/plugin_usage.go:94–131`。 |
| 自带的 CLI 接线 | `internal/agent/agy.go` 的 `agy` 属于本地 Agent 接线，启动时可带 `magpie-settings.json`、Gemini API Key、网关地址和模型。该入口与市场 provider 的 Google 登录属于不同层次。M `internal/agent/agy.go:74–99`；[Magpie Antigravity 文档](https://usemagpie.ai/docs/antigravity)。 |

市场包用 `agy acp`，以账号上下文分派请求、模型枚举、登录和额度探针。宿主注释确认 0.1.133 起迁移账号各用一个 agy home，请求不会跨账号续用同一 `agy`。市场源码的附加账户目录是 `${XDG_STATE_HOME:-$HOME/.local/state}/magpie-agy-bridge/accounts/<id>`，插件通过 `metadata.agyHome` 选目录，文件存储位于该 home 下的 `.gemini/antigravity-cli/antigravity-oauth-token`。正常登录交由原生 CLI，市场源码也有读取原生登录状态、备份当前登录及将旧凭据导入私有文件的分支。以独立 home 和 SSH 探测取得文件回退会随 CLI 版本变化，不能从插件注释推导 1.5.18 解锁 Keychain 时也必然隔离。M `internal/provider/agy_move.go:17–47`。[市场登记](https://github.com/magpie-community/plugins/blob/main/registry.json) · [登录和会话文档](https://github.com/magpie-community/plugins/blob/main/packages/agy-cli/README.en.md) · [account.mjs](https://github.com/magpie-community/plugins/blob/main/packages/agy-cli/account.mjs) · [signin.mjs](https://github.com/magpie-community/plugins/blob/main/packages/agy-cli/signin.mjs) · [index.mjs](https://github.com/magpie-community/plugins/blob/main/packages/agy-cli/index.mjs)

M 记录 0.1.140 起以 `agy -p /usage` 取配额，取消使用存储令牌直接请求 Google 配额端点。市场 `main` 的 `usage.mjs` 解析组和窗口，并对特定资格错误尝试从原生 ACP 会话读取 tier、从另起的 CLI statusline 读取窗口。该后备涉及额外进程，不能当作被动观测。ACP pool 在相同账号的会话中复用进程，宿主重启后尝试 `session/resume`，失败才重放。它说明现有会话可以恢复，源码证据支持按账号选进程，没有证明一个运行中的原生 TUI 能原地改换 Google 登录。M `internal/provider/agy_move.go:27–47`。[市场用量实现](https://github.com/magpie-community/plugins/blob/main/packages/agy-cli/usage.mjs) · [市场会话生命周期](https://github.com/magpie-community/plugins/blob/main/packages/agy-cli/README.en.md)

## cc-switch

| 机制 | 行为与证据 |
| --- | --- |
| 官方账号归档 | Auth Center 管理器以应用配置目录（默认 `~/.cc-switch`）为根，`agy_accounts.json` 保存各账号完整登录副本，按 Google `sub` 区分。实时条目缺 `id_token` 时先与副本匹配，再按需请求身份或续期。未知格式的当前登录在切换前写进 `agy-login-stash.json`。文件在 Unix 通过私有原子写入设为 0600，账号副本按源码约定不参与云同步。C `src-tauri/src/lib.rs:1337`、`src-tauri/src/config.rs:314–324,476–492`、`src-tauri/src/services/agy_account/mod.rs:1–14,34–41,70–100,572–647`。 |
| 系统登录槽 | `SystemKeychain::agy()` 使用 `gemini/antigravity`，分别映射 macOS Keychain、Windows Credential Manager 和 Linux Secret Service。Linux 支持判断按编译平台，实际读取还取决于 D-Bus 和可用的 collection，后台读取不主动解锁。该实现没有把默认文件存储加入系统切换接口。C `src-tauri/src/services/agy_account/keychain.rs:14–15,121–146,333–376`、`src-tauri/src/services/agy_account/keychain/linux.rs:10–86`。 |
| 切换和重载 | `switch_to` 串行化本应用操作，先保存当前登录，再写目标到全局槽并重读校验，无需切换时直接返回。官方卡新绑定也使用同一逻辑。授权中心切换成功后检测运行中的 `agy` 并提示旧进程可能回写。Unix 的检测只按进程名 `agy`，其他平台返回 false，不能作为排空保证。C `src-tauri/src/services/agy_account/mod.rs:332–385,823–844`、`src-tauri/src/services/provider/agy_direct.rs:27–90`、`src-tauri/src/commands/agy_account.rs:12–18`、`src/components/providers/forms/hooks/useManagedAuth.ts:357–374`。 |
| 账号额度与套餐 | 指定账号用该副本的令牌，未指定先识别实时槽里的登录。对 `daily-cloudcode-pa.googleapis.com/v1internal` 先问 `loadCodeAssist` 得资格、套餐和托管项目，再问 `retrieveUserQuotaSummary` 得额度桶。套餐先看 `paidTier`，再看 `currentTier`。短期到期或 401 时续期，更新只入 CC Switch 的副本。C `src-tauri/src/commands/agy_account.rs:50–89`、`src-tauri/src/services/agy_account/mod.rs:425–569`、`src-tauri/src/services/agy_account/quota.rs:30,177–266,280–299,318–342`。 |
| CLI 后备 | 系统切换不支持，或未指定账号且实时登录无法识别时，运行 `agy --print /usage --output-format json`。清除 Gemini API Key 和自定义地址，设置超时，从成功输出归一化桶，套餐留空。显式账号的直查错误直接报告。CLI 观察无账号证明，故不按绑定账号缓存。此解析器验证 `SUCCESS` 和桶形状，未检查零模型回合或用量。C `src-tauri/src/commands/agy_account.rs:33–89`、`src-tauri/src/services/subscription_agy.rs:77–89,117–163`。 |
| API Key 卡及 Gemini CLI | 第三方 Key 卡的私有 `--gemini_dir` 在 `~/.cc-switch/agy/<供应商 ID>/`，Key 和 endpoint 通过子进程环境传入。官方卡默认使用原生目录。独立的 Gemini CLI 额度代码用自己的 Keychain 键 `gemini-cli-oauth/main-account` 或 `~/.gemini/oauth_creds.json`，并有自己的续期和额度分发。C `src-tauri/src/agy_config.rs:44–57,190–232`、`docs/agy-integration-zh.md:33–45`、`src-tauri/src/services/subscription.rs:1188–1201,1295–1317,1861–1898`。 |

`docs/agy-integration-zh.md:40` 对只切换官方模型的路径写着凭据由 agy 管理。启用 Auth Center 账号绑定时，以上专用管理器确实读写共享槽。P27 对风险判断与实现一致，但把检测写成了切前告警，当前前端证据显示检测位于成功回调中。

## 本机换号分歧与三处登录存储

| 可能命中的登录存储 | 证据和含义 |
| --- | --- |
| macOS Keychain · `gemini/antigravity` | P27:36–49 记载宿主只读元数据。P27:53–63 说明默认模式下改应用数据目录、`HOME` 或 `--gemini_dir` 不能改系统键。P28:74–84 记录 1.5.18 内置发布说明与符号。Google 公开发行说明同样记载 macOS SSH 可复用解锁的 Keychain，锁定时回退文件。[Google Antigravity CLI 发行说明](https://github.com/google-antigravity/antigravity-cli/releases) |
| 默认文件 · `~/.gemini/antigravity-cli/antigravity-oauth-token` | P28:76–102 记录候选文件名和元数据，取证时真实 HOME 的默认文件未见，因此没有证实 hc 实际用了它。不同 HOME 也可有各自的默认路径。Linux 缺少 D-Bus 的容器曾出现默认路径登录成功、桥接改目录后读不到登录的回归。 |
| 指定目录文件 · `$ANTIGRAVITY_APP_DATA_DIR/antigravity-oauth-token` | P28:76–84,117–141 将 `ANTIGRAVITY_APP_DATA_DIR` 与 `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1` 作为固定存储候选。前者选应用数据路径，后者是 1.5.18 二进制线索及 T3 Code 对 1.5.16 ACP 的验证。指定目录中有设置或会话文件只说明状态所在，单靠目录不足以判断认证后端。 |

以上是三个可能位置。两个文件位置属于同一种后端，也没有证据表明每次启动会顺序尝试三处。C46/C47 与 P28:18–22,107–115 的观测是 GUI 和重新登录的受管 TUI 用上新号，hc 与裸 `-p` 仍显示旧的 0% 周额度。优先假设是启动环境的 Keychain 可达性、目录或版本不同。残留 language server/ACP 进程缓存和旧登录续期写回也能解释同一症状，当前证据无法选定其一。另一个项目也曾出现运行时已用 B、额度探针仍使用 A 的旧文件，后来移除了内部接口额度读取。[Magpie 容器回归与维护者回复](https://github.com/magpie-community/plugins/issues/1165) · [T3 Code 文件存储验证](https://github.com/pingdotgg/t3code/pull/41982) · [T3 Code 旧账号问题](https://github.com/pingdotgg/t3code/issues/34381)

L `daemon/tui.mjs:52–70`、`daemon/oar.mjs:52–66,125–140` 和 `daemon/worker-environment.mjs:60–103` 分别注入目录、保留 macOS 原生 HOME 并在启动合并账户配置。刷新器的 `daemon/account-refresh.mjs:13–22,58–68` 白名单没有强制文件变量，有显式 `configDir` 时把同一个值赋给 `ANTIGRAVITY_APP_DATA_DIR`、`GEMINI_HOME`。两者语义不同，前者指应用数据目录，后者参与默认路径推导。macOS 原生 Worker 的 Seatbelt 只授权选定状态子目录和指定 helper，文件模式下 CLI 能否原生续期写回需要单独验证。L `daemon/worker-environment.mjs:98–137,204–227`。

## Loom 额度与套餐决策

1. **优先采集受管会话 statusline。** 只采用当前认证世代、可信会话绑定内的观测，记录来源、观察时间、重置时间、版本及脱敏账号引用。P27:75–91、P28:12–14 及 L `adapters/accounts/passive.test.mjs:11,161–176` 记录 1.5.18 的观察字段和 fixture。L `adapters/accounts/passive.mjs:42–64,156–182` 支持 `quotas[]` 或单项/数组 `quota`，要求四种已知桶 ID 和 `used_percentage`。`adapters/accounts/statusline.mjs:60–84` 绑定本地会话和 generation。Google 公开文档另有按桶 ID 映射的 `quota` 对象、`remaining_fraction`、可选 `plan_tier` 和 `email`。基线不能解析该对象形状，也没有消费邮箱，四桶约束会拒绝额外的 Argon 桶。未来核验实际支持版本后加兼容映射，缺失套餐保持未知，账号展示仍可用人工别名。若以后需要自动区分账号，可先验证该版本是否上报邮箱，再考虑在进程内派生脱敏引用，避免持久化原始 payload 和邮箱。[Google statusline JSON 契约](https://antigravity.google/docs/cli/statusline/#available-json-fields)
2. **`/usage` 仅作显式后备。** 默认被动读，空闲时展示带时间的最后可信观察或未知。只有没有新鲜会话观测且同一登录配置、原生后端和 CLI 版本已验证时，才允许一次显式探针。返回成功的命令名、窗口形状与零模型指标必须通过校验。Google CLI 设置 `disableSlashCommands` 或同义 flag 会让 headless 把斜杠命令发给模型，应在启动前确认使用的设置不启用它。L `daemon/account-refresh/providers.mjs:141–170` 目前只检查零回合和总 token，失败作为形状拒绝。C44② 的上线要求还应检查已知计费指标的非零值（回合、token、费用、API 耗时），发现即单独分因、持久锁停该 provider 的自动刷新并只通知一次，授权前保持停用。缺少关键零回合证据时只报未知。普通失败按 C44 首次至少 15 分钟、指数退避到小时级，且自动刷新默认关闭，一个已授权刷新者负责同一登录。P27:69–82、P28:24–30。[Google CLI settings](https://antigravity.google/docs/cli-settings) · [Google /usage](https://antigravity.google/docs/cli/commands/usage)
3. **身份和时效先于读数。** `/usage` 的 `account_ref` 若来自 Loom 配置，仅是调用目标的标签。L `daemon/account-refresh.mjs:93–112` 与 `daemon/accounts.mjs:44–50,131–149,312–338` 已按归属及窗口合并并在同周期优先新鲜被动值，仍需要明确的错配判定。按存储配置、认证世代、同一桶和重置周期比对，新会话仍可用而后备为 0% 剩余、后备重置更早、同一个过期桶重复出现，或多个会话使无身份读数无法归属时，标记 `stale-or-mismatched-account`，保留可信被动值。0% 剩余等于 100% 已用，单次零值也可能是真实耗尽，禁止独立当作错配证据。登录世代变更后隔离旧观察，禁止把旧套餐补到新世代。P28:32–45。
4. **内部 API 作为生态参考。** cc-switch 的直接调用可以同时返回套餐和额度，依赖读取并处理 OAuth 凭据，接口也未作为公开额度契约。Google 附加条款将第三方 OAuth 访问列为违约示例，可能暂停或终止服务。T3 Code 维护者记录官方支持外部客户端使用 ACP，并移除了内部额度读取。可跟踪官方 ACP 是否公开额度及身份字段，现阶段仅将 Magpie 的 ACP tier 分支视作待验证线索。P27:77–91。[Google Antigravity 附加条款 §6](https://www.antigravity.google/terms) · [T3 Code 移除内部接口](https://github.com/pingdotgg/t3code/pull/43026)

## Super 待裁决

| 决策 | 建议 | 代价和验收条件 |
| --- | --- | --- |
| 现在如何固定登录 | **Mac 先选一个原生登录和被动观测。** 登录只在选定的受管 TUI 原生完成，在匹配的系统用户和 Keychain 会话条件下启动相关运行时。若条件不一致，额度保持未知并显示来源，而非用不同环境的 CLI 补值。 | Keychain 方案只能约束启动条件，无法跨 GUI、hc 和后台保证永远解锁。成本最低，适合先恢复可信展示。 |
| 是否引入确定的单文件存储 | **如需后台与 TUI 一致，再验证一个私有绝对目录。** 由同一配置向原生登录 TUI、ACP/Worker、探针下发 `ANTIGRAVITY_APP_DATA_DIR` 与 `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1`，按需明确兼容版 `GEMINI_HOME` 的父级语义。仅由原生 CLI 登录和续期。 | 固定并验证实际 CLI 版本。隔离环境拿到非敏感存储决策证据，验证空目录会要求登录、重启后仍命中同一存储、受管 TUI 与 ACP 一致、原生续期可写。若条件不足，停用该配置的探针。不得迁移现有 Keychain/文件凭据或放宽 Worker 工具读权限。P28:117–141 与 T3 Code 的 1.5.16 ACP 实证仍不足以证明本机 1.5.18 三入口都一致。 |
| 是否研究跨账号 | **暂缓 Mac 热切号和自动轮换。** 如有明确并行工作需求，优先研究一个隔离 Linux cell 对应一个原生登录，由用户切换任务归属。 | 每个 cell 的存储卷、HOME 和 Secret Service 会话应独立，验证跨 cell 生命周期与重启恢复。容器隔离解决本地存储碰撞，服务端适用条款仍需确认。单存储有人工换号需求时先排空旧账号运行时，经原生登录开启新世代，再验证会话和窗口。此选择不预设 cell 拓扑，见 C45。 |

## 派工核验与提交状态

- 派工分支 `research/agy-usage-stale`、基线 `78130526384b26aa35a7d8abaf31d39af787c7b4` 和初始干净工作树由 Git 核验。`.project/rulings.md` 为项目仓 Git 忽略文件，首检 SHA-256 与派工记录 `ac53bbfa4d8fe40db84aef8ac79f8b6838769f7238e96edc8446e269f10303d2` 一致。提交前复核 SHA-256 为 `837f97289d314aa3ea43618422f4927af305991e652b632a396a3f5253703873`，本报告涉及的 C36、C40、C43–C48 裁决仍适用。
- `"$LOOM_BIN" worker-check` 返回 `connect EPERM /Users/sun/Code/loom-pilot-cell/.project/loomd.sock`，依派工约定改用上述核验。
- `git switch -c research/goal6-agy-report 78130526384b26aa35a7d8abaf31d39af787c7b4` 返回 `fatal: cannot lock ref 'refs/heads/research/goal6-agy-report': Unable to create '/Users/sun/Code/repos/loom_new/.git/refs/heads/research/goal6-agy-report.lock': Operation not permitted`。按后续派工指令，报告提交到当前分支 `research/agy-usage-stale`。
