# Cube v2（2026-12-04）

L0–L3 的 Cube 是可独立使用的 agent CLI 库，提供 OAR 会话、Hist、State 和 v1 的 `inputId` 幂等。L4 的 Orch 是调用 Cube 的应用层，负责持久投递、任务卡、OA 提醒与事故报警，以及记忆。依赖从 Orch 指向 Cube。

## Cube 公开 API

| 入口 | 公开能力 |
| --- | --- |
| `@loom/cube` | `cubeRuntimes({ codex?, tui?, history? })` 返回 OAR 注册表，可用 `get`、`require`、`list` 获取 runtime。通过 `runtime.session()` 打开会话，并使用原有的 `prompt`、`deliver`、事件订阅和 `dispose`。同时导出 `openHist`、`AppServerHost`、`isTuiSession`、`upstreamVersions` 以及类型 `CubeOptions`、`CubeRegistry`。 |
| `@loom/cube-hist` | `openHist(path, options?)` 打开 Hist，提供 `read`、`subscribe`、`sessions`、`close`。写者额外提供 `attach`。 |
| `@loom/cube-state` | `createCubeState(hist)` 从 Hist 投影会话状态并提供查询与订阅。 |
| `@loom/cube-switch`、Cube Chat | `openChatSwitch` 和 `cube-chat` 命令提供聊天分段与切换。 |
| 运行时与 PTY | 托管 Codex、TUI 适配器、holder 协议与服务、写通道和镜像各有独立包入口。 |

Cube 给应用层留的唯一挂钩是 `cube.onSession(history, listener)`。应在打开会话前注册，并传入注册表使用的同一个 Hist 写者。Hist 附着后，监听者收到 `({ runtime, nativeId, openId }, session, cursor)`。游标是本次附着前该逻辑会话的 Hist 水位，新会话为 `undefined`。监听者返回的释放函数在 Session 释放时执行。注册返回的解除订阅函数仅影响后续打开的会话。

托管 Codex 的隔离配置使用 `AppServerHost({ scope, cwd, ... })`。从旧调用迁移时将原 `project` 的值传给 `scope`，即可继续定位同一宿主。Cube Chat 优先读取 `CUBE_CODEX_SCOPE`，兼容已有的 `CUBE_CODEX_PROJECT`。

## Orch 能力

| 部件 | 内容与启用方式 |
| --- | --- |
| `@loom/orch-memory/cube` | 配置 `memory` 启用。宿主用 `bindingFor` 为当前打开段提供可信角色和项目，随后显式调用 `importHistory(key)` 导入有用户来源的已完成根轮。启动时用 `recall(binding)` 取短索引，按需 `get(binding, id)` 查正文，也可用 `write(binding, request)` 带证据显式写入。 |
| `@loom/orch-delivery` | 配置 `delivery: { directory }` 启用，依赖 Hist。用 `send({ id, from, to, text })` 发送正文，也可用 `source: { openId, cursor }` 引用已定稿正文。按目标持久 FIFO 排队，同 ID 同内容幂等。`query` 可查受理、启动、完成、核实中或滞留等状态。人工处置用 `applyDisposition(id, { action, inputId, reason })`，支持取消或结案。 |
| `@loom/orch-oa` | 配置 `oa: { directory, sender }` 启用 OA，依赖 Delivery 和 State。用 `add`、`done` 办理待办，用 `list`、`show`、`history` 查询。自动 SLA 覆盖排队、审批或提问、工作停滞、等待显式回复、投递失败或滞留。默认阈值分别为 10、5、20、15 分钟和失败即开单。 |
| OA 事故 | 配置 `oa.incidents` 启用。根据原生退出、持续错误或阻塞、投递失败或滞留、OA 到期形成事故，区分送达与显式确认。默认路由按负责人、同伴、Super、用户逐级升级。用 `incidents.list()` 查看，`ack(id, by)` 确认并停止后续升级，`resolve(id, reason)` 结案。 |
| OA 任务卡 | 配置 `oa.cards: {}` 启用。用 `cards.add` 建卡，Delivery 派发携带 `card`，交付用 `replyTo` 关联当前派发。卡从 `open` 进入 `active`，worker 最终结果完成回送后进入 `review`，返工重新派发后回到 `active`，用 `cards.close` 验收或废弃。默认验收 SLA 为 1 小时，遗忘 SLA 为 24 小时。 |

## 用法

`memory`、`delivery`、`oa` 默认关闭。事故和任务卡各自默认关闭，启用 OA 后仍可分别选择。下面的 `directory` 是宿主准备的独立状态目录，`owner`、`worker` 和 `supervisor` 是含 `runtime` 和 `nativeId` 的 Cube 会话地址。

