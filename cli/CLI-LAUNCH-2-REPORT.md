CLI-LAUNCH-2 已变基到 `3ac34837` 并修复跨账号复用，定向回归与 lint 通过，仓外 agent-session 同步和宿主验收待 Super。

## 分支与首检

- 工作树 `/Users/sun/Code/loom-pilot2/.worktrees/CLI-LAUNCH-2`，分支 `feat/cli-launch-2`。
- 当前基线为 `3ac34837caf9e2c729822cc32e8fcd205cb2ddb8`，原基线为 `61fd3e7c93ab99507d8a15640f354edc9b7d5aa0`。本轮复验的代码 HEAD 为 `faade86ec5e15af99732264c6aa73be9dd8913aa`。分支的 REPORT 提交 SHA 可用 `git log -1 --format=%H -- cli/CLI-LAUNCH-2-REPORT.md` 核验。
- 原 RED `1762a38130d938d2144b99871882c12c75c84f28` 变基后为 `a7a0ef28c636b1389fe350cfd2dceb9f34642ac5`，原实现 `94da278cf39e1388fbc850db030fcf48701d6f20` 变基后为 `257ef3c1bd0c16e77c2befcc4edee7d0a3a85f64`。Herdr 环境 RED 变基后为 `793094a91717ffbc131ed1a94bac389043160e67`，其修复为 `c3771d755516c3a7fc3435ef0d93a0d4661d0bbd`。
- 初次 `loom card check CLI-LAUNCH-2` 退出 2，提示命令无任务位置参数。正确命令 `"${LOOM_BIN:-loom}" card check` 在三轮核验均退出 4，返回 `Card check cannot reach loomd.sock (EPERM).`。原卡授权离线核验，首次确认指定基线且状态为空。本轮确认变基前 HEAD `847f2e39d4c561a81dc3e731732ecc83d6a40a69` 包含续作基线 `52e42200ce9c1fe47890e005b911a6bbe9c3eeb0`，工作树干净，`git merge-base HEAD 3ac34837…` 为原基线。
- 裁决账本 SHA-256 为 `8ff5322d92a0c64c5bf7cfcdc17db015f363d4a531f22003f7d3c824f14e0cd8`。专项验收源为 `.project/notes/verdict-cli-launch-2.md`。

## 用法

- `loom agy [原生参数…]`、`loom claude [原生参数…]`、`loom codex [原生参数…]`、`loom opencode [原生参数…]`、`loom kimi [原生参数…]`。原生 CLI 收到完整 argv，包括 `--help`、`--project /x`、裸 `--` 和其后的参数。使用 `loom help <cli>` 查看 Loom 启动说明。
- hc 内继承当前 TTY 并返回原生退出状态。hc 外用当前 cwd 在本地「用户」space 新建终端，调用端退出码表示开终端是否成功。启动会清除 Loom 角色身份变量和 `HC_TERMINAL_ID`。hc 外也在新 pane 内清理 Herdr 注入的 `LOOM_HOST_*` 和 `LOOM_WORKER_HC_*`，然后用 `execve` 执行原生启动命令。Claude 经 `/Users/sun/.local/bin/claude` 验证后启动，并设置 `CLAUDE_CODE_ENTRYPOINT=loom`。agy 的启动核对仅报告 `verified`、`mismatch` 或 `unverified`。核对根据原生默认日志中的 PID 与时间，使用自定义日志位置或缺少登录记录时可得到 `unverified`。
- `loom accounts switch <cli> <accountRef> [--project DIR]` 原子切换全局激活，提示当前项目是否仍有覆盖。重复切同一引用不重写文件。全局切换只影响新开会话，原会话保留已记录的账号目录。原项目级 agy 交接与 Codex vault 热切换仍可分别通过 `loom admin accounts switch agy <accountRef>` 和 `loom admin accounts switch codex <account>` 执行。

## 配置与优先级

默认文件为系统用户家目录下的 `~/.loom/accounts.json`。覆盖顺序为 `LOOM_ACCOUNTS_FILE`、`LOOM_HOME/accounts.json`、系统用户家目录下的默认位置。agy 等角色设置的 `HOME` 不参与定位。要求本人拥有目录与文件，权限分别为 `0700`、`0600`。表内存档案元数据。参见 [ACCOUNTS.md](./ACCOUNTS.md)。

