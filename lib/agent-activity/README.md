# agent-activity

读取宿主指定的原生会话记录或 session-host 的 OAR 事件，采集定稿历史并按需查阅。需要 Node.js 24 及以上，无第三方依赖。在模块根运行 `npm --offline test` 可离线验证。

## HIST-2 渐进式查阅

```js
import { createActivity, openActivityFile } from 'agent-activity';

const hist = createActivity({ projectId, storeRoot, openSource: openActivityFile, retentionMs });
const session = { projectId, id, mode: 'tui', format: 'codex', path, logicalFile };
hist.ingest(session);

const directory = hist.overview(session);
const recent = hist.timeline(session, { turn: 2, grep: 'failed', tail: 5 });
const seq = recent.items.at(-1)?.loomSeq;
const excerpt = seq === undefined ? null : hist.detail(session, seq, { tailLines: 12 });
```

| 层 | 接口和默认预算 |
| --- | --- |
| L0 | `overview(session, { maxBytes = 2048, turnOffset = 0, projectId, raw = false, role, subject }?)` 返回会话元信息、总回合数、留存记录数 `recordCount`、累计序号 `lastLoomSeq` 及各类事实计数。每回合返回耗时、命令、不同改动文件数、报错、代表性测试、起止序号。另有 `malformedLines`、`unrecognizedLines`、`pending`、`truncated` 和 `nextTurnOffset`，用后者续页。 |
| L1 | `timeline(session, opts?)` 或启用持久化后的 `query(session, opts?)`。默认 20 条、4,096 UTF-8 JSON 字节。每条含摘要、最多 200 个 Unicode 码点的预览、当前查阅模式下的全文统计 `outputStats: { lines, bytes }`、定位和 `loomSeq`。分页回执沿用下文 `query` 字段，另有 `lastLoomSeq`。预览裁剪或正文缺失时条目标记 `truncated: true`。测试分类提供退出码与已识别的测试计数。 |
| L2 | `detail(session, loomSeq, { lineOffset = 0, lineLimit, tailLines, columnOffset = 0, maxBytes = 4096, projectId, raw = false, role, subject, field = 'content' }?)`。返回所选字段的 `totalLines`、`totalBytes`、窗口 `content`、`truncated`、`nextLineOffset`、`nextColumnOffset` 和来源。较早的窗口可直接给较小的零基行号，`tailLines` 单独使用。若一行超预算，向下一页传回 `lineOffset: nextLineOffset, columnOffset: nextColumnOffset`，列按 Unicode 码点计算。 |

L1 接受 `{ kind, projectId, range, turn, since, until, cursor, maxBytes, limit, offset, grep, tail, caseSensitive, compact, raw, role, subject }`。L1 的 `range`、`turn`、`since`、`until` 沿用闭区间语义。分类包括 `messages`、`tools`、`commands`、`files`、`tests`、`errors`、`denials`、`approvals`、`incidents`、`compactions`、`timing` 和 `subagents`。时间轴按定稿入库顺序排列。工具的分类证据按调用回合切片，终结位置由 L2 提供。`grep` 搜索当前查阅模式下的全文及投影字段，默认忽略大小写，可传 `caseSensitive: true`。`tail: N` 截取过滤结果末尾 N 条，再用 `limit` 或游标分页。`cursor` 绑定会话、项目、来源视图、`raw` 和筛选条件，绑定变化时抛 `cursor-expired`。每层按 `Buffer.byteLength(JSON.stringify(result), 'utf8')` 计算完整响应。元信息放不下时抛 `max-bytes-too-small`。L1 单条放不下时允许使用同位置的游标加大预算。

`0` 表示可识别且覆盖的类别没有观察到事实，`null` 表示未知或覆盖不足。已经识别出测试命令、无法提取测试计数时，L0/L1 显示 `unrecognized`。

L2 的 `field: 'command'` 分页读取完整命令文本，`field: 'parameters'` 分页读取带调用位置的工具参数。原始参数字符串逐字符返回，结构化参数按 JSON 返回，可复原原始值和 argv 数组。

### 方案 A 默认遮蔽与保留

L0、L1、L2 在匹配、裁剪和分页前，把下列可识别形态替换为 `[REDACTED]`。

