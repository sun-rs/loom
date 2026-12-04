# 来源与许可

- `skills/loom/` 的 36 个文件来自 `/Users/sun/.claude/skills/loom`，实际指向 `/Users/sun/.agents/skills/loom`。复制时逐文件与 Loom Git 对象中的 `skills/loom/` 比对，字节一致。
- `lib/role-skill.mjs` 原样取自 `/Users/sun/Code/repos/loom_new` 的 `main@ca8d7e629950e851154cecad9b32f9e4f951a85a`。它仅引用 Node 内置模块，保留 `../skills/loom` 布局。包根导出原入口，`createLoomApp` 复用 `roleCore` 生成会话启动输入。
- [MANIFEST.sha256](MANIFEST.sha256) 以本包目录为相对路径，记录入口和 36 个技能文件的原样字节。可在本包运行 `shasum -a 256 -c MANIFEST.sha256` 复核。
- 上述 Loom 提交的仓库根和项目清单未声明项目级许可证。本包为私有工作区包。

按追加 112，`src/orchestrator.ts` 从原 Orch 组合根迁入记忆接线，通过公开 Hist 和 Orch 事件读取回链，同时从 OA 迁入 Loom 事故升级链配置。`test/memory.test.ts` 与 `test/wave-three.test.ts` 从 `packages/orch/test/` 迁入，保留模拟运行时和持久化回归。由 `build-types.mjs` 为 App 组合入口及记忆适配器生成公开声明。

APP-C 待批的技能引用包括 `references/card.md` 的 loomd 首检查账提示、`references/workers.md` 的 `--wave`、`--tier` 和换人阈值，以及 `references/role-quickref.md` 的交接参数和原卡回执入口。当前 App 命令与字段见 [CLI 接线](../app-cli/README.md#命令接线)。

APP-D 的 `src/mail.ts` 是同 Run 邮箱解析、角色授权和命令回执胶水。邮件、问答、并发取件和投递证据由 Orch 的公开接口提供。
