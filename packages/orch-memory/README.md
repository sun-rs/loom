# @loom/orch-memory

独立的 agent 记忆库。写入时校验证据，读取时按调用者身份授权，提取器产生的候选由相应角色审核。需要 Node.js 24 或更新版本，运行时只用 Node.js 内建模块。

## 安装

在消费方项目中执行 `npm install --offline --no-audit --no-fund /path/to/orch-memory`。工作目录内也可直接导入 `index.mjs`。

```js
import { createMemory } from '@loom/orch-memory'

const memory = createMemory({
  storageDir: '/var/lib/my-agent/memory',
  project: 'release-project',
  evidence: { root: '/srv/release-project' },
})
const auditor = {
  sessionId: 'review-123',
  principal: 'release-auditor',
  role: 'auditor',
  project: 'release-project',
}

const { item } = await memory.write(auditor, {
  requestId: 'manifest-1',
  entry: {
    layer: 'shared',
    kind: 'ruling',
    title: '核对签名清单',
    body: '发布前检查签名清单与制品哈希。',
    checkedAt: '2026-11-26T12:00:00.000Z',
    source: { path: 'docs/release.md' },
  },
})
const { rows } = await memory.search(auditor, '签名')
const { item: full } = await memory.get(auditor, item.id)
```

示例的证据文件须存在于 `evidence.root` 内。消费方认证调用者并确认会话有效，再生成绑定。绑定包含 `sessionId, principal, role, project`，可补充 `cardId, ancestors, dependencies, attachments, authorizedIds`。同一会话重试时保持作用域字段稳定。

## API

包唯一导出为 `createMemory(options)`。实例操作返回 Promise。条目 ID 可传完整值，UUID 或事件哈希 ID 也可传可见范围内唯一的八位前缀。

| 方法 | 参数和返回值 | 副作用 |
| --- | --- | --- |
| `write(binding, {entry, requestId, expectedRevision?})` | 新条目的期望修订为 `null`，可省略。返回 `{item, receipt}`。条目未提供 `project` 时从绑定取得。 | 保存条目、修订、回执和索引。 |
| `update(binding, id, {entry, requestId, expectedRevision})` | 接受更新后的完整可写字段。返回 `{item, receipt}`。 | 推进原条目的修订。 |
| `invalidate(binding, id, {requestId, expectedRevision})` | 返回 `{item, receipt}`，条目为墓碑。 | 从条目、索引和回执清除过往正文，发布撤回。 |
| `get(binding, id)` | 返回 `{item, seq}`。完整 ID 未知或不可见时，两字段为 `null`。 | 读取快照。 |
| `list(binding, options?)`、`index(binding, options?)` | 返回 `{rows}`，支持 `project` 筛选。 `startup: true` 时另含 `indexText, text`。启动索引最多 200 行、25,000 UTF-8 字节，索引正文另受 400 个估算 token 的预算约束。 | 读取快照。 |
| `search(binding, query, {project?, limit?, cursor?}?)` | 匹配标题、关键词与账本裁决正文。返回 `{rows, nextCursor}`，索引行省略完整正文。 | 读取快照。 |
| `recall(binding, {mode, ...options})` | `search` 接受 `query, project, limit, cursor`。 `show` 接受 `id, project?`。 `startup` 返回启动索引和 `prompt`。 `attachments` 接受 `keywords, topics, paths, attached, project`。 `delta` 接受 `cursor, include?, fits?`，返回 `{rows, baseCursor, endCursor, truncated}`。 `history` 接受 `id, project, sessionId`，返回 `{rows}`。 `reminder` 接受 `text, fromUser, gateRejection`，返回提示文本或空串。 | 读取可见记忆、注入的历史或提示。投递确认后由调用方推进游标。 |
| `rebuild(binding, options?)` | 返回形状同 `index`，限本库项目的 Leader、Auditor、Super。 | 重建持久索引及已存在的 Markdown 索引。 |
| `extract({rows?, readTurns?, messages?, events?, ledger?, config?, initialBoundaries?} = {})` | 处理调用方提供的已确认历史和账本，返回调用数、token 用量、停因、提案统计与诊断。给定 `config: null` 时只做维护、显式记忆和恢复。 | 维护回执，导入规则或显式记忆，更新提取预算、游标和待审提案。 |
| `proposals(binding, {decision, id?, reason?, strictScope?})` | `list` 返回 `{proposals}`，`approve`、`reject` 返回 `{id, status}`。 `strictScope: true` 使用旧审核协议的专属角色和完整 ID 规则。 | 批准后应用变更，驳回保存脱敏原因。 |

