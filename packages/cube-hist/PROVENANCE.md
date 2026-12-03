# CUBE-HIST-1 文件来源

信息流分层来自用户裁定追加 88。Super 批准持久化、查询和 Cube 接线新增自写最多 350 行，测试另计。生产 TypeScript 新增 348 个非空行，含导入、类型和注释。共享类型和取消语义采用 Super 的契约补充。 [架构契约](../../ARCHITECTURE.md#信息流与状态2026-12-03-补用户裁定追加-88)

| 文件 | 来源和用途 |
| --- | --- |
| `src/index.ts` | 直接调用 OAR 0.143.0 的 `Session.rawEvents()` 和 `Session.events()` 获取游标回放与原始事实。自写会话分段、原生指针、查询和缺口交付。 [OAR 内核](https://github.com/botiverse/oar/blob/v0.143.0/packages/oar/src/shared/session-kernel.ts) |
| `src/store.ts` | 直接使用 Node 内置 SQLite 和 V8 序列化。采用 Orca `60f0d458` 的 WAL 初始化顺序，裁下生命周期回滚中的 `isTransaction` 防护。库表、游标分配和 TTL 是新增胶水。 [Orca 事务](https://github.com/stablyai/orca/blob/60f0d45851bd1ec1c630dc151082478f205988b6/src/main/runtime/orchestration/db/lifecycle-transition.ts) · [Orca MIT 许可](../pty-holder/LICENSE) |
| `../cube/src/index.ts` | 新增可选的注册表接线，复用 OAR 的注册和 placement。 |
| `test/history.test.ts`、Cube 集成用例 | 直接复用 OAR scripted runtime 和 Cube 现有假 Claude、agy、Codex app-server。 |