```json
{
  "accounts": {
    "profiles": [
      {
        "cli": "agy",
        "accountRef": "h",
        "configDir": "/absolute/agy-slot/.gemini/antigravity-cli",
        "models": ["gemini-4-neon"],
        "authAccount": "example-account"
      }
    ],
    "activeProfiles": { "agy": "h" }
  }
}
```

同一家 CLI 的 `accountRef` 和绝对 `configDir` 各自唯一。agy 必须有 `authAccount`，其他 CLI 档案禁止此字段。合并以 `cli:accountRef` 为键，项目同名档案覆盖全局档案。未显式设置激活时可选择该家唯一的档案。

| 全局 | 项目 | 角色会话解析 |
| --- | --- | --- |
| h 激活 | 无设置 | h |
| 文件缺失 | c 激活且有 c 档案 | c |
| h 激活 | h 激活且重设 h 档案 | 项目 h 档案 |
| h 激活且含 c | c 激活 | c |
| h 激活 | 只列 c 档案 | h，c 并入列表 |
| h 激活 | 激活不存在的引用或目录非法 | 明确报错 |
| 文件缺失 | 无档案 | agy 缺账号报错，Claude 可经 CCP 启动 |

用户启动器只查全局表。角色启动会记录所选账号，原生续接时比较实际配置目录与会话记录。Codex 的隐式客户端默认目录不会覆盖显式账号档案。额度和暂停状态继续按 `cli:accountRef` 关联。

## Super 迁移步骤

两个现场项目是 `/Users/sun/Code/loom-pilot2` 与 `/Users/sun/Code/loom-pilot-cell`。当前 policy 用长引用。保留原引用是为了延续额度、暂停和会话记录。

| 档案 | 原 accountRef | authAccount | 脱敏夹具 configDir |
| --- | --- | --- | --- |
| h | `agy-hevroncandler434` | `hevroncandler434` | `/fixture/magpie-agy-bridge/accounts/hevroncandler434/.gemini/antigravity-cli` |
| c | `agy-conquer9799` | `conquer9799` | `/fixture/magpie-agy-bridge/accounts/conquer9799/.gemini/antigravity-cli` |

升级后由 Super 确认目标目录属当前用户且权限为 `0700`。Worker 只读核到现场 `~/.loom` 模式为 `0755`，采用默认目标前需由 Super 执行 `chmod 700 ~/.loom`。先清点要使用的 `LOOM_ACCOUNTS_FILE` 或 `LOOM_HOME` 覆盖值，再运行以下命令。

```sh
loom accounts migrate /Users/sun/Code/loom-pilot2 /Users/sun/Code/loom-pilot-cell
loom accounts migrate /Users/sun/Code/loom-pilot2 /Users/sun/Code/loom-pilot-cell --apply
```

第一条输出 dry-run，第二条先原子写入全局表，再备份与清理项目文件。备份落在各自的 `.project/policy.json.bak-<时间戳>-<UUID>` 并保留原权限。目录或 `authAccount` 冲突会在写入前终止整批。不同的档案或激活选择保留为项目覆盖。文件清理中断后可以重复运行。

真实策略的脱敏快照位于 [pilot2](./fixtures/loom-pilot2-accounts.json) 与 [pilot-cell](./fixtures/loom-pilot-cell-accounts.json)。两份快照迁移前各有 `accounts.profiles`、`accounts.activeProfiles`，激活 h。测试迁移后全局仍有两个原始引用，激活 h，两个项目的 `remainingAccountKeys` 均为 `[]`，备份路径为夹具项目内的上述模板，其他策略字段与备份一致。迁移冲突的合成用例另验证原始权限、原始字节与重复执行。

复核轮从隔离副本直接执行 `bin/loom accounts migrate <两副本路径> --json`，再以 `--apply --json` 执行两次，三次均退出 0。日志与表位于 `$TMPDIR/cli-launch-2-pilots.DC4Wh7`。迁移前全局表缺失，迁移后全局表为上表的两个原始引用与脱敏目录，激活 h。两份项目策略的 `remainingAccountKeys` 均为 `[]`，复跑报告 `globalChanged:false`，无新增备份。实际备份相对于该目录的路径如下。

- `loom-pilot2/.project/policy.json.bak-2026-12-01T13-58-41.598Z-6bdb21e3-6323-4869-90de-b812f28aecdd`
- `loom-pilot-cell/.project/policy.json.bak-2026-12-01T13-58-41.615Z-c93c5908-6dae-4989-a70c-cfcadbd285c5`

