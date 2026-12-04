# Cube v2（2026-12-04）

L0–L3 的 Cube 是可独立使用的 agent CLI 库，提供 OAR 会话、Hist、State 和 v1 的 `inputId` 幂等。L4 的 Orch 是调用 Cube 的应用层，用 Orca 本地编排内核管理 Run、Task、Dispatch 和邮箱，由 OA 投影任务卡、待办和事故，并提供记忆。依赖从 Orch 指向 Cube。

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

`@loom/orch` 的 `createOrchestrator({ cube, history, delivery?, oa? })` 是编排组合入口。运行时和 Hist 写者与 Cube 共用。需要 Loom 角色策略或记忆时，使用 `@loom/app-roles/orchestrator` 的 `createAppOrchestrator`。

| 部件 | 内容与启用方式 |
| --- | --- |
| Orca 内核 | `delivery: { db }` 接收 SQLite 文件路径，返回 `core`、`sessions`、`coordinator` 和 `delivery`。通过 `core` 创建 Run 和带显式依赖的 Task，执行邮箱收取、问答、决策门和 worker 结算。业务事实与带稳定 `eventId` 的 outbox 同事务提交，`core.events.read(after)` 按水位读取。 |
| 会话与 DAG | 宿主用 `sessions.resolveTarget(address)` 查当前打开段，以 `sessions.bind(target)` 准入并取得结算所需的调用身份。宿主在任务、门或会话证据变化后调用 `await coordinator.tick(runId)`。调度只使用当前已绑定、可写且经 Run 许可的会话，遵守依赖、待答门和在途上限。重启后按原库续接，宿主重新准入会话。 |
| Cube 通道 | `core.insertMessage` 向 `run:<id>` 或 `dispatch:<id>` 写邮件。耐久队列使用 `deliver(..., { inputId, when: 'after_turn' })`，其它无头会话用 `prompt`，TUI 用 `promptVerified` 与 holder 的写入回执。受理、消费、开轮和完成分阶段写入 outbox。可能已经写入的尝试保留原预约并等 Hist 证据。 |
| OA 待办和事故 | 配置 `oa: { directory, sender }`。OA 从 Orca outbox 补读阶段事件，从 Cube State 和 Hist 读取原生证据，持久化待办、事故和消费水位。通过 `oa.list/show/history` 查询，`oa.add/done` 办理。配置 `oa.incidents.escalation(owner)` 指定负责人之后的会话收件人，可注入 `finalNotifier`。Loom App 用 `loomIncidentOptions({ peer, super, notifyUser })` 生成该配置。以 `incidents.ack(id, by, { tier, noticeId })` 确认当前档，或以 `resolve(id, reason)` 结案。 |
| OA 任务卡 | 配置 `oa.cards: {}`。 `cards.add({ id, title, taskPath, owner, runId })` 创建关联 Task，也可给出既有 `taskId`。当前 Dispatch 受理时进入 `active`，成功结算时进入 `review`，负责人用 `cards.close(id, 'accepted' \| 'dropped', owner)` 结案。验收和遗忘的默认期限分别为 1 小时和 24 小时。列表每页最多 1 KiB。 |
| App 记忆 | `createAppOrchestrator` 的 `memory.bindingFor` 提供打开段的可信角色和项目。宿主调用 `importHistory(key)` 导入已完成的普通根轮和 Orca 邮件回合。新邮件回链保存 `taskId`（若关联 Task）、`messageId` 和原有 Hist 打开段、游标。旧回链格式仍可查询。通过 `recall/get/write` 召回、查阅或带证据写入。每条消息增加零次模型请求。 |

## 用法

```ts
import { join } from 'node:path';
import { cubeRuntimes, openHist } from '@loom/cube';
import { createOrchestrator, dispatchSessionAddress } from '@loom/orch';

const history = openHist(join(directory, 'hist.sqlite'));
const cube = cubeRuntimes({ history });
const orch = createOrchestrator({
  cube,
  history,
  delivery: { db: join(directory, 'orch.sqlite'), scheduling: { maxConcurrent: 2 } },
  oa: { directory, sender: owner, cards: {} },
});

const { core, sessions, coordinator, oa } = orch;
// 先建组合根，再由宿主打开负责人和 worker 的 Cube 会话。
const target = sessions!.resolveTarget(worker);
if (target.kind === 'live') sessions!.bind(target.target);

const run = core!.createRun({ objective: '核对交付', coordinatorOrcaSessionId: dispatchSessionAddress(owner) });
const inspect = core!.createTask({ runId: run.id, spec: '检查交付清单' });
const review = core!.createTask({ runId: run.id, spec: '审核清单', deps: [inspect.id] });
oa!.cards!.add({ id: 'CUBE-42', taskId: review.id, title: '核对交付', taskPath: 'tasks/CUBE-42.md', owner });
await coordinator!.tick(run.id);
```