| 遮蔽对象 | 识别口径 |
| --- | --- |
| 私钥块 | 带 `BEGIN … PRIVATE KEY` 或 `BEGIN … PRIVATE KEY BLOCK` 边界的 PEM 文本。覆盖完整块及缺少结束边界的余文。 |
| JWT | 以 `eyJ` 开头的紧凑三段式 JWT，包括空签名，或紧凑五段式加密 JWT。 |
| HTTP 凭据 | `Bearer` 或 `Basic` 方案名及其后符合令牌字符集的值。方案名忽略大小写。 |
| OpenAI 等 | `sk-`。 |
| GitHub | `ghp_`、`gho_`、`ghu_`、`ghs_`、`ghr_`、`github_pat_`。 |
| Slack | `xoxb-`、`xoxp-`、`xoxa-`、`xoxr-`、`xoxs-`。 |
| Google、Hugging Face | `AIza`、`hf_`。 |
| npm、PyPI、Kimi | `npm_`、`pypi-`、`kmi-`。 |
| AWS | `AKIA`、`ASIA` 后接 16 个大写字母或数字。 |

除 AWS 特定长度外，令牌前缀后至少有 8 个 ASCII 字母、数字、下划线或连字符。默认保留邮箱、普通赋值（如 `KEY=ordinary`）、普通命令行参数（如 `--token-limit 127`）、普通授权字段的文字和其他未命中上述规则的文本。任何字段包含上述高危形态时仍按形态遮蔽。

### 原文授权与审计

对 L0、L1、L2 请求传 `{ raw: true, role, subject }`。组装方从已认证身份注入 `role` 及非空字符串 `subject`。只有 `super`、`auditor`、`leader` 可以进入授权回调。会话描述符的 `mode` 表示来源类型。

- 构造时注入同步 `authorizeRaw({ role, subject, projectId, sessionId, operation }) => boolean`。只有返回布尔值 `true` 授权成功。回调缺失、拒绝、抛错或返回 Promise 时返回 `raw-forbidden`。
- 构造时注入同步 `auditRaw(event) => undefined | true`。回调应在返回前把事件记到宿主审计通道。缺失、抛错、返回 Promise 或其他值均报 `raw-audit-unavailable`。每次成功的原文响应在交付前都要完成审计，包括空页及续页。
- 审计事件含 `actor: { role, subject }`、epoch 毫秒 `at`、`projectKey`、`sessionKey`、`operation`、`scope`、UTF-8 JSON 响应字节数 `bytes` 与 `truncated`。其中 `operation` 为 `overview`、`timeline`、`query` 或 `detail`。摘要键为 UTF-8 JSON 的 SHA-256。主体是 `digest(subject)`，项目是 `digest(['project', projectId])`，会话是 `digest(['session', projectKey, sessionId])`。宿主可由已授权的名册关联这些键。
- `scope` 在 L0 记录目录偏移、返回回合数和下页偏移。在 L1 记录类别、回合区间、时间、是否搜索、大小写模式、尾条数、分页及首尾序号。在 L2 记录序号、字段、实际起始行、行列窗口与续页位置。审计载荷只包含这些元数据，搜索词及转录内容不进入审计。原文响应继续应用项目、来源修订、游标模式和预算约束。

## HIST-2 来源与存储

