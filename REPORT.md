## CLAUDE-ACCOUNTS-DEV-1-FIX-ABE3

续作事件 `d0557cf1-2921-4db4-9217-03f2d7cfbf5e` 的 `"$LOOM_BIN" card check` 退出 0，核验分支 `feat/claude-accounts-dev-1`、起点 `8ab9a91e0a29ca0590aba40159f020d9eaa3bcd3`、空 WIP 和裁决账本摘要。基线仍为 `abe35ae7b23700ee5ab748be7e2a8f1624a20dbf`。

`daemon/worker-environment.test.mjs` 继续为各测试分配独立的 OS HOME。活动隔离父测试的局部钩子让两个子测试使用父测试的合成 HOME，并断言解析到同一活动根。Seatbelt 子测试继续检查生成的策略，并由 macOS 内核分别拒绝直接路径和符号链接读取。`unconfined=true` 子测试继续检查原执行器与工具守卫。

原固定 SHA 的 A 批次 RED 为 38/40，0 跳过。嵌套钩子改写 HOME 使策略路径断言失败，记录在 `/tmp/cad1-abe3-host.fIXrOX/A-retry.tap`。修复后在 `/private/var/tmp` 使用卡面固定 Node 跑 Worker 环境文件，GREEN 12/12，0 失败、0 跳过。原始命令、TAP 和最终冻结 SHA 的 A–D 定向回归证据见 `/tmp/cad1-abe3-final-handoff.md`。仓外同步沿用下方 12 项，由 Super 在合入前办理。

---

## CLAUDE-ACCOUNTS-DEV-1-REBASE-ABE3

按 Super 裁决 `8d788427` 和追加 30，在卡面工作树从 `129ffbc3b04b3409dfe68e48b683bedb015bf89d` 变基到 `abe35ae7b23700ee5ab748be7e2a8f1624a20dbf`。`"$LOOM_BIN" card check` 核验通过，分支 `feat/claude-accounts-dev-1`、空 WIP、裁决账本 SHA-256 `8ff5322d92a0c64c5bf7cfcdc17db015f363d4a531f22003f7d3c824f14e0cd8`。22 个分支提交完整重放，`git range-diff` 逐项对应。变基工作树与独立三方合并树的差异仅在三处人工解决的冲突文件。

- `cli/loom.mjs` 与 `lib/agent-cli-render/src/loom-manifest.mjs` 保留 `hist` 活动视图与选项，并保留 Codex 邮箱展示和文件态 CCBaga 导入入口。
- `daemon/oar.mjs` 保留活动日志和 Worker 隔离逻辑，以及 Claude 槽位校验与续接。`daemon/supervisor.mjs` 保留活动 RPC、生命周期处理和已验证 Claude 槽位的角色轮换。`daemon/tui.mjs` 合并活动隔离导入和 Claude 槽位配置，保留 Worker 启动边界。
- `daemon/worker-environment.mjs` 与 `daemon/worker-environment.test.mjs` 保留活动树保护、`unconfined` 授权语义与 Seatbelt 断言，同时保留 Claude 槽位环境和断言。`SENIOR-GUARD-1` r2 由基线继承。
- 按合并后的模块内容重算 `lib/agent-cli-render/MANIFEST.sha256` 和账号模块清单。账号、CLI 渲染和活动模块校验分别为 49/49、20/20、47/47。相对 `abe35ae7`，活动模块差异为空。下方「合入前仓外同步」的 12 项与本轮 Git 差异及仓外只读 `diff -rq` 逐项对应。由 Super 在合入前同步。

本报告提交用于冻结最终候选。该 SHA 上的 A–D 宿主纯 mock 结果、原始 TAP 位置与追加 30 核验见 `/tmp/cad1-abe3-handoff.md`。

---

## CLAUDE-ACCOUNTS-DEV-1-REBASE-254B

在卡面工作树 `/Users/sun/Code/loom-pilot2/.worktrees/CLAUDE-ACCOUNTS-DEV-1` 执行 `"$LOOM_BIN" card check`，退出 0，核验分支 `feat/claude-accounts-dev-1`、基线 `fce39e3b42ff7a3fe6fb1c475adf093337a665b3`、空 WIP 和裁决账本 SHA-256 `8ff5322d92a0c64c5bf7cfcdc17db015f363d4a531f22003f7d3c824f14e0cd8`。此前用 PATH 入口执行 `loom card check CLAUDE-ACCOUNTS-DEV-1-REBASE-254B`，因多给位置参数返回 `Cannot read properties of undefined (reading 'join')`，退出 1。

`git rebase 254b400deaf806f5bdaff1ad10c68c4c082153cf` 退出 0，16 个提交无文本冲突重放至 `a69d0156905ee40cb02940783bc4d77101bb6315`。`git range-diff eca9f4d4..fce39e3b 254b400d..a69d0156` 的 16 项均为 `=`。用 `git merge-tree --write-tree 254b400d fce39e3b` 独立计算两侧合并树，树 ID 与重放结果一致。重叠文件保留了角色轮换的命令、状态和继任流程，以及 Claude 多账号、Codex 邮箱展示和 CCBaga 独立 Keychain 移植。

按角色名轮换 Claude 时，活动槽切换曾使继任者同时获得前任的槽引用和活动槽的校验结果。原回归检查交接回执、别名切换和前任退出。新增离线断言同时检查继任者保存的槽引用、账号目录、Claude 配置目录和身份摘要均与前任一致。RED `cceea531c74ed70552cf5434fe0df684d3211add` 退出 1，夹具发现继任者的配置目录指向新活动槽。代码候选 `5916f702875270669faeddaedce78e3aae2e4a2e` 在准备继任者时按前任的登记绑定复验身份并沿用槽位，轮换与续接补验退出 0。

### 追加 30 的 CCBaga 文件存储

Super 转达 `fadcf230` 后，在同卡工作树执行 `"$LOOM_BIN" card check`，退出 0，原派工绑定为 `verified`。用 `git rev-parse HEAD` 和 `git status --short --branch` 核对续作起点 `7a759e908950020fd5eccb5e6af352f87bc0cc64`、分支 `feat/claude-accounts-dev-1` 和干净工作树。追加 30 的账本来源 SHA-256 为 `3a46406b523e69fafce5055f9d00a57c9ca9b68e1f5aa2aa1ae18bf1ff369e18`，本轮真机导入、登录和额度刷新安排已撤销。 [追加 30 原件](/Users/sun/Code/loom-pilot2/.project/notes/super-decision-2026-11-30-state-from-hc.md)

`ccbaga import` 仅接受 `LOOM_EXTERNAL_SUPER=1` 且无 `LOOM_ADDR` 的外部 shell。归档 OAuth 以 `O_NOFOLLOW | O_CREAT | O_EXCL | O_WRONLY` 创建在 Loom 私有槽位 `credentials.json` 内，文件权限固定为 `0600`。文件和槽目录同步后提交账号表，只发布元数据和回执。未发布的失败事务清理本次文件和空目录，同 UUID 可回收已验证的残留。新回执 `stored` 表示文件已提交，旧 `ready` 记录按原状态回放。本轮钥匙串写入及实际登录调用均为 0。 [存储与重放约定](docs/research/2026-12-02-claude-accounts-ccbaga-import.md)

原测试检查专属 Keychain 写入。新断言检查合成 OAuth 的写入内容、文件类型和权限、默认槽哨兵、钥匙串写入与删除调用为 0、标准输出和错误输出无凭据，以及部分写入、账号表重命名失败和中断重试。RED `192e149c32c2c6ae0e9800012cc02c75c14bc348` 共 15 项，6 项按预期失败，退出 1。代码候选 `22ffc7ce2fc97880a1018411332a4cc34f8ba892` 的 CCBaga 专项 15/15、卡面定向 195/195，均退出 0，0 失败、0 跳过、0 取消。

```sh
LOOM_WORKER_TMP="$TMPDIR" LOOM_NODE_ROOT=/Users/sun/.loom-cell/runtime \
  bin/loom-node test-support/run.mjs --test-force-exit --test-reporter=tap cli/accounts-ccbaga.test.mjs

LOOM_WORKER_TMP="$TMPDIR" LOOM_NODE_ROOT=/Users/sun/.loom-cell/runtime \
  bin/loom-node test-support/run.mjs --test-force-exit --test-reporter=tap \
  'lib/agent-cli-render/test/*.test.mjs' cli/accounts-ccbaga.test.mjs cli/accounts.test.mjs \
  cli/global-accounts.test.mjs daemon/cli-skill-budget.test.mjs 'lib/agent-accounts/**/*.test.mjs'

npm_config_offline=true npm_config_userconfig=/dev/null \
  npm_config_cache="$TMPDIR/claude-accounts-ccbaga-file/npm-cache" \
  LOOM_NODE_ROOT=/Users/sun/.loom-cell/runtime npm run lint
```

第一次 lint 退出 1，报告两处 `credential-read`，分别是通过常量间接传入的只写打开标志和测试对合成文件的读回。改为在调用点显式列出只写标志并捕获夹具的写入，复跑 lint 退出 0，521 个文件、0 错误。npm 输出一条 `http-proxy` 环境配置告警。

复算两模块清单后，各目录执行 `shasum -a 256 -c MANIFEST.sha256`。账号模块 49/49、CLI 渲染 20/20、轮换模块 33/33，均退出 0。账号与渲染清单自身 SHA-256 为 `da5127a4780f4064760b946241a26de94557edf73e90c2ba79af3cca2b2a3e8c` 和 `dd804d5223dc02e210ed40aafbe689e4494fa66ef79843ee442718b10e0ef8fc`。下方同步清单保持 12 项，逐项核对当前候选。比较 `254b400d..HEAD` 的 `skills/loom` 差异为空，R54 +0 B。临时依赖链接及 npm 缓存已清理，工作树干净。

原件在 `/private/tmp/lw-aec2d4e4-6a6d-4b60-9b6d-eec9c4097a2d/t/claude-accounts-ccbaga-file/`，含 `red.tap`、`green-focused.tap`、`green-scoped.tap`、首次及最终 lint 日志、三份校验日志、同步清单和最终 Git 状态。由 Leader 随原卡立即更新门禁候选，Super 在合入前办理下列仓外同步。

### 合入前仓外同步

从卡面工作树执行 `git diff --name-status 254b400d..HEAD -- lib/agent-accounts lib/agent-cli-render`，退出 0，操作和路径与下表逐项相符，共 12 项。Leader 使用追加 30 的沙箱证据更新 `G-CLAUDE-ACCOUNTS-DEV-1` r3 候选。Super 在合入前按下表同步仓外模块。

