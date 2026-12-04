# 来源与许可

- `src/`、`test/` 和 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) 原样复制自 `/Users/sun/Code/exp-relay/agent-cli-render/`，并逐文件与 `/Users/sun/Code/repos/loom_new` 的 `main@ca8d7e629950e851154cecad9b32f9e4f951a85a` 中的 `lib/agent-cli-render/` 同路径 Git 对象比对。保留全部八个源码文件、两份测试、fixture 和快照。本卡保留完整原版 Loom 清单，命令路由和清单裁剪留待接线。
- [README.md](README.md) 保留原合约，仅更新包名与历史报告链接。原报告和历史验证日志见来源目录的 `REPORT.md` 和 `evidence/`。包清单沿用原来的公开导出和测试命令，改用工作区包名及版本。
- [MANIFEST.sha256](MANIFEST.sha256) 对本包实际迁入内容重算。源清单中 `src/loom-manifest.mjs` 的旧记录为 `1be5b1c7246199a5bb37dc098a31ff7b22685320131577cdf168bb974b6edde4`，原文件实算值为 `0e0efc1afc028b64961cd5f71b70471ad376e6c226dcd11f0981def92e720fc2`。可在本包运行 `shasum -a 256 -c MANIFEST.sha256`。
- 同一 Loom 提交中的 `lib/cli-usage.mjs` 为旧 runtime 的别名计数读写，按报告 §3 排除。旧命令处理器及写流适配也未迁入。
- 上述 Loom 提交的仓库根和项目清单未声明项目级许可证。本包为私有工作区包。第三方 MIT 条款与 Unicode License v3 随 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) 原样保留。