- 高级角色使用 `mode: 'tui'`，来源由宿主按项目授权注入。Codex、Claude、agy、OpenCode 和 Kimi 复用 HIST-1 解析逻辑及 Kimi 2.8.1 wire 迁移。JSONL 只消费 LF 闭合的完整行，UTF-8 半行留在游标之后。OpenCode 的持久化入口等待完整且带末尾换行的 JSON 导出，支持格式化的多行 JSON，宿主发布导出时补齐末尾 LF。
- 无头 Worker 使用 `mode: 'worker', format: 'oar'`。注入 session-host 已持久化的 OAR 文件 `path`，或向 `ingest(session, { events })` 传已持久化的结构化事件批次。事件批次使用 OAR 的 `streamId`/会话 ID、`seq`、输入 ID 和稳定消息/调用/事件 ID。分片及未完成工具只在内存累积，消息结束、工具完成或成功的回合终结才定稿。批次入口重启后由宿主重放 OAR 原件，以恢复未定稿的缓冲。文件入口启动时重放原件，随后按完整行偏移解析新增内容，并校验旧文件前缀。
- 可给 Worker 会话设置 `provider` 并注入 `sidecars: { [provider]: adapter }`。适配器接收已授权的会话描述符，并同步返回定稿旁件。Claude、OpenCode、Kimi 的长工具输出用 `{ kind: 'output', streamId, callId, content, source }` 关联 OAR 工具完成记录。agy、Kimi 的子代理用 `{ kind: 'subagent', streamId, inputId?, callId?, eventId, agentPath, content, source }` 关联 OAR 输入或父调用。`source` 含逻辑 `file`、`byteOffset`、可选 `line`/`pointer` 和原件 `sha256`。只提供内容时记录内容的散列及其校验范围。适配器负责各家的文件发现、项目绑定和读取，原生长输出补入同一序号，保留 OAR 定稿定位和旁件定位。子代理事件各自获得序号。
- 每会话 `loomSeq` 从 1 连续分配。消息和工具按稳定 ID 收敛，原生来源同时用文件身份、字节偏移和消息 ID 三元组校验去重。重复定稿及重扫复用原记录，带更高优先级的定稿或同一来源上的新版可更新原序号。采集回执含 `added`、`lastLoomSeq`、`cursor: { byteOffset, line }`、`pending`、`recovered`。L2 定位保留文件或 OAR 坐标，以及读取行、快照或结构化输入的 SHA-256 和字节长度。
- 宿主以 `createActivity({ projectId, storeRoot, openSource, cursors, sidecars, now, retentionMs, maxStoreBytes, maxBufferedBytes, maxRecordBytes, maxSnapshotBytes, tailLines, tailChars, maxItems, summaryChars, authorizeRaw, auditRaw }?)` 构建同步实例。存储模式要求 `projectId` 和项目专用的绝对 `storeRoot`，文件采集时填 `openSource`。其余为可选。会话另可带 `mode`、`provider`。省略 `storeRoot` 使用只读模式。
- 根目录的父路径必须已存在并由可信宿主管理。模块用 `lstat` 和 `realpath` 校验根和会话目录，拒绝符号链接、非当前 UID 或权限不等于 `0700` 的目录。权限过宽的根须由宿主处理。数据文件须是当前 UID 的 `0600` 普通文件。根中的 `project` 文件绑定一个项目，不同项目各用自己的根。
- `ingest(session, { projectId, events }?)` 从注入的来源或已持久化事件批次采集。快照按可用原值保存定稿正文与工具参数。先写并同步临时文件，再原子重命名为独立快照，最后用排他链接发布永久修订标记。竞争写者得到 `store-busy`，重新调用可连续分配序号。未发布的临时文件或快照不参与读取。读端可识别有效正文后的坏尾，下次采集重写修复。已发布正文校验失败时报告 `store-corrupt` 并保留原件。
- 发布前的写、重命名或修订标记写入失败会保留旧快照及其可见修订。修订标记已发布后的目录同步失败也保留旧快照文件，新修订可能已可见。生产方可重新打开并幂等重试。发布与同步完成后才回收旧快照正文，保留修订标记避免旧竞争写者覆盖。
- `maxStoreBytes` 默认每会话 64 MiB，最高 256 MiB，约束单份快照。超限时整批返回 `store-full`。旧修订标记属于元数据，随修订增长。源行和导出受 `maxRecordBytes`、`maxSnapshotBytes` 约束。`maxBufferedBytes` 默认每采集来源 16 MiB，最高 64 MiB。超过缓冲上限的未定稿流正文会省略，定稿后有 `contentOmitted` 和 `truncated` 标记。定稿长输出与旁件适用快照上限及查阅预算。
- `prune(session, { projectId, dryRun = true, retentionMs }?) → { dryRun, removed, lastLoomSeq }`。默认保留期 30 天（2,592,000,000 毫秒），可在构造或本次调用覆盖，`now()` 默认 `Date.now`。保留期为非负安全整数，按首次定稿的 `storedAt <= now() - retentionMs` 逐条过期。只有 `dryRun: false` 才原子改写当前快照并回收旧正文，保留去重散列、序号高水位和修订标记。删除前核对 `lstat`、`realpath` 和根边界。真正关闭时回收未发布文件，以免保留清理与正在发布的写者竞争。
- `deleteProject(projectId) → { deletedFiles }` 在宿主完成正式关闭、停止该项目的采集、查询和清理后调用。参数为项目 ID，模块从已绑定的根派生路径。只删该根内本模块命名空间中的项目绑定、修订标记、快照及暂存文件，并回收空会话目录，保留根目录和其他文件。项目绑定最后删除，已清空时返回 `{ deletedFiles: 0 }`。根中的 `project`、64 位十六进制会话目录和 UUID 暂存，以及会话目录下的 `commit-<revision>`、`snapshot-<uuid>`、`.stage-<uuid>` 保留给模块。删除对受管路径逐个验证，遇链接或校验失败拒绝操作。
- 快照继续使用版本 1。早期被遮蔽的记录与新采集的原文记录可同时查阅，按各自已存的值返回。同一个快照可同时含两种记录，授权原文查询只能读取当时落盘的内容。需要恢复早期被遮蔽的正文时，从授权的原始来源重新采集到新的项目专用根，以免被已采集标识去重。
- 四家原生样本的合成未验证标注见下方。慢速流、边界和旁件融合用合成数据验收。现有脱敏 OAR 样本覆盖生命周期回放，真实 Worker 的长输出和各家子代理关联仍待宿主组装后用授权的脱敏样本复核。文本脱敏覆盖已知形态，任意未标注文本无法由本模块鉴别。