| 仓内模块 | 仓外目录 | 操作 | 模块内相对路径 |
| --- | --- | --- | --- |
| `lib/agent-accounts` | `/Users/sun/Code/exp-relay/agent-accounts` | 修改 | `MANIFEST.sha256` |
| `lib/agent-accounts` | `/Users/sun/Code/exp-relay/agent-accounts` | 修改 | `README.md` |
| `lib/agent-accounts` | `/Users/sun/Code/exp-relay/agent-accounts` | 修改 | `cli/accounts.mjs` |
| `lib/agent-accounts` | `/Users/sun/Code/exp-relay/agent-accounts` | 修改 | `daemon/account-refresh.mjs` |
| `lib/agent-accounts` | `/Users/sun/Code/exp-relay/agent-accounts` | 修改 | `daemon/account-refresh.test.mjs` |
| `lib/agent-accounts` | `/Users/sun/Code/exp-relay/agent-accounts` | 修改 | `daemon/account-refresh/providers.mjs` |
| `lib/agent-accounts` | `/Users/sun/Code/exp-relay/agent-accounts` | 修改 | `daemon/accounts.mjs` |
| `lib/agent-accounts` | `/Users/sun/Code/exp-relay/agent-accounts` | 修改 | `index.mjs` |
| `lib/agent-accounts` | `/Users/sun/Code/exp-relay/agent-accounts` | 新增 | `lib/accounts/claude-identity.mjs` |
| `lib/agent-accounts` | `/Users/sun/Code/exp-relay/agent-accounts` | 修改 | `lib/accounts/view.mjs` |
| `lib/agent-cli-render` | `/Users/sun/Code/exp-relay/agent-cli-render` | 修改 | `MANIFEST.sha256` |
| `lib/agent-cli-render` | `/Users/sun/Code/exp-relay/agent-cli-render` | 修改 | `src/loom-manifest.mjs` |

### 254b400d 变基沙箱验收

以下命令从卡面工作树执行。卡面定向 195 项和轮换、续接补验 7 项均通过，0 失败、0 跳过、0 取消。`npm run lint` 退出 0，检查 522 个文件，0 错误。npm 输出一条 `http-proxy` 环境配置告警。

```sh
LOOM_WORKER_TMP="$TMPDIR" LOOM_NODE_ROOT=/Users/sun/.loom-cell/runtime \
  bin/loom-node test-support/run.mjs --test-force-exit --test-reporter=tap \
  'lib/agent-cli-render/test/*.test.mjs' cli/accounts-ccbaga.test.mjs cli/accounts.test.mjs \
  cli/global-accounts.test.mjs daemon/cli-skill-budget.test.mjs 'lib/agent-accounts/**/*.test.mjs'

LOOM_WORKER_TMP="$TMPDIR" LOOM_NODE_ROOT=/Users/sun/.loom-cell/runtime \
  bin/loom-node test-support/run.mjs --test-force-exit --test-reporter=tap \
  --test-name-pattern='role-name rotation uses the verified Claude slot' daemon/supervisor.test.mjs

LOOM_WORKER_TMP="$TMPDIR" LOOM_NODE_ROOT=/Users/sun/.loom-cell/runtime \
  bin/loom-node test-support/run.mjs --test-force-exit --test-reporter=tap \
  --test-name-pattern='role-name rotation uses|auditor self-rotation uses|Claude switch preserves' \
  daemon/supervisor.test.mjs daemon/lifecycle-resume.test.mjs

npm_config_offline=true npm_config_userconfig=/dev/null \
  npm_config_cache="$TMPDIR/claude-accounts-dev-1-rebase-254b/npm-cache" \
  LOOM_NODE_ROOT=/Users/sun/.loom-cell/runtime npm run lint
```

在 `lib/agent-accounts` 和 `lib/agent-cli-render` 各用 `git ls-files --deduplicate -z -- . ':(exclude)MANIFEST.sha256' | xargs -0 shasum -a 256 --` 重算清单。各模块目录的 `shasum -a 256 -c MANIFEST.sha256` 均退出 0，分别为 49/49 和 20/20。清单自身 SHA-256 分别为 `da5127a4780f4064760b946241a26de94557edf73e90c2ba79af3cca2b2a3e8c` 和 `51eb9fd80d53a5e878ef941a4e974e4f6bf14003f57dc25af8df943303a06ae8`。上游轮换模块 `lib/agent-lifecycle` 的清单亦经同一命令验得 33/33。

`git merge-base --is-ancestor 254b400deaf806f5bdaff1ad10c68c4c082153cf HEAD` 和 `git diff --check 254b400d..HEAD` 均退出 0。`git diff --stat 254b400d..HEAD -- skills/loom` 输出为空，R54 +0 B。测试和 lint 使用仅在验收期间链接的 `254b400d` release 依赖。移除链接后 `git status --short` 输出为空。

原件在 `/private/tmp/lw-aec2d4e4-6a6d-4b60-9b6d-eec9c4097a2d/t/claude-accounts-dev-1-rebase-254b/`，含 `rebase.log`、`range-diff.log`、`scoped-tests.tap`、`rotation-red.tap`、`rotation-green.tap`、`lint.log`、三份 `*-shasum.log` 和 `sync-git-diff.log`。

---

## CLAUDE-ACCOUNTS-DEV-1-REBASE

根据 Auditor 结论，将 `feat/claude-accounts-dev-1` 从 `c2c232965d3d2bf328802b597b1c022687a2f767` 变基到 `main` 的 `74c48fd91fef57e6fc1443838b728c7033b724a4`。在卡面工作树 `/Users/sun/Code/loom-pilot2/.worktrees/CLAUDE-ACCOUNTS-DEV-1` 执行 `loom card check`，退出 0，绑定、分支、基线、空 WIP 和裁决账本摘要均核验通过。变基后的代码候选为 `39ad362e3beddd9528e0323e258e5e41000b5b6f`。审计原件 SHA-256 为 `f1ac1a76fc1d2bff789ccc808930dbd15b8e6df3c04c3a09f3122d1445abbbde`。 [Auditor 结论](/Users/sun/Code/loom-pilot2/.project/audit-claude-accounts-dev-1.md)

`git rebase 74c48fd91fef57e6fc1443838b728c7033b724a4` 逐提交遇到 `cli/launch.test.mjs`、`cli/launch.mjs` 及两份模块校验清单的 `CONFLICT (content)`。启动代码和测试的导入保留双方所需项。清单在各模块内用 `git ls-files --deduplicate -z -- . ':(exclude)MANIFEST.sha256' | xargs -0 shasum -a 256 --` 按合并后的文件重建，`git rebase --continue` 完成变基。

### 合入前仓外同步

补修候选相对 `main` 的 `eca9f4d4` 执行 `git diff --name-status eca9f4d4 HEAD -- lib/agent-accounts lib/agent-cli-render`，退出 0。候选与仓外原件分别执行 `diff -rq`，两次均退出 1 并报告差异。两种比对得出的待同步清单一致，12 个文件的路径沿用本报告首节的清单。Super 在合入前进行同步，交付候选由 Leader 接收。

同步验收从卡面工作树执行以下两条命令，以均退出 0 且输出为空为准。CCBaga 显式导入边界按 Super 裁决 `d3fd0752` ②执行。

```sh
diff -rq lib/agent-accounts /Users/sun/Code/exp-relay/agent-accounts
diff -rq lib/agent-cli-render /Users/sun/Code/exp-relay/agent-cli-render
```

### 变基后验证

专项测试从卡面工作树执行，退出 0，187 通过、0 失败、0 跳过。`npm run lint` 使用离线 npm 配置及固定 release `74c48fd9` 的依赖，退出 0，`Loom lint passed (523 files).`。真机与登录验收由后续授权处理。

```sh
LOOM_WORKER_TMP="$TMPDIR" LOOM_NODE_ROOT=/Users/sun/.loom-cell/runtime \
  bin/loom-node test-support/run.mjs \
  cli/accounts-ccbaga.test.mjs cli/global-accounts.test.mjs cli/accounts.test.mjs \
  cli/launch.test.mjs daemon/lifecycle-resume.test.mjs 'lib/agent-accounts/**/*.test.mjs'

npm_config_offline=true npm_config_userconfig=/dev/null \
  npm_config_cache="$TMPDIR/claude-accounts-rebase/npm-cache" \
  LOOM_NODE_ROOT=/Users/sun/.loom-cell/runtime npm run lint
```

在两个模块目录分别运行 `shasum -a 256 -c MANIFEST.sha256`，均退出 0。`lib/agent-accounts` 的 49 项和 `lib/agent-cli-render` 的 20 项均为 `OK`。清单自身的 SHA-256 分别为 `a25f7ab968d87c4905d7384dcb2a823d5f9f7ed9a6ade76eea11d29d382d2230` 和 `87732fe71e96d3bf89ff9529411a2518012dd73ac4d05282b2d6b9ad4d6e4f78`。`git merge-base --is-ancestor 74c48fd91fef57e6fc1443838b728c7033b724a4 HEAD` 和 `git diff --check 74c48fd91fef57e6fc1443838b728c7033b724a4 HEAD` 均退出 0。

验证原件在卡私有 `/private/tmp/lw-5f2485aa-9bee-4ed2-8594-dd02ecb7351e/t/claude-accounts-rebase/`，包括 `scoped-tests.tap`、`lint.log`、`agent-accounts-shasum.log`、`agent-cli-render-shasum.log`、`sync-git-diff.log` 及两份 `*-external-diff.log`。

---

## CLAUDE-ACCOUNTS-DEV-1-FIX

卡面工作树 `/Users/sun/Code/loom-pilot2/.worktrees/CLAUDE-ACCOUNTS-DEV-1` 的 `"$LOOM_BIN" card check` 退出 0，核验基线 `54bfcc0617dfcde77032c356b23a6db9fd2f7132`、分支 `feat/claude-accounts-dev-1` 和空 WIP。Super 补充 `889fd5e9` 的 RED 提交为 `798ef6693237cc9b130b11e9976084e76321fb79`。同一测试入口加 `--test-name-pattern="loom accounts shows full Codex emails" cli/accounts.test.mjs`，退出 1，原文本输出将自动生成的 `magpie-…` 写入账号行。

入口夹具的 RED 用同一入口加 `--test-name-pattern="prompt smoke distinguishes a missing Claude entry" daemon/upgrade.test.mjs`，退出 1，原路径收到 `entry-unavailable`。将合成文件移到测试 HOME 的 `.local/bin/claude` 后，原有的 `missing`、`version-unrecognized` 和包装器诊断断言均通过。

项目、全局、详细和 Codex 存档列表的本地文本优先显示已归档账号的完整邮箱。没有可用邮箱时，文本回退到自定义别名或脱敏身份，自动生成的 Magpie 编号从账号行隐藏。JSON 维持原脱敏契约。CLI 回归使用同一掩码的两个合成邮箱和一个缺少归档的历史账号，覆盖完整邮箱、可选别名和回退。

