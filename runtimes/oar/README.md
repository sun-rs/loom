# OAR 无头 worker

使用本机已有的 Codex 或 Antigravity CLI。通过 `bin/loom-node` 使用仓库固定的 Node 版本，OAR 版本锁定为 0.130.1。[npm 发布记录](https://registry.npmjs.org/@botiverse%2foar/0.130.1)

```sh
npm ci
./bin/loom-node test-support/run.mjs runtimes/oar/events.test.mjs
```

Loom 的无头会话通过 agent-session 打开、续接和关闭。独立调用接口和启动参数见 [agent-session](../../lib/agent-session/README.md)。[Loom 协议事件](../../docs/PROTOCOL-v2.md)由 `daemon/oar.mjs` 记录。早期 `spawnHeadless` 原型和实验脚本可从 `386d06b3` 复核。
