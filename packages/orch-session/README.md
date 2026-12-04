# 编排会话端口

`@loom/orch-session` 为 Dispatch 和邮箱提供本地会话名册。创建名册时传入 Cube registry、该 registry 的 Hist writer 和投递通道的可用性检查。先注册名册，再由宿主用 `runtime.session(...)` 打开或续接会话。

```ts
import { createSessionRoster } from '@loom/orch-session';

const roster = createSessionRoster(cube, history, target => channels.available(target));
```

## 查找、授权和调度

| 端口 | 合同 |
| --- | --- |
| `resolveTarget(address)` | 按 `{runtime, nativeId}` 查当前观察。返回 `live` 或 `absent`。`live` 的 `target` 持有会话、完整 `key` 和 Cube 在挂钩里传入的 `cursor`。 |
| `resolveTarget(address, {openId})` / `generation(address, openId)` | 对已有尝试，传入当时的 `openId`。精确匹配观察实例时可定位。缺少实例、无当前观察或观察已换代时返回 `needs-review`，由后续回执对账处理。 |
| `bind(target)` / `authenticateCaller(evidence)` / `unbind(evidence)` | 可信宿主准入当前 `target` 后取得 `CallerIdentity`。认证依赖进程内对象身份和当前绑定。RPC 请求声明的地址、复制对象和旧授权均无法通过认证。`unbind` 撤销同一绑定的调用及写入权限。 |
| `writer(target)` / `isWritable(target)` | 检查观察仍是当前实例、已由宿主准入、状态允许写入，且传入的通道检查同意。`writer` 返回可随派发或邮件预约落账的 `{key, channel}`。对 holder 已核实的 TUI，另返回 `nativeInstance`。 |
| `candidates()` | 返回当下可写的已准入会话。调度器按 Run、工作者许可和派发占用进一步筛选，写前复查。 |
| `runBoundToCoordinator(binding, caller.key)` | 认证调用者后比较 Run 的协调者地址。仅当前消费者代次所盖章的协调者地址有效。Dispatch 的 ID、Run 消费者代次和尝试校验仍由业务账负责。 |
| `close()` | 取消注册并撤销本名册全部观察及授权。会话和 Hist writer 由创建它们的宿主释放。正常 `Session.dispose()` 也会经 Cube 回调撤销该次观察。 |

通道检查接收 `target` 及拟使用的通道。运行中仅允许有耐久队列的非 TUI 会话。空闲会话按 `tui`、`durable` 或 `prompt` 路由，已释放或已有待提交输入时不入选。通道方可复用投递层的可用性规则，继续检查后台任务、已排队输入及 TUI 原生状态。发送时使用宿主持有的 `runtime.session(...)` 返回句柄，以保留 Cube 的投递封装。观察挂钩中的 `target.session` 供状态与证据读取。

## 重启和回执

每次打开取得自己的 `openId`。同一地址换代后，旧回调只清理自身观察。克隆产生自己的地址和授权。绑定和调用者身份保存在内存中，名册重启后由可信宿主重新准入。Cube 传入的 `cursor` 是本次 attach 前该逻辑地址的 Hist 水位，首次观察可以是 `undefined`。历史消费端可从水位之后扫描并按尝试保存的 `openId` 归属证据。跨 `openId` 接回派发时，名册向订阅 `onWorkerAdmission` 的业务账传递重新准入时已核实的 holder coreId、PID、programEpoch 与 nativeId，由业务账匹配原认领证据。释放只证明观察结束，进程状态由 State 或 Hist 确认。

## 验证

Node 24 下安装相邻包的锁定依赖并构建 holder 和 Cube 后，运行 `npm test --prefix packages/orch-session`。该命令检查公开类型、运行假会话测试和 Orca 原版用例。重启用例实际关闭并重开临时 SQLite Hist，通过仓库的假 app-server 打开同一线程。Cube 依赖边界用 `node --test scripts/cube-dependencies.test.mjs` 验证。

ORCH-PORT-1 在 Node 24.23.0 下通过本包 5 个会话用例和 2 个 Orca 原版用例。`npm test --prefix packages/cube` 通过 17 个用例，包含两项边界门禁。
