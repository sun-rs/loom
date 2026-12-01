# agent-reminders

独立 OA 待办表。宿主可把 `list()` 接到 Loom 的 status 和 TUI，把 `add()` 接到预定提醒的 skill 命令。每次提醒作为独立消息交给 `agent-delivery`，送达结果以投递记录为准。Node.js 24+。

```sh
npm ci --prefix ../agent-state
npm ci
npm test
```

## 接入

```js
import { join } from 'node:path';
import { createAgentState } from 'agent-state';
import { createAgentDelivery } from 'agent-delivery';
import { createAgentReminders } from 'agent-reminders';

const state = createAgentState({
  directory: join(runtimeDir, 'state'),
  hc: { label: { name: 'herdr.space', value: spaceId } },
});

const delivery = createAgentDelivery({
  directory: join(runtimeDir, 'delivery'),
  state,
  resolveTranscript: transcriptForAttempt,
  onEvent: event => reminders.onDeliveryEvent(event),
});

const reminders = createAgentReminders({
  directory: join(runtimeDir, 'reminders'),
  state,
  delivery,
  sender: 'loom',
  escalation: { [leaderAddress]: superAddress },
  ownerFor: source => source.type === 'blocked' ? leaderAddress : source.defaultOwner,
  onEvent: event => updateStatus(event),
});

const todo = reminders.add({
  owner: workerAddress,
  subject: '检查构建结果',
  delayMs: 10 * 60_000,
});
const status = reminders.list();
reminders.done(todo.id, '构建结果已检查');

await delivery.close();
reminders.close();
```

同一宿主共用一个状态实例，始终配对同一投递目录和提醒目录。每个提醒目录开一个写入实例。地址沿用状态表，例如 `t12` 或 `oar:worker`。常驻 Loom 宿主负责实例生命周期，预定提醒的调用者可在提交后退出。

## 接口

| 接口 | 行为 |
| --- | --- |
| `add({owner, subject, dueAt?, delayMs?, type?, stage?, stageStartedAt?, dedupeKey?})` | 同步登记开放待办。传绝对 `dueAt` 或相对 `delayMs`，二选一。类型和环节默认 `scheduled` 和「等待期限」。同负责人、类型及去重键合并，加计数并保留首条事项和期限。去重键默认事项文本。 |
| `done(id, reason)` | 同步结案并保存理由。重复调用返回原结案，下次可用相同事项创建新待办。 |
| `list({limit = 8, offset = 0}?)` | 返回 `{count, overdue, items}`。开放待办按期限排序，事项最多 48 字符。行含 `id, owner, subject, type, dueAt, count`，适用时附 `resetsAt`、`silencedAt` 和 `silenceReason`。`limit: 0` 可只取计数。 |
| `show(id)` | 读取完整待办，包括环节、创建和环节开始时间、期限、计数、提醒进度、状态，以及适用的结案时间和理由。未知 ID 返回 `null`。 |
| `history({limit = 8, offset = 0}?)` | 显式读取已结待办，返回 `{count, items}`，按结案时间倒序。两个分页接口的单页上限都是 100。 |
| `onDeliveryEvent(event)` | 由投递模块的回调同步调用。写入失败会向上传递，投递模块可重放。同一投递事件 ID 只处理一次。 |
| `updateQuota(id, {subject, resetsAt})` | 更新已开放的 `account-low-water` 事项及重置时间，保留 ID、期限和提醒进度。 |
| `refreshQuota()` | 通知调度器重新读取宿主提供的额度和排队状态。 |
| `onEvent(event)` | 本地观察事件包括 `due`、`reminded`、`escalated`、`silenced`、`closed`，带 `id, owner, at`。入队及升级另带 `target, deliveryId`，静默和结案另带 `reason`。 |
| `close()` | 退订状态、停止调度、释放 SQLite。 |

时间戳和间隔使用毫秒。待办状态为 `open` 或 `done`。本地观察回调在写入后执行，适合更新界面。`onError` 可接收回调、状态对账或提醒入队异常，默认发进程警告。

## 自动来源与阈值

| 类型 | 生成条件与默认 SLA | 默认负责人 | 结案依据 |
| --- | --- | --- | --- |
| `abandoned` | 投递报告重发超限，立即到期。相同原投递 ID 合并。 | 原发件人 | 同 ID 出现已送达记录，或人工结案。 |
| `long-queue` | 投递报告持续工作且仍有原业务消息排队，投递侧默认 10 分钟，入口为 `agent-delivery.longQueueMs`。收到事件即到期，按目标合并并累计事件中的队列计数。 | 首条仍在排队的业务消息发件人 | 原业务队列已清或目标关闭。活跃长排队项的复查间隔为 `queueCheckMs`，默认 1 秒。 |
| `blocked` | 状态沿用 `permission`、`question`、`auth` 分类，从环节开始分别等待 `blockedMs`，各默认 5 分钟。 | 阻塞角色 | 状态解除、阻塞请求更换或角色关闭。 |
| `reply-waiting` | 结果确已送达，接收方完成本次收件回合后连续处于 `idle` 或 `done`，且没有新回合。期限 `resultMs` 默认 15 分钟。 | 接收方 | 接收方再次活动、回合推进或会话结束。 |

