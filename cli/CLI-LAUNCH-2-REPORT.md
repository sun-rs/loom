五家用户启动器、全局账号表和双 pilot 迁移已实现并提交，专项回归和 lint 通过，宿主相关测试与真机终端收据待 Super 补验。

## 分支与首检

- 工作树 `/Users/sun/Code/loom-pilot2/.worktrees/CLI-LAUNCH-2`，分支 `feat/cli-launch-2`，基线 `61fd3e7c93ab99507d8a15640f354edc9b7d5aa0`。
- RED 提交 `1762a38130d938d2144b99871882c12c75c84f28`，实现提交 `94da278cf39e1388fbc850db030fcf48701d6f20`。最终 HEAD 为包含本报告的提交，在本分支可用 `git log -1 --format=%H -- cli/CLI-LAUNCH-2-REPORT.md` 核验。
- 初次 `loom card check CLI-LAUNCH-2` 退出 2，提示命令无任务位置参数。正确命令 `"${LOOM_BIN:-loom}" card check` 退出 4，返回 `Card check cannot reach loomd.sock (EPERM).`。按卡面例外运行 `git rev-parse HEAD` 和 `git status --short`，核得指定基线，状态输出为空。Auditor 复核轮再次执行正确命令，仍退出 4 并收到同一 `EPERM`。当时 HEAD 为 `e293462eb6cd823cb2ff760031baeaa4868d21af`，包含指定基线，工作树干净。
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
| `daemon/supervisor.mjs`，`boundAccount`、tick 的 `quota.refresh` | 直接取 `policy.accounts.profiles` | `accountSettings(project)` 取合并档案，agy 调度经 `configuredAgyAccount`，沿用原额度与暂停键 |
| `lib/account-runtime/index.mjs`，`accountSettings` 与 `refreshProjectAccounts` | `readPolicy(...).accounts`，探针从其 `settings.profiles` 取档案 | `readProjectAccountsConfig` 统一解析，探针使用合并结果和 `activeAccount` |
| `lib/account-runtime/switch-agy.mjs`，`agyAccountSwitch` 的 `apply`、`start` | 直接从项目 `profiles` 查目标，读写项目激活 | 目标经 `readProjectAccountsConfig` 校验，项目交接操作仍显式读写项目激活 |
| `cli/global-accounts.mjs`，`switchAccount`、`migrationPlan` | 无 | 全局锁内读原表与写激活。项目提醒及每份迁移结果使用 `mergeAccountSettings`，保留源 policy 的原始读取用于迁移和备份 |
| `lib/accounts/global.mjs`、`lib/accounts/profiles.mjs` | 无 | `readTable`、`validateGlobalAccounts`、`mergeAccountSettings` 与 `activeAccount` 集中处理读取、校验、优先级及选择 |

核对读取点用 `git grep -n -E 'activeProfiles|agyAuthAccount|\.profiles|\{ profiles' <版本> -- cli daemon lib/account-runtime lib/accounts`，以上列出实体档案和激活的生产调用点。候选中的直接读取用于共享 schema、合并、选择、写入前检查及历史证据绑定。
## 执行证据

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

## Auditor 复核轮

- 第二轮 RED `52e42200ce9c1fe47890e005b911a6bbe9c3eeb0`。运行同一 runner 的 `cli/launch.test.mjs cli/global-accounts.test.mjs`，退出 1，23 通过、2 失败。失败断言证实在 hc 实际环境里新增的身份变量能穿过旧启动器。
- 第二轮 GREEN 对相同测试及 `daemon/account-wiring-codex-agy.test.mjs daemon/cli-skill-budget.test.mjs` 跑齐 38/38，预算仍为 9/9。新增迁移测试证明缺 `authAccount` 时全局与策略文件原样保留，模型不同的档案保留为项目覆盖。原始输出为 `$TMPDIR/cli-launch-2-audit-{red,green}.log`。
- 补跑同一 runner 的 `cli/accounts.test.mjs cli/account-status.test.mjs cli/loom.test.mjs cli/consolidate.test.mjs 'cli/*policy*.test.mjs' lib/host-tool-guard.test.mjs`，退出 0，202/202，原始输出为 `$TMPDIR/cli-launch-2-audit-cli.log`。
- `npm run lint` 退出 0，481 文件通过。再次核对 `lib/agent-session` 和角色注入 diff、脚本语法与 help。关闭 Herdr 运行脚本的夹具阶段，三项账号操作退出 0，整体退出 1 并给出 `remaining=0`。扩展套件中保留的宿主相关用例和真机收据仍待 Super 补验。

## 真机交接

Super 在宿主打开 Herdr，从 hc 外执行候选工作树的 [scripts/verify-cli-launch-2.sh](../scripts/verify-cli-launch-2.sh)。先运行 `--help` 核对十条原生 argv 与退出码、两条脱敏 agy 状态，以及收尾的 `remaining=0`。脚本使用临时表和双 pilot 策略夹具，实际送入五家原生 CLI 的参数皆为单个 `--version`。

Worker 验了 `sh -n`、嵌入 Node 的 `--check`、`--help`。以 `LOOM_HERDR_LAYOUT=0 scripts/verify-cli-launch-2.sh` 验证了脚本的本地夹具阶段，两种迁移和切换分别退出 0。禁用 Herdr 后按预期总体退出 1，输出 `remaining=0`。实际十次启动和终端回收收据由 Super 执行并交 Auditor。Leader 收卡后在本轮门禁安排宿主补验，完成后交 Auditor 专项验收。
