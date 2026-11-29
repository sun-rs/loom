# AGY-USAGE-STALE-1：`agy -p /usage` 换号后返回旧额度的只读调研

日期：2026-11-28  
范围：C43，只读；未读取凭据、令牌、Cookie 或钥匙串密文，未修改 `agy` 配置或登录态，未发起 `/usage` 或模型请求，未触碰 Claude/CCP。

## 基线与证据

- 任务卡要求的分支与基线已核对：`research/agy-usage-stale`，HEAD `491288257c00bdd21cfb6a3ed62f87a83a15461d`。
- 沙箱中的 `"$LOOM_BIN" worker-check` 连接 `.project/loomd.sock` 返回 `EPERM`，按任务卡属于预期。手工核验 `git branch --show-current`、`git rev-parse HEAD`、`git status --short` 及 `shasum -a 256 /Users/sun/Code/loom-pilot-cell/.project/rulings.md`，裁决摘要为已确认的 `50855f5eb4f5c9de91de5e53da7fcc8d9d6207c54722d873f59378384ab9ea3f`。
- 本机只读帮助确认 `agy` 为 1.5.18。`--print/-p`、`--output-format`、`--settings`、`--gemini_dir` 相关启动面存在，帮助中没有 `auth status`、`account`、`whoami`、`switch` 或刷新令牌的公开只读参数。
- 既有调研 `2026-11-27-agy-account-research.md` 已核实默认 macOS 登录态使用固定 Keychain 元数据键 `service=gemini`、`account=antigravity`，而 `~/.gemini/antigravity-cli/` 主要保存设置、安装指纹、会话、日志与缓存。`--gemini_dir`、`HOME` 和 app-data 目录不会改变这个默认 Keychain 键。
- 目标 4 代码中，`daemon/account-refresh/providers.mjs` 的 `agy()` 只运行 `agy -p /usage --output-format json`，验证零模型调用、`status: SUCCESS`、`command.name: usage`，再把 `groups[].buckets[]` 映射成窗口。该契约没有可靠邮箱或账号 ID，套餐字段也不是稳定官方输出。
- `adapters/accounts/passive.mjs` 的 `parseAgyStatuslinePayload()` 读取受管会话 statusline 的 `quotas[]` 或 `quota` 与 `plan_tier`。它绑定 session、generation 和 observed time，窗口含 `used_percentage`、`reset_time`，来源标为 `agy-statusline`。本仓库的 1.5.18 fixture 也采用这组字段。
- `daemon/accounts.mjs` 已把 `agy-statusline` 视为 passive source，并按窗口、重置周期、观察时间和 stale 时间合并。当前合并器没有针对“新 passive 与旧 CLI 0% 冲突”的账号错配诊断。

## 根因判定

现象最符合两条独立读取路径叠加造成的陈旧结果。

1. `agy -p` 是一次性/无头入口，但其执行仍会启动或复用 Antigravity language-server/后台运行时。登录凭据在进程启动时装入内存 TokenSource。`/logout`/`/signin` 更新了交互式 TUI 的活动会话，不能保证已经存在的 headless/LS 进程销毁旧 TokenSource。旧进程因此继续用旧账号查询额度，且旧进程续期时还可能把旧账号写回同一全局 Keychain 条目。
2. TUI `/usage` 来自正在工作的交互式会话。该会话在重新登录后已经拿到新账号的内存态，statusline 也从该会话的实时载荷产生新窗口，所以 TUI 正常并不能证明独立 `-p` 进程已换号。
3. `--gemini_dir`、`HOME` 或 workspace/server 绑定只能改变配置、会话和缓存路径，默认不能隔离 macOS 的 `gemini/antigravity` Keychain 条目。因此“新 TUI 正常、`-p` 连续返回旧账号 0%”不能归因于账号信息解析，而应先标记为运行时身份/缓存冲突。没有在本轮杀进程、重启 daemon 或执行真实 `/usage`，所以无法安全断言具体是残留 LS、子进程继承还是 Keychain 被旧进程回写。三者都属于同一类 stale-or-mismatched-account 根因。

## 数据源优先级

1. **A 类 `agy-statusline` 被动观测，最高优先级。** 仅接受绑定到近期活跃、正常产生回合的受管 session 的 `quotas[]` 和 `plan_tier`。它不额外发请求，且反映该会话实际使用的登录态。
2. **B 类 `agy -p /usage --output-format json`，按需刷新。** 只在没有新鲜 A 类证据时使用。保留零模型调用和严格 JSON 形状校验。它没有邮箱/稳定账号 ID，不能单独证明“这是哪个账号”。
3. **旧快照仅作显式 stale fallback。** 不能用旧快照覆盖新鲜 A 类结果，也不能用一次 B 类 `0% remaining` 覆盖同周期内新鲜且可工作的 passive 额度。