在夹具中已验证用户和项目均按 h → c → h 解析。在现场执行切换验证时使用原始引用。

```sh
loom accounts switch agy agy-conquer9799
loom accounts switch agy agy-hevroncandler434
```

## 读取点对照

| 文件与调用点 | 基线读取 | 候选读取 |
| --- | --- | --- |
| `cli/launch.mjs`，用户 CLI | `manualInvocation` 解析项目参数，直接查项目的 `activeProfiles.agy` 和 `profiles` | `resolveAccounts()` + `activeAccount` 只查全局表，`manualInvocation` 已删除 |
| `cli/policy.mjs`，`validateAccounts` | 档案和激活 inline 校验，另校验遗留 `agyAuthAccount` | 调用共享 `validateAccountProfiles` 和 `validateActiveProfiles`，档案引用由合并后校验，遗留字段仍校验 |
| `cli/policy.mjs`，`readAccountScheduling` | 从单项目 `accounts` 解构 `profiles` | `resolveAccounts(accounts)` |
| `cli/policy.mjs`，`readAccountAliases` | 直接遍历 `policy.accounts.profiles` | 遍历 `resolveAccounts(policy.accounts).profiles`。CLI 状态和状态面板调用此函数解析档案别名，额度证据继续读取项目快照 |
| `daemon/worker-environment.mjs`，`configuredAgyAccount` | 直接查项目 `profiles`、`activeProfiles.agy` | `readProjectAccountsConfig` + `activeAccount`，校验绑定目录 |
| `daemon/worker-environment.mjs`，`credentialPaths` | 直接遍历项目 Codex `profiles` | 遍历 `readProjectAccountsConfig` 的合并档案 |
| `daemon/agy-auth.mjs`，`expectedAgyAccount` | 从项目 `profiles` 按记录匹配，未绑定旧会话读遗留 `agyAuthAccount` | 优先用已绑定记录，其他会话从合并档案按记录匹配，保留未绑定旧会话的遗留证据字段 |
| `daemon/sessions.mjs`，`prepareJob`、`resumeSession` | agy 调 `configuredAgyAccount`，其他 provider 用原生目录 | 所有项目角色经 `configuredSessionAccount` 走共享解析，持久化绑定并校验续接目录 |
| `daemon/tui.mjs`，`openTui`，及 `daemon/oar.mjs`，`openOar` | 调 `configuredAgyAccount` 再选 agy 档案 | 使用会话已记录的账号，旧 agy 会话经 `configuredAgyAccount` 验证目录 |
| `daemon/supervisor.mjs`，`boundAccount`、tick 的 `quota.refresh` | 直接取 `policy.accounts.profiles` | `accountSettings(project)` 取合并档案，agy 调度经 `configuredAgyAccount`，沿用原额度与暂停键。变基后的暖续接比较已选目录与旧会话的持久账号绑定 |
| `lib/account-runtime/index.mjs`，`accountSettings` 与 `refreshProjectAccounts` | `readPolicy(...).accounts`，探针从其 `settings.profiles` 取档案 | `readProjectAccountsConfig` 统一解析，探针使用合并结果和 `activeAccount` |
| `lib/account-runtime/switch-agy.mjs`，`agyAccountSwitch` 的 `apply`、`start` | 直接从项目 `profiles` 查目标，读写项目激活 | 目标经 `readProjectAccountsConfig` 校验，项目交接操作仍显式读写项目激活 |
| `cli/global-accounts.mjs`，`switchAccount`、`migrationPlan` | 无 | 全局锁内读原表与写激活。项目提醒及每份迁移结果使用 `mergeAccountSettings`，保留源 policy 的原始读取用于迁移和备份 |
| `lib/accounts/global.mjs`、`lib/accounts/profiles.mjs` | 无 | `readTable`、`validateGlobalAccounts`、`mergeAccountSettings` 与 `activeAccount` 集中处理读取、校验、优先级及选择 |

核对读取点用 `git grep -n -E 'activeProfiles|agyAuthAccount|\.profiles|\{ profiles' <版本> -- cli daemon lib/account-runtime lib/accounts`，以上列出实体档案和激活的生产调用点。候选中的直接读取用于共享 schema、合并、选择、写入前检查及历史证据绑定。
## 原基线执行证据

