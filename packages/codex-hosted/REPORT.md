已交付仓外 `codex-hosted` 包，Codex 0.173.0 真机验证了 OAR 与原生 TUI 共连、忙时 steer、双向中断和重连，预命名线程未发起 Luna 标题请求。

## 交付与接入

- `AppServerHost` 按项目标识与规范化的 `CODEX_HOME` 选举独立宿主。宿主脱离调用进程，并负责 app-server 的初始化探测、按需健康检查、重启和回收。两个调用进程同时启动时只选出一个宿主。loomd 重启后可按同一配置发现它，OAR 退出只断开自身转接连接。
- `createThread()` 顺序执行 `thread/start → thread/name/set → 可选首轮 → thread/resume`，确认线程名和可续接性。调用者据 `resumable` 决定是否开放 OAR 和 TUI。真机上立即设名后就能续接空线程，省去首轮。
- `cubeRuntimes(host).require('codex-hosted')` 注册并复用 OAR 公开的 `codexRuntime.session`。只接受 `cwd`、`resume`、`model` 和 `retainedBytes`，模型固定为 `gpt-6.2-sol`。转接进程核验形参后在 JSONL 与 Unix WebSocket 之间转发。OAR 注入的已知沙盒参数属于转接调用的形参，实际沙盒由宿主设置，默认 `workspace-write`。
- OAR 通过 `session.deliver()` 投递。空闲时发 prompt，观察到原生活跃回合时由 OAR 带 `expectedTurnId` 发 steer，`after_turn` 走原生 `thread/queue/add`。代理已见另一连接开始回合而 OAR 尚未同步时，会在转发前拒绝第二个 `turn/start`，再由 OAR steer 或排队。来源记录 `codex-hosted/inputSource` 可通过 `inputAttribution(record)` 读出，用 thread、turn、item、client ID 与 OAR 的原生 `user_message` 精确关联。
- npm 唯一直接依赖为精确版本 `@botiverse/oar@0.130.1`。本机 Node 25.9.0 的内置 `WebSocket` 拒绝 `ws+unix:` 地址。本包用 `node:http` 的 `socketPath` 建立 Unix HTTP Upgrade，使用 Node 内置模块处理文本帧，兼容原生 TUI 的 `/rpc`。

调用方式示例，`codexTuiArgs` 返回给 `hc run -- codex` 使用的参数数组。

```ts
const host = new AppServerHost({ project, cwd, codexHome });
const endpoint = await host.ensure();
const thread = await host.createThread({ name: "Loom 会话" });
if (!thread.resumable) throw new Error("此线程尚未可续接");

const runtime = createCodexHostedRuntime(host);
const session = await runtime.session(await runtime.installation(), {
  cwd, resume: thread.threadId,
});
const args = codexTuiArgs(endpoint, thread.threadId);
await session.deliver("请查看当前任务");
```

## 专项验证

在本包目录执行了以下命令。TypeScript 和 Node 类型声明来自本机缓存。

```sh
npm ci --no-audit --no-fund --prefer-offline --ignore-scripts
npm test
node /Users/sun/.npm/_npx/a322a253dbd59f36/node_modules/typescript/bin/tsc \
  --noEmit --strict --skipLibCheck --target es2023 --module nodenext \
  --allowImportingTsExtensions --types node \
  --typeRoots /Users/sun/.npm/_npx/eea2bd7412d4593b/node_modules/@types \
  src/*.ts test/*.ts
node test/hosted-live.ts --default-pro
```

模拟契约 7 项通过，覆盖跨进程并发选举、项目与账号隔离、进程退出后的接回、后端崩溃后的重启、预命名及可选首轮、双向输入与中断、忙时原生队列、观察缺口后的保守排队和模型守卫。真实 OAR 依赖和转接进程都参与模拟测试。严格类型检查退出 0。

真机成功轮于 2026-12-03 约 22:24 CST 完成，macOS 26.6.2，Codex 0.173.0，HC 0.1.22，Node 25.9.0。测试使用默认 Codex home，`account/read` 只核对 `chatgpt/pro`，`model/list` 核对 Sol。宿主运行于私有临时目录、只读沙盒、低推理强度，并关闭 hooks、plugins、web search。测试脚本通过 `hc run --bg` 启动原生 TUI，`hc keys` 分开键入文本与 Enter，并用 `hc read` 核对输出。