## HIST-1 只读兼容入口

旧事实 `query` 和摘要 `summarize` 沿用本节的脱敏契约。调用 `timeline` 或显式给 `query` 传 `raw: true` 时使用项目绑定的渐进式查阅接口。

```js
import { createActivity, openActivityFile } from 'agent-activity';

const projectId = 'project-example';
const activity = createActivity({ projectId, openSource: openActivityFile });
const session = {
  projectId, id: 'session-example', format: 'codex',
  path: '/evidence/rollout-example.jsonl', logicalFile: 'rollout-example.jsonl',
};
const { line } = activity.summarize(session, { from: 1, to: 2 });
const options = { kind: 'timeline', turn: { from: 1, to: 2 }, since: '2026-12-01', maxBytes: 16_384 };
const first = activity.query(session, options);
const second = first.nextCursor && !first.blockedByMaxBytes
  ? activity.query(session, { ...options, cursor: first.nextCursor })
  : null;
```

### 接口

- `createActivity({ openSource, projectId?, cursors?, tailLines?, tailChars?, maxItems?, summaryChars?, maxRecordBytes?, maxSnapshotBytes? })` 保留同步的 `summarize` 和 `query` 签名。省略 `storeRoot` 时不写磁盘。项目绑定的只读实例可用 `overview`、`timeline`、`detail` 或 `query(session, { compact: true })`，此时序号只适用于当前源快照。
- `openActivityFile(path)` 返回可注入的原生只读句柄 `{ stat, read, close }`。直接使用时由调用方关闭。
- `summarize(session, turnRange?, { projectId? }?)` 返回 `{ line, counts, malformedLines, pending, turnCount }`。摘要引用所选回合内最新的直接测试调用和固定计数模板。
- `query(session, { kind, projectId?, range?, turn?, since?, until?, limit?, offset?, cursor?, maxBytes? })` 返回 `{ kind, items, counts, malformedLines, pending, turnCount, truncated, nextOffset }`。项目绑定查询另返回 `timeBasis`、`missingTime`、`relativeTime` 和 `nextCursor`，字节限制阻塞当前记录时附 `blockedByMaxBytes: true`。
- `kind` 可为 `commands`、`files`、`tests`、`errors`、`denials`、`approvals`、`tools`、`timing`、`compactions`、合并错误/拒绝/审批的 `incidents` 或全部类别的 `timeline`。

`session` 接收 `{ id, format, path, projectId?, logicalFile?, timeBasis?, schemaVersion?, wireVersion? }`。一个描述符绑定一个有序来源，可分别查询原生记录和 OAR。新查询能力要求宿主提供已认证的调用方项目及已核实的会话项目，模块比较两者后才打开来源。调用方项目可经构造器或方法选项注入，显式选项须和构造器绑定一致。旧签名允许双方均未声明项目的类别查询和摘要，返回旧回执字段。组装端从已授权的会话名册构造描述符。