所有 Worker 命令的 cwd 为本卡工作树，基线对照用 `git archive 61fd3e7c` 展开到卡私有 `$TMPDIR`。测试用 `--import "$TMPDIR/cli-launch-2-isolate.mjs"`，在 runner 的 `LOOM_TEST_FIXTURE_ROOT` 下设置独立 `LOOM_ACCOUNTS_FILE`。本卡未运行根目录全量 `npm test`。

- RED 执行 `bin/loom-node --test cli/launch.test.mjs cli/global-accounts.test.mjs`，退出 1，20 项中 15 项失败，5 项通过。原样参数、额外两家、迁移和全局覆盖均有失败断言。原始输出为 `$TMPDIR/cli-launch-2-red.log`。
- GREEN 定向执行 `bin/loom-node test-support/run.mjs --import "$TMPDIR/cli-launch-2-isolate.mjs" cli/launch.test.mjs cli/global-accounts.test.mjs daemon/account-wiring-codex-agy.test.mjs daemon/cli-skill-budget.test.mjs`，退出 0，37/37 通过，其中 skill 预算 9/9。角色注入核心与基线零字节差异。原始输出为 `$TMPDIR/cli-launch-2-regressions-final.log`。
- 续接和交接复验执行 `bin/loom-node test-support/run.mjs --import "$TMPDIR/cli-launch-2-isolate.mjs" --test-name-pattern='new roles follow|leader self-rotation uses a normal wake|agy 手动切换' daemon/lifecycle-resume.test.mjs daemon/supervisor.test.mjs`，退出 0，3/3 通过。最初的 agy 缓存账号实现改变了测试和现有启动回调的 capability 形态，最终版本已恢复该接口。原始输出为 `$TMPDIR/cli-launch-2-role-final.log`。
- 第一轮扩展受影响套件退出 1，803 通过、55 失败、10 跳过。覆盖 CLI、账号、状态、worker 环境、启动、memory、hardening、supervisor、续接与升级。第一轮报告的 agy 拒绝错误和角色轮换回归已在定向复验修复。较新扩展轮退出 1，546 通过、7 失败、4 跳过。7 项为进程关闭、热升级及 worker 沙箱和进程能力用例。原始输出为 `$TMPDIR/cli-launch-2-green.log` 和 `$TMPDIR/cli-launch-2-final-focused.log`，确切命令见下方。
- `lib/agent-session` 通过仓根定向 runner 和模块入口 `npm test --prefix lib/agent-session` 分别执行，均退出 1，9 通过、11 失败。失败包含 `command-unavailable`。沙箱内 `/bin/ps -p $$ -o pid=` 返回 `operation not permitted: /bin/ps`。模块树相对基线零差异，和外部原件用 `diff -rq --exclude=.git --exclude=TASK-LIVE.md lib/agent-session /Users/sun/Code/exp-relay/agent-session` 对比退出 0。仓外 `TASK-LIVE.md` 为基线即存在的现场记录。
- 基线对照复现 detached OAR、Worker provider 探针、补充宿主授权续接及 agent-session 子进程收尾失败。另有热升级和 worker 环境 6 项在基线复现，其中 5 项报告对宿主 `socket-auth` 路径的 `lstat EPERM`，进程桥用例返回空结果。原始输出为 `$TMPDIR/cli-launch-2-baseline.log`、`$TMPDIR/cli-launch-2-baseline-2.log`。进程关闭用例以同一 `--test-name-pattern='host close terminates' daemon/adopt-launch.test.mjs` 单跑，基线和候选均报 `OAR host process group identity changed`。对应原始输出为 `$TMPDIR/cli-launch-2-host-close-base.log` 和 `$TMPDIR/cli-launch-2-host-close.log`。保留宿主权限边界等待补验。
- `npm run lint` 退出 0，480 文件通过。npm 输出一条既有 `http-proxy` 配置弃用警告。`git diff --check` 退出 0。

扩展轮执行的命令如下。第一轮另外包含 `'lib/agent-session/test/*.test.mjs' daemon/hardening.test.mjs daemon/supervisor.test.mjs`。