```ts
import { join } from 'node:path';
import { cubeRuntimes, openHist } from '@loom/cube';
import { createOrchestrator } from '@loom/orch';

const history = openHist(join(directory, 'hist.sqlite'));
const cube = cubeRuntimes({ history });
const orch = createOrchestrator({
  cube,
  history,
  memory: { storageDir: directory, project: 'cube' },
  delivery: { directory },
  oa: {
    directory,
    sender: supervisor,
    incidents: { peer: worker, super: supervisor },
    cards: {},
  },
});

const { delivery, oa } = orch;
const card = oa?.cards?.add({
  id: 'CUBE-42', title: '核对交付', taskPath: 'tasks/CUBE-42.md', owner,
});
if (card) {
  delivery?.send({ id: 'dispatch-42', card: card.id, from: owner, to: worker, text: '请执行任务卡' });
}
```

宿主可以只配置所需模块。需要导入 Hist 时补上 `memory.bindingFor`，在完整根轮结束后调用导入。需要显式回复的投递可设 `expectsReply: true`，回复沿用 `replyTo`。worker 的待答提问会刷新卡活动时间，最终结果的完成回执触发验收。事故升级至用户时由宿主的 `incidents.notifyUser` 适配器发送，可返回已核实的送达时间。宿主退出时先释放已打开的 Session，再调用 `await orch.delivery?.close()` 关闭投递、OA 和其内部 State，最后由宿主关闭 Hist。

## 测试与类型

- `./scripts/upstream-follow.sh --test-only` 安装锁定依赖、构建 holder 和 Cube 声明，再验证 Orch 组合根和各包测试。Node.js v25.9.0 下通过 15 组共 926 项。依赖边界测试检查 Cube 各包的源码、上游复制件、包清单和 holder 的 `dist/service.js`。
- Cube 和 Orch 的 `npm run check:consumer` 分别用公开包名和严格 NodeNext 解析校验声明。外部项目以 `--strict --skipLibCheck false` 编译时，TypeScript 必须能找到 `@types/node`，供 Cube、Orch 和 OAR 声明解析 `NodeJS` 与 `Buffer`。复验使用 TypeScript 5.9.3 和 `@types/node@24.10.1`。若 tsconfig 限制了 `compilerOptions.types`，将 `node` 加入列表。
- [独立调用方测试](packages/cube/test/standalone.test.ts) 只从 `@loom/cube` 导入，使用模拟 app-server 打开会话、发送 prompt 并查询 Hist。外部调用方可在独立目录将已构建的 Cube 包链接为唯一直接依赖，再运行该测试。移到仓库外时用 `CUBE_TEST_MOCK_SERVER` 指向 `packages/codex-hosted/test/mock-app-server.ts`。

## 审计与已知缺口

| 范围 | 仍需留意的边界 | 审计 |
| --- | --- | --- |
| 记忆 | 宿主负责可信绑定、导入时点和启动注入。当前 `cube-chat` 的普通 prompt 未标注用户来源，记忆导入会跳过这些轮次。跨打开段或归属不明的轮次也会跳过。缺消息阶段标记时取完成段最后一段根回复。扫描按逻辑会话进行，Hist 过保留期后回链可能无法展开。`importHistory` 计映射成功的轮数，实际写入以 `recall/get` 为准。多写者共享目录未经验证。 | [记忆审计](/Users/sun/Code/exp-relay/gates/CUBE-MEMORY-1-AUDIT.md) |
| 投递 | 非持久队列目标仍忙时，人工处置解除队头阻塞，次封等运行时可写。跨帧定稿依赖连续 Hist，早段过保留期可能拒绝取文。底层 `dispose()` 抛错时，组合根仍释放 Hist 附着。历史复审首行因严格 NodeNext 调用方报 TS5097 判为 REJECT。v2 的公开声明已解决该诊断和 holder 的 TS7016。 | [投递复审](/Users/sun/Code/exp-relay/gates/CUBE-DELIVERY-1-REAUDIT.md) |
| 待办与 SLA | 原生 blocked 缺少请求标识时可暂停工作提醒，独立审批或提问单仍需要可归属的请求证据。测试以通知入队为准，忙碌或离线仍会推迟送达。大账本对账和历史匹配延迟未经测量。 | [提醒复审](/Users/sun/Code/exp-relay/gates/CUBE-REMINDERS-1-REAUDIT2.md) |
| 事故 | 持续的原生 `error` 或 `blocked` 事故依赖托管 TUI（`runtime: 'tui'`）的原生状态证据。停机期间发生且恢复的短故障可能只留在 Hist。确认前已入队的通知仍可能到达。用户通知适配器需按意图 ID 去重，覆盖外部发送成功后、持久化回执前中断的窗口。 | [事故复审](/Users/sun/Code/exp-relay/gates/CUBE-INCIDENT-1-REAUDIT.md) |
| 任务卡 | 验收依赖当前派发的 `replyTo` 链和回送负责人的 `completed` 回执。仅有受理时继续等待，由遗忘 SLA 督办。停用期间已消费的投递事件在重新启用后不会补投。来源表的许可简称省略了 Raft 的 Part I 附加条件和 Orbital 的 “or later”。 | [任务卡复审](/Users/sun/Code/exp-relay/gates/CUBE-CARDS-1-REAUDIT.md) |
| 验证范围 | 五份审计和本轮回归使用仓内受控 Session、模拟运行时、本地持久化及假时钟等夹具。真实供应商、终端与用户端送达、线上部署均未实测。 | 同上 |