```sh
codex app-server --listen "unix://$backend_socket" \
  -c 'model="gpt-6.2-sol"' -c 'model_provider="openai"' \
  -c 'approval_policy="never"' -c 'sandbox_mode="read-only"' \
  --disable hooks --disable plugins \
  -c 'model_reasoning_effort="low"' -c 'web_search="disabled"'

hc run --bg --no-notify --name "$terminal" --cwd "$test_cwd" -- \
  env RUST_LOG=trace "CODEX_HOME=$default_codex_home" \
  codex resume --remote "unix://$guard_socket" -m gpt-6.2-sol \
  -c "log_dir=\"$log_dir\"" --disable hooks --disable plugins "$thread_id"
```

| 场景 | 实测结果 |
| --- | --- |
| 预命名空线程 | `Hosted Codex acceptance` 在首轮前已通过宿主 resume 读回，随后 OAR 与 HC 原生 TUI 均续接到 `01a23c4a-78ac-7ba2-a63b-2f2aec25c161`。 |
| OAR → TUI | OAR `deliver` 返回 `prompted`，原生 TUI 显示 `96`。 |
| TUI → OAR | TUI 键入 `reply only 43`，OAR 看到完成回合和 `user_message`，代理来源为 `human`。client ID 为 `2427c7c5-e36a-480c-936e-b7fb7ae1e703`，item ID 为 `01a23c4a-8c5d-79d2-9a93-f689e1f1440b`。 |
| TUI 已 working 时 OAR 投递 | OAR 返回 `steered`，输入 ID `e842a736-5a9c-4ac4-bd3e-15d9878a18e2` 出现在原回合 `01a23c4a-97c3-7160-8a5f-e660f0280068` 的用户 item 中。 |
| 双向中断 | HC 的 Esc 中断 OAR 回合，OAR 的 `abort()` 中断 TUI 回合，两次均收到原生 `turn/completed` 的 `interrupted`。 |
| OAR 退出与重连 | `session.dispose()` 后原 TUI 仍能输入并收到 `71`，新宿主客户端发现同一 socket 与后端 PID 74671，OAR 可续接同一 UUID。 |
| app-server 重启 | 宿主 PID 74605 和对外 socket 保持，后端 PID 从 74671 变为 85116。重新连接的原生 TUI 能看到 `71` 历史，并实时收到新 OAR 回合的 `83`。 |

## Luna 守卫与边界

本次真机样本中，预命名的 TUI 在首轮前接入、双向交互以及后端重启后的接入均未发出辅助 `thread/start` 或 `thread/fork`，没有观察到模型改路。守卫仍保留在 TUI 和 OAR 使用的 socket 前。它只允许宿主用 Sol 创建持久线程，拒绝 fork 和其他模型覆盖。模拟中注入 Luna 的 start、fork 和协作模式覆盖请求，三项均在 app-server 前被拒绝。模拟原生 off-model reroute 会停止后端并阻止自动重启。真机未发起 Luna 模型调用。

- 当宿主进程本身被强杀且确认后端仍活着时，当前版本拒绝另起一只，留待宿主级回收。loomd 或 OAR 退出不影响独立宿主。重启 app-server 后，客户端重新连接并 resume，测试覆盖了持久历史，未验证跨后端崩溃恢复进行中的 turn。
- 输入来源账本在宿主内存中有界保存。隔着观察缺口的在线输入可保守排队，既往历史的来源不能由客户端 ID 猜测。来源标记依赖本机同一 Unix 用户信任，底层私有 socket 不是同 UID 的隔离边界。本卡未验收多客户端审批、跨版本 WebSocket 行为或 TUI 已 working 时原生手动队列的展开方式。
- 真实测试只用默认 Pro 账号与 Sol。实验终端、独立宿主、后端和临时目录已回收。早期模拟 reroute 测试暴露了重复发信号导致的回收失败，已去重并回收遗留的三个模拟宿主。真机小问答的普通 Codex 历史保留，用于验证跨后端重启续接。本机既有 managed app-server PID 26721 始终在运行。