各格式接受未标通用版本的记录和显式通用 `schemaVersion: 1`（也接受字符串 `"1"` 及行内 `schema_version`）。Kimi wire 有独立版本，见下文。

## 过滤与分页

- `turn: N` 精确选回合，`turn: { from?, to? }` 与原 `range` 都是非负整数闭区间。两个范围参数择一。回合从 1 编号，第一回合前的事实归到 0。工具及衍生事实按发起回合筛选，其发生回合由 `source.turn` 保留。
- `since` 和 `until` 为含端点的 UTC 窗口，可和回合组合。接受 UTC 日期 `YYYY-MM-DD`、带 `Z` 或显式偏移的 ISO 8601 时间戳及整数 epoch 毫秒。源记录缺少可用时间时保留 `source.at: null`。宿主用 `timeBasis: 'relative'` 标记单一相对时基，默认 `'epoch'`。时间窗排除缺时间与相对时间的事实，分别在 `missingTime` 和 `relativeTime` 计入所选回合、类别中的总数，计数与分页无关。缺时间或相对时间的事实使相关类别的零计数保留为未知。
- `timeline` 按主来源的 `(turn, at, byteOffset)` 正序排列。同一回合的未知时间排在已知时间之后，位置相同沿用稳定投影顺序。命令和测试的主来源是调用处，结果时刻另见 `resultSource.at`。发生于后续回合的文件改动或拒绝等仍保留其发生回合。
- `offset` 和 `nextOffset` 为零基类别位置。绑定查询以 `nextCursor` 继续，同一来源快照和规范化筛选条件在独立实例中可复现。游标绑定项目、会话、源身份、修订、读取水位、解析和脱敏版本、解析上限、类别及回合/时间窗口。分页大小和字节预算可在续页时调整。源追加（含半行）、改写、轮转、不可用或查询绑定变化返回 `cursor-expired`。末页游标为 `null`。
- `maxBytes` 接受正的安全整数，按返回对象的 `Buffer.byteLength(JSON.stringify(result), 'utf8')` 计，包括完整的来源与分页元信息。按完整记录装页。当前记录无法放入空页时，返回空 `items`、`truncated: true`、`blockedByMaxBytes: true` 和指向同一位置的游标。调用方提高预算后重试，避免自动循环。连空页元信息都装不下时抛出 `max-bytes-too-small`。序列化错误及外层 CLI 封套的大小由宿主处理。

## 证据与上限

- 每条 `source` 含 `file`、`byteOffset`、`turn`、`at`。JSONL 含一基 `line`，JSON 导出快照含 JSON Pointer 及文档起点。OAR 附 `streamId`（缺失时用封套的 sessionId）和 `seq`，原始 frame 可附 `/body/events/i` 指针。未知标识或序号为 `null`。绑定查询默认显示脱敏后的逻辑文件名，宿主可注入 `logicalFile`，旧查询沿用脱敏后的路径。工具和命令可附 `resultSource`，文件和事件可附 `callSource`，回合耗时附 `start`。
- 命令提供 `command`、`exitCode`、`durationMs`，测试另有 `label`、`tail`、`truncated`、`totals`。直接测试调用识别 npm、pnpm、Yarn、Bun、Node、Go、Cargo、pytest、Vitest 和 Jest。复合脚本保留整条命令事实。计数取完整匹配的 TAP、Node spec、Vitest 和 Jest 计数行。退出码缺失显示“未知”，计数无法解析时显示“未识别”。
- `counts.files` 为有记录的唯一变更路径数。普通 shell 写入需要独立文件变更证据。各计数为所见事实数量，`0` 表示有覆盖的范围内未见此类事实，`null` 表示通道覆盖或记录不足。坏行或未完成行使本来为零的计数变为未知。耗时合计和有耗时的条数单独返回。
- 默认每页 100 条，最多 500 条。测试尾部默认 20 行、4,000 个 Unicode 码点，最多 200 行、16,000 个码点。先脱敏再截尾，保留行内字符和行间换行。省略条目或截断测试尾部使 `truncated` 为真。其他文本字段截断以 `…` 标记。摘要最多 200 个 Unicode 码点。