`write` 也接受 v1 候选和授权请求。 `op: 'propose'` 接受 `entry, requestId, expectedRevision, id?`。 `promote`、`merge`、`reject`、`return` 接受 `id, cardId, requestId, expectedRevision`，合并另需 `targetId, targetExpectedRevision, body`。 `import_rulings` 接受 `requestId, entries`。返回 `{ok, item?, items?, candidate?, receipt}`。这些候选遵循卡片与角色授权。整理器的候选使用 `proposals`。

`write(binding, {op: 'grant', sourceProject, targetProject?, recipient, reason, expiresAt})` 和 `write(binding, {op: 'revoke', id})` 限 Super。返回 `{ok: true, grant?}`。

错误携带 `code`，包括 `invalid-arguments`、`invalid`（条目或证据无效）、`forbidden`、`classifier-missing`、`conflict`、`ambiguous`、`not-found`、`invalid-grant`、`invalid-storage` 和 `unavailable`。修订冲突可带 `currentRevision`。历史缺少分类器时沿用 `{ok: false, code: 'classifier-missing', rows: []}`。

## 配置与注入

- `storageDir` 为绝对路径。 `project` 为稳定的项目标识，读取旧数据时使用生成历史 ID 时的值。 `now` 可注入毫秒时钟。 `allocateId` 可注入确定性的测试 ID 生成器。
- `legacyStorageDir` 可指定旧 Markdown 使用的绝对路径。Loom 将 `storageDir` 指向 `.project/loomd`，将 `legacyStorageDir` 指向 `.project/memory`，因此可以在原位置读取旧文件和审核状态。
- `permissions.canWrite(binding, request)` 与 `permissions.canRead(binding, entry, surface)` 为同步策略。返回 `false` 拒绝，其他返回值沿用原角色规则。
- `evidence.root` 指定证据根。 `evidence.realpath` 默认使用 Node 的真实路径解析。 `hasCommit(sha)`、`hasHist({addr, turnId})` 可注入提交和历史校验器。旧 Markdown 可注入同步的 `hasObject(sha)`、`hasName(name)` 与 `hasSource(path)`。
- `sensitive(text)` 追加敏感范围，返回 `{reliable: true, spans: [{start, end}]}`，偏移量按 JavaScript 字符串计。内置规则继续生效。 `sensitive: null` 使正文写入和模型提取失败。 `replacement` 配置落盘时的替换文本。 `getObservations(binding)` 提供可信 Web/MCP 观察证据，`readRaw(sessionId)` 提供统一历史。
- `extractors.turn(request)`、`extractors.stage(request)` 接受 `{input, messages, maxTokens, model}`。返回提案数组或 `{proposals, inputTokens?, tokens?}`。失败可抛出异常，或返回 `{failure, status?, transient?}`。传输、凭据、供应商进程由消费方持有。默认提取只处理本地显式记忆。
- 执行器确认没有发送供应商请求时，可返回 `{failure, skipped: true, transient: true}` 释放预留预算。`shutdown()` 等待进行中的持久化和提取结束。
- `extract` 的 `readTurns(row)` 返回 `[{turn, tools?, observation?, completion?, hook?, index?}]`。会话行含 `addr, sessionId, role, project, task?, binding`。回合含 `id, status, startedAt?, endedAt, reply, deliveryIds?`。投递和事件应带可信来源、会话关联及送达或完成证据。 `initialBoundaries` 可排除接入前的边界。
- `config.model` 为传给执行器的标识。 `config.limits` 支持 `maxInputBytes, dailyCalls, dailyTokens`，默认分别为 16,384、40、100,000。 `report(message)` 接收摘要。 `enqueueReview(id, text, routedTo)` 可通知用户级提案审核者，并返回其标识。 `receiptTtlMs`、`staleDays` 可覆盖保留周期。

