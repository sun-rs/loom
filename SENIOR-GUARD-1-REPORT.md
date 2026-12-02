# SENIOR-GUARD-1-R2-FIX 交接报告

- 基线 `254b400deaf806f5bdaff1ad10c68c4c082153cf`
- RED `43372e462eeaec1c6a091d39f74bac20d0b2e6b3`
- GREEN 固定代码 `c95301f89a26c825bec7b843ecb2f01a993c7f82`
- 分支 `fix/senior-guard-1`。报告单独提交，分支 HEAD 与 GREEN 的差异仅为本报告。

## 入场与变基

在 `/Users/sun/Code/loom-pilot2/.worktrees/SENIOR-GUARD-1` 执行全部命令。受管 `loom card check` 退出 0，回执 `verified`、`mismatches=[]`、WIP `+0/-0`。入场 HEAD `d9198e305cc104e8d79829d479175161ed8bddb0` 保存了 R1 的报告和交接记录。`.project/rulings.md` 的 SHA-256 为 `8ff5322d92a0c64c5bf7cfcdc17db015f363d4a531f22003f7d3c824f14e0cd8`，与受管回执一致。

- 任务卡 `.project/cards/SENIOR-GUARD-1-R2-FIX.md`，SHA-256 `ee95f71b7ef32fe9edc172b9078e65795e4072d14603416e67ad63a75755688a`。
- 退回原件 `.project/audit-senior-guard-1-r1.md`，SHA-256 `7ae4cc2a4d7bca1ac99ea15c8f4dfbdafd63c1922ed86e5e8d7bb853b4e00594`。
- `git rebase 254b400deaf806f5bdaff1ad10c68c4c082153cf` 退出 1，原错误为 `CONFLICT (content): Merge conflict in lib/senior-tool-guard.mjs`。处理后 `GIT_EDITOR=true git rebase --continue` 退出 0。合并保留名册 `rotationReadOnly` 对交接单、换班策略和自助换班的冻结，保留只读 `log` 查询和高水位时的新旧自助入口。`lifecycle.md` 同时保留影子评估、`retiring`、自助和旧别名说明。

## RED → GREEN

- 两个 Solars 测试树的四个读写断言由未拒绝转为 `solars`。既有断言继续覆盖 `solars` 与 `solars-*`。
- 六个 shell 调用从未拒绝转为 CCP、Solars、凭据或运行态拒绝。扫描器递归处理 `-c` 命令体，并将脚本和其他位置参数交给路径守卫。原递归写入断言继续拒绝 main 写入。新增允许断言覆盖递归的只读 Git 和 `printf` 的文本参数。
- 符号链接项目下由两份交接单均拒绝转为允许现任地址的文件，拒绝他人的文件。守卫通过项目路径及其规范路径匹配现任的精确文件名，并继续检查目标的实际位置。
- 绝对路径 `LOOM_CODEX_VAULT_DIR` 和 `XDG_STATE_HOME/loom/socket-auth` 从未拒绝转为凭据拒绝。同一状态根下的普通目录继续允许读取。

## 沙箱验收

Node 测试由 `test-support/run.mjs` 在卡私有临时目录运行。红线样本作为守卫输入。依赖经临时 `node_modules` 符号链接从已安装的 `254b400d` release 读取。保留 Git hooks。

| 执行 | 退出及结果 | 原始输出文件 |
| --- | --- | --- |
| RED 单测 | 1，3 通过、4 个新增断言失败 | `SENIOR-GUARD-1-R2-FIX-red.log` |
| GREEN 单测 | 0，7 通过 | `SENIOR-GUARD-1-R2-FIX-green.log` |
| 八个定向测试文件 | 0，83 通过、2 跳过 | `SENIOR-GUARD-1-R2-FIX-regression.log` |
| 影子评估、换班及冻结 | 0，6 通过 | `SENIOR-GUARD-1-R2-FIX-rotation.log` |
| lint | 0，517 文件通过 | `SENIOR-GUARD-1-R2-FIX-lint.log` |
| 基线祖先与 R54 | 0，R54 `+0 B` | `SENIOR-GUARD-1-R2-FIX-budget.log` |

原件位于卡私有目录 `/private/tmp/lw-789d6b73-8e2f-4ab3-9b75-c40059d62ed9/t`。定向回归合计 89 通过、2 跳过。GREEN 单测的 7 项也在八个定向文件中执行。两个宿主测试因 macOS 不允许嵌套 Seatbelt 而跳过。换班定向输出有临时 `xcrun` 缓存写入被沙箱拒绝的诊断，6 项通过。npm 对现有 `http-proxy` 环境配置发出警告，Loom lint 0 错。

```sh
# RED / GREEN 单测
LOOM_WORKER_TMP="$TMPDIR" bin/loom-node test-support/run.mjs --test-force-exit daemon/senior-tools-redlines.test.mjs

# 定向测试
LOOM_WORKER_TMP="$TMPDIR" bin/loom-node test-support/run.mjs --test-force-exit daemon/senior-tools-redlines.test.mjs daemon/senior-tools.test.mjs lib/host-tool-guard.test.mjs daemon/host-grants.test.mjs runtimes/tui/hook-cwd.test.mjs daemon/claude-ccp.test.mjs daemon/cli-skill-budget.test.mjs cli/loom.test.mjs
LOOM_WORKER_TMP="$TMPDIR" bin/loom-node test-support/run.mjs --test-force-exit --test-name-pattern='role-name rotation uses|v2 holds the predecessor read-only|role budget records default shadow rotation' daemon/supervisor.test.mjs
npm run lint

git merge-base --is-ancestor 254b400deaf806f5bdaff1ad10c68c4c082153cf HEAD
git diff 254b400d..HEAD --exit-code -- lib/agent-* skills/loom/roles skills/loom/modules skills/loom/SKILL.md lib/role-skill.mjs
```

## 交接

- Leader 收卡后、R2 送审前，复验宿主 Seatbelt 跳过项，按授权单路重建候选 release 并核对独立摘要。候选代码以本报告的 GREEN SHA 为准，分支 HEAD 可用于包含本报告的构建。原审计记录了上轮候选及宿主验收原件。
- Super 在 Claude 宿主验收前决定批准的 CCP PreToolUse 接入。仓库 hook 的判定已有定向证据，现役 CCP 入口依赖既有接入裁决。
- Leader 在 R2 送审前将报告及证据路径归档到项目笔记。Worker 的沙箱交付范围为本工作树。
