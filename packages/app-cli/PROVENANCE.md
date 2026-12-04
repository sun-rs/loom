# 来源与许可

- `src/`、`test/` 和 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) 由 APP-A 原样复制自 `/Users/sun/Code/exp-relay/agent-cli-render/`，并逐文件与 `/Users/sun/Code/repos/loom_new` 的 `ca8d7e629950e851154cecad9b32f9e4f951a85a:lib/agent-cli-render/` 的 Git 对象比对。原报告和历史验证日志见来源目录的 `REPORT.md` 和 `evidence/`。
- APP-E 按报告 §3 裁剪 [现役清单](src/loom-manifest.mjs)。完整旧清单移入 [测试夹具](test/fixtures/legacy-manifest.mjs)，仅更新加载器路径。原回放、快照和采样字节继续覆盖旧清单，新增公开入口测试覆盖现役清单。技能索引的纯选择逻辑在 `src/help.mjs` 中由 Markdown 与 JSON 共用。
- [MANIFEST.sha256](MANIFEST.sha256) 对本包实际迁入内容重算。源清单中 `src/loom-manifest.mjs` 的旧记录为 `1be5b1c7246199a5bb37dc098a31ff7b22685320131577cdf168bb974b6edde4`，原文件实算值为 `0e0efc1afc028b64961cd5f71b70471ad376e6c226dcd11f0981def92e720fc2`。可在本包运行 `shasum -a 256 -c MANIFEST.sha256`。
- APP-E 将同一 Loom 提交的 `cli/output.mjs` 裁为 [读口和出流入口](src/cli.ts)，沿用双流终端设置、JSON 序列化和原渲染器。默认摘要借用 `cli/status-summary.mjs` 的分类计数和预算思路。`lib/cli-usage.mjs` 的旧运行时别名计数与旧命令处理器按报告 §3 舍弃。
- 上述 Loom 提交的仓库根和项目清单未声明项目级许可证。本包为私有工作区包。第三方 MIT 条款与 Unicode License v3 随 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) 原样保留。

## APP-E 验证

- 工作区 `cube/app-e`，基线 `4a3e891c`，Node `25.9.0`。基线执行 `node --test packages/app-cli/test/*.test.mjs`，23 项通过。
- 在工作区根运行 `./scripts/upstream-follow.sh --test-only`，退出 0，Node 998 项和 Vitest 49 项通过。包含 `app-cli` 严格 `tsc` 和 28 项测试。验收日志位于 `/private/tmp/cube-app-e.jCrxgu/gate.log`。
- 在工作区根运行 `node --test scripts/cube-dependencies.test.mjs`，3 项通过。在本包运行 `shasum -a 256 -c MANIFEST.sha256`，19 项通过。原审计 JSON 和回放快照与基线字节一致。

APP-E 原审胶水为 124/90 行。保留现役清单中查阅范围、分页及兼容别名的参数声明、受限的状态摘要、分流后的 TTY/管道输出和 JSON 单文档写入路径。两种输出共用旧渲染器，旧清单回放也复用该渲染器。APP-P1-01 补齐 CLI 引用的三个 ESM 声明，包内检查也使用 `allowJs=false`、`skipLibCheck=false`。
