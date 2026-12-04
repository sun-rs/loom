# Orch 组合根来源

| 文件 | 分类 | 来源及实施边界 |
| --- | --- | --- |
| `src/index.ts` | 裁剪、胶水 | 基于 Cube `97b159f0` 的会话绑定和第三波组合根。将 Orca 内核、会话名册、DAG、Cube 通道、OA 与记忆接到同一个编排数据库。 |
| `test/delivery.test.ts` | 胶水 | 沿用本仓库的 Codex app-server 模拟器，检查单次写入、Hist 归属、OA 入箱和解绑。 |
| `test/wave-three.test.ts` | 胶水 | 通过包根调用编排，使用模拟 app-server、外部 holder 和假 TUI 验证问答、决策、结算、宿主重开、事故确认、验收和实际写入次数。 |
| `test/memory.test.ts` | 胶水 | 用真实邮箱和 Hist 事件验证新邮件回链，并重读既有 Hist 引用。 |
| `build-types.mjs` | 胶水 | 从 Orch 包根生成需公开的会话名册声明。 |
| `test/public-types.mts` | 胶水 | 独立调用方检查包根类型。 |
| `package.json` | 胶水 | 声明 orch-core 和 orch-session 包根依赖。 |
| `package-lock.json` | 生成 | npm 锁定依赖。 |
| `PROVENANCE.md` | 胶水 | 固定来源与逐文件记录。 |

[投递](../orch-delivery/PROVENANCE.md) · [OA](../orch-oa/PROVENANCE.md) · [记忆](../orch-memory/PROVENANCE.md)