```sh
bin/loom-node test-support/run.mjs --test-force-exit --test-reporter=tap \
  daemon/upgrade.test.mjs lib/agent-accounts/lib/accounts/view.test.mjs \
  lib/agent-accounts/cli/accounts.test.mjs cli/accounts.test.mjs cli/global-accounts.test.mjs
bin/loom-node test-support/run.mjs --test-force-exit --test-reporter=tap \
  --test-name-pattern="parseCodexAuth|imports read-only into a private archive|import replay uses the same terminal result" \
  lib/accounts/codex-vault.test.mjs lib/accounts/codex-magpie-handoff.test.mjs
npm_config_offline=true npm_config_userconfig=/dev/null \
  npm_config_cache="$TMPDIR/claude-accounts-fix/npm-cache" npm run lint
```

卡面五文件共 63 项，62 通过、1 失败、0 跳过、0 取消，退出 1。两项卡面回归均通过。唯一失败为 `live legacy rights, Worker TTL and Status TUI survive an authenticated hot upgrade`，执行 `bin/loom spawn worker …` 时沙箱返回 `EPERM: operation not permitted, lstat '/Users/sun/.loom/accounts/codex'`。在卡私有临时目录解包 `git archive 54bfcc0617dfcde77032c356b23a6db9fd2f7132`，同一测试入口加 `--test-name-pattern="live legacy rights, Worker TTL and Status TUI" daemon/upgrade.test.mjs` 单独复跑，1 项失败、退出 1，报相同错误。Codex 归档与 Magpie 定向补验另有 4 项通过、0 失败，退出 0。Lint 检查 514 个文件，0 错，退出 0。

从 `lib/agent-accounts` 按 `git ls-files --deduplicate -z -- . ':(exclude)MANIFEST.sha256' | xargs -0 shasum -a 256 --` 重建清单。两模块分别执行 `shasum -a 256 -c MANIFEST.sha256`，退出 0，49/49 与 20/20 均为 `OK`。清单自身 SHA-256 分别为 `da5127a4780f4064760b946241a26de94557edf73e90c2ba79af3cca2b2a3e8c` 与 `87732fe71e96d3bf89ff9529411a2518012dd73ac4d05282b2d6b9ad4d6e4f78`。本报告首节的同步清单逐项对应 Git 和仓外只读差异，由 Super 合入前同步。`git diff --stat eca9f4d4..HEAD -- skills/loom` 输出为空，R54 +0 B。

原件在 `/private/tmp/lw-5691ddb9-4733-4f11-89d9-15435043a234/t/claude-accounts-fix/`，包括 `codex-red.tap`、`claude-red.tap`、`scoped-green.tap`、`baseline-hot-upgrade.tap`、`vault-green.tap`、`lint.log`、两份 `*-shasum.log`、`sync-git-diff.log` 及两份 `*-external-diff.log`。候选和沙箱偏差随原卡由 Leader 接收。

---

## CLAUDE-ACCOUNTS-DEV-1-FIX 的 CCBaga OAuth 扩展

以下记录为追加 30 生效前的历史验证。当前 CCBaga 写入范围和验收以本报告首节追加 30 为准。

按 Super 裁决 `d3fd0752` ②（选 B）在同一工作树继续，受管 `"$LOOM_BIN" card check` 退出 0。续作起点为干净的 `feat/claude-accounts-dev-1`，HEAD `842f5ede186caefc51dad42637b98b0f9cf3fbd8`。RED `0a75a661d5f86601fe7382ee9deefbea50ccd2dd`。旧断言只检查登记空目录。新断言检查 `0600` 槽配置、按 NFC 路径哈希的专属 Keychain 服务，以及有凭据 `ready`、无凭据 `login-required` 的回执和状态。

归档通过认证与身份核对后，优先从 manifest 精确匹配的 Keychain 服务取得 OAuth，按需回退到归档内的凭据文件。写入器经 stdin 收取凭据，使用后清零 Buffer。专属条目按本机用户和请求所有权标记提交及回滚。`LOOM_ADDR` 只要存在就拒绝。只有设定 `LOOM_EXTERNAL_SUPER=1` 的外部 shell 可导入。离线夹具覆盖默认项与默认目录守恒、恶意字段与写入错误的输出隔离、重试、幂等和回滚。[导入数据与回滚边界](docs/research/2026-12-02-claude-accounts-ccbaga-import.md)

```sh
bin/loom-node test-support/run.mjs --test-force-exit --test-reporter=tap cli/accounts-ccbaga.test.mjs
bin/loom-node test-support/run.mjs --test-force-exit --test-reporter=tap \
  cli/accounts-ccbaga.test.mjs cli/accounts.test.mjs cli/global-accounts.test.mjs \
  cli/launch.test.mjs cli/loom.test.mjs daemon/account-wiring.test.mjs lib/agent-cli-render/test/core.test.mjs
npm_config_offline=true npm_config_userconfig=/dev/null \
  npm_config_cache="$TMPDIR/claude-ccbaga-slot-restore/npm-cache" npm run lint
```

首条命令在 RED 退出 1，13 项中 5 项按预期失败。第二条在 GREEN 退出 0，124 通过、0 失败、0 跳过、0 取消，包含 15 项 CCBaga 夹具测试。Lint 检查 515 个文件，0 错，退出 0。Keychain 测试使用注入的离线 mock。原生桥接探针用合成 stdin 验证 JXA 参数、字节输入和 Security 常量，真实 Keychain 写入及 CCP 现场探测仍待授权验收。

两个模块分别执行 `shasum -a 256 -c MANIFEST.sha256`，49/49 和 20/20 均为 `OK`，退出 0。`lib/agent-cli-render/MANIFEST.sha256` 随 CLI 帮助更新而重算，清单自身 SHA-256 为 `14ada588779e049894ce835c8a3742dc919d7fb17b23de79000271aeaa37c0c7`。首节所列 12 项同步路径与 Git 和仓外只读差异一致。`git diff --stat eca9f4d4..HEAD -- skills/loom` 输出为空，R54 +0 B。

原件保存在 `/private/tmp/lw-5691ddb9-4733-4f11-89d9-15435043a234/t/claude-ccbaga-slot-restore/`，含 `red.tap`、`green-scoped.tap`、`lint.log`、`bridge-probe.log`、两份 `*-shasum.log` 和三份同步差异日志。Leader 接收固定候选，Super 在合入前办理仓外模块同步和获准的现场验收。

---

CLAUDE-ACCOUNTS-DEV-1-CCBAGA 已按 0.2.50 源码补齐归档认证与离线槽位导入，后续认证走 CCP。

## CLAUDE-ACCOUNTS-DEV-1-CCBAGA 源码补验

