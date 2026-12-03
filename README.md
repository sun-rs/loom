# Agent Cube（拼装分支）
顶层 OAR Session API；Codex/OpenCode/Kimi 走 OAR（Codex 经 loom 托管 app-server）；Claude/agy 原生 TUI 跑在通用 PTY holder 中（复制 Orca daemon）。
规则（用户 2026-12-03）：能复制的绝不自写；自写须说明必要性并获批准，主要只写胶水；每卡独立分支+worktree；业务不依赖 hc。
目录：packages/<模块>/，每包 PROVENANCE.md 逐文件标 原样/裁剪/胶水/获批自写。

## 干净副本验证

在仓库根目录使用 Node.js 24 或更新版本。

```sh
./scripts/upstream-follow.sh --test-only
```

脚本先对各包锁文件执行 `npm ci`。本地 `file:` 依赖从相邻包自己的 `node_modules` 解析，holder 构建也会读取 writer 的源码和依赖。安装齐全后，holder 测试先构建 `dist`，随后运行 writer、mirror 和其余包的测试。
