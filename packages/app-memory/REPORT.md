Cube 已原样复用 Loom 记忆核心，接通可选的 Hist 导入、启动召回和显式写入，常规消息增加 0 次模型请求。

第三波合流后，`importHistory(key)` 同时读取 Orca `turn.completed` 事件。它核对收件地址、原生打开段和位于 Hist 的完成凭据，再按原有角色规则提取最终答复中的事实。新链接在既有 `runtime/nativeId/openId/cursor` 基础上保存 `messageId` 和可用的 `taskId`，旧链接仍可查询。与其它 Hist 导入一样，使用本地提取和持久去重。

## 用法

在 `createAppOrchestrator({ cube, history, memory })` 传入 `memory: { storageDir, project, evidenceRoot, bindingFor }` 即可启用。`storageDir` 使用绝对路径，每个目录由一个活动记忆实例写入。`bindingFor` 由宿主按 `{ runtime, nativeId, openId }` 返回已认证的角色和项目绑定。启动时调用 `orch.memory.recall(binding)`，取 `indexText` 作为短索引。通过 `orch.memory.get(binding, id)` 展开条目，通过 `orch.memory.write(binding, { requestId, entry })` 按 Loom 的角色权限显式写入。文件证据使用真实绝对目录 `evidenceRoot` 下的相对路径。

宿主可调用 `orch.memory.importHistory({ runtime, nativeId, openId })` 回放指定打开段。返回值是映射出的完成轮数。适配器只用 `oar-record`，沿用 Cube State 使用的 OAR 会话归约，并核对根轮终止事件、已接受的用户输入和最终回复。在 Hist 游标缺口处重新归约，缺口后的完备新轮仍可导入。Loom 按原有规则写入有权角色回复中的 `REMEMBER:`，重放同一打开段可去重。条目 `source.hist.turnId` 是 `{ runtime, nativeId, openId, cursor }` 的 JSON，游标指向完成记录。

Cube 以 `config: null` 调用 Loom 提取入口。启用记忆后，导入、显式写入和启动召回都在本地执行。`memory` 省略或为 `false` 时沿用原有组合根。

## 复制与胶水

| 内容 | 文件及行数 |
| --- | --- |
| 原样复制 | 47 个文件，12,578 行，含原报告、夹具和测试。原报告只改名为 `LOOM-REPORT.md`。 |
| 裁剪 | 原 `package.json` 从 9 行调整为 10 行。库和测试源码逐字节一致。 |
| 生产胶水 | 157 行新增，含 Hist 适配 68 行、记忆入口 41 行、JS 接口声明 38 行、Cube 组合根 10 行。组合根另删除 2 行。 |
| 验证胶水 | 113 行新增，含 Cube 测试 108 行、临时目录规范化 5 行。 |
| 依赖元数据 | 包锁共 3,231 行新增，Cube 包清单增加 1 行本地依赖。 |

行数包含空行和注释，文档单独计。逐文件分类和固定来源见 [PROVENANCE.md](PROVENANCE.md)。

## 验证

- `node --test packages/orch/test/memory.test.ts` 通过 3 项，覆盖 Hist 回放、持久化回链、重放去重、显式写入、启动召回、缺口恢复及进行中轮次的跳过。
- `npm test --prefix packages/app-memory` 通过原模块 533 项。macOS 的默认临时目录存在别名，测试入口解析真实路径后恢复证据校验用例。
- `./scripts/upstream-follow.sh --test-only` 全量通过 879 项，含原有 343 项、Loom 533 项和新增 3 项，失败和跳过均为 0。测试使用脚本运行时或本地夹具。
- TypeScript 5.9.3 以 `strict`、`noEmit`、`moduleResolution: Bundler`、`target: ES2024`、`lib: ESNext` 检查 Cube 组合根、记忆适配器和 Cube 测试。配置沿用 holder 的源码映射并将 Cube 的 holder 导入解析到源码。严格检查通过。

## 已知缺口

- 首版由宿主选择导入时点、提供会话绑定并把短索引交给启动流程。Cube CLI 和 UI 尚未接线。Loom 返回的完整 `prompt` 仍含原有 CLI 指引。
- 对缺少用户来源、跨打开段、涉及多个输入或归属无法确认的回合跳过。原生回复带阶段时优先采用 `final_answer`，旧运行时从完成段的最后一段根回复取证。
- 每次导入回放指定打开段。Hist 保留期清理后，已写条目的游标可能无法读取。Cube 首版没有接入提取器传输、裁决账本和阶段审核。
