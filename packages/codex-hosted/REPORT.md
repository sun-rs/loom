FIX-1 已迁入 cube/codex-hosted，审计 10 项的专项复现通过。补跑真机完成双向共连、steer、中断和重连恢复，原生请求和推理记录均为 Sol。

## 初版交付与接入

已交付仓外 `codex-hosted` 包，Codex 0.173.0 真机验证了 OAR 与原生 TUI 共连、忙时 steer、双向中断和重连，预命名线程未发起 Luna 标题请求。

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

## FIX-1

源码迁至 `cube/codex-hosted` 工作树的 `packages/codex-hosted/`。宿主、连接、记录分发、端点发布、进程组回收和逐 peer 流控取自 Orca `833d887e`。OAR 会话、投递方式、事件和输入投影沿用 `@botiverse/oar@0.130.1` 的公开接口。逐文件来源、Git blob 和裁剪理由见 [PROVENANCE.md](PROVENANCE.md)。

| 审计 | 修复和验收 |
| --- | --- |
| 1 · 慢探测误替换 | 健康探测失败为 `uncertain`。自动替换要求监督进程观察到当代 child exit 并复核进程组。模拟延迟 initialize 后，原 PID 和现有客户端继续使用。 |
| 2 · 端点所有权 | 前端先绑定私有地址，再按 Orca 的链接发布和 inode/设备核验。控制请求还需匹配宿主实例。换走公开 socket 后，前宿主退出保留新监听器。重启也保留旧式 raw 名称上的外部监听器。 |
| 3 · PID 与回收 | 原子发布启动意向和进程实例，登记完成才向 launcher 发 GO。PID 文件缺失或损坏进入待处置。原进程组号被独立新 leader 占用时可启动新代。原领进程退出后，仍在旧组内且忽略 TERM 的子进程被强制回收并确认。 |
| 4 · 白名单和持久封禁 | 入站 RPC、字段和有效模型/provider 默认拒绝，需在表中审核。review、realtime、手动 compaction 与未知生成请求在 app-server 前拒绝。冷续接先读原生线程模型与 provider，避免旧队列用其他 provider 启动。改路封禁跨 supervisor recycle 持久。真实 0.173.0 TUI 对 hooks/plugins 的 resume 配置只接受两个 false 值。 |
| 5 · 共享输入准入 | 两侧共用 Orca 在途和活跃 turn 跟踪。忙时 TUI 的 start 转原生队列，OAR 用原生 steer/queue。OAR `when_idle` 等待同一个准入状态后再用 OAR deliver 开新轮。超时未确认与进入原生队列有不同的 RPC 状态。 |
| 6 · 退订与旧事件 | 原生退订回复移除订阅。连接或订阅断档后用权威 thread 状态消解旧事件，必要时再读线程。idle resume 不重放已结束回合。 |
| 7 · 队列归属 | 原生 queue ID 与初始 client ID 关联，分别记录创建者和最后确认的修改者。模拟中 OAR 入队、人类编辑，最终回波归人类。确认缺失时标记 unknown。 |
| 8 · 启动配置身份 | 显式环境键值按确定顺序参与 HMAC 启动身份。模拟变更环境不能静默接回旧启动设置，owner 记录无环境名称或明文值。 |
| 9 · WebSocket | 使用 Orca 同版 `ws@8.23.1`，结合 Orca lease 队列以及 JSONL 分帧做逐跳流控。两跳暂停读端测试验证顺序及完整性，控制帧测试覆盖关闭状态码、UTF-8、发起方等对端确认。按 Super 裁定接受 ws 原生接收非最短扩展长度编码的行为，作为已知 RFC 6455 偏差。 |
| 10 · 逐文件抽取 | PROVENANCE 检查四份审计重点原件及固定来源提交。原 Orca stdio/持久 spool 专有的 relay ACK 不适用于 native WS，相关裁剪逐文件说明。 |

### 回归记录