```sh
bin/loom-node test-support/run.mjs --import "$TMPDIR/cli-launch-2-isolate.mjs" \
  cli/launch.test.mjs cli/global-accounts.test.mjs cli/accounts.test.mjs \
  cli/accounts-codex-vault.test.mjs cli/account-status.test.mjs cli/loom.test.mjs \
  cli/consolidate.test.mjs 'cli/*policy*.test.mjs' 'lib/agent-accounts/**/*.test.mjs' \
  'daemon/account-*.test.mjs' daemon/agent-status.test.mjs daemon/worker-environment.test.mjs \
  daemon/adopt-launch.test.mjs daemon/cli-skill-budget.test.mjs lib/host-tool-guard.test.mjs \
  'daemon/memory-*.test.mjs' daemon/lifecycle-resume.test.mjs daemon/upgrade.test.mjs
```

## 原基线 Auditor 复核轮

- 第二轮 RED `52e42200ce9c1fe47890e005b911a6bbe9c3eeb0`。运行同一 runner 的 `cli/launch.test.mjs cli/global-accounts.test.mjs`，退出 1，23 通过、2 失败。失败断言证实在 hc 实际环境里新增的身份变量能穿过旧启动器。
- 第二轮 GREEN 对相同测试及 `daemon/account-wiring-codex-agy.test.mjs daemon/cli-skill-budget.test.mjs` 跑齐 38/38，预算仍为 9/9。新增迁移测试证明缺 `authAccount` 时全局与策略文件原样保留，模型不同的档案保留为项目覆盖。原始输出为 `$TMPDIR/cli-launch-2-audit-{red,green}.log`。
- 补跑同一 runner 的 `cli/accounts.test.mjs cli/account-status.test.mjs cli/loom.test.mjs cli/consolidate.test.mjs 'cli/*policy*.test.mjs' lib/host-tool-guard.test.mjs`，退出 0，202/202，原始输出为 `$TMPDIR/cli-launch-2-audit-cli.log`。
- `npm run lint` 退出 0，481 文件通过。再次核对 `lib/agent-session` 和角色注入 diff、脚本语法与 help。关闭 Herdr 运行脚本的夹具阶段，三项账号操作退出 0，整体退出 1 并给出 `remaining=0`。扩展套件中保留的宿主相关用例和真机收据仍待 Super 补验。

## 变基与生命周期复验

执行 `git rebase --onto 3ac34837caf9e2c729822cc32e8fcd205cb2ddb8 61fd3e7c93ab99507d8a15640f354edc9b7d5aa0`。首轮退出 1，仅 `daemon/supervisor.mjs` 内容冲突。合并生命周期暖续接和 Codex vault 兼容分支，运行 `git add daemon/supervisor.mjs`、`GIT_EDITOR=true git rebase --continue`，退出 0，原五个提交全部重放。

新的 RED `12e21a0e021478850a6691246c63fd936ea5d2ac` 复现同卡 Worker 错误复用旧全局账号。测试先确认账号相同会 `revived`，再切换账号，旧代码实际也返回 `revived`，新会话断言期望 `new`。随后将新会话已解析的账号目录与旧会话的持久绑定比较，保留同账号续接和不同账号新开，没有新增账号解析入口。RED 原始输出为 `$TMPDIR/cli-launch-2-rebase-red.log`。

新基线验证命令均从本卡工作树执行，按原证据方式导入 `$TMPDIR/cli-launch-2-isolate.mjs` 隔离账号表。

```sh
bin/loom-node test-support/run.mjs --import "$TMPDIR/cli-launch-2-isolate.mjs" \
  --test-name-pattern='same-card warm dispatch|new roles follow|agy 手动切换|self-rotation uses a normal wake|starts retention|keeps a planned follow-up warm' \
  daemon/supervisor.test.mjs daemon/lifecycle-resume.test.mjs
bin/loom-node test-support/run.mjs --import "$TMPDIR/cli-launch-2-isolate.mjs" \
  cli/launch.test.mjs cli/global-accounts.test.mjs cli/accounts.test.mjs cli/accounts-codex-vault.test.mjs \
  cli/account-status.test.mjs cli/loom.test.mjs cli/consolidate.test.mjs 'cli/*policy*.test.mjs' \
  'lib/agent-accounts/**/*.test.mjs' 'daemon/account-*.test.mjs' daemon/agent-status.test.mjs \
  daemon/worker-environment.test.mjs daemon/adopt-launch.test.mjs daemon/cli-skill-budget.test.mjs \
  lib/host-tool-guard.test.mjs 'lib/agent-lifecycle/test/*.test.mjs'
bin/loom-node test-support/run.mjs --import "$TMPDIR/cli-launch-2-isolate.mjs" \
  --test-name-pattern='detached OAR session host exits|Worker native provider probes|detached Codex Worker resumes|same-card warm dispatch|new roles follow|agy 手动切换|self-rotation uses a normal wake|starts retention|keeps a planned follow-up warm' \
  daemon/hardening.test.mjs daemon/supervisor.test.mjs daemon/lifecycle-resume.test.mjs
bin/loom-node test-support/run.mjs --import "$TMPDIR/cli-launch-2-isolate.mjs" \
  'daemon/memory-*.test.mjs' daemon/lifecycle-resume.test.mjs daemon/super-up.test.mjs daemon/upgrade.test.mjs
bin/loom-node test-support/run.mjs --import "$TMPDIR/cli-launch-2-isolate.mjs" 'lib/agent-session/test/*.test.mjs'
npm test --prefix lib/agent-session
npm run lint
```