- 基线 `26507d473d574b115fb0658b4fac98149d23a00d`，研究 `371dfcb8`，RED `768d399b2af58b132ac7e7a52b717c6b38140136`，代码候选 `25cf9586257a3c93f65b8a73425511c30688bdad`。受管首检 `"${LOOM_BIN:-$(command -v loom)}" card check` 退出 4，原错 `Card check cannot reach loomd.sock (EPERM).` 按原卡授权以 `git status --short --branch` 和 `git rev-parse HEAD` 核对干净工作树、分支和上一轮提交。裁决账本摘要仍为 `8ff5322d92a0c64c5bf7cfcdc17db015f363d4a531f22003f7d3c824f14e0cd8`。
- 对本机 clone 使用 `git show` 和固定提交间的 `git diff` 只读比对。CCBaga 0.2.50 对应 `568fed199dcdf22468186449116c9ab4cfa6de62`，clone HEAD 为 `6db5ad55e799c5b020be8ff5e4def2c147cd5602`。证据落在同一研究文件，含 v3 表、密钥与帧字节布局、Zstd/gzip、GNU tar、OAuth 元数据和浏览器槽的精确源码行号。 [CCBaga 导入调研](docs/research/2026-12-02-claude-accounts-ccbaga-import.md)
- 新登记从只读快照验证归档帧及末尾，核对 SQLite 的密文字节数、身份 ID 和 HMAC，并与操作者提供的期望 Claude 身份比对。支持 Zstd 与旧 gzip，保持账号表原子提交、同 UUID 回放、默认槽隔离和 `cellEgress`。两遍流式读取在表锁外进行，提交时重核源快照。归档文件只作输入，凭据后端由后续获准的 CCP 登录建立。用法见 [账号文档](docs/ACCOUNTS.md#从-ccbaga-登记-claude-槽位)。

### 固定候选验证

在 `/Users/sun/Code/loom-pilot2/.worktrees/CLAUDE-ACCOUNTS-DEV-1` 执行，原件在本卡私有 `$TMPDIR`。

- RED 首次运行 `LOOM_NODE_ROOT=/Users/sun/.loom-cell/runtime bin/loom-node test-support/run.mjs cli/accounts-ccbaga.test.mjs` 退出 1。原有 4 条通过，新增 5 条预期失败，因为旧实现接受了损坏、错配的档案和错误期望身份。原件 `claude-ccbaga-source-red.tap`。
- GREEN 下方回归退出 0，76 通过、0 失败、0 跳过。9 条 CCBaga 夹具覆盖分帧 Zstd、旧 gzip、GNU 长名称、SQLite HMAC、目录 ID、损坏/截断/尾随、错误密钥、拒绝链接、组织和邮件错配、默认槽守恒、回滚与幂等。原件 `claude-ccbaga-source-green.tap`。
- `npm run lint` 使用离线 npm 配置和固定 release 依赖，退出 0，`Loom lint passed (517 files).` 原件 `claude-ccbaga-source-lint.tap`。真实 CCBaga、凭据、Keychain、CCP 文件和全量 `npm test` 在本轮验证范围之外。
- 在 `lib/agent-accounts` 与 `lib/agent-cli-render` 各运行 `shasum -a 256 -c MANIFEST.sha256`，两处均退出 0，共 69 项通过。原件 `claude-ccbaga-source-manifests.tap`。

```sh
LOOM_NODE_ROOT=/Users/sun/.loom-cell/runtime bin/loom-node test-support/run.mjs \
  cli/accounts-ccbaga.test.mjs cli/global-accounts.test.mjs cli/accounts.test.mjs \
  cli/launch.test.mjs daemon/lifecycle-resume.test.mjs
```

Leader 接收代码候选和报告。Super 在获准合入前按本报告首节的清单同步 `lib/agent-accounts` 的 10 个文件及 `lib/agent-cli-render` 的 2 个文件。真机透传和登录仍属后续获准验收。

---

CLAUDE-ACCOUNTS-DEV-1-CCBAGA 已交付 CCBaga 身份元数据导入和隔离槽位登记，后续认证走 CCP。

## CLAUDE-ACCOUNTS-DEV-1-CCBAGA

- 工作树 `/Users/sun/Code/loom-pilot2/.worktrees/CLAUDE-ACCOUNTS-DEV-1`，分支 `feat/claude-accounts-dev-1`。基线 `9a8a77bf9c580aaefb2a31fed63bcfeb0ee6c02b`，研究 `ae043ac102d66495bc8f4d8e076a4f474b58b47b`，RED `a6e7d4fa102a33d3c6a68c0a5ae0f222779dc11b`，代码候选 `4d0743ab011a660255fbbab06b4ddcef0f0ae523`。本报告单独提交。
- 受管首检 `"${LOOM_BIN:-$(command -v loom)}" card check` 退出 4，原错为 `Card check cannot reach loomd.sock (EPERM).` 依卡面授权，用 `git rev-parse HEAD`、`git status --short` 和分支状态核对指定基线和干净工作树。账本 SHA-256 为 `8ff5322d92a0c64c5bf7cfcdc17db015f363d4a531f22003f7d3c824f14e0cd8`。

### 导入边界与用法

CCBaga-A 静态归档可含原生 Claude Code OAuth 和默认域 Keychain 快照。CCBaga-B 的浏览器槽是独立来源。可交付路线是从已暂停的 v3 SQLite 目录登记独立槽位，由 CCP 完成后续原生登录。合成测试中的 `key.bin` 和加密 `.baga` 只经过文件属性检查。研究原件与适用证据见 [CCBaga 导入调研](docs/research/2026-12-02-claude-accounts-ccbaga-import.md)。

```sh
LOOM_EXTERNAL_SUPER=1 loom admin accounts claude ccbaga import CCBAGA_ID \
  --from-vault /absolute/private/identity-vault --account-ref team-a \
  --operation-id 00000000-0000-4000-8000-000000000001 --confirm-source-paused \
  --expected-email team-a@example.test --cell-egress cell-east --json
```

- 使用 `expectedEmail` 或 `expectedIdentity` 登记操作者提供的期望身份。两者同时设置时，现有 CCP 身份核验要求均匹配。保留 `cellEgress` 配置。缺省模型为 `sonnet`。
- 在全局表锁下登记隔离空目录与 `ccbagaImport` 元数据。相同请求返回原回执。同 UUID 改参或换 UUID 重复登记同一源身份均拒绝。发布前失败回收本次创建的空目录。进程中断遗留的私有空目录可由原 UUID 接续。
- 回执状态为 `login-required`。显式选择前既有全局指针、隐式选槽与旧默认会话续接继续有效。发布前后的目录和注册状态分别处理。实际 CCP 目录透传、原生登录及凭据后端验收需另行授权。本轮在合成夹具中验证，并保留默认槽哨兵、源文件字节及老槽位选择。

### 离线验证

命令从卡面工作树执行，证据保存在本卡私有 `$TMPDIR`。

| 检查 | 退出与结果 | 原件 |
| --- | --- | --- |
| RED `LOOM_NODE_ROOT=/Users/sun/.loom-cell/runtime bin/loom-node test-support/run.mjs cli/accounts-ccbaga.test.mjs` | 退出 1，3 条预期失败。原实现无 CCBaga 导入入口，未到达登记、源闭锁及回滚断言。 | `claude-ccbaga-red.tap` |
| GREEN 见下方命令 | 退出 0，353 通过、0 失败、2 条测试因沙箱禁止嵌套 Seatbelt 跳过。CCBaga 4 条通过，涵盖真实 CLI 分派、同 UUID 回放、不同 UUID 去重、源暂停及恢复闸门、目标越界、重命名失败回滚、空目录接续与原隐式选槽。 | `claude-ccbaga-green-scoped.tap` |
| 基线换行复现 `bin/loom-node test-support/run.mjs --test-name-pattern='project scope resolves upward' cli/consolidate.test.mjs` | 从工作树内导出的 `9a8a77bf` 快照执行，退出 1。沙箱长临时路径在 `loom status --project` 后换行，基线与候选触发同一断言，最终回归仅排除此项。 | `claude-ccbaga-baseline-wrap.tap`、`claude-ccbaga-green.tap` |
| `npm run lint` | 退出 0，`Loom lint passed (516 files).` 使用工作树内临时依赖链接及离线 npm 配置。 | `claude-ccbaga-lint.tap` |
| `shasum -a 256 -c MANIFEST.sha256` | 在 `lib/agent-accounts` 与 `lib/agent-cli-render` 分别退出 0，49 和 20 项通过。 | `claude-ccbaga-manifests.tap` |

```sh
LOOM_NODE_ROOT=/Users/sun/.loom-cell/runtime bin/loom-node test-support/run.mjs \
  --test-skip-pattern='project scope resolves upward' \
  'lib/agent-accounts/**/*.test.mjs' 'lib/agent-cli-render/test/*.test.mjs' \
  cli/accounts-ccbaga.test.mjs cli/global-accounts.test.mjs cli/accounts.test.mjs \
  cli/accounts-codex-vault.test.mjs cli/launch.test.mjs cli/consolidate.test.mjs \
  'daemon/account-*.test.mjs' daemon/worker-environment.test.mjs \
  daemon/lifecycle-resume.test.mjs daemon/cli-skill-budget.test.mjs
```

首轮 RED 启动曾因试用的依赖目录缺少 `string-width` 提前退出。改用固定 release `386d06b3` 的依赖后取得上述三条预期失败。准备基线快照时，工具守卫拒绝了清理子命令 `rm -rf -- "$baseline_dir"`，原错为 `rm -f style commands are not permitted. Use a safer approach`。改由 Python `TemporaryDirectory` 创建和清理该工作树内的快照。此次未运行全量 `npm test`、真实登录、真实凭据读取或 Keychain 查询。

### 仓外同步与交接

Leader 本轮接收代码候选与证据。Super 在获准合入前同步下面两项至 `/Users/sun/Code/exp-relay/agent-cli-render` 并核对 `diff -rq`。清单自身 SHA-256 为 `3a058670f6df5e30c3750927e972facc63fb3a6d7d061c2cb9abbf54ad1caa98`。

| 操作 | 相对路径 |
| --- | --- |
| 修改 | `MANIFEST.sha256` |
| 修改 | `src/loom-manifest.mjs` |

本补充卡的原基线 `9a8a77bf` 已包含 `lib/agent-accounts` 待同步的九项改动。两模块当前待同步路径和清单摘要以本报告首节为准，由 Super 办理。

---

CLAUDE-ACCOUNTS-DEV-1 已交付 Claude 多账号槽位、CCP 启动、历史续接和逐槽额度闭锁，并通过离线验收。

## CLAUDE-ACCOUNTS-DEV-1

- 工作树 `/Users/sun/Code/loom-pilot2/.worktrees/CLAUDE-ACCOUNTS-DEV-1`，分支 `feat/claude-accounts-dev-1`。基线 `982bec1987d3e4c33ebfde8031fb74b8886cf9fc`，RED `fbe3f7c1f3690de4faa4811ad2afe1d975f339ff`，已验收的代码提交 `2d36dfde2a0e51deef9f87b0952a69e2d6001d7b`。本报告单独提交。
- 首检执行 `"$LOOM_BIN" card check`，退出 4，原错误为 `Card check cannot reach loomd.sock (EPERM).` 按卡面授权，`git rev-parse HEAD`、`git status --short` 和 `git branch --show-current` 退出 0，确认基线、干净工作树和指定分支。裁决账本 SHA-256 为 `8ff5322d92a0c64c5bf7cfcdc17db015f363d4a531f22003f7d3c824f14e0cd8`。调研原件为 `docs/research/2026-12-02-claude-accounts.md`，提交 `efae37ba6688db6eed13aa8ed5a17072e1f0001f`。

### 账号表与行为

| 项目 | 交付 |
| --- | --- |
| 全局表与项目策略 | 支持多条 `cli: "claude"` 档案。每条记录保留 `accountRef`、`configDir`、`models` 和可选的 `alias`。保留 `default` 引用给未登记的旧默认槽。合并全局与项目策略后再次校验。 |
| 槽位与离线碰撞检查 | 规范绝对路径。拒绝目录和父路径软链接、共享或嵌套槽位，以及软链接的 `projects`。以 NFC 路径的 SHA-256 前八位检查 macOS Keychain 服务名后缀碰撞。夹具路径的碰撞值为 `c7b05540`。 |
| 身份 | `expectedEmail` 为完整邮箱，忽略大小写。`expectedIdentity` 为账号 ID 或 `账号ID:组织ID`。两字段都设置时均需匹配。受管会话保存该槽目录、核对过的非敏感身份摘要和原生会话 ID。 |
| Cell 出口 | `cellEgress` 是可选字符串标识，首字符须为字母或数字，最多 128 个字符，允许 `_.:-`。该字段只参与配置校验、存取和合并。 |
| CCP 与环境 | 手工、项目 TUI/OAR、独立 Super、额度和身份探针经 `/Users/sun/.local/bin/claude`。共用槽位注入逻辑，显式槽位将 `CLAUDE_CONFIG_DIR` 与 `CLAUDE_SECURESTORAGE_CONFIG_DIR` 设为同一目录。多个槽位缺 active 时拒绝创建新会话，显式额度刷新仍逐槽处理。 |
| 指针切换与续接 | `loom accounts switch claude <ref>` 使用全局表原有的文件锁和原子写入。项目覆盖仍有效。在途会话保留原绑定。受管续接检查原注册引用、目录、CCP 返回的身份和原槽 transcript，并保留高级角色的版本和空闲证据。登记槽启用后，未知或原先未绑定的 UUID 不能借用当前槽。旧的未登记单槽模式保留既有续接规则。 |
| 坏目录与独立额度 | 缺失、非目录或不可访问的登记路径在调用 CCP 前失败。探针按提供商锁逐槽运行，核对登记和目录实例，在查询前后核对订阅身份，保留既有零计费守卫。按 `claude:<accountRef>` 记录结果。身份未知或不符时保留旧额度并标陈旧。未绑定的旧证据不按新激活槽归账。 |

配置示例见 [账号文档](docs/ACCOUNTS.md)。本卡的推进范围为开发和离线单测、夹具测试。Claude 进程调用由测试运行器限制在夹具。现场登录、真实 `/usage`、CCP 透传和出口行为属于后续现场验收。

### 仓外模块同步

以下九个路径相对于 `/Users/sun/Code/exp-relay/agent-accounts`，由 Super 在获准的同步步骤中使用。同步后使用 `diff -rq lib/agent-accounts /Users/sun/Code/exp-relay/agent-accounts` 核对两份模块。

| 操作 | 相对路径 |
| --- | --- |
| 修改 | `MANIFEST.sha256` |
| 修改 | `README.md` |
| 修改 | `daemon/account-refresh.mjs` |
| 修改 | `daemon/account-refresh.test.mjs` |
| 修改 | `daemon/account-refresh/providers.mjs` |
| 修改 | `daemon/accounts.mjs` |
| 修改 | `index.mjs` |
| 新增 | `lib/accounts/claude-identity.mjs` |
| 修改 | `lib/accounts/view.mjs` |

### RED、GREEN 与 lint

在卡面工作树执行以下 RED 命令。退出 1，六条回归均失败。原实现拒绝新账号字段，在歧义时仍尝试解析 CCP，启动只设置一个目录选择变量，额度结果缺按槽键，旧续接也没有登记身份闸门。生产逻辑修改前已提交这些断言。

```sh
LOOM_NODE_ROOT=/Users/sun/.loom-cell/runtime bin/loom-node test-support/run.mjs \
  --test-name-pattern='Claude registration|manual Claude rejects|Claude session environment|registered Claude probes|registered Claude probe never|registering Claude slots' \
  cli/global-accounts.test.mjs cli/launch.test.mjs daemon/account-wiring.test.mjs \
  daemon/lifecycle-resume.test.mjs daemon/worker-environment.test.mjs \
  lib/agent-accounts/daemon/account-refresh.test.mjs
```

同一工作树在代码候选执行以下 GREEN 命令。退出 0，208 项通过，0 失败，2 项现有测试因沙箱禁止嵌套 Seatbelt 自动跳过。跳过项覆盖原生 Worker 写入和受限 Worker 的 Git 提交。新增正例验证切到 B 后 A 的在途记录未改动，A 原生 UUID 继续使用 A。改用相同邮箱、不同账号 ID 的夹具后 A 被拒绝续接。额度夹具验证了保留旧值、标陈旧和另一槽持续更新。Worker 测试以合成 OS home 和进程表隔离宿主依赖。日志保留在本卡临时目录的 `claude-accounts-candidate.tap`。

```sh
LOOM_NODE_ROOT=/Users/sun/.loom-cell/runtime bin/loom-node test-support/run.mjs \
  'lib/agent-accounts/**/*.test.mjs' cli/global-accounts.test.mjs \
  cli/accounts.test.mjs cli/accounts-codex-vault.test.mjs cli/launch.test.mjs \
  daemon/account-*.test.mjs daemon/worker-environment.test.mjs \
  daemon/lifecycle-resume.test.mjs daemon/cli-skill-budget.test.mjs
```

同一工作树执行以下 lint 命令。退出 0，`Loom lint passed (514 files).` 日志为 `claude-accounts-lint.tap`。验证使用工作树内指向现有依赖的临时链接，交付前移除。测试范围为上述受影响套件。

```sh
npm_config_offline=true npm_config_userconfig=/dev/null \
  npm_config_cache="$TMPDIR/loom-npm-cache" LOOM_NODE_ROOT=/Users/sun/.loom-cell/runtime npm run lint
```

从 `lib/agent-accounts` 执行 `shasum -a 256 -c MANIFEST.sha256`，退出 0，49 文件均为 `OK`。清单自身 SHA-256 为 `149d0d2cee7a221e0382479fedff1f534ee4e467bdc63be03077ee18915a2e70`。同步文件列表来自 `git diff --name-status 982bec1987d3e4c33ebfde8031fb74b8886cf9fc 2d36dfde2a0e51deef9f87b0952a69e2d6001d7b -- lib/agent-accounts`。

---

REMINDER-BACKOFF-1 已通过专项验收，额度暂停仍会首报，超限后停止发送，未结事项继续显示在待办和 status 中。

## REMINDER-BACKOFF-1

- 工作树 `/Users/sun/Code/loom-pilot2/.worktrees/REMINDER-BACKOFF-1`，分支 `feat/reminder-backoff-1`。基线 `386d06b3af6e07c003f446e927ba2e4961c67ae6`，RED `6920deb2e6dfa14d59237dbb72f78694c76992b7`，已验收的代码提交 `5d3bf734fde6d7e8ab3ffac1853eab7ce81f0c7b`。本报告单独提交。
- 首检执行 `"$LOOM_BIN" card check`，退出 4，原错误为 `Card check cannot reach loomd.sock (EPERM).` 按卡面授权执行 `git rev-parse HEAD`、`git status --short`、`git branch --show-current`，均退出 0，匹配基线和分支，初始工作树干净。裁决账本 SHA-256 为 `8ff5322d92a0c64c5bf7cfcdc17db015f363d4a531f22003f7d3c824f14e0cd8`。

### 退避与计数

| 参数 | 默认或行为 |
| --- | --- |
| `repeatMs` | 首次到期立即发。此后距上次入队间隔为 10、30、90 分钟。既有显式序列按原配置执行，空数组保留首报及适用的升级。 |
| `maxReminders` | 可传正整数或待办类型到正整数的映射，映射的 `default` 为回退值。默认曲线最多 4 次，配置一次上级升级时最多 5 次。上级升级也计入上限。 |
| `escalateAfterMs` | 有升级收件人且尚有次数时，等最后一档退避间隔后升级。空序列的默认升级间隔为 60 分钟。 |
| `quotaMaxReminders` | 默认最多 2 次，首报计入。取额度上限、通用上限和现有退避序列允许次数中较小值。 |

提醒计数、下次提醒时间和 `silencedAt` / `silenceReason: 'max-reminders'` 写入 `reminders.sqlite`。入队批次保留原投递 ID，重启时对账。达到上限时清除下次提醒时间，`loom status --section todos` 显示「提醒已达上限」，JSON 保留静默标记。

### 额度场景

| 场景 | 首次提醒 | 后续和结案 |
| --- | --- | --- |
| 同账号 3% → 1% → 0% | 暂停事件首次到期即报，沿用给高级角色和 Super 的现有路由。 | 同一账号暂停事件沿用去重键和每个收件人的原待办 ID，只更新剩余额度和重置时间。确认恢复即结案。 |
| 暂停目标的长排队或结果等待 | 达到原等待阈值即报，写明额度暂停及已知的重置时间。目标不可收件时转向可收件的高级角色，必要时使用 Super 通知。 | 仍阻塞时按低上限继续。确认目标额度恢复，或原等待条件解除，即自动结案。 |
| 已知 `resetsAt` | 首报按待办到期时间。 | 后续时间取退避到期和重置时间中较晚者。重置时间延后会重排。多窗口同时阻塞时采用最晚的已知重置时间。 |

### 体外模块同步

Super 在合入前将以下 5 个修改文件同步到 `/Users/sun/Code/exp-relay/agent-reminders/`，路径均相对于该目录。同步后的验收命令为 `diff -rq /Users/sun/Code/exp-relay/agent-reminders lib/agent-reminders`，预期退出 0。

| 操作 | 文件 |
| --- | --- |
| 修改 | `MANIFEST.sha256` |
| 修改 | `README.md` |
| 修改 | `index.mjs` |
| 修改 | `sources.mjs` |
| 修改 | `test/reminders.test.mjs` |

### 验收记录

以下命令均在卡面工作树执行，测试临时根由卡私有 `$TMPDIR` 提供。

- RED 退出 1，0 通过、3 失败，日志 `$TMPDIR/reminder-red.log`。基线产品代码上分别观察到第四次提醒仍发出、衍生提醒发往原收件人、额度首报缺少重置时间。

  ```sh
  LOOM_WORKER_TMP="$TMPDIR" bin/loom-node test-support/run.mjs --test-name-pattern='递增退避|额度暂停衍生|逐 CLI 水位' 'lib/agent-reminders/test/*.test.mjs' daemon/supervisor.test.mjs
  ```

- GREEN 退出 0，模块、账号和状态 37 项，Supervisor 17 项，CLI 40 项。日志在 `$TMPDIR/reminder-green-wiring.log`、`$TMPDIR/reminder-green-supervisor.log` 和 `$TMPDIR/reminder-green-cli.log`。新断言验证跨重启的提醒计数和静默、额度通知沿用原待办 ID、未进入投递模块的暂停队列、重置时间后移，以及 status 对静默待办的展示。原入队中断用例仍断言只发一次，事件序列增加 `silenced`。

  ```sh
  LOOM_WORKER_TMP="$TMPDIR" bin/loom-node test-support/run.mjs 'lib/agent-reminders/test/*.test.mjs' daemon/account-wiring.test.mjs daemon/account-wiring-codex-agy.test.mjs daemon/account-notifications.test.mjs daemon/agent-status.test.mjs
  LOOM_WORKER_TMP="$TMPDIR" bin/loom-node test-support/run.mjs --test-name-pattern='working queue|逐 CLI 水位|notifies once for quota|quota failure|todo add|pilot decisions|门禁待办|live Status|status --live|gate completion closes|keeps an open todo|same-card warm dispatch' daemon/supervisor.test.mjs
  LOOM_WORKER_TMP="$TMPDIR" bin/loom-node test-support/run.mjs cli/loom.test.mjs
  ```

- `npm run lint` 退出 0，511 个文件通过，日志 `$TMPDIR/reminder-lint.log`。`git diff --check` 退出 0。模块目录内 `shasum -a 256 -c MANIFEST.sha256` 校验 10 个文件，退出 0。
- 初轮联合专项按文件误纳入 `daemon/schedule-wiring.test.mjs`，其 Claude headless 环境用例在 `lstat '/Users/sun/.local/state/loom/socket-auth'` 时收到沙箱 `EPERM`，联合命令退出 1。相关的队列调度用例已在 Supervisor 专项通过。

  ```sh
  LOOM_WORKER_TMP="$TMPDIR" bin/loom-node test-support/run.mjs 'lib/agent-reminders/test/*.test.mjs' daemon/account-wiring.test.mjs daemon/account-wiring-codex-agy.test.mjs daemon/account-notifications.test.mjs daemon/schedule-wiring.test.mjs
  ```

Loom CLI 格式化已组装，显式 JSON 保持原文档，R69 简报和隔离候选验证均通过。

## CLI 格式化组装

- 基线 `1ab0379ca073582f639619d64a17828447d43e1b`。代码候选 `c6230159c22c5cf5dcfb71ba772cba79270f089c`，分支 `assemble/cli-render`。本报告单独提交，候选发布目录固定在代码提交。
- 原件 `/Users/sun/Code/exp-relay/agent-cli-render` 与 `lib/agent-cli-render` 的 `diff -rq` 退出 0。两处 `shasum -a 256 -c MANIFEST.sha256` 核对 20 份文件。清单自身 SHA-256 为 `7cd9f4b14be548325f27da1ebcb4510abb05e2f1dbc8e72230cf6f3f132139ff`。
- 审计通过版清单有 114 条规范路径和 91 个别名。基线对账后为 126 条和 88 个。补录 `agy`、`claude`、`codex`、`opencode`、`kimi`，核对 `project resume`、`worker resume`、`admin doctor fixtures`、全局账号切换和迁移及 `status` 的 roster 和分页选项。原件只更新 Loom 命令声明、受影响的回放快照和校验清单。渲染库实现与审计版相同。

### 调用点与删除清单

| 代码候选调用点 | 行为 |
| --- | --- |
| [cli/loom.mjs:394](cli/loom.mjs#L394)、[cli/output.mjs:18](cli/output.mjs#L18) | Loom 的帮助、参数诊断和输出统一接 `parseInvocation`、`renderOutput`。两条流各自读取 TTY、列宽及配色环境。角色索引用 `loom skill` 按需生成。 |
| [cli/loom.mjs:353](cli/loom.mjs#L353)、[cli/legacy-json-error.mjs:39](cli/legacy-json-error.mjs#L39) | 默认错误走 stderr，显式 JSON 沿用原序列化、诊断字段和退出码。旧版 JSON 消息中的建议文字保留兼容构造，别名的跨流提示在显式 JSON 下静默。 |
| [cli/send.mjs:30](cli/send.mjs#L30)、[cli/surface.mjs:71](cli/surface.mjs#L71) | `send` 直接使用清单解析结果。旧拼写的特殊分流和 RPC 继续由现有处理器执行，包含 `ls`、通知与内存搜索的兼容 DTO。 |
| [cli/loom.mjs:258](cli/loom.mjs#L258)、[cli/state.mjs:52](cli/state.mjs#L52) | 待办、卡片和角色状态用列表。待办保留分页提示。旧 `state` 拼写及部分供脚本消费的默认操作回执保留 JSON。 |
| [cli/loom.mjs:884](cli/loom.mjs#L884)、[cli/status.mjs:397](cli/status.mjs#L397)、[cli/status-tui.mjs:247](cli/status-tui.mjs#L247) | 快照状态和账号详情在现有数据投影后交模块输出，管道中保留既有文本行边界。TUI pager 按行展示模块给出的诊断。TTY 图元及原生工具输出由原入口处理。 |
| [cli/upgrade.mjs:22](cli/upgrade.mjs#L22)、[cli/senior-tool.mjs:15](cli/senior-tool.mjs#L15) | 预检警告和授权工具的文本尾部接到相同的流处理。 |

删除的格式化代码为 `cli/surface.mjs` 的公开帮助表和 `publicHelp`，`cli/loom.mjs` 的散列帮助分支、通用 `emit`、`render` 和 `renderTodos`，`cli/send.mjs` 的独立普通与高级帮助及重复选项表，以及 `cli/control.mjs` 的 `spawnHelp`。仍写入历史 JSON 诊断的用法文字收缩为兼容消息。角色核心、启动提示、模块注入和模型请求均无改动。

### RED、GREEN 与 lint

- RED 在基线产品代码上运行 `bin/loom-node test-support/run.mjs --test-name-pattern='Loom separates human diagnostics' cli/consolidate.test.mjs`。1 失败，`loom xxx` 将旧机器错误写到 stdout。接入后同一用例 1 通过，并核查错误 JSON 字节、TTY 别名 stderr、`--` 后正文 `--json`、卡片双模式及原生命令帮助。
- 基线及候选使用同一专项命令。基线 428 通过，候选 429 通过，双方 0 失败。测试对显式机器消费者补了 `--json`，按新的分节和角色视图核帮助。测试中的 pilot-2 和 pilot-cell 均为临时合成夹具。
  ```sh
  bin/loom-node test-support/run.mjs cli/*.test.mjs lint/project.test.mjs daemon/cli-skill-budget.test.mjs daemon/role-text-acceptance.test.mjs daemon/account-wiring.test.mjs daemon/agent-status.test.mjs daemon/lifecycle-resume.test.mjs daemon/memory-wiring.test.mjs daemon/senior-tools.test.mjs daemon/socket-auth.test.mjs lib/accounts/codex-reset-consume.test.mjs
  ```
- 模块在副本内用 Node 26.13.1 执行 `node --permission --allow-fs-read=. --test-isolation=none --test`，23 通过。仓库执行 `bin/loom admin lint --source-only --project "$PWD"`，510 文件通过，`git diff 1ab0379c --check` 通过。未跑仓库全量。
- R69 两份规模合成夹具的人读摘要分别为 666 B 和 669 B，各 8 行，与基线逐项尺寸相同。工作队列夹具为 419 B。80 列 TTY 抽查为 332 B。

### 十条新旧命令对照

基线通过临时 detached worktree 运行，候选从固定 release worktree 载入。两份代码共用绝对项目路径、冻结时钟、80 列 TTY、`NO_COLOR`、合成索引和相同 RPC 应答。以退出码、双流以及 RPC 命令和参数比较。前 9 条退出 0，最后一条退出 2。新旧 RPC 调用及参数相同。

| 命令 | 基线 | 候选 |
| --- | --- | --- |
| `status` | 332 B，5 行 | 332 B，6 行，TTY 折行保留简报 |
| `todo list` | `todo-1 · 核对候选摘要与自检回执` | `ID / Owner / Stage / Subject` 表格，一个数据行 |
| `send worker Verify` | `OK send fixture-send-1` | stdout、stderr 及 RPC 参数逐项相同 |
| `card show SAMPLE` | 292 B 裸 JSON | 244 B，8 行，展示会话地址、卡片、运行时和状态 |
| `accounts` | 1,014 B，4 个运行时长行 | 1,014 B，按 80 列折为 10 行，旧别名提示仍在人读 stderr |
| `agy --help` | 原生夹具 49 B | 原生 argv 为 `["--help"]`，双流与基线相同 |
| `help agy` | 347 B，5 行说明 | 453 B，15 行，分列用法、参数、选项和示例 |
| `--help` | 3,520 B，103 行 | 2,481 B，45 行，根视图列出命令组及五个原生启动入口 |
| `ls --json` | stdout 512 B，stderr 旧提示 28 B | stdout 逐字节相同，stderr 0 B |
| `xxx --json` | 126 B，退出 2 | stdout 逐字节相同，stderr 0 B |

另外比较 `status --json`、`todo list --json`、`send worker Verify --json`、`card show SAMPLE --json`、`accounts --json`。五份 stdout 均逐字节相同，候选 stderr 均为空。包含表内两份在内共 7 份显式 JSON。原生 AGY 发给测试入口，未启动真实提供方。

### 候选 release 与摘要

- 固定目录 `/Users/sun/.loom-cell/releases/c6230159` 由 `git worktree add --detach` 创建。使用隔离 HOME、两份空 npm 配置和工作专用缓存执行 `bin/build-release`。Node 26.13.1，ABI 147，darwin/arm64。
- 构建 smoke 4 通过。另跑 `--test-name-pattern='live legacy rights' daemon/upgrade.test.mjs`，1 通过。对应 5 项在基线均通过。首轮 smoke 发现升级夹具把无 `--json` 的出错文档当作 JSON，改为显式请求后重建。首次 npm 初始化使用同一配置路径被拒，改用两份独立空配置。
- `bin/loomd --self-check` 的 `releaseDigest` 为 `dff1ba395a081f14a495a374b599fae1d76d5497427c6a50c958ea217f7459a4`，`digest` 为 `7ae24a6602922f704fa647abe389f52d4fbf8d9a9e455391c0a23cc249eea193`。从 `/Users/sun/.loom-cell/releases/0e426d65/daemon/release.mjs` 导入 `releaseDigest`，对固定目录分别以默认和 `{ legacy: true }` 重算，两个字段均一致。
- 仅保留指定候选。临时基线 worktree、早期候选、账号和 RPC 夹具、缓存及依赖链接均已清理。分支 `main` 仍为基线 SHA，未 push，未启用候选。现场校验限于读取卡面指定的 Auditor 结论。

---

隔离真机已验证 AGY h → c → h 启动身份和 Codex TUI Worker 闲置回收、同卡原生续接。

## ACCT-SWITCH-LIVE-1

代码候选 `bc8aefd9bcbcabafd1c5f5f018ea9543f58ae10c`，分支 `fix/acct-switch-live`，基线 `3ac34837`。报告单独提交，候选从代码提交构建。任务文件保留在工作区。

### AGY 全局切换与项目交接

全局切换在临时工作树组合 CLI-LAUNCH-2 `730eba6c` 与本卡的 AGY 修复 `d1b4fde9`，随后也敷入只涉及 TUI 首轮绑定的最终补丁。合并冲突采用 CLI-LAUNCH-2 的账号解析和跨账号暖复用校验。全局指针由 `LOOM_ACCOUNTS_FILE` 指向隔离表，项目关闭配额自动刷新。执行 `loom accounts switch agy c --json`、`loom accounts switch agy h --json`，各自在隔离项目启动新角色。启动请求留在 Loom 队列，宿主模型请求账本三次均为 0。

| 步骤 | 角色 | 原生日志账号 | Loom 核验 |
| --- | --- | --- | --- |
| 初始 h | Leader | `hevroncandler434` | `verified` |
| 切到 c | Auditor | `conquer9799` | `verified` |
| 切回 h | Leader | `hevroncandler434` | `verified` |

三个原生会话 ID 各异。切到 c 后原 h 仍在线且核验为 `verified`。隔离项目显式覆盖 h 时，切 c 回执包含 `projectOverride: "h"`。切回 h 后尝试按旧 c 会话续接，返回 `resume-mismatch`。验收驱动逐一停止三个隔离角色并确认退出。

项目级交接保留 `loom admin accounts switch agy` 的原有确认流程。监督器夹具执行 h → c → h，验证等旧 Worker 空闲、生成实际交接单、新开原生会话、旧会话关闭及切换队列清空。真机 c 只启动，当期没有执行需要首轮确认的项目级高级角色交接。

两份 pilot 仅做只读核对。两次索引快照均为 56 条 AGY 活跃记录，地址、会话 ID、终端和可核对的 PID 一致。pilot-cell Leader 在长间隔快照间从 `done` 进入 `working`，终端身份未变。

### AGY Leader 未核实根因

| 现场 | 原作业日志 | 日志头有 OAuth 行 | 原日志尾 128 KiB 有 OAuth 行 | 原作业有档案绑定 |
| --- | --- | --- | --- | --- |
| pilot-2 `t43x` | 已记录，236560 字节 | 有 | 无 | 无 |
| pilot-cell `t44y` | 已记录，224282 字节 | 有 | 无 | 无 |

两个终端当前代次都带 `--log-file`，对应作业中的日志路径，能确定它们在支持核验日志参数后启动。日志头的 `server_oauth.go:226` 认证行均为 h。旧逻辑既丢失了已移出日志尾部的启动证据，也因旧作业缺少 `account`、`accountDir` 且没有遗留 `agyAuthAccount` 得不到期望账号。对已核对 HC 地址、PID 和创建时间的旧作业，从同一终端启动参数恢复账号目录，再通过原有档案目录查期望账号。读取仍局限于这次启动的日志，末尾优先，末尾没有完整认证行时补读开头。用临时全局表和 CLI-LAUNCH-2 解析器只读重算，两条都得到 `verified`。缺少有效证据的旧会话仍显示 `unverified`，`mismatch` 和 `unverified` 继续允许投递。

```text
I1201 13:58:41.284350     392 server_oauth.go:226] OAuth: authenticated successfully as [h]
I1201 14:51:14.015595     298 server_oauth.go:226] OAuth: authenticated successfully as [h]
```

无头 AGY 1.5.21 另有独立问题。OAR 默认添加 `--process-per-session`，ACP 前端的指定日志有启动记录，OAuth 行却写到子进程的共享原生日志。Leader、Auditor 和 Super 已各自拥有独立会话宿主，因此让这三个角色在各自 ACP 进程内完成初始化。隔离实测中，原生 OAuth 行随即出现在本次启动的独立日志。

### TUI Worker 闲置回收

TUI Worker 有已确认结果和父级收据、无排队投递且确实空闲时，和 headless Worker 共用生命周期回收。关闭通过 agent-session，确认终端退出后移除窗格。名册记录 `offline / idle-reclaimed`，原生 ID 用于同卡续接。测试覆盖未结卡、排队、`working`、`keep`、`keepWarm` 及 Leader、Auditor TUI 保留。复活仍使用名册的上下文门限。

真实 TUI 的首轮启动之前可能没有原生 ID。旧实现即使后来绑定了相同 HC 终端的原生转录，也无法回收首轮结果，并把当时的不可续接永久保留在名册里。现在只有同一 HC 启动代次可补认首轮转录。在名册尚无原生 ID 时，首次绑定可信原生 ID 后重新评估可续接状态。

宿主使用原生 Codex `0.172.0`、真实 hc 和 `holder-v3`。模型响应来自本机回环夹具。Worker 得到父级原生收据后前移验收时钟 61 秒，旧窗格 `t1` 移除，名册恰登记一条生命周期提醒。同卡再派发返回 `dispatch=revived`，新窗格 `t2`，原生会话 ID 同为 `01a23211-10a6-7313-b1e6-6445c8aedc35`。前置实测曾用原生 AGY TUI，当时卡在首轮有输入收据却无结果的边界，最终回收和复活取证使用 Codex。清理后隔离进程、终端和项目均为 0。

### 凭据元数据

验收脚本用 `lstat` 比较文件 mtime 和大小，未打开、复制或打印凭据内容。两槽的最终换号轮逐文件一致。

| 档案及相对路径 | 验收前后 mtime ns | 前后大小 |
| --- | --- | --- |
| h `.gemini/antigravity-cli/antigravity-oauth-token` | `1796135416784552527` | 566 B |
| h `Library/Application Support/antigravity/credential-user-scope` | `1796135839415646423` | 17 B |
| c `.gemini/antigravity-cli/antigravity-oauth-token` | `1796134763006001316` | 562 B |
| c `Library/Application Support/antigravity/credential-user-scope` | 前后均不存在 | — |

较早的启动探针中，h token mtime 从 `1796135382117933760` 到 `1796135416784552527`，大小仍为 566 B。h 的 `credential-user-scope` 在后续 AGY TUI 探测前后也出现 mtime 变化，大小仍为 17 B。同期有现场原生 AGY 进程运行，未对写入进程做系统调用级归因。Loom 账号切换只写临时账号表，核验只打开各次进程自己的日志。项目交接回归也检查了两份只读合成凭据的 mtime 和大小。

### 验证与候选 release

- 先复现缺失的 AGY 启动日志、两种旧 TUI 日志场景、闲置回收缺口以及首轮才报告原生 ID 的情况。最终定向回归 8/8。
- 受影响集合覆盖 `daemon/memory-*`、`agent-status`、`hardening`、`supervisor`、`lifecycle-resume`、`upgrade`、Codex/AGY 账号接线、`agent-lifecycle` 和 `agent-session`。早期并行构建期间的受影响集合通过 526/527，其中 R69 的耗时断言超阈值。单独重跑 `agent-status` 3/3，通过时摘要 411 B、JSON 587 B。lint 检查 492 个文件通过。
- 固定 `bc8aefd9` 在 macOS 宿主执行 `npm test -- --test-concurrency=4`，退出 0，1983/1983 通过，失败、跳过及取消均为 0，用时 575 秒。最终全量的 R69 输出仍为人读 411 B、JSON 587 B。记录见 `full-final.log` 和 `full-final.exit`。
- 候选 release 位于 `/Users/sun/.loom-cell/releases/bc8aefd9`，Node `26.13.1`，ABI `147`。`bin/build-release` 退出 0，smoke 4/4，`bin/loomd --self-check` 通过。用 `/Users/sun/.loom-cell/releases/0e426d65/daemon/release.mjs` 的算法独立计算，完整摘要 `27b8eaa56378317a3d4fd82da1f349294c6a454ffd997e41a9f747dde19c97a0`、兼容摘要 `74b2c5e1334acd342fa27d8023f3b5d77bf66150a2c5bfc51a8fe4c5845b1298`，均与候选自检一致。
- 本卡未改 `lib/agent-*` 副本。`agent-lifecycle` 在宿主和仓外原件的清单各通过 22 项。

保留的脱敏证据位于 `/private/tmp/loom-acct-switch-evidence.501/`。`live-switch.mjs` 与 `live-switch-merged.log` 记录全局切换，预期三次 `verified`、三次 `modelRequests: 0`、清理计数 0。`pilot-auth-replay.jsonl` 记录现场日志只读重算。`live-tui-codex.mjs` 与 `live-tui-codex-final.log` 记录真实 TUI，预期为 `noticeCount: 1`、`paneRemoved: true`、`dispatch: "revived"`，新旧原生 ID 一致。测试前置失败另存 `red.log`、`legacy-red.log`、`auth-red.log`、`tui-context-red.log`、`tui-first-turn-red.log`。

---

## 既有生命周期验收

生命周期模块已接入 Loom，宿主全量 1981/1981，候选发布和隔离真机验收通过。

## 候选

- 分支 `assemble/lifecycle`，变基基线 `61fd3e7c`。候选源码 `f7697b9d57a161ecc2152fdaabe512302bc3bd29`。
- Release 位于 `/Users/sun/.loom-cell/releases/f7697b9d`。使用 Node 26.13.1，ABI 147。构建 smoke 4/4，通过 `bin/loomd --self-check`。
- 使用 `/Users/sun/.loom-cell/releases/0e426d65/daemon/release.mjs` 的 `releaseDigest` 实算得到 `77054260159cbf4e43ffc0858db02376e06e0209a2d6867d0b16cf03d9023457`，与候选自检一致。
- `lib/agent-lifecycle` 和模块原件的 22 个清单文件逐项通过 SHA-256 核验。两边的 `MANIFEST.sha256` 相同，本身 SHA-256 为 `91ecef979c811ff821be4f200d24ff6221c1efa3d3f2c41c5a0f7ac407867a6a`。

## 宿主核验

- 固定候选运行 `npm test`，lint 检查 492 个文件通过。全量 1981 通过，失败、跳过、取消均为 0，用时约 462 秒。
- 补充夹具验证了 Leader 可恢复所属未结卡并保留原生 ID，非该卡负责人的 Auditor 得到空计划。真机 Worker 恢复由外部 Super 授权入口执行。真实 Leader 的补充请求在验收时限内没有返回结果。
- 宿主默认组装运行时核对了三个端口的公开接口，Codex headless 与 TUI 启动参数均携带显式 effort。

## 接线和移除

| 路径 | 接线与覆盖 |
| --- | --- |
| 名册 | `daemon/lifecycle-service.mjs` 把作业、卡片、原生会话与运行观测写入持久化名册。CLI 和 TUI 角色行读取名册，旧项目首次观察前可读历史索引。全局 Super 名册单独存于 Loom 全局目录。 |
| 闲置与释放 | 删除 `daemon/supervisor.mjs` 内联的 TTL 到期关闭分支。loomd 的串行节拍提交观测给生命周期模块，沿用项目的 Worker 空闲时限。模块重新确认身份和空闲后走 agent-session 关闭，agent-reminders 对同一代次登记一次提醒。 |
| 续接 | 同卡派发经名册上下文决策优先采用原生续接。删除派发和自动续作直接调用旧唤醒路径的入口，原生启动、关闭和投递仍使用宿主会话端口。空闲回收后的明确同卡续作也走模块。 |
| 换班 | 角色换班由模块建立替代代次和持久化交接单。删除 self-rotation 直接启动后按旧路径关闭前任的分支。宿主继续验证交接首报、见证与别名切换。接班实例失败并已退出时才撤销待确认操作。 |
| 测试孤儿 | 宿主测试根登记创建者、子进程指纹、目录 inode 和随机标记。`loom admin doctor fixtures` 预览，按精确 ID 显式回收。退出请求由已登记的夹具进程核验自身身份后执行，目录先移到私有隔离位置再核对并删除。 |
| 重启 | `loom up` 从全局名册判断 Super 续接。`loom project resume DIR` 恢复 Leader 和 Auditor，`loom worker resume [TASK\|ADDR]` 处理调用者负责的未结卡。保留 `project recover` 只读盘点及单角色恢复命令。 |
| 会话和技能 | 默认 agent-session 按启动和续接参数传入角色 effort，名册记录实际使用的值。操作说明集中在 `references/lifecycle.md`，角色启动核心沿用原文件。 |

## 真机验收

- 隔离项目和全局记录使用独立临时根。原生模型为 `gpt-6.2-sol`，显式 effort 为 `low`。Herdr 演示使用专用空间，hc 包装器只为 Herdr CLI 选择正确的本地 Core。
- `IDLE-1` 先返回 `DONE`，之后名册记录 `offline / idle-reclaimed`。agent-reminders 账本中恰有一条生命周期待办，送达次数 1，agent-delivery 状态为 `delivered`。再次执行 `card start IDLE-1` 得到 `dispatch=revived`，原生会话 ID 相同。
- 停止隔离 loomd 并按已核验的身份结束三个隔离会话宿主，模拟重启前的进程都已退出。`loom up --resume` 恢复同一原生会话的 Super，`loom project resume DIR` 返回 Leader 和 Auditor 均为 `resumed`，`loom worker resume OPEN-2` 返回未结卡 Worker 为 `resumed`，名册确认原生 ID 相同。
- 使用真实宿主的进程与文件句柄库存，给独立测试夹具的年龄时钟前移 61 分钟。先按候选 ID 让已登记的孤儿进程退出，再按新目录候选 ID 删除其目录，两次回执均为 `reclaimed`。
- 验收结束对照原生会话回执，清理主场景持久化的 5 条 Codex 会话及补充场景的 2 条。按隔离 cwd 查询当前和归档会话均为 0，已知原生转录路径残留 0。逐个复核隔离会话宿主、loomd、Herdr 终端和空间，残留均为 0。

## 核验说明

- 原件的静态契约脚本对照独立兄弟模块通过。把该脚本指向主仓的 agent-state 时，其文本匹配受导出排版影响。主仓接线由受影响测试、候选全量和真机验收核对。
- 第一轮全量中识别出换班失败的待确认记录、旧 Super 记录缺面板地址、参考入口配额和边跑边改造成的 release 摘要不一致。固定候选后重新运行全部门禁。代码候选与交付报告各自提交，release 由代码候选构建。

---

## 既有验收记录

已修复两个 pilot 的历史待办复活、Leader 的 404 提醒漏报，并在按需卡面模板补齐默认允许事项。

## 历史待办

RED 为 `63081559`，GREEN 为 `bf64f0f0`。在 `b2804514` 上，用两个 pilot 的通知、义务表、归档、inbox 及 SQLite 账本副本启动隔离 loomd，五条 `todo done` 均退出 0，开放列表当下及重启后都仍显示五条。只读原件保存在 `/private/tmp/loom-leftovers.dxyzKn/snapshots/`，启动时使用可写工作副本，仅将 JSON 中的项目根映射到隔离目录。仓库回归夹具从这批副本提取五条记录的真实结构，正文已脱敏。

旧版把结案写进 `agent-reminders/reminders.sqlite` 和 `notifications-active.json`，遗漏了 `obligations.json` 中同 ID 的开放行。开放查询先按状态过滤提醒行，已结项从提醒侧消失，随后合并时又纳入了义务表里的开放副本。启动时从 `todos.json` 导入迁移提醒，旧版也缺少对已结通知、提醒库及义务表的反向对账。因此 pilot-cell 的 `super-inbox` 同样受影响，即使来源通知已经结案。旧测试分别覆盖了手工提醒和迁移门禁，缺少同一决策 ID 同时出现在 SQL 提醒与义务表的现场形态。

修复版启动时把已有结案证据对账到义务表，跳过已结归档的再次登记，并在实时结案时同步持久结果。合并开放列表时对迁移 ID 保持唯一。重复 `done` 保留结案人、时间和理由。CLI 的 `--all` 保留已有历史查询语义，每个 ID 只返回一条已结记录，开放列表为零。历史门禁仍按既有权限和转换证据处理。

| Pilot | 现场 ID | 基线结案前 | 基线重复结案及重启 | 修复版升级交接后 | 修复版重启后 |
| --- | --- | --- | --- | --- | --- |
| pilot-2 | `9534b8bd-daad-42f0-a27d-40ed2de81a8f` | 开放 | 开放 | 已结 | 已结 |
| pilot-2 | `d9a38fe7-0dde-40ca-8308-b51fef520475` | 开放 | 开放 | 已结 | 已结 |
| pilot-2 | `5372fdbf-7839-4064-b7c5-5e7440e3a79f` | 开放 | 开放 | 已结 | 已结 |
| pilot-2 | `c36e1b55-884e-49e9-a90f-86e020e7a19e` | 开放 | 开放 | 已结 | 已结 |
| pilot-cell | `super-inbox:d4e4c166-8718-4a97-99eb-040f6f2dc345` | 开放 | 开放 | 已结 | 已结 |

五条 SQLite 项均只有原记录，状态为 `done`，计数为 1，提醒次数为 0。另验证了三条现场迁移 gate、普通 gate 缺证据和非 Super 结案拒绝。见 `replay-red-final.log`、`replay-green.log`、`replay-handoff-verified.log`。

## Leader 404

pilot-cell 的 `t44y` holder 原始片段 `pty-i9zKTU/events-000000000000002b` 记录了 agy 的 working、普通 error 和回到 idle 的状态帧。error 原文为「NOT_FOUND (code 404): Requested entity was not found.」，没有额度标记。投递账本记录了在此期间排队的五条消息，恢复后的首条投递基线为 17:18:10 的 idle。从最后一条已知的 done 到该 idle 相隔 50 分 23 秒，holder 片段没有逐帧时戳。现场保留的 agent-state checkpoint 已更新到后续的 done。通过生产 HC 解析器重放原始状态帧得到 `error` 且 `kind=null`，并用相同绑定进入监督器。状态输入在代码路径中受支持，故障当时的 checkpoint 已被后续状态覆盖，无法从它单独核验当次落盘。

追加 21 已实现，TUI 的 HC 和 OAR 共用同一提醒源。旧普通错误路径要求先取得送达观察，错误还需落在同一回合、同一会话的默认 8 秒短窗口。长排队旧路径只检查 `working`。当时的提醒库里没有该 404 的待办，投递库也没有该错误的提醒条目。现有账本无法进一步判定旧短回合条件中的哪一项没有满足。配额、鉴权、同项目多角色和 provider 停摆有各自路由。

补齐普通运行错误后，已确认的短回合保留原文案并即时触发。其余错误有正常投递排队时过 2 分钟通知，无排队时过 10 分钟通知。对方按项目角色在实际投递时解析当前会话，Super 有受管会话时走独立投递，没有时走 `externalOnly` 通知账本。两位高级角色同时异常时由 Super 接手。本次使用原始 404 状态序列与实际五条排队时差，用可调时钟检查阈值前静默、阈值后只提醒一次、重启不重发、恢复可写后自动结案。监督器集成回放验证 Auditor 的实际原生输入与 Super 的外部账本抄送各一条，`loom status` 的要处理区只汇总一条 Leader error。外部抄送验证止于持久账本，宿主桌面弹窗未调用。

## 卡面与边界

只给 `skills/loom/references/card.md` 增加 8 行。四角色核心、启动注入和预算差异均为 0。macOS 隔离实跑确认工作树可以写入，授权外路径和项目运行时账本写入被拒，读取合成的受保护凭据文件也被拒。模块原件已同步到 `/Users/sun/Code/exp-relay/agent-reminders`，逐文件比对和两处 `MANIFEST.sha256` 校验通过。

## 测试与发布

证据目录为 `/private/tmp/loom-leftovers.dxyzKn/`。

- 首轮受影响集合覆盖 `supervisor`、`hardening`、`lifecycle-resume`、`memory-*`、`agent-status`、`upgrade`、迁移、通知、状态 CLI、权限边界、提醒和投递模块。557/558 通过。发现旧短回合标题兼容问题后保留原文案，最终相关专项 11/11 通过。日志为 `affected.log` 和 `green-final-target.log`。
- `npm run lint -- --all` 检查 474 个文件并通过。CLI 技能预算 9/9，权限边界 8/8，提醒原件 21/21。日志为 `lint-final.log`、`skill-budget-and-boundaries.log`、`agent-reminders-original-final.log`。
- 候选 release 为 `/Users/sun/.loom-cell/releases/bf64f0f0`，源码 SHA 为 `bf64f0f093ea9fb61387c3906cda3b8df5873e92`。构建通过，release smoke 4/4，候选 `bin/loomd --self-check` 通过。
- 用 `/Users/sun/.loom-cell/releases/0e426d65/daemon/release.mjs` 的 `releaseDigest` 独立实算。完整摘要为 `0c1b033ed623222f43aa51c040e8bfa26254dae265e24c82d1ba2dd742c7e67f`，兼容摘要为 `156de9c62e7053ee71236cee46fb5886c7e3ceb2d8fbe679a7f8ef88ac2e1f33`，均与候选自检逐字一致。日志为 `build-final.log`、`self-check-final.json`、`digest-final.json`。

- 宿主机在固定源码上执行 `npm test`，退出 0，1950/1950 通过，0 失败、0 跳过。覆盖本卡要求的全部回归。用候选与夹具路径复核进程，残留 0。见 `full-final.log`、`full-final.exit`、`process-residue.json`。

## 变基与真机

- `assemble/cli-launch` 无冲突变基到 `ca83edca`。`git range-diff` 确认原四个提交的补丁逐一一致。`6e279836` 补齐 `LOOM_HOST_GUARD`、`LOOM_HOST_EXPIRES`、`LOOM_HOST_CARD_GRANT`、`LOOM_WORKER_HC_BIN`、`LOOM_WORKER_HC_SPACE` 的启动环境清理，从 `os.homedir()` 定位默认 CCP Claude 入口，并在 README 和命令帮助说明手动会话中的 `hc get` 需要显式终端 ID。三项回归检查修复前均失败，修复后通过。
- 固定 Node `26.13.1`。`bin/loom-node test-support/run.mjs` 运行 `cli/launch`、`cli/loom`、`cli/consolidate`、`daemon/cli-skill-budget`、`lib/host-tool-guard`、`lib/agent-session` 与 `lint/project`，共通过 205/205。`npm run lint` 检查 476 个文件并通过。验收脚本通过 `sh -n` 和 `--help` 检查。
- 两次前置真机运行都在首个 Codex 回执处超时，清理结果均为 `remaining=0`。第二次在超时前确认回执文件已落盘。`d87bc32c` 改用仓内 `until` 在原有 25 秒限时内直接读取原子落盘的回执，保留信号中断处理。
- 候选源码为 `d87bc32cae496d554a12a43136fc1a8103381c92`，release 位于 `/Users/sun/.loom-cell/releases/d87bc32c`。`bin/build-release` 的 smoke 通过 4/4，候选 `bin/loomd --self-check` 退出码为 `0`。用 `/Users/sun/.loom-cell/releases/0e426d65/daemon/release.mjs` 的 `releaseDigest` 独立实算，完整 `releaseDigest` 为 `1ac033961c137e48ccf82b5137f5d764e251f4bd44ed510a48ff57b3174d0ade`，兼容 `digest` 为 `abf5f0be2e33b2a7db665d461d0986588462bed4e7f07576e0553173987999cf`，两者均与自检逐字一致。
- 从 hc 外执行候选 `scripts/verify-cli-launch-1.sh`。临时项目使用 `/Users/sun/Code/loom-pilot2/.project/policy.json` 的 `accounts.activeProfiles.agy` 所选档案，并为 Codex 配置临时主目录。六次探测的用户参数均为 `--version`，无模型输入。Claude 入口校验通过，AGY 两侧账号状态均为 `unverified`。脚本退出码为 `0`，输出 `remaining=0`。另外复查了前置运行、诊断和最终验收创建的终端，相关终端、进程和临时空间残留均为 `0`。

| 原生 CLI | hc 外退出码 | hc 内退出码 |
| --- | ---: | ---: |
| Codex | 0 | 0 |
| Claude | 0 | 0 |
| AGY | 0 | 0 |

证据目录为 `/tmp/loom-cli-launch.O9pvkzyg/`。专项和 lint 见 `targeted-final.log`、`lint-final.log`，构建和摘要见 `build-final.log`、`self-check-final.json`、`digest-final.json`。脱敏原始真机输出与清理记录见 `verification.log`、`cleanup.json`、`residue-check.json`。前置运行留在 `verification-first.log` 和 `verification-second.log`。