修改前先运行新增复现，7 通过、12 失败，覆盖全 10 项。另两项边界测试在各自修复前重现失败，包括冷续接外部 provider 和 PID 被其他组的 leader 复用。按照追加 58 的后续裁定，移除非最短扩展长度要求的测试，保留关闭码、UTF-8、握手和背压证据。规范与原生协议字段以安装的 Codex 0.173.0 `app-server generate-ts --experimental` 及 [RFC 6455](https://www.rfc-editor.org/rfc/rfc6455) 为准。

在指定工作树用 Node 25.9.0 和 TypeScript 5.9.3 验收。npm ci 安装 149 个包。npm test 25 通过、0 失败、0 跳过，最终一轮约 20.5 秒。严格 tsc 以 ES2023 和 NodeNext 检查 src、src/orca 和 test，退出 0，未使用 skipLibCheck。

    npm ci --ignore-scripts --no-audit --no-fund
    npm test
    node /Users/sun/.npm/_npx/a322a253dbd59f36/node_modules/typescript/bin/tsc --noEmit --strict --target es2023 --module nodenext --allowImportingTsExtensions --types node       --typeRoots /Users/sun/.npm/_npx/eea2bd7412d4593b/node_modules/@types,./node_modules/@types       src/*.ts src/orca/*.ts test/*.ts

### 原生 TUI 与真机结果

- 初轮真机命令为 `node test/hosted-live.ts --default-pro`。Codex 0.173.0 返回默认 ChatGPT Pro 和 Sol。预命名空线程可通过宿主和 OAR 续接，OAR 的一个小问题返回 `prompted` 并收到已完成的原生回合。脚本在 TUI 显示 96 的检查退出 1。随后仅用无凭据夹具复现了原生 TUI 对远程权限覆盖的拒绝，并核对其启动 RPC、字段和验收脚本。证据停在 OAR 首轮，无法确认这次真机的 TUI 收发、steer、双向中断或 Luna 零调用。验收不读取提供方调用清单，也不再使用常量零计数。
- 离线命令 `node test/hosted-live.ts --mock-native` 在合成 HOME 下使用真实 0.173.0 TUI 与模拟 app-server，退出 0。确认首轮前的预命名续接、OAR 回复 96 出现在原生 TUI、OAR 接回保持后端 PID、后端换代后原生 TUI 从同一线程恢复 96 历史。原生 TUI 的反向键入另外做了 raw socket 与守卫 socket 对照，两侧均显示草稿但未观察到对应的 turn/start。反向输入、归属、steer 和双向中断由专项模拟测试覆盖。
- 验收实验的进程、终端和临时目录均已回收。真机小问答保留在默认 Codex 的会话历史中。

### 架构边界

按 [Agent Cube 分层与模块边界](../../../_base/ARCHITECTURE.md) 复核，修正两处旧边界。L2 包不再组装全局注册表，由 L3 的 cubeRuntimes() 消费 createCodexHostedRuntime(host)。Orca 复制件原来向上导入宿主协议及 Unix WS，现由 L2 注入 transport 和解码入口，L0 快照只使用 Orca 字段读取器。

生产入口直接依赖 Node、OAR 和批准的 ws，无跨 L2 包的 import。PTY holder 持有 PtyHost 适配、人工输入租约、统一 send 和持久回执。Codex 的内存来源记录只关联原生事件的 thread、turn、item、client 及队列 ID，投递结果使用 OAR Session。

### 补完真机验收

Super 重新开放额度后，在默认 CODEX_HOME 用 Codex 0.173.0 和 hc 0.1.22 补跑。原生 app-server 的 `account/read` 和模型目录确认 ChatGPT Pro 与 `gpt-6.2-sol`。TUI 由 `hc run` 启动，本地配置位于临时 HOME，账号从远端 app-server 取得。仅在验收环境关闭 Daybreak，关闭 hooks、plugins 和 web search，在只读沙盒使用小问答和纯文本数字任务。

最终 `node test/hosted-live.ts --default-pro` 退出 0。原生 TUI 的输入用其 `resume` 启动提示词提交。为避开续接时 TUI 重发已保存的协作指令，按场景新建预命名线程。每项双端交互及恢复都核对该场景的同一原生线程或回合。

| 场景 | 实收证据 |
| --- | --- |
| OAR → TUI | OAR 返回 `prompted`，收到原生回合完成，TUI 显示独立助手输出 96。 |
| TUI → OAR | TUI 提交 `reply only 43`。归属为 `human`，OAR 的 user_message 与原生 thread、turn、item、client ID 一致。 |
| TUI working 时 OAR steer | OAR 返回 `steered`。输入回波的 client ID 关联至 TUI 已开始的同一回合。 |
| 双向中断 | TUI 的 Esc 中断 OAR 开启的回合。OAR 的 `abort()` 中断 TUI 开启的回合。两次均以同一原生 turn ID 收到 `interrupted`。 |
| OAR 退出与重连 | 退出 OAR 后原 TUI 仍显示同一线程。随后由原生 TUI 续接并完成 71，OAR 接回同一线程且后端 PID 仍为 54090。 |
| 后端重启恢复 | 宿主 PID 53991 与公开 socket 保持，后端从 54090 变为 72111。原生 TUI 恢复 71 历史，接回复用同一线程。OAR 的新回合收到原生助手 item 83，TUI 同时显示 83。 |

两代守卫拒绝日志仅含 `account/rateLimits/read`、`app/installed` 和 `thread/readState/update`，未记录 Luna 或改路。Codex 原生 trace-safe 日志有 11 条 `codex.websocket_request`，模型全为 Sol。两代和各场景共 5 个原生 rollout trace，7 条 `inference_started` 全为 Sol，0 行解析失败。OAR 先手中断的 TUI 回合收到 `interrupted`，该回合未记录推理启动。模型证据只取 native 日志和 trace 元数据，未读取请求 payload、凭据或提供方调用清单。验收探针只在守卫前转发原始 TUI 报文，记录请求字段名，产品路径未改。 [Codex 原生 trace 格式](https://github.com/openai/codex/blob/rust-v0.173.0/codex-rs/rollout-trace/src/raw_event.rs) · [Codex 原生请求日志](https://github.com/openai/codex/blob/rust-v0.173.0/codex-rs/otel/src/events/session_telemetry.rs)

## FIX-2

FIX-1 真机记录独立提交为 `b5acbcc8`。本轮在相同 Orca、OAR 和 ws 版本上修复五项回归。先补六个用例并在旧实现跑红，覆盖五项发现以及未应答 start 的两种结果。随后按 Super 对③的最终裁定，将第一项用例改为验证权威 idle 与原生读取超时。

| 复审项 | 修复和验收 |
| --- | --- |
| 1 未应答 start | 断连将受影响的输入归属置为 `unknown`。准入以原生 `thread/read` 为准。权威 idle 可放行下一轮。读超时返回可识别的 `TURN_UNCONFIRMED`（`-32074`）。`when_idle` 对跨端准入忙态保留 15 秒重试窗口，已发往原生的操作由原生回包或连接关闭结算。 |
| 2 同路径替换启动程序 | 原管理方凭已验证的代际 nonce 和端点身份继续 health、recycle。新调用方仍检查启动指纹。用相同内容和权限的不同 inode 复现。 |
| 3 PID 归属未知 | 用 Orca 原始三态裁决和 Linux start ticks、boot ID 原件。macOS 参数或启动时间失配保持 `unknown`。在 TERM 和 KILL 前再次验证，身份未知保留待人工处置。 |
| 4 忙时改投原生队列 | 从 `thread/queue/add` 字段表选取共享字段，验证 client ID 和 `responsesapiClientMetadata` 原样落入原生队列。 |
| 5 正常回收 | 关闭监听器前以 Orca 设备号、inode 检查公开路径，回收后本代目录项为 `ENOENT`。旧测试中的其他监听器仍可连接。 |

跨客户端仲裁沿用 Orca 回合跟踪。活跃回合的新输入走 steer 或原生队列，退订清除该 peer 的缓存，冲突以 `thread/read` 为准。跨 peer 提交队列编辑时保守标 `unknown`，即使回执随后丢失。已移除逐输入历史结算及队列创建者、编辑者跟踪。

`npm test` 31 通过，0 失败，0 跳过。严格 TypeScript 检查通过，未用 `skipLibCheck`。PID 复用和进程组测试在 macOS 上运行。核对 49 份 Orca 原件的 Git blob，全部匹配清单。

`node test/hosted-live.ts --mock-native` 退出 0。Codex 0.173.0 原生 TUI 收到 OAR 投递，后端重启后同端点、同线程恢复历史。该轮用无凭据的模拟后端。

### 自写有效行

按复审算法取 `git diff --unified=0 d8fbf392` 的相关新增行，排除空行、注释、import、纯标点和声明式白名单数据行。Orca 原件及裁剪不计自写，表中 Orca 路径只计本轮接入与行为差异，差分基线为 `b5acbcc8`。完整来源见 [PROVENANCE.md](PROVENANCE.md)。

| 范围 | 最终有效行 | Super 最终上限 |
| --- | ---: | ---: |
| ① Unix WS 登记及进程、端点衔接 | 123 | 123 |
| ② 模型守卫与持久封禁 | 78 | 78 |
| ③ 准入、退订及归属 | 123 | 130 |
| 合计 | 324 | 331 |

复算区间均相对于本包，端点行含在区间内。

| 范围 | 区间与有效行 |
| --- | --- |
| ① | src/backend-entry.ts 1–9（6）、src/process-registration.ts 7–32（18）、src/ownership.ts 126–135（7）、src/supervisor.ts 48–57、101–105、111–154、205–209、218–231、261–264（59）、src/host.ts 116–119、132–140、178–199、243–249（23）、src/orca/daemon-endpoint-ownership.ts 232–240（7）、src/orca/codex-app-server-process-tree-kill.ts 15–21（3）。 |
| ② | src/rpc-policy.ts 9–56（33）、src/supervisor.ts 58–61、80–99（18）、src/host.ts 201–202（1）、src/guard.ts 49、133–159、212、221–226、244–251（26）。 |
| ③ | src/guard.ts 19–41、46–47、50、70–82、92–101、124、161–211、213、252–273、277–294（106）、src/index.ts 21–47、102–109（11）、src/orca/codex-shared-server-turns.ts 54–67（6）。 |

## FIX-3

复审的两个阻断均以公开接口复现。用模拟后端补三条用例，在 `992aba34` 上 0 通过、3 失败。断连后先读到 active 再遇原生读取错误时，后端收到第二个 `turn/start`。首次投递和忙态重试进入 OAR 等待后，两个调用在 16.5 秒观察窗内均未返回。

- 没有 turn ID 的 active 快照仍保留占用证据。读取失败返回 `TURN_UNCONFIRMED`（`-32074`），原生 start 计数保持 1。后续匹配回合事件或原生 idle 快照按原生状态更新准入。
- `when_idle` 在首次尝试前设置统一的 15 秒期限。每次尝试使用 OAR 的单次 `prompt`，避免把等待交给不支持取消的 OAR `when_idle`。达到期限时返回 `rejected`，OAR 代码为 `busy`，原因为 `Timed out waiting for native Codex idle`。两项截止测试均在迟到的回合完成后再次核对原生 start 计数仍为 1。已经交给 OAR 执行的单次 prompt 仍由原生回包或连接关闭结算，确认超时不证明这次尝试未送达。
- 按追加 67 保留同一 peer 编辑时的原始归属。跨 peer 编辑仍标记为 `unknown`。

专项三条用例全部通过。`npm test` 34 通过，0 失败，0 跳过。严格 TypeScript 检查通过，未用 `skipLibCheck`。本轮使用模拟后端。

相对 `992aba34` 新增有效生产行 20 行，其中 `src/guard.ts` 1 行，`src/index.ts` 15 行，`src/orca/codex-shared-server-turns.ts` 4 行。沿用 FIX-2 审计基线复算后，① 123、② 78、③ 129，合计 **330 / 331**。③的 guard 区间与 FIX-2 相同（106 行），index 区间更新为 21–56、111–118（16 行），Orca turns 区间更新为 33–40、53–67（7 行）。

## FIX-4

以 `446b3a59` 为基线，先补三条公开接口回归并跑红。跨过截止的原生准入读取在收到迟到的完成事件或 idle 通知后，各放行了一次过期输入。断连后原生快照仍为 idle 时，同 client ID 的未确认输入也被二次接受。

- OAR 投递先经现有 nonce Unix 控制端点登记 inputId 和 15 秒绝对截止。适配端和守卫使用同机单调时钟。截止覆盖登记、重试和委托给 OAR 的单次 prompt。锁定的 OAR 0.130.1 未公开 prompt 取消参数，适配端用 AbortController 停止重试，守卫在 `thread/read` 返回后、转发前独立作废过期 ID，返回 `expired_input`（`-32075`）。
- 未确认 start 按 thread ID 和 clientUserMessageId 登记。原生应答或当前回合中同 ID 的原生输入回波可释放；idle 快照与断连保留记录。再次提交返回 `duplicate_pending`（`-32076`）。截止和未确认记录保存在监督进程内，跨其下的原生后端换代。
- 两条晚到事件用例在超时前确认准入读取仍挂起。两者均取得超时拒绝，挂起的 prompt 随后收到 `expired_input`，另一连接重投同一 ID 也收到相同错误，后端只收到原轮的一次 start。重投用例验证原生确认前始终只有一次 start，原生输入回波后可再用该 ID。

专项由 0/3 转为 3/3。`npm test` 37 项通过，0 失败，0 跳过。严格 TypeScript 检查通过，未用 `skipLibCheck`。本轮使用模拟后端。

按追加 68，相对 `446b3a59` 新增有效生产代码 **32 / 32** 行，guard 14、index 6、host 5、supervisor 6、protocol 1。按 FIX-2 审计口径复算，① 123、② 78、③ 156，合计 **357 / 357**。两项新增逻辑均计入③。为复算列出受行号偏移影响的区间。

| 范围 | 当前闭区间 |
| --- | --- |
| ① | host 116–119、132–140、178–199、250–256，supervisor 48–57、102–106、112–155、206–210、219–232、266–269。其余沿用 FIX-2 区间。 |
| ② | host 208–209，supervisor 58–61、81–100，guard 51、137–163、223、232–237、256–263。rpc-policy 区间沿用 FIX-2。 |
| ③ | guard 20–43、48–49、52–53、57–59、74–86、96–105、128、165–222、224、253、264–285、289–307（118），index 21–58、94、113–120（20），host 201–205（5），supervisor 68、253、256–258（5），protocol 33（1），Orca turns 沿用 FIX-3 区间（7）。 |

## SIMPLIFY-1

按追加 70、71 收口。FIX-5 作废。宿主继续管理 app-server 的启动、发现、健康、重启和回收，端点与 PID 判定使用 Orca 原件。宿主创建线程并立即命名，TUI 仍用原生 `codex resume --remote unix://<sock> -m gpt-6.2-sol <thread>`。stdio 通过现有桥接和 ws@8.23.1 接入 Unix WS，公开 runtime 直接返回 `codexRuntime.session`。

删除两客户端准入、未确认 start 与去重、投递截止和 nonce 开票、退订冲突缓存、队列编辑归属、来源账本及 OAR `deliver/when_idle` 包装。清理八份失去调用方的 Orca 复制件，宿主也移除了代发首轮的可选参数和重复启动探测。模型守卫保留 RPC、字段、模型和保存路由的检查，以及跨宿主代生效的改路封禁。

两路同时输入交给 app-server 原生处理。专项模拟通过两次原生 `turn/start` 验证输入进入同一活跃回合。OAR 已观察到活跃回合时，按其原生语义 steer 或排队。端到端 exactly-once 取决于原生协议和调用端的投递语义。对 OAR `user_message`，对照本会话的请求 inputId 判定外部输入。

`npm test` 12 项通过，覆盖宿主生命周期、OAR 和 TUI 共连、原生 steer、双向中断、OAR 重连、后端重启恢复、非 Sol 拒绝和改路封禁。严格 TypeScript 检查通过，未加 `skipLibCheck`。`node test/hosted-live.ts --mock-native` 使用模拟后端与 Codex 0.173.0 原生 TUI，确认 OAR 投递和后端重启后的同线程历史恢复。本轮未用真实账号推理。

### 行数

相对 `ca3fa0d0`，生产文件增 79 行、删 868 行，净删 789 行。沿用前轮审计基线和有效行排除规则，剩余自写及对应接入为宿主 115 行、模型守卫 85 行，共 **200 行**，高于 150 行目标。跨端交付仲裁计数为 0。继续保留已验证的端点、进程回收和模型路由检查。

| 范围 | 审计闭区间 |
| --- | --- |
| 宿主（115） | backend-entry 1–9、process-registration 7–32、ownership 126–135、supervisor 47–56、99–103、109–152、186–193、197–209、234–236，host 114–117、129–137、170–191、228–231，Orca endpoint-ownership 232–240、process-tree-kill 15–21。 |
| 模型守卫（85） | rpc-policy 9–56、supervisor 57–60、79–97、host 193–194、guard 13–14、32–41、54–69、73–78、81–89。 |

## CUBE-V1-FIX-1

从终审基线 `fb28ec15` 经 `cubeRuntimes()` 复现阻断 2。第一次 Node 进程启动模拟 Codex 原生回合并释放 Session。第二次 Node 进程接回同一线程，旧版返回 `rejected / no active turn`，此时原生 turn 仍为 `inProgress`。 [终审阻断 2](/Users/sun/Code/exp-relay/gates/CUBE-V1-FINAL-AUDIT.md) · [跨进程用例](../cube/test/integration.test.ts)

OAR 0.143.0 的 Codex Session 从通知更新活动 turn，并据此发送及记录 `turn/interrupt`。托管桥在返回标记为 active 的 `thread/resume` 时，经同一个托管端点调用 `thread/read(includeTurns: true)`。同线程的查询结果有且只有一个 `inProgress` turn 时，桥用其 ID 向 OAR 投影一条标记为 `resumedFromRead` 的启动通知。接回调用返回时 OAR 已知正在运行的 turn，可沿原有路径中断并记录结果。原生 `turn/completed` 的 `interrupted` 仍是 OAR `aborted` 的依据。读取失败或无法唯一确定 turn 时，保留原生通知驱动的行为。

复验使用不同 Node PID。接回后立即为 `running`，`abort()` 和事件流中的响应均为 `accepted`。模拟 app-server 的原 turn 恰好一次进入 `interrupted`，OAR 记录 `aborted` 后回到 `idle`。空闲时再中断返回拒绝。

`codex-hosted` 12 项、`cube` 11 项测试全部通过。`codex-hosted` 严格 TypeScript 检查通过。`cube` 的常规严格检查仍复现终审已登记的 TS7016，指向 holder 的 `dist/index.js` 缺少声明。

本批生产 diff 新增 29 行、删除 3 行。按 SIMPLIFY-1 有效行口径新增 22 行，计入宿主接入。原 200 行加 Cube Chat 的既有 1 行能力声明，更新为 **223 行**。
