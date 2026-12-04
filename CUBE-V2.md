# Cube v2（2026-12-04）

组合入口仍是 `@loom/cube` 的 `cubeRuntimes()`。v2 在 v1 的 OAR Session、Hist 和 State 上增加记忆、持久投递与 OA。省略新增配置时，沿用 v1 的运行时注册表和默认 Hist。

## 能力

| 部件 | 内容与启用方式 |
| --- | --- |
| `packages/cube-memory`（`agent-memory/cube`） | 配置 `memory` 启用。宿主用 `bindingFor` 为当前打开段提供可信角色和项目，随后显式调用 `importHistory(key)` 导入有用户来源的已完成根轮。启动时用 `recall(binding)` 取短索引，按需 `get(binding, id)` 查正文，也可用 `write(binding, request)` 带证据显式写入。 |
| `@loom/cube-delivery` | 配置 `delivery: { directory }` 启用，依赖 Hist。用 `send({ id, from, to, text })` 发送正文，也可用 `source: { openId, cursor }` 引用已定稿正文。按目标持久 FIFO 排队，同 ID 同内容幂等。`query` 可查受理、启动、完成、核实中或滞留等状态。人工处置用 `applyDisposition(id, { action, inputId, reason })`，支持取消或结案。 |
| `@loom/cube-reminders` | 配置 `reminders: { directory, sender }` 启用 OA，依赖 Delivery 和 State。用 `add`、`done` 办理待办，用 `list`、`show`、`history` 查询。自动 SLA 覆盖排队、审批或提问、工作停滞、等待显式回复、投递失败或滞留。默认阈值分别为 10、5、20、15 分钟和失败即开单。 |
| OA 事故 | 配置 `reminders.incidents` 启用。根据原生退出、持续错误或阻塞、投递失败或滞留、OA 到期形成事故，区分送达与显式确认。默认路由按负责人、同伴、Super、用户逐级升级。用 `incidents.list()` 查看，`ack(id, by)` 确认并停止后续升级，`resolve(id, reason)` 结案。 |
| OA 任务卡 | 配置 `reminders.cards: {}` 启用。用 `cards.add` 建卡，Delivery 派发携带 `card`，交付用 `replyTo` 关联当前派发。卡从 `open` 进入 `active`，worker 最终结果完成回送后进入 `review`，返工重新派发后回到 `active`，用 `cards.close` 验收或废弃。默认验收 SLA 为 1 小时，遗忘 SLA 为 24 小时。 |

## 用法

`memory`、`delivery`、`reminders` 默认关闭。事故和任务卡各自默认关闭，启用 OA 后仍可分别选择。下面的 `directory` 是宿主准备的独立状态目录，`owner`、`worker` 和 `supervisor` 是含 `runtime` 和 `nativeId` 的 Cube 会话地址。

```ts
import { cubeRuntimes } from '@loom/cube';

const cube = cubeRuntimes({
  memory: { storageDir: directory, project: 'cube' },
  delivery: { directory },
  reminders: {
    directory,
    sender: supervisor,
    incidents: { peer: worker, super: supervisor },
    cards: {},
  },
});

const { delivery, reminders } = cube;
const card = reminders?.cards?.add({
  id: 'CUBE-42', title: '核对交付', taskPath: 'tasks/CUBE-42.md', owner,
});
if (card) {
  delivery?.send({ id: 'dispatch-42', card: card.id, from: owner, to: worker, text: '请执行任务卡' });
}
```

宿主可以只配置所需模块。需要导入 Hist 时补上 `memory.bindingFor`，在完整根轮结束后调用导入。需要显式回复的投递可设 `expectsReply: true`，回复沿用 `replyTo`。worker 的待答提问会刷新卡活动时间，最终结果的完成回执触发验收。事故升级至用户时由宿主的 `incidents.notifyUser` 适配器发送，可返回已核实的送达时间。宿主退出时先释放已打开的 Session，再调用 `await cube.delivery?.close()` 关闭投递、OA 和其内部 State。