`owner` 和 `worker` 是 `{ runtime, nativeId }` 地址。worker 交付可用 `core.insertMessage` 挂上 `senderDispatchId`，再用当前身份调用 `core.settleWorkerReport` 提交结果。依赖若需要人工批准，可另设决策门。宿主可配置 `delivery.scheduling` 的 Run 许可、创建 worker 与退出资源回收端口。正常停机时先等待调度调用结束，关闭 `orch.delivery` 和 Hist 观察，再释放宿主持有的会话。

## 测试与类型

- `./scripts/upstream-follow.sh --test-only` 安装锁定依赖、构建 holder 和公开声明，再验证 Orch 组合根和各包测试。第三波在 Node v25.9.0 下通过 1008 项，另复验 84 项固定 Orca 原测。冒烟使用真实 SQLite、模拟 app-server 和本地假 TUI，验证重启前后的稳定写入与通知 ID。Cube 边界门禁检查源码、上游复制件、包清单和 holder 的 `dist/service.js`。
- Cube 和 Orch 的 `npm run check:consumer` 分别用公开包名和严格 NodeNext 解析校验声明。外部项目以 `--strict --skipLibCheck false` 编译时，TypeScript 必须能找到 `@types/node`，供 Cube、Orch 和 OAR 声明解析 `NodeJS` 与 `Buffer`。复验使用 TypeScript 5.9.3 和 `@types/node@24.10.1`。若 tsconfig 限制了 `compilerOptions.types`，将 `node` 加入列表。
- [独立调用方测试](packages/cube/test/standalone.test.ts) 只从 `@loom/cube` 导入，使用模拟 app-server 打开会话、发送 prompt 并查询 Hist。外部调用方可在独立目录将已构建的 Cube 包链接为唯一直接依赖，再运行该测试。移到仓库外时用 `CUBE_TEST_MOCK_SERVER` 指向 `packages/codex-hosted/test/mock-app-server.ts`。

## 审计与已知缺口

| 范围 | 仍需留意的边界 | 审计 |
| --- | --- | --- |
| 记忆 | 宿主负责可信绑定、导入时点和启动注入。当前 `cube-chat` 的普通 prompt 未标注用户来源，记忆导入会跳过这些轮次。跨打开段或归属不明的轮次也会跳过。缺消息阶段标记时取完成段最后一段根回复。扫描按逻辑会话进行，Hist 过保留期后回链可能无法展开。`importHistory` 计映射成功的轮数，实际写入以 `recall/get` 为准。多写者共享目录未经验证。 | [记忆审计](/Users/sun/Code/exp-relay/gates/CUBE-MEMORY-1-AUDIT.md) |
| 投递与 DAG | 跨帧定稿依赖连续 Hist。写入不明时保留原邮件预约或派发，等明确证据或人工处理。只能以所记录打开段的原生退出证据回收 worker。 | [内核来源](packages/orch-core/PROVENANCE.md) |
| 待办与 SLA | 原生 blocked 缺少请求标识时可暂停工作提醒，独立审批或提问单仍需要可归属的请求证据。测试以通知入队为准，忙碌或离线仍会推迟送达。大账本对账和历史匹配延迟未经测量。 | [提醒复审](/Users/sun/Code/exp-relay/gates/CUBE-REMINDERS-1-REAUDIT2.md) |
| 事故 | 持续的原生 `error` 或 `blocked` 事故依赖托管 TUI（`runtime: 'tui'`）的原生状态证据。停机期间发生且恢复的短故障可能只留在 Hist。确认前已入队的通知仍可能到达。用户通知适配器需按意图 ID 去重，覆盖外部发送成功后、持久化回执前中断的窗口。 | [事故复审](/Users/sun/Code/exp-relay/gates/CUBE-INCIDENT-1-REAUDIT.md) |
| 任务卡 | 结算和验收是两个动作。成功结算推进 DAG 并让卡进入验收，负责人确认后才闭卡。 | [OA](packages/orch-oa/REPORT.md) |
| 验证范围 | 五份审计和本轮回归使用仓内受控 Session、模拟运行时、本地持久化及假时钟等夹具。真实供应商、终端与用户端送达、线上部署均未实测。 | 同上 |
