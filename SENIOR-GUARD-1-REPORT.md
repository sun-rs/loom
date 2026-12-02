# SENIOR-GUARD-1 交接报告

固定代码 `2c09c719fac72c971501f1c84fbd2394402aaa54` · RED `346925a54c3bb1af4c4fba0375a565eadc7f430a` · 基线 `74c48fd91fef57e6fc1443838b728c7033b724a4`。

## 基线与范围

- 在 `/Users/sun/Code/loom-pilot2/.worktrees/SENIOR-GUARD-1`、`fix/senior-guard-1` 执行。`loom card check` 由项目受管 CLI 解析，退出 0，回执 `verified`、`mismatches=[]`、WIP `+0/-0`。裁决摘要 `8ff5322d92a0c64c5bf7cfcdc17db015f363d4a531f22003f7d3c824f14e0cd8` 与账本相符。
- 现场参考为 `/Users/sun/Code/loom-pilot-cell/.project/notes/verdict-rotation-impl-1.md`。`4c79abf6` 和 `68e8d464` 来自旧高级角色命令分类器。后一个回执包含 `shasum` 及只读 `git cat-file`，前一个包含仓外目录查看。旧 `grant tool --file` 的项目内单文件约束无法覆盖该核验。
- 本分支仍基于卡面指定 SHA。首检时 `main` 指向该 SHA，验收时只读核得 `main` 已前移到 `eca9f4d441d1e7ee6b6713a8daba8f921009b9d4`，`git merge-base --is-ancestor <基线> refs/heads/main` 退出 0。所有代码提交都在隔离分支。

## 实现与证据范围

- `agy-hook.mjs` 和 Claude `hook.mjs` 通过既有 shim 路由到统一守卫。托管 agy 与 Claude Leader/Auditor 的普通工具调用按六条红线判断，仓外读取、`shasum`、`diff -rq` 和只读 Git 核验直接放行。红线覆盖凭据和 Keychain、CCP、Solars、loom_new 已检出 main 工作树写入和 `git push`、已发布 release 写入，以及其他项目 `.project/` 和本项目 `.project/loomd/` 写入。
- 守卫检查结构化文件路径、可解析的 shell 命令及重定向目标，并检查路径的真实位置。主工作树用既有 Git 元数据查询识别。候选 release 目录可新建，已发布目录可只读核验。现任角色仍可写自己的交接单，换班冻结继续由原状态规则判定。
- 红线拒绝只记类别。旧授权入口在执行 agy/Claude 高级角色命令前也检查红线。Worker 宿主授权的过期、出站、凭据检查和原有沙箱路径继续生效。Codex/OpenCode 继续使用原高级角色分类器。
- `skills/loom/references/tools.md` 补齐 `log` 与旧 `hist` 的范围、分页、轮次和波次用法，`lifecycle.md` 与 `admin.md` 补齐自助、指定角色和旧别名。
- 该守卫在收到 PreToolUse 请求时判断可见的命令和路径。脚本、插件和进程运行后生成的访问目标仍取决于运行时边界。

## RED → GREEN

在上述工作树中执行以下命令。测试 runner 将 HOME、临时目录、可执行文件和 Git 配置限制在测试夹具内。测试给守卫传入红线样本，没有执行这些样本命令。依赖从已安装的仓库依赖目录以临时符号链接供给，未运行安装或构建。

