# Orch 组合根来源

| 文件 | 分类 | 来源及实施边界 |
| --- | --- | --- |
| `src/index.ts` | 裁剪、胶水 | 基于 Cube `97b159f0` 的会话绑定和本仓库 `e4027690` 的组合根。将 Cube 通道和 OA 接到同一个 Orca 数据库，由会话生命周期释放观察。 |
| `test/delivery.test.ts` | 胶水 | 沿用本仓库的 Codex app-server 模拟器，检查单次写入、Hist 归属、OA 入箱和解绑。 |
| `test/public-types.mts` | 胶水 | 独立调用方检查包根类型。 |
| `package.json` | 胶水 | 增加 orch-core 包根依赖。 |
| `package-lock.json` | 生成 | npm 锁定依赖。 |
| `PROVENANCE.md` | 胶水 | 固定来源与逐文件记录。 |

[投递](../orch-delivery/PROVENANCE.md) · [OA](../orch-oa/PROVENANCE.md) · [记忆](../orch-memory/PROVENANCE.md)