## 权限与持久化

- 授权先于排序、分页、短 ID 消歧、摘录和索引截断。Leader 维护本项目经验，Auditor 维护本项目裁决和偏好，Super 维护用户层指导和跨项目共享规则。Worker 的普通写入和搜索受限，条目展开受卡片附件约束。历史 Reviewer 只读显式授权项。跨项目授权包含接收方、目标项目、到期时间与撤销。
- 正文、历史、提案和回执保留私有块剥离和凭据形态脱敏。阶段提取对 Worker 回合只提供活动摘要。用户层已有条目与不符合来源规则的投递正文留在本地。
- 同实例写事务串行。状态文件以权限 `0600` 写入并同步后原子替换，再同步父目录。每个 `storageDir` 由一个活动写入实例维护。
- 相同作用域内，相同请求 ID 和内容复用回执。重用 ID 更换内容、回执过期后重放或版本冲突会拒绝提交。删除时保留墓碑和必要的审计元数据。提案的文件应用计划先持久化，重启后能恢复。
- `memory-v1.json` 保留 v1 快照、逻辑 Markdown 和索引。 `memory-extractor.json` 保存预算、提案及游标。旧 Markdown 位于 `legacy/items/` 和 `legacy/INDEX.md`，保留原 `.project/memory/...` 逻辑引用。旧状态可离线复制到对应位置，保持原项目标识和可信证据适配。详见 [REPORT.md](REPORT.md)。

宿主投递可通过 `recall` 的 `publication-cursor` 记录起始游标，按 `retry-publications` 校验候选重发。`startup` 的 `launchOnly: true` 保留 Loom 宿主启动器的 200 行与 25,000 字节边界。`legacy-startup` 为旧 Markdown 提供项目启动背景或卡片匹配。

## Loom 组装调用点

下列位置取自固定来源提交。认证、会话采集、投递与供应商运行时适配由 Loom 完成。

| 现有调用点 | 替换方式 |
| --- | --- |
| `cli/loom.mjs:671,733`、`cli/memory.mjs:7,13,28` | 将命令参数映射到 `write/update/invalidate/get/search/proposals`。保留 CLI 编解码、退出码和已认证 RPC。过渡期可保留旧 Markdown 搜索入口，数据迁移后使用统一 `search`。 |
| `daemon/memory.mjs:31,52,68,103`、`daemon/supervisor.mjs:181,1784,2269,2517,2772` | 为每个目录创建实例。将已认证绑定传入读写，已验证历史与账本文本传入 `extract`，按需使用 `index/rebuild`。 |
| `daemon/memory-extractor.mjs:170`、`daemon/supervisor.mjs:490,2524,2611,2774,3098` | 注入回合、阶段执行器和审核通知。关停前等待最近一次 `extract`。审核切至 `proposals`，门禁用 Auditor 绑定列项目待审提案。用户层索引用带 `project: null` 的索引调用。 |
| `daemon/sessions.mjs:119,751,760,801,890,904,989`、`daemon/supervisor.mjs:2411,2423` | 通过 `recall` 取启动提示、附件、增量与写入提醒。投递和重试时复验身份、授权及确认游标。旧 Markdown 启动块可在迁移期保留现有渲染调用。 |
| `daemon/codex-launch.mjs:8`、`daemon/codex-holder.mjs:20`、`daemon/oar.mjs:25,109,126`、`runtimes/tui/transport.mjs:18,72` | 将启动提示交现有宿主启动器。启动参数、原生记忆隔离及压缩事件转换仍由启动器处理。 |
| `cli/cost.mjs:199,205`、`cli/status.mjs:381,494` | 使用 `extract` 结果中的预算、停因和审核统计，结合宿主运行时轮次、换班及事实遗漏指标。 |