没有发现官方公开的 `agy` 刷新标志、`auth status`、`whoami` 或账号切换接口。重启相关 daemon/LS 可能清除内存态，但属于运行时操作，不能由账号信息模块静默执行，也未在本轮执行。

## 旧账号/陈旧缓存的机械规则

对每个 `agy` 窗口以 `(cli, account_ref/session_id, limit_id, bucket)` 分组，并保留 `source`、`observed_at`、`resets_at`、`used_percent`。

将 B 类结果标为 `stale-or-mismatched-account`，且拒绝覆盖 A 类结果，满足以下任一条件时成立：

- 存在最近一次受管 `agy` session 的有效回合，且其 `agy-statusline` 观察时间不超过 `accountStaleMs`，同一窗口显示 `remaining_fraction > 0`，而 B 类显示 `remaining_fraction == 0`（等价 `used_percent == 100`）；
- A 类与 B 类的 `reset_time` 不在同一重置周期，且 B 类周期早于 A 类周期；
- B 类连续两次以上返回完全相同的 0%/旧重置时间，而期间 A 类已产生更新的观察时间或正常回合；
- B 类没有可验证的 `session_id/account_ref`，同时存在两个不同 generation 的受管 session，无法唯一归属。

冲突诊断应包含中文提示“`agy -p /usage` 可能仍使用旧账号或陈旧后台缓存，已保留受管会话额度”，并记录两侧 `source`、观察时间、窗口 ID、重置时间和 generation。不得记录 token、邮箱明文或命令输出原文。

来源合并规则为：同一重置周期内，A 类新鲜结果优先于 B 类；B 类仅在 A 类缺失或 stale 时成为 primary；任何来源过期后都只进入 fallback，并在视图中标 `stale: true`。`plan_tier` 只从 A 类补齐，B 类没有稳定套餐字段时保持未知。

## 目标 4 的最小修复建议

### 纳入本轮收口

- `adapters/accounts/passive.mjs`：保留 `agy-statusline` 的 session/generation 绑定，补充统一的来源元数据，确保 `plan_tier` 与 quota 观察时间一起透传；对 0% 和 reset 周期做有限范围校验。
- `daemon/accounts.mjs`：新增按窗口的冲突判定与 `stale-or-mismatched-account` 诊断。新鲜 A 类与 B 类冲突时固定选择 A 类，B 类进入 fallback，不覆盖 primary。诊断只输出脱敏 ID、来源、时间和窗口信息。
- `daemon/account-refresh/providers.mjs`：继续使用 B 类零模型守卫和严格形状校验；将结果明确标记 `source: agy-cli`，不把缺失邮箱/套餐推断成账号身份。重复刷新失败时保留最后一份新鲜 passive 快照。
- `lib/accounts/view.mjs`：显示来源、观察时间、stale 状态和冲突提示；当窗口来自 A 类时显示 `plan_tier`，当仅有 B 类时显示“CLI 未提供账号/套餐”，避免把旧 0% 显示成可信新账号额度。

### 留作后续增强

- 增加可观测的后台运行时 generation/进程生命周期探针，确认到底是 LS 复用还是旧进程回写。该探针不能读取令牌或自动杀进程。
- 在用户明确操作下提供“退出全部 agy 进程后重新启动”的运维说明。不能由刷新模块静默执行 `/logout`、`/signin`、Keychain 写入或 daemon 重启。
- 若未来需要邮箱身份，只能由人工维护的 `accounts.aliases` 或受管会话外部绑定提供。不要为此读取 Keychain、JWT、Cookie 或直调 Google OAuth 后端。

## 未核实边界

- 本轮没有执行 `agy -p /usage`，没有重启或终止任何 agy 进程，也没有修改登录态，因此未对当前机器的具体旧进程 PID、内存令牌或实际返回 JSON 做实证复现。
- 未读取 `~/.gemini/antigravity-cli/` 文件内容，仅参考既有非敏感结构记录与仓库 fixture。未读取任何钥匙串密文。
- `AGY_CLI_FORCE_FILE_TOKEN_STORAGE`、内部 file-token fallback、后台 LS 的精确复用策略属于二进制内部实现，不能作为目标 4 的稳定契约。可验证结论是默认 macOS Keychain 单键与进程内缓存使跨进程切号不可靠。

## C46 + C47 续查

### 核验边界与基线