`ownerFor(source)` 可以为自动来源返回实际办理人的地址，字段含 `type, address, defaultOwner` 和适用的 `sender, target, kind, object`。配置阻塞办理人为可以处理审批、回答或鉴权的角色，可让该提醒立即交由投递模块处理。默认负责人为角色地址时，是否可收件由投递模块决定。

结果投递可用普通消息 ID 前缀 `result:` 标记，也可传入 `isResultDelivery(record)`。模块还会匹配已记录回复正文的反向投递，要求收发地址互换、全文相同并已有送达证据。优先给结果投递设置标记。`reply` 事件提供回复正文。实际转发仍由宿主负责。结果待办使用回合与活动信号作为近似，任意后续活动都可能结案。

状态观察使用 `agent-state.subscribe` 的实时事件。断开连接时等待状态恢复。原始记录中的回复和送达证据由 `agent-delivery` 绑定。

## 提醒生命周期

1. 到期时产生 `due`。同一调度批次按收件地址合并，正文最多列三项，附其余条数。
2. SQLite 先保存批次，再调用 `delivery.send`。入队成功后记录 `reminded` 或 `escalated`。重启时先查批次投递 ID，续接未提交的提醒进度。入队调用失败默认每秒重试一次，可设 `sendRetryMs`。
3. 首次提醒后按 `repeatMs` 中的间隔重发，默认 10、30、90 分钟。每档从上次成功入队时算起。若配置了 `escalation` 且仍有次数预算，重发结束后等待 `escalateAfterMs` 再升级一次。升级等待默认使用最后一个退避间隔，空退避表时默认 60 分钟。
4. `maxReminders` 接受正整数或以待办类型为键的对象，键 `default` 用作回退。首报、重发和升级均占一次额度。默认曲线最多 4 次，有升级对象时最多 5 次。旧的自定义 `repeatMs` 仍按原序列执行。
5. 达上限时记录 `silencedAt`、`silenceReason: 'max-reminders'`，并清除下一次提醒时间。未结事项仍可查看和办理。已入队的消息由投递模块处理。

待办、结案、自动信号去重和提醒批次随 `reminders.sqlite` 保存。提醒模块自身产生的投递使用 `agent-reminders:` ID 前缀，来源处理会跳过这类消息，避免循环。

## 额度暂停

`quotaMaxReminders` 默认 2 次，同时受 `maxReminders` 和 `repeatMs` 约束。额度事项到期首报，后续提醒取退避时间与已知 `resetsAt` 中较晚者。宿主按账号暂停事件创建 `account-low-water` 待办，水位变化调用 `updateQuota`，确认恢复时调用 `done`。

`quotaFor(target, owner)` 可为长排队或结果等待返回 `{resetsAt, owner?}`，表示暂停和可选收件角色。返回 `null` 表示确认目标账号已恢复，相关额度待办自动结案。返回 `undefined` 保留已记录的额度状态。宿主也可通过 `quotaQueue()` 提供尚未进入投递模块的暂停队列消息，字段含 `id, pauseId, target, sender, queuedAt`，超过 `quotaQueueMs`（默认 10 分钟）后生成长排队待办。

## 送达后的状态观察

宿主通过 `monitor.roles(project)` 返回该项目的 `leader`、`auditor`、`super` 投递地址，并在状态行提供 `project`。短回合默认 8 秒，等待最终回复默认 2 秒，连续工作 20 分钟后提醒本人，再过 10 分钟升级。四个阈值可通过 `shortMs`、`replyWaitMs`、`workingMs`、`escalateMs` 设置。

- 短回合很快结束且未获原生回复时通知同项目另一位高级角色。
- Leader 或 Auditor 进入普通错误时，确认是送达后的短回合则立即通知。其余错误在有排队投递时等待 2 分钟，无排队时等待 10 分钟，分别由 `queuedErrorMs`、`errorMs` 配置。对方和 Super 各收一次，故障角色恢复可写或退出时自动结案。同一故障跨重启去重。
- 额度错误或鉴权阻塞另外通知 Super。两位高级角色的异常在时间上重叠时由 Super 接手，先后发生的短回合无回复也计入。同项目同 provider 的多个角色全部停摆时，无论出错回合长短都由 Super 接手。
- 工作超时先排队提醒本人，再在同回合仍工作的条件下升级。两位高级角色同时超时时保留各自首次提醒，由 Super 接手升级。会话更新或原回合结束时结案。
- 状态监控记录与投递独立。结果滞留仍在接收方恢复活动时自动结案。
