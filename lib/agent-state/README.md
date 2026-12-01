# agent-state

收集 HC 管理的 TUI 和 OAR 无头会话状态。包独立于 loom_new 源码，运行时依赖 Node.js 24+、HC 和固定版本的 `@botiverse/oar@0.130.1`。仅使用 OAR 时可设 `hc: false`。

在 Loom 仓库根目录运行模块测试。

```sh
npm run test:agent-state
```

## 接口

宿主把已打开的 OAR Session 交给模块，继续由宿主管理会话和投递。一个状态目录使用一个写入实例。HC 与 OAR 状态以 `address` 为表键，OAR 地址形如 `oar:<id>`。

```js
import { createAgentState } from 'agent-state';

const state = createAgentState({
  directory: '/path/to/state',
  hc: { label: { name: 'herdr.space', value: spaceId } },
  oar: [{ id: workerId, cli: 'codex', session }],
  // relays: ['/path/to/relay/events/oar-....jsonl'],
});

const unsubscribe = state.subscribe(event => {
  if (event.type === 'status') console.log(event.row);
});
const current = state.snapshot();
const reply = state.readReply(`oar:${workerId}`, { inputId });
unsubscribe();
```

| 方法 | 行为 |
| --- | --- |
| `subscribe(listener, { signal })` | 立即发送一份 `snapshot`，随后发送 `status`、HC 连接及移除事件、来源错误。返回退订函数。首个观察者启动监听，最后一个观察者离开时停止监听。 |
| `snapshot()` | 同步读出当前表。每行含来源、地址、CLI、最近观察时间、状态开始时间、回合号、来源序号，以及适用的 `kind`、`outcome`、`failure`、`streamId`、`requestId` 或 `closed`。 |
| `readReply(address, criteria)` | OAR 用 `inputId` 绑定已接受的根提示和完成事件。TUI 或历史回合转录用可信的绝对 `path`、原文 `prompt` 和毫秒时间范围 `sentAt` / `doneAt`，可附 `nativeTurn`。OpenCode 2.x 导出另需原生 `sessionId`。有证据时返回最终正文和用量。正文未确认返回 `null`，用量未上报则为 `usage: null`。 |

Kimi 的 ACP 提供正文与上下文占用。要取得 token 用量，可给 OAR 读取接口同时提供该会话的 `agents/main/wire.jsonl`。模块用已绑定提示及回合窗口核对，正文一致后采用转录里的计数。用量字段为 `input`、`output`、`cacheRead`、`cacheWrite`、`reasoning`，按运行时实际披露。缓存及推理是用量分项。不同运行时的原生日志与宿主流可能使用不同聚合口径，详见 W3 报告。

## 状态协议

顶层沿用 HC 的 `idle`、`working`、`blocked`、`done`、`error`。未收到状态时 `state: null`。宿主记录用 `closed: true` 标记结束，由 Loomd 归档该行。OAR 回合号在原型观察到一次根提示占用回合时推进。HC 行使用 HC 自己的回合号，两路的计数起点由各自会话决定。

### HC → 统一

| HC 证据 | 顶层 | 附加字段 |
| --- | --- | --- |
| `idle` | `idle` | 无。部分 TUI 的正常结束或中断均发 `idle` |
| `working` | `working` | 有 `data.records` 时保留任务子记录 |
| `blocked` | `blocked` | `kind=permission/question/auth`，缺分类时为 `unknown` |
| `done` | `done` | 按 HC 上报 |
| `error` 或旧输入的 `quota` | `error` | 有额度证据时 `kind=quota` |
| `reported:false` | `null` | 保留已确认的回合水位 |

### OAR → 统一

| OAR 证据 | 顶层 | 附加字段 |
| --- | --- | --- |
| 已打开，原生空闲 | `idle` | 新流起点保留已知回合水位 |
| 根回合占用或压缩 | `working` | 压缩本身不增加提示回合号 |
| 原生待应答审批或问题 | `blocked` | `kind=permission/question`、`requestId`。已记录的应答或撤回清除阻塞 |
| `turn_ended: completed` | `done` | `outcome=completed` |
| `turn_ended: aborted` | `idle` | `outcome=aborted` |
| `input_handled` 且会话空闲 | `idle` | `outcome=handled`，没有模型完成 |
| 鉴权失败 | `blocked` | `kind=auth`、`outcome=failed` |
| 额度、限流或账单失败 | `error` | `kind=quota`、`outcome=failed`、`failure` |
| 其他回合失败或运行时拒绝 | `error` | `outcome=failed`、适用的 `failure` |
| 进程退出或释放 | 保留已确认结果，或据异常退出报 `error` | `closed=true` |

模块只观察和报告状态、回合水位、阻塞原因与已确认回复。OAR 的中断、额度细分与结束原因仍可由附加字段读取。ACP 的审批通常由 OAR 自动应答。订阅端可能在几个毫秒内连续收到 `blocked` 与 `working`。

## 支持范围

| CLI | HC TUI | OAR 0.130.1 无头 |
| --- | --- | --- |
| Codex | 正常、审批、提问、中断已验证 | 正常、用量、中断。人工审批缺口。实测提问未得到 OAR 决策帧 |
| Claude | 正常、审批、提问、中断已验证 | 正常、用量、中断。stream-json 的人工审批、提问缺口 |
| agy | 正常、审批、提问、中断已验证。错误实证来自另一账号 | 正常、用量、中断。ACP 审批由 OAR 自动处理，提问缺口 |
| OpenCode | 完整 TUI 可上报。完成和错误分类有缺口，Mini 缺状态发送端 | 正常、用量、中断。审批自动处理，原生提问工具在 ACP 客户端直接返回错误 |
| Kimi | Magpie 路由正常、审批、提问、中断已验证 | 正常、中断，token 用量取原生转录。测试命令未触发权限门。原生提问上报 `blocked/question`，ACP 自动选项 |
| Pi | OSC 状态可用，原生审批和提问依赖扩展 | 正常、用量、中断。RPC 扩展请求由 OAR 自动取消，交互审批和提问缺口 |

## 断线、重启和回放

- HC 断流后重订阅，第一帧快照对账，随后应用增量。状态文件以临时文件加原子重命名更新。无回合号帧沿用最近水位，迟到的旧回合被拒绝。
- OAR 记录订阅用 `Session.records()` 对账并从最新序号继续观察。宿主提供新流时，状态表沿用回合水位。
- 测试夹具包含第一轮 HC 录制和两个真实 relay 日志的状态字段、第二轮 Pi RPC 真实拒绝的记录摘要，以及第三轮六家 OAR 记录和 Kimi 原生用量片段。夹具只保留协议字段及用于匹配的测试标记。

## Loom 接入

Loomd 为每个项目持久化一份 `.project/loomd/agent-state/state.current.json`。已退出的终端和已回收的宿主行进入 `archive/YYYY-MM-DD.jsonl`。离线状态界面读取当前表，保留状态时间并标记离线。

agy 启动使用本次进程的认证日志核对账号。绑定账号档案的会话使用必填的 `accounts.profiles[].authAccount`。全局 `accounts.agyAuthAccount` 仅用于未绑定档案的旧会话。`status` 通过 `agyAuth` 报告核对结果，分别为 `verified`（相符）、`mismatch`（不符）和 `unverified`（缺少有效证据）。核对结果仅供观察，投递继续沿用现有规则。