- RED 退出 1，GREEN 退出 0，8/8。CLI、账号及生命周期模块组 388 通过、6 失败、4 跳过。hardening 定向组 8 通过、6 失败，8 项正向断言与 GREEN 一致。模块测试经两个入口各 9 通过、11 失败。原始日志为 `$TMPDIR/cli-launch-2-rebase-{green,cli,integration,session-root,session-module}.log`。
- memory、续接、Super 启动和升级组 185 通过、1 失败。唯一失败为热升级用例，报 `lstat EPERM`，在新 main 基线同样复现。原始输出为 `$TMPDIR/cli-launch-2-rebase-lifecycle.log`。
- 用 `git archive 3ac34837caf9e2c729822cc32e8fcd205cb2ddb8` 展开到卡私有临时目录，对新 main 的 14 项宿主相关失败复跑，均复现。证据为 `$TMPDIR/cli-launch-2-rebase-base.log`。其中含进程组身份、宿主 `socket-auth` 的 `lstat EPERM`、进程枚举或隔离 fixture 拒绝。没有运行根目录全量 `npm test`。
- Lint 通过，497 文件。脚本通过 `sh -n`、嵌入 Node 的 `--check` 和 `--help`。以 `LOOM_HERDR_LAYOUT=0` 执行脚本，三项 fixture 账号操作各退出 0，Herdr 阶段按预期退出 1。真机执行仍由 Super 办理。

`git diff --exit-code 3ac34837 -- lib/agent-session skills/loom/roles` 退出 0，新 main 与候选的 agent-session 子树均为 `afd69b9765081aecedc6236c049d089f0bf4c561`。对仓外原件执行 `diff -rq --exclude=.git --exclude=TASK-LIVE.md lib/agent-session /Users/sun/Code/exp-relay/agent-session` 退出 1，有三处生命周期组装从原基线到新 main 引入的差异。

- `index.mjs` 接入启动和续接的 effort。
- `lib/native-evidence.mjs` 新增只取 Codex 会话身份的投影。
- `lib/providers.mjs` 增加 effort，以及 `super-up.mjs` 调用的只取身份启动钩子。

仓外路径在 Worker 可写范围外，回退这三处会破坏新 main 的生命周期接线。请 Super 在本轮门禁同步仓外原件至新 main 版本，再运行跨仓 `diff -rq` 并交 Auditor。

## 真机交接

Super 在宿主打开 Herdr，从 hc 外执行候选工作树的 [scripts/verify-cli-launch-2.sh](../scripts/verify-cli-launch-2.sh)。先运行 `--help` 核对十条原生 argv 与退出码、两条脱敏 agy 状态，以及收尾的 `remaining=0`。脚本使用临时表和双 pilot 策略夹具，实际送入五家原生 CLI 的参数皆为单个 `--version`。

Worker 验了 `sh -n`、嵌入 Node 的 `--check`、`--help`。以 `LOOM_HERDR_LAYOUT=0 scripts/verify-cli-launch-2.sh` 验证了脚本的本地夹具阶段，两种迁移和切换分别退出 0。禁用 Herdr 后按预期总体退出 1，输出 `remaining=0`。实际十次启动和终端回收收据由 Super 执行并交 Auditor。Leader 收卡后在本轮门禁安排宿主补验，完成后交 Auditor 专项验收。
