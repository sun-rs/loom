# Orch 组合根来源

组合代码来自 Cube 基线 `97b159f0` 的 `packages/cube/src/index.ts`。投递、OA、State 和记忆的组装迁入 `src/index.ts`。由宿主传入 Cube 注册表和共用的 Hist 写者，组合根订阅 Cube 的会话生命周期并沿用原有绑定与释放顺序。

编排集成测试从原 `packages/cube/test/` 迁至 `test/`。投递、OA 和记忆分别保留各自的来源记录。

- [投递](../orch-delivery/PROVENANCE.md)
- [OA](../orch-oa/PROVENANCE.md)
- [记忆](../orch-memory/PROVENANCE.md)
