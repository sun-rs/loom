# 来源与许可

- `skills/loom/` 的 36 个文件来自 `/Users/sun/.claude/skills/loom`，实际指向 `/Users/sun/.agents/skills/loom`。复制时逐文件与 Loom Git 对象中的 `skills/loom/` 比对，字节一致。
- `lib/role-skill.mjs` 原样取自 `/Users/sun/Code/repos/loom_new` 的 `main@ca8d7e629950e851154cecad9b32f9e4f951a85a`。它仅引用 Node 内置模块，保留 `../skills/loom` 布局。包根导出原入口，未接入会话或角色注入。
- [MANIFEST.sha256](MANIFEST.sha256) 以本包目录为相对路径，记录入口和 36 个技能文件的原样字节。可在本包运行 `shasum -a 256 -c MANIFEST.sha256` 复核。
- 上述 Loom 提交的仓库根和项目清单未声明项目级许可证。本包为私有工作区包。
