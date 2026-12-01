# agent-delivery

独立的 HC TUI 与 OAR 投递模块。Node.js 24+。运行时状态来自 `agent-state` 的 `subscribe`、`snapshot`、`readReply`。TUI 使用 `hc send`，无头普通投递使用宿主交来的 OAR 0.130.1 Session 的 `prompt`。

```sh
npm ci --prefix ../agent-state
npm ci
npm test
```

## 接口

```js
import { createAgentDelivery } from 'agent-delivery';

const delivery = createAgentDelivery({
  directory: '/path/to/delivery',
  stateOptions: {
    hc: { label: { name: 'herdr.space', value: spaceId } },
    oar: [{ id: 'worker', cli: 'codex', session }],
  },
  sessions: new Map([['oar:worker', session]]),
  // 由宿主按目标和本次尝试绑定其实际使用的转录。
  resolveTranscript: (row, attempt) => transcriptFor(row, attempt),
  onEvent: async event => handleDeliveryEvent(event),
});

const { id } = delivery.send({
  id: 'request-123',
  sender: 'leader',
  target: 't12',
  text: '请检查构建结果',
  steer: false,
});
const [record] = delivery.query({ id });
const queue = delivery.query({ target: 't12', status: 'queued' });
await delivery.close();
```

| 接口 | 行为 |
| --- | --- |
| `createAgentDelivery(options)` | 打开投递目录并订阅状态。可传现有 `state`，也可通过 `stateOptions` 创建状态实例。仅用 OAR 时设 `stateOptions.hc = false`。宿主持有并管理 Session。 |
| `send({ id?, sender, target, text, steer?, urgent?, combine? })` | 同步持久入队并返回记录快照。省略 `id` 时生成 UUID。调用方重试入队时传回同一个 ID。内容相同则返回原记录，内容不同则抛错。 |
| `retarget(id, target)` | 仅更新排队且零尝试的消息目标。已有尝试返回 false。 |
| `query({ id?, target?, status? })` | 按入队顺序返回记录快照。记录含发送方、目标、原文、steer 标志、状态、各次输入 ID、状态基线、送达证据和已找到的回复。 |
| `onEvent(event)` | 接收 `delivered`、`undelivered`、`abandoned`、`reply`、`long-queue`。事件持久化后按顺序回调。回调异常会重试，宿主可用目录内稳定的 `eventId` 去重。长排队事件另带 `count`、`workingSince`、`workingMs` 和 `message`。 |
| `close()` | 退订状态，等待本实例正在处理的发送和转录查询，释放数据库。宿主可随后释放 Session。 |

目标使用状态表中的实际地址。HC 目标形如 `t12`，OAR 目标形如 `oar:worker`。每个投递目录供一个活动实例写入。支持按目标并行发送，普通消息在同一目标按入队顺序处理。

## 调度与确认

| 情况 | 判定 |
| --- | --- |
| 目标已上报 `idle` 或 `done`，且会话开放 | 同目标已排队的普通消息按顺序组成一次原生输入。紧急消息与 `combine: false` 的消息单发。 |
| 目标正在 `working` | 普通消息排队，只有同时明确设置 `steer: true`、`urgent: true` 才尝试 steer。OAR Session 没有原生 `steer` 能力时，等它可接收普通消息。 |
| `blocked`（permission、question 或 auth）、`error`、`closed`、未知状态或尚未连上 | 保留队列，等状态更新。 |
| 普通发送后，订阅看到 `working` 或回合号前进 | `delivered`。极短回合可仅凭回合推进确认。证据保存发送前和发送后的状态行。 |
| 普通发送经过确认窗口，状态和回合无变化 | `undelivered`。查询原生输入，存在则改判 `delivered`。确认缺失后才按重试上限重新排队或标 `abandoned`。 |
| steer 的发送前后仍为 `working` | 在时间窗口内找到原生输入才标 `delivered`。否则维持 `pending`，持续核对且仅发送一次。 |
| 已送达的普通消息对应回合返回 `idle` 或 `done` | 用本次输入 ID 绑定 `readReply`。只有取到该输入对应的最终正文才发出 `reply`。 |
| 切号、resume、人工键入相同正文导致状态变化 | 状态照常更新。没有本次输入的证据就没有 `reply`。 |
| 目标持续 `working` 且仍有排队消息 | 达阈值后发一次 `long-queue`。持续工作时段的报告标记跨重启保存。 |

记录状态依次可能为 `queued`（排队）、`pending`（已发待确认）、`delivered`（已送达）、`undelivered`（未送达）、`abandoned`（已放弃）。`pending` 及本次尝试在调用发送通道前落盘。重启时先对账。发送进程异常消失、结果不确定或转录不可读时，保留未决记录，直到补齐可判定的证据。确认使用状态事件和原生输入，HC 回执的回合号不读取。

默认参数为 `confirmMs=15000`、`maxRetries=2`（额外两次）、`retryMs=1000`、`longQueueMs=600000`、`transcriptCheckMs=1000`、`replyGraceMs=10000` 和 `transportTimeoutMs=75000`。HC 从 working 进入可投递状态后还有 `readySettleMs=100` 的窗口，给上一回合的回合号事件留出到达时间。

## 原生输入绑定

`resolveTranscript(row, attempt)` 可同步或异步返回可信的绝对路径，或返回 `{ path, sessionId, complete }`。参数 `attempt` 含目标、输入 ID、发送时间、窗口结束时间、基线和已知会话 ID。宿主负责将路径绑定到这次尝试所属的会话。OpenCode 必须提供会话 ID 和同一会话原生 JSON 导出的路径。Codex、Claude、Kimi 和 agy 用各自的 JSONL 记录。只有范围在内、可完整读取的可信转录能作为缺失证据。部分转录请设 `complete: false`。HC 明确在发送前就拒绝执行时，也可确认该次调用未写入。

TUI 正文之后附一行独有的 `[agent-delivery:<inputId>]`。以完整正文和标记跨日志格式定位原生用户输入，再把原生回合标识、精确原文和时间范围交给 `agent-state.readReply`。OAR 普通消息保持正文原样，用 Session 的 `inputId` 关联。OAR steer 同样带标记，等待原生输入事件。模型可见投递标记。Kimi 和 OpenCode 的界面可能先将 working 时收到的输入排入 CLI 的内部队列。原生记录到达后才能确认，确认窗口可按现场需要调大。

状态推进可以来自目标上另一项同时发生的活动。普通消息的状态送达与输入绑定的回复分别记录。HC 当前的条件发送覆盖 `idle` 和 `working`。发送到 `done` 时以发送前最新状态作基线，状态监听和提交之间存在竞态。

### 普通消息合并

合并输入标出所有业务 ID。每条保留原文、顺序和自己的 journal 记录，共用一次持久化的输入尝试与实证。重启时对同一批尝试一起对账。只有同一批已获确认的缺失证据才按原组重投。模块仍可独立查询、去重和报告每个 ID。单条 OAR 普通消息保留既有格式，批量 OAR 输入带共用输入标记。