## 原生记录

- **Codex（codex，rollout JSONL）**。合成未验证。原生命令或函数调用与进程结果配对，读取退出码、输出和耗时。已确认的 patch 提供路径。提取显式报错、sandbox 拒绝和审批。工具数按调用 ID，回合用起止事件计时，同回合成对的压缩标记和替换记录去重。
- **Claude（claude，JSONL）**。合成未验证。`tool_use` 与 `tool_result` 配对，Bash 结果记录退出码和输出，成功编辑附路径。原生错误、工具失败和 control request 提供事件。用户与 `end_turn` 提供回合时间，匹配工具起止提供工具时长，`compact_boundary` 提供压缩。
- **agy（agy，brain JSONL）**。合成未验证。`USER_REQUEST` 开始用户回合，`CHECKPOINT` 本身不计为压缩。计划行、工具行与原生结果按工具 ID、后台任务 ID 或唯一待配对命令匹配。成功写结果提供路径。显式失败与事件供报错、拒绝或审批切片。结果时长或配对时间提供工具耗时，回合耗时通常未知，压缩取系统事件。
- **OpenCode（opencode，JSON 导出）**。合成未验证。`messages[].parts[]` 的工具状态和元数据提供命令、结果和耗时，patch 或成功编辑提供路径。Assistant error 或失败状态提供报错，工具结果的结构化拒绝可查询。标准导出缺审批通道。用户到关联 Assistant 完成时可计回合时间，compaction 部分提供压缩。
- **Kimi（kimi，wire JSONL）**。`context.append_loop_event` 中的工具调用和结果提供命令、退出码、输出和耗时，成功写工具或明确变更提供路径。提取显式错误、拒绝、审批和压缩。`turn.prompt` 与 `turn.ended` 提供回合计时。主来源读到 `context.append_message` 时也可配对消息中的工具 ID。通过宿主提供的 `wireVersion` 或显式版本头（`wire.header`、`header`，或无类型且含 `wireVersion` / `wire_version`）选择 `1.0`–`1.5` 迁移链。头须是首个有效对象，支持这些版本的合成头，已有脱敏录制为无头记录。省略版本时采用当前形态兼容分支。版本冲突或越界报 `unsupported-version`。原始行和字节位置在迁移前确定。 [上游版本及许可证](THIRD-PARTY-NOTICES.md)
- **OAR（oar，原始记录或 relay JSONL）**。Frame 工具调用、完整输入和结果提供命令、退出码和输出。成功编辑和结构化变更提供路径。显式工具、回合及运行时错误、结构化拒绝和 runtime→app 审批均可查询。工具结果和回合起止提供计时，`compaction_ended` 提供压缩次数。

缺少结构化拒绝或审批时显示未知。brain 记录缺少命令、文件、错误或压缩证据时对应字段显示未知。仅有生命周期或裁剪过的 wire/OAR 在缺证字段显示未知。

## 注入、增量与错误

`openSource(path, binding?)` 同步提供 `stat() → { identity, revision, size }`、`read(byteOffset, byteLength) → Buffer` 和 `close()`。绑定查询会传入 `{ projectId, sessionId, format }`，宿主适配器可再次校验绑定。读取器应在更换源世代时改变 `identity`，在任意内容变化时改变 `revision`，并使同一修订下的字节稳定。模块采纳调用方已授权的路径与来源归属。进程内 `cursors` Map 可注入或清空，仅缓存脱敏事实与哈希化的源修订 / 游标元数据。清空后可从同一修订重建对外游标。

未变化的来源只检查元数据。增长时从上一条完整 JSONL 记录之后增量解析。绑定查询先校验整个旧字节前缀的 SHA-256，再复用索引，以处理保留旧指纹窗口的原地改写。旧无项目查询保留最多两处各 256 字节的探测合同，窗口外原地改写再增长时需适配器更换源身份。缩小、轮转、同长度修订或前缀不同均重读。半行等待补齐，坏行计数。OpenCode 单对象导出在修订后重读。JSONL 单行默认 1 MiB、最大 16 MiB，快照默认 16 MiB、最大 64 MiB。