- `"$LOOM_BIN" worker-check` 已执行，连接 `/Users/sun/Code/loom-pilot-cell/.project/loomd.sock` 返回 `EPERM`。按卡要求改用 Git 核验，当前分支为 `research/agy-usage-stale`，HEAD 与基线均为 `470cb5f90b84d25b0307bf0a7932a724569f646b`，WIP 为 0/0。
- `shasum -a 256 /Users/sun/Code/loom-pilot-cell/.project/rulings.md` 得到 `10e942c65ff91c3b6cae98cc3ff4b7e4282165b6e9f14117c68cc7557c707b55`，与卡片裁决指纹一致。socket 的 EPERM 是沙箱限制，未视为工作树不一致。
- `agy --version` 只读返回 `1.5.18`。本轮没有调用 `/usage`，没有启动、终止或重启 agy，也没有改动配置、Keychain 或登录态。

### agy 1.5.18 的三种存储

二进制只读字符串包含 `AGY_CLI_FORCE_FILE_TOKEN_STORAGE`、`NewFileTokenStorageAt`、`cliFileTokenStorage`、`keychainAuth`、`probeDarwinKeychainUnlocked` 与 “Keychain unlocked 时复用，locked 时回退 file-based token storage”的 1.5.18 changelog。`~/.gemini/antigravity-cli/antigravity-oauth-token` 是仓库 Seatbelt 保护清单中的精确 file-token 文件名。Keychain 是 macOS 系统存储，二进制字符串没有公开可配置的 service/account 键，也没有稳定的按 `ANTIGRAVITY_APP_DATA_DIR` 隔离键证据。

因此本机存在三条可能命中路径。

1. 解锁的 macOS Keychain，默认登录位置，路径不在文件系统中。
2. file-token fallback，默认文件为 `~/.gemini/antigravity-cli/antigravity-oauth-token`，`ANTIGRAVITY_APP_DATA_DIR=/绝对目录` 时对应目录下的同名文件。
3. agy 应用数据目录，默认 `~/.gemini/antigravity-cli`，保存 settings、conversation、brain、log 等状态。`GEMINI_HOME` 只在未设置 `ANTIGRAVITY_APP_DATA_DIR` 时参与默认目录推导，`XDG_CONFIG_HOME` 是 Loom worker 的通用配置目录，不能证明登录 token 被迁移到那里。

本轮只做 `ls -la`，未读取任何令牌、Cookie、Keychain 密文或配置内容。以下是核查结果。

| 路径 | `ls -la` 结果 |
| --- | --- |
| `/Users/sun/.gemini/antigravity-cli` | 存在，目录 mtime `Nov 27 19:14` |
| `/Users/sun/.gemini/antigravity-cli/settings.json` | 存在，mtime `Nov 27 18:47` |
| `/Users/sun/.gemini/antigravity-cli/antigravity-oauth-token` | 不存在或不可见，命令返回 `No such file or directory` |
| `/Users/sun/.gemini/oauth_creds.json` | 不存在或不可见，命令返回 `No such file or directory` |
| `/Users/sun/.local/state/magpie-agy-bridge/agy-home/antigravity-cli` | 存在，目录 mtime `Nov 27 16:20`，是桥接环境的另一份应用数据目录 |
| `/Users/sun/Library/Application Support/Antigravity` | 存在，目录 mtime `Nov 27 18:46` |
| `/Users/sun/Library/Application Support/antigravity` | 存在，目录 mtime `Nov 27 18:46` |

当前沙箱把 `$HOME` 重定向为 `/private/tmp/lw-d39fedaf-d202-4e30-a820-91cd3d4e321d/h`，并设置 `XDG_CONFIG_HOME=$HOME/config`。因此 `$HOME/.gemini` 的相对核查只会检查沙箱临时 HOME，不能代表 GUI 用户 HOME。Super 可在真实 GUI/hc 环境补跑下列无内容读取命令，命令只输出路径、权限和 mtime。

```sh
ls -lad "$HOME/.gemini" "$HOME/.gemini/antigravity-cli"
ls -la "$HOME/.gemini/antigravity-cli/antigravity-oauth-token" "$HOME/.gemini/oauth_creds.json"
ls -lad "$HOME/Library/Application Support/Antigravity" \
  "$HOME/Library/Application Support/antigravity" "$HOME/Library/Keychains"
```

### 五种启动环境对照