## 测试与类型

- Node.js v25.9.0 下运行 `./scripts/upstream-follow.sh --test-only`，14 组共 **923/923** 通过，失败、取消、跳过、待办均为 0。其中 cube-memory 533 项、cube-delivery 12 项、cube-reminders 26 项、组合根 23 项。
- 全套脚本先安装各包的锁定依赖。holder 的 `npm run build --prefix packages/pty-holder` 生成 JS 和声明。之后 `npm run build --prefix packages/cube` 为 Cube、Hist、State、记忆适配器以及组合入口引用的 Codex 和 TUI 类型生成声明。
- `npm run check:consumer --prefix packages/cube` 走公开包名和默认扩展名规则。独立目录中的调用方也通过 TypeScript 5.9.3 的 `--module NodeNext --moduleResolution NodeNext --strict --noEmit --allowJs false --skipLibCheck false` 检查，覆盖组合根、五个部件的公开入口和 holder 两个入口。

## 审计与已知缺口

| 范围 | 仍需留意的边界 | 审计 |
| --- | --- | --- |
| 记忆 | 宿主负责可信绑定、导入时点和启动注入。当前 `cube-chat` 的普通 prompt 未标注用户来源，记忆导入会跳过这些轮次。跨打开段或归属不明的轮次也会跳过。缺消息阶段标记时取完成段最后一段根回复。扫描按逻辑会话进行，Hist 过保留期后回链可能无法展开。`importHistory` 计映射成功的轮数，实际写入以 `recall/get` 为准。多写者共享目录未经验证。 | [记忆审计](/Users/sun/Code/exp-relay/gates/CUBE-MEMORY-1-AUDIT.md) |
| 投递 | 非持久队列目标仍忙时，人工处置解除队头阻塞，次封等运行时可写。跨帧定稿依赖连续 Hist，早段过保留期可能拒绝取文。底层 `dispose()` 抛错时，组合根仍释放 Hist 附着。历史复审首行因严格 NodeNext 调用方报 TS5097 判为 REJECT。v2 的公开声明已解决该诊断和 holder 的 TS7016。 | [投递复审](/Users/sun/Code/exp-relay/gates/CUBE-DELIVERY-1-REAUDIT.md) |
| 待办与 SLA | 原生 blocked 缺少请求标识时可暂停工作提醒，独立审批或提问单仍需要可归属的请求证据。测试以通知入队为准，忙碌或离线仍会推迟送达。大账本对账和历史匹配延迟未经测量。 | [提醒复审](/Users/sun/Code/exp-relay/gates/CUBE-REMINDERS-1-REAUDIT2.md) |
| 事故 | 持续的原生 `error` 或 `blocked` 事故依赖托管 TUI（`runtime: 'tui'`）的原生状态证据。停机期间发生且恢复的短故障可能只留在 Hist。确认前已入队的通知仍可能到达。用户通知适配器需按意图 ID 去重，覆盖外部发送成功后、持久化回执前中断的窗口。 | [事故复审](/Users/sun/Code/exp-relay/gates/CUBE-INCIDENT-1-REAUDIT.md) |
| 任务卡 | 验收依赖当前派发的 `replyTo` 链和回送负责人的 `completed` 回执。仅有受理时继续等待，由遗忘 SLA 督办。停用期间已消费的投递事件在重新启用后不会补投。来源表的许可简称省略了 Raft 的 Part I 附加条件和 Orbital 的 “or later”。 | [任务卡复审](/Users/sun/Code/exp-relay/gates/CUBE-CARDS-1-REAUDIT.md) |
| 验证范围 | 五份审计和本轮回归使用仓内受控 Session、模拟运行时、本地持久化及假时钟等夹具。真实供应商、终端与用户端送达、线上部署均未实测。 | 同上 |