| 错误码 | 条件 |
| --- | --- |
| `invalid-options` / `invalid-session` | 配置、预算或会话参数无效 |
| `invalid-range` / `invalid-time-range` | 回合范围、时间值或时间窗无效 |
| `invalid-kind` / `invalid-slice` | 类别、偏移或条数无效 |
| `project-required` / `project-mismatch` | 缺少项目绑定或项目不一致 |
| `cursor-expired` | 续页游标不适用当前来源或查询 |
| `max-bytes-too-small` | 预算不足以序列化空页元信息 |
| `unsupported-format` / `unsupported-version` | 来源结构或版本不支持 |
| `invalid-export` / `source-too-large` | 快照语法错误、不完整或过大 |
| `source-unavailable` / `source-changed` | 源不可读、关闭失败、短读或读取期间改变 |
| `invalid-source` / `invalid-sidecar` | 采集输入或按家旁件不符合协议 |
| `store-required` / `store-root-unsafe` | 持久化操作缺少根，或根的所有者、路径、权限不符合要求 |
| `store-corrupt` / `store-unavailable` | 存储校验失败，或文件系统读、写、同步、删除操作失败 |
| `store-busy` / `store-full` | 发布竞争，请重试，或快照/序号超过上限 |
| `stream-full` / `record-unavailable` | 未定稿流数量超限，或所查序号无记录 |
| `raw-forbidden` / `raw-audit-unavailable` | 原文未授权，或审计未完成 |

错误以带 `code` 和固定文案的异常返回。`openActivityFile(path)` 以 `O_RDONLY | O_NOFOLLOW` 打开源文件，只处理普通文件。HIST-1 兼容摘要与事实查询继续在裁剪前严格遮蔽环境赋值、凭据参数、授权头、已识别凭据形态、邮箱和私钥块。HIST-2 的 L0／L1／L2 使用本页方案 A 的规则。进程内索引随模块实例或调用方 Map 生命周期管理。

## 旧 `loom hist` 与组装调用点

Loom 的会话路由、角色权限及命令输出由宿主负责。组装定位以只读核对的宿主仓库 `/Users/sun/Code/repos/loom_new` 固定 SHA `386d06b3af6e07c003f446e927ba2e4961c67ae6` 为准。

| 既有选项 | 组装时的映射 |
| --- | --- |
| `role\|task\|addr`、`--role`、`--project` | 宿主解析地址及授权项目，逐会话调用查询 |
| `--turn N`、`--turns N`、`--before`、`--page`、`--all` | 宿主保留单轮、最近 N 轮和跨会话分页的现有含义，将选定会话回合映射为 `turn` 或 `range`。模块分页按事实条目 |
| `--since ISO-TIME\|N\|turn:ADDR#N` | 旧视图继续按宿主回合起点筛选。新事实时间窗传 epoch 毫秒至 `since`，`--until` 映射至 `until`。轮次和地址锚点由宿主解析后换算为会话回合。单目标的时间窗由组装层接入 |
| `--grep`、`--outcome`、`--tool`、`--cmd`、`--tail`、`--only-failed`、`--with-calls` | 宿主保留搜索、状态及工具展示过滤，模块提供结构化类别事实和有界输出 |
| `--level L1\|L2`、`--json`、`--wave`、`--diff`、`--evidence` | 宿主挑选摘要或事实，维护展示、波次、Git 差异和证据卡原件。门禁继续使用固定证据卡 |
| 拟接入的 `--raw` | 在 `cli/loom.mjs:65` 的解析表与 `lib/agent-cli-render/src/loom-manifest.mjs:289` 附近的命令清单声明开关。由 `cli/loom.mjs:164` 的 `hist` 路由和 820 行的分派调用有鉴权的宿主边界，带上已认证角色、主体与项目。宿主注入授权及审计回调，然后传 `raw: true` 给 L0、L1、L2。默认值为 false。 |