| 入口 | 传入的登录相关环境/参数 | 实际命中判断 |
| --- | --- | --- |
| GUI 终端新开 `agy` | 通常继承真实 `HOME`，未设置 Loom 的 `ANTIGRAVITY_APP_DATA_DIR` | 1.5.18 先探测解锁 Keychain，因此观察到新账号；Keychain 锁定或写入失败时才落到默认 file-token |
| `hc` 后台启动 `agy` | 新 shell 与桥接 HOME/目录，可能没有 GUI Keychain 会话；没有 Loom 账户覆盖 | 命中该环境自己的默认应用目录或 file-token fallback，解释了旧账号 0% |
| Loom Leader TUI | `daemon/tui.mjs` 对 agy 设置 `ANTIGRAVITY_APP_DATA_DIR=job.accountDir`，再合并 `accountEnvironment` | 账户目录明确，但当前实现仍允许 agy 自己探测 Keychain，不能保证只用该目录文件 token。Leader `/logout` + `/signin` 后出现新账号与此一致 |
| Loom headless worker | `daemon/oar.mjs` 设置 `AGY_CLI_DISABLE_AUTO_UPDATE=true`、`GEMINI_HOME`，worker 环境设置 `ANTIGRAVITY_APP_DATA_DIR` 为账户目录或原始 HOME 下的 `.gemini/antigravity-cli`；macOS `workerNativeLogin` 保留原始 HOME，并由 Seatbelt 授予该目录状态写入 | 实际走 `ANTIGRAVITY_APP_DATA_DIR` 对应的应用数据目录，认证仍由原始 macOS Keychain/file fallback 决定。没有 `accountDir` 时就是原始 HOME 的默认目录，不是 worker 临时 HOME |
| `agy -p /usage` 刷新器 | `daemon/account-refresh/providers.mjs` 仅运行 `agy -p /usage --output-format json`；`commandEnv` 只继承 `HOME`、XDG、`ANTIGRAVITY_APP_DATA_DIR`、`GEMINI_HOME` 等白名单项 | 没有 `--gemini_dir`、强制 file-token 或账号标识参数，故会按调用环境自行探测 Keychain/fallback，和交互式 TUI 产生三源分裂 |

### 最小落地方案

目标 4 固定一个明确的 Loom agy 登录目录，例如 `accounts/agy-primary` 的绝对路径，并把登录动作只放在该目录对应的一个受管 Leader TUI 中。三类入口统一传同一组变量。

```text
ANTIGRAVITY_APP_DATA_DIR=/绝对路径/accounts/agy-primary
GEMINI_HOME=/绝对路径/accounts/agy-primary/..   # 仅为兼容旧版本推导，值固定
AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1
```

`ANTIGRAVITY_APP_DATA_DIR` 是唯一选择器，`AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1` 让 1.5.18 跳过 Keychain，登录文件唯一落在 `/绝对路径/accounts/agy-primary/antigravity-oauth-token`。GUI/hc 的 `agy`、Loom Leader、headless worker 与 `-p /usage` 刷新器都必须使用同一环境注入器。用户只在该目录启动的受管 Leader 执行一次 `/logout`、`/signin`，其余入口只读使用该目录，禁止无目录的裸 `agy` 作为额度来源。

最小代码改动点如下。

1. 在 `daemon/worker-environment.mjs` 增加 `agyLoginEnvironment(account)`，校验绝对目录并返回上述三变量。`accountEnvironment('agy', account)`、`workerProviderEnvironment`、`workerNativeLogin` 与 `daemon/tui.mjs`、`daemon/oar.mjs` 统一调用它，不再分别拼接 `HOME`、`GEMINI_HOME`、`ANTIGRAVITY_APP_DATA_DIR`。
2. 在 `daemon/account-refresh.mjs` 的 `configKeys.agy` 保留 `ANTIGRAVITY_APP_DATA_DIR` 与 `GEMINI_HOME`，新增 `AGY_CLI_FORCE_FILE_TOKEN_STORAGE` 到受管 provider 环境，并要求无 `configDir` 的刷新请求直接拒绝为 `invalid-account-directory`，避免刷新器偷偷读默认目录。
3. `daemon/account-refresh/providers.mjs` 保持现有零模型调用和 JSON 形状校验，给 agy 观察结果加 `storage_ref` 的脱敏目录指纹与 `source: agy-cli`。禁止把 `/usage` 输出推断为邮箱或账号身份。
4. 单测覆盖同一 `configDir` 下 TUI、headless、refresh 三入口的环境完全相等，覆盖缺失目录、相对目录、不同目录冲突均拒绝，并断言 `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1` 被传递。另加回归测试确认不再继承 `HOME`/Keychain 作为隐式登录源。

这套方案的取舍是放弃 Keychain 的透明复用，换取单一、可审计、可复现的 file-token 位置。现有三源并存的旧登录态不会被代码自动迁移或删除，切换前需由 Super 按上述只读命令确认路径，再由用户在唯一受管 Leader 手工重新登录。

### 未核实边界

- 沙箱无法连接 `loomd.sock`，也无法代表真实 GUI/hc 的 Keychain 解锁状态。没有执行真实 `/usage`，所以没有把当前机器的账号或额度当作新证据。
- 二进制内部没有公开 file-token 开关的文档化稳定契约，`AGY_CLI_FORCE_FILE_TOKEN_STORAGE` 仅以 1.5.18 二进制字符串核实。目标 4 应在启动自检中检测变量是否生效，若版本移除该变量则拒绝启动，而不是回退到 Keychain。