| 阶段 | 实际命令 | 退出与结果 |
| --- | --- | --- |
| RED，提交产品代码前 | `LOOM_WORKER_TMP="$TMPDIR" bin/loom-node test-support/run.mjs daemon/senior-tools-redlines.test.mjs` | 1，2 项断言失败。旧守卫拒绝 agy Leader 读仓外 `REPORT.md`，并对 `~/.claude` 返回普通范围拒绝。工具原件 `6298f0`。 |
| GREEN，(1) | `LOOM_WORKER_TMP="$TMPDIR" bin/loom-node test-support/run.mjs daemon/senior-tools-redlines.test.mjs daemon/senior-tools.test.mjs lib/host-tool-guard.test.mjs daemon/host-grants.test.mjs runtimes/tui/hook-cwd.test.mjs daemon/claude-ccp.test.mjs` | 0，30 通过、2 跳过。已有 macOS Claude/agy Worker 宿主测试因嵌套 Seatbelt 跳过。 |
| GREEN，(2) | `LOOM_WORKER_TMP="$TMPDIR" bin/loom-node test-support/run.mjs daemon/cli-skill-budget.test.mjs cli/loom.test.mjs` | 0，49/49，其中 CLI 技能预算 9/9。 |
| GREEN，(3) | `LOOM_WORKER_TMP="$TMPDIR" bin/loom-node test-support/run.mjs --test-name-pattern='Codex host launches without Seatbelt\|agy host worker bypasses' daemon/hardening.test.mjs` | 0，两项均因嵌套 Seatbelt 跳过。 |
| GREEN，(4) | `LOOM_WORKER_TMP="$TMPDIR" bin/loom-node test-support/run.mjs --test-name-pattern='senior overrides cap output\|log can combine' daemon/supervisor.test.mjs cli/consolidate.test.mjs` | 0，2/2，既有窄授权与 `log` 组合查询通过。 |
| lint | `npm run lint` | 0，`Loom lint passed (519 files)`。npm 输出一条 `http-proxy` 环境配置警告。 |

GREEN 共 81 通过、0 失败、4 跳过。原始输出在卡私有 `$TMPDIR/SENIOR-GUARD-1-green-{guards,cli,hardening,compat,lint,budget}.log`。未运行全量 `npm test`。

新断言过实际 shim，覆盖 agy/Claude 两个角色的允许与拒绝矩阵。原断言继续覆盖旧高级角色分类、Worker 宿主检查及拒绝日志。补充断言确认不能借旧授权执行 `git push`，以及现任的交接单和 `role rotate self --prepare` 在换班保护状态下仍可使用。

用 `bin/loom-node` 载入 `lib/role-skill.mjs` 并计算 `Buffer.byteLength(roleCore(role))`，基线和代码候选结果相同。

| 角色 | 基线 B | 候选 B | R54 差值 B |
| --- | ---: | ---: | ---: |
| Super | 2470 | 2470 | +0 |
| Auditor | 2710 | 2710 | +0 |
| Leader | 2567 | 2567 | +0 |
| Worker | 2578 | 2578 | +0 |

`git diff <基线> --exit-code -- skills/loom/roles skills/loom/modules skills/loom/SKILL.md lib/role-skill.mjs` 退出 0。

## 宿主验收与办理人

- **Super，Claude 宿主验收前**。决定如何为现役 CCP 提供受批准的 PreToolUse 接入。Loom 现役 `adapters/claude/launch.mjs` 与 `tui/providers.mjs` 明确禁用 CCP hook 注入。`runtimes/tui/hook-cwd.test.mjs` 和 `daemon/claude-ccp.test.mjs` 复核了该现状。Claude 的仓库 hook 判定已验证，现役 CCP 会话尚无调用该 hook 的路径。当前 CCP 入口及设置按原授权运行。
- **Leader，收卡后、送审前**。在宿主机按单路规则用固定代码 SHA 补构建候选 release，重验嵌套 Seatbelt 跳过项，记录候选与实测证据后送 Auditor。构建和发布适用卡面及 R59 授权。
- **Leader，送审前**。将本报告镜像到 `/Users/sun/Code/loom-pilot2/.project/notes/evidence-senior-guard-1.md`。Worker 执行 `cp -n SENIOR-GUARD-1-REPORT.md /Users/sun/Code/loom-pilot2/.project/notes/evidence-senior-guard-1.md` 退出 1，原错误为 `cp: /Users/sun/Code/loom-pilot2/.project/notes/evidence-senior-guard-1.md: Operation not permitted`。项目 `.project/` 在本沙箱只有读权限。