| 宿主位置（同一固定 SHA） | 模块接线 |
| --- | --- |
| `cli/surface.mjs:11`、`cli/loom.mjs:164`、`cli/history.mjs:128` 与 140–151 行 | 复用 `log` 别名、会话路由和原生来源解析边界。把已校验的项目及会话描述符交给 `overview`、`timeline`、`detail`，CLI 外层同时限制可请求的字节预算。 |
| `daemon/oar.mjs:183`、`daemon/oar.mjs:191`，235–240 行 | 在源路径绑定以及 OAR journal 成功持久化后接 `ingest`。旁件和 TUI 原生路径由宿主授权、发现和注入。 |
| `daemon/supervisor.mjs:2387`、`inbox/engine.mjs:354` 与 366–373 行 | 在 `resultContext` 组装处调用默认遮蔽的 `summarize`，继续沿用既有投递预算。 |
| `daemon/sessions.mjs:1752`、1784 行 | 复用会话停驻和关闭步骤。宿主正式关闭项目后停止该项目的采集、读取和清理，再调用 `deleteProject`。普通 daemon 重启沿用已持久化数据。 |

### 沙箱拒读组装清单

为每个项目选择宿主控制的专用本地路径，例如 `<canonical-user-state>/loom/history/<project-key>`。置于项目树、工作树、Worker HOME、临时目录、旁件目录及 Host 扩展写路径之外。先建并核对根的所有者、`0700` 与 canonical path。对规范路径及可见的入口别名，在下列各档拒绝根和子树的读取与写入。macOS Seatbelt 入口使用 `deny file-read*` 的 `subpath` 规则。Codex 工具档用文件权限 `deny` 并验证递归效果。档位全集来自固定 SHA 的 `lib/worker-tiers.mjs:3`，后端约束见 `daemon/sessions.mjs:797` 与 801 行。

| 会启动 Worker 的档 | 必需接线与核对位置 |
| --- | --- |
| `sandbox` | Headless Codex 在 `daemon/codex-launch.mjs:31` 与 `daemon/worker-environment.mjs:296` 注入读取拒绝，覆盖 `daemon/oar.mjs:94` 和 detached Codex holder 的 `daemon/codex-holder.mjs:45`。macOS Claude／agy 登录路径在 `daemon/oar.mjs:148` 与 `daemon/worker-environment.mjs:189` 增加外层拒读，覆盖工具后代。其它 Headless 入口（含 OpenCode／Kimi 和无该 Seatbelt 层的平台）在 `daemon/oar.mjs:59` 与 159 行的启动边界补同等系统隔离。若选用 Worker TUI，在 `daemon/tui.mjs:54` 与 86 行的原生启动边界实现同等拒读，并覆盖恢复入口。 |
| `integration`（含 `--integration`） | 仅 Headless。逐家沿用上述拒读。在 `daemon/oar.mjs:149` 的 integration 启动和 152 行的 Codex 配置重算同时保留拒读。`daemon/worker-environment.mjs:225`、301 行的 integration 写限制与历史根拒读一同验证。 |
| `host`（有约束） | 仅 Headless。`daemon/oar.mjs:146` 进入 `daemon/host-worker.mjs:21`，给 46–54 行的外层 Seatbelt 增加拒读及拒写。29 行对 Codex、无 Seatbelt 平台另有直通路径，须在宿主提供同等的外层隔离（例如独立 UID 或受约束执行环境），覆盖原生 CLI 及工具后代。 |
| `host --unconfined` | 属 `host` 档的显式分支。`daemon/host-worker.mjs:29` 直接返回可执行文件，当前同 UID 进程可读该根。使用该档时，组装须通过独立 UID 或同等系统隔离保护原文存储。 |

在打开原文落盘前，按各档、后端和恢复路径验证直接读取及别名读取均遭拒绝。存储根和授权审计入口只交给宿主。当前卡给出组装位置，验收以实际沙箱部署的现场检查为准。

### 威胁模型

- 磁盘快照保存转录正文和工具参数的原值，可能包含秘密。根目录与会话目录为 `0700`，文件为 `0600`，保护不同系统用户之间的读取。Worker 读取控制依赖按上述档位部署的操作系统沙箱。
- 接口默认按列明形态遮蔽。读取原文要求同一项目、已认证高级角色、授权回调明确允许、审计回调同步成功，并受字节预算和分页约束。审计只记录元数据。
- 同一系统用户下未进沙箱的会话仍能读。拥有系统管理权限的进程、同 UID 的备份程序以及文件系统快照也可能读取或保留原文。清理和项目关闭删除作用于活动存储根，历史备份与系统快照的访问控制和清理由宿主负责。
