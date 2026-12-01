变基到 `e1b5901c` 后，宿主机全量测试 1944/1944 通过，0 失败。

**变基前记录**

宿主机全量测试剩余 28 个失败，全部来自留待下一卡处理的 memory-extractor，本卡范围内 0 失败。

## 分项交付

| 提交 | 变更与专项验证 |
| --- | --- |
| `1d93ea51` | `agent-session` 从测试运行器提供的临时目录生成假 `hc`、`herdr` 和供应商 CLI。保留根 runner 的隔离 PATH 和进程守卫。修前 13/20，修后通过 20/20。 |
| `320c5194` | 为记忆注入的共享夹具增加绝对路径 AGY 档案、模拟目录和 `authAccount`。修前复现四个 `invalid-account-directory`，修后整个文件通过 62/62。 |
| `9a5530d5` | AGY 档案缺少 `authAccount` 时由 `readPolicy` 报 `invalid-policy`。有档案绑定的会话按引用或目录查档案，找不到对应档案时账号核验为 `unverified`。全局 `agyAuthAccount` 仅用于无档案绑定的历史会话。同步测试夹具及文档。AGY 专项执行了 25 条断言用例，全部通过。 |
| `af36f269` | 保留独立投递验收脚本。夹具关闭普通消息合并以独立验证队首与后继消息，完整转录的缺失证明在确认窗口关闭后才生效。验证原投递 ID 重试、原生回执、队列续接和写入次数。脚本从 4/6 到 6/6，最终与投递模块、lint 回归合计通过 30/30（含脚本 6/6）。 |
| `92d4ad0d` | 用已绑定的 TUI 状态 `error/quota` 替换旧屏幕文本触发器。对 watch 日志写入前、写入后、部分写入和通知提交前后执行真实 `SIGKILL`。核对一次通知领取、稳定的事件 ID、同一原生会话中的排队投递及其唯一写入。保留两个 headless retention 用例，恢复组共 8/8，watch 与通知专项 33/33。 |

删除了旧屏幕文本触发器和 `agent-delivery` 的 lint 豁免。投递验收脚本和七个崩溃恢复子例均保留。

重写恢复测试时复现了一个真实缺口。watch 事件已落盘、通知尚未写入时，若 TUI 在 loomd 重启前恢复，原实现会遗漏通知。现从持久化 watch 事件按原事件 ID 发布通知，通知账本负责去重。恢复测试提供合成的账号额度恢复证据，以验证暂停解除后原排队消息只写入一次。

首轮全量发现投递崩溃夹具在短传输超时时可能错过故障信号并无限等待。改用仓库夹具执行器和 15 秒有界等待，给模拟发送和转录留出时间。两个 supervisor 测试改为等待实际派发和关停，专项连同流式续作和 headless 通知回归通过 4/4。

## 宿主机全量对比

| 运行 | 测试 | 通过 | 失败 |
| --- | ---: | ---: | ---: |
| 基线 `482cd808`，原 `npm test` | 1774 | 1728 | 46 |
| 首轮候选 `4d0ad2bd`，`npm test` | 1774 | 1743 | 31 |
| 最终候选 `92d4ad0d`，`npm test -- --test-concurrency=4` | 1774 | 1746 | 28 |

最终复验执行全部 1774 个测试，lint 覆盖 455 个文件并通过。相对基线修复 18 个失败，新增失败 0。首轮有两条 supervisor 时序失败和一条投递夹具挂起。向挂起的合成子进程发送 `SIGTERM` 后，首轮记录该用例失败并退出。首轮输出保留在 `full-initial.log`。

最终根 runner 另记录 3 条进程守卫诊断（`opencode` 3 条）。基线有同样的 OpenCode 诊断，以及已消除的 11 条 `mock-herdr` 诊断。

## 剩余失败

以下用例全部来自 `daemon/memory-extractor.test.mjs`，用例名称和位置与基线一致。

| 行 | 用例 |
| ---: | --- |
| 290 | `5e openai: mandatory redaction with redact:false and senior-turn isolation` |
| 290 | `5e anthropic: mandatory redaction with redact:false and senior-turn isolation` |
| 340 | `5e maxInputBytes: rejects a multibyte turn and accepts a small turn on the same day` |
| 375 | `8b per-turn extractor still processes substantive Leader and Auditor replies` |
| 406 | `8b per-turn extractor honors a policy call cap above the old default of 40` |
| 423 | `8b per-turn extractor spends up to the policy token cap and reports dailyTokens` |
| 448 | `5e dailyCalls: counters survive restart and block requests until the next day` |
| 448 | `5e dailyTokens: counters survive restart and block requests until the next day` |
| 472 | `5e failed HTTP turn is never replayed on idle ticks, restart or a new day` |
| 578 | `5e OpenCode receives L1 only at gate and phase and routes valid staged proposals` |
| 745 | `stage with an empty library preserves a targetless user correction after a failed attempt` |
| 938 | `6e.2 per-turn extractor rejects supported noise and queues a durable observation` |
| 976 | `8f empty and mixed extractor turns accumulate diagnostics in cost and status across restart` |
| 1229 | `6b reserves the provider input estimate and maximum output within the remaining daily tokens` |
| 1310 | `6b stage catches up a daily-cap window at the next boundary exactly once` |
| 1362 | `6b stage splits a single boundary over maxInputBytes and continues at the next boundary` |
| 1393 | `6b stage batches an accumulated window over maxInputBytes after consecutive upstream failures` |
| 1441 | `6b stage warns and skips a single turn over maxInputBytes while processing later history` |
| 1518 | `6b stage recovers a failed history window at the next boundary after upstream HTTP error` |
| 1518 | `6b stage recovers a failed history window at the next boundary after unavailable credential` |
| 1558 | `6b stage never resends a successful window with an empty library and no correction` |
| 1558 | `6b stage never resends a successful window after queueing a correction` |
| 1588 | `R3B extractor only forwards inbox bodies from allowlisted sources` |
| 1712 | `R3B extractor excludes raw red escalation evidence from outbound requests` |
| 1778 | `T100 per-turn extractor runs on NOREPLY turns when received includes a Super or user message and skips worker-only NOREPLY` |
| 1886 | `T108 defect 2a: extractor skips HTTP request when remaining dailyTokens cannot fit minimal valid JSON output` |
| 1908 | `T108 defect 2b: failed HTTP calls without usage do not permanently lock the pessimistic output reserve in day.charged` |
| 1938 | `T108 defect 3: stage organizer dead-letters a poison batch after consecutive failures and advances to subsequent healthy history` |

## 候选 release

- 源码提交 `92d4ad0d28912663ea4973eeed7def37e4d627e5`，构建目录 `/Users/sun/.loom-cell/releases/92d4ad0d`。
- `bin/build-release` 退出码 `0`，release smoke 通过 4/4。`bin/loomd --self-check` 退出码 `0`。
- 用 `/Users/sun/.loom-cell/releases/0e426d65/daemon/release.mjs` 的 `releaseDigest` 独立实算。完整 `releaseDigest` 为 `ad9a3c4cc4da0982888b75fc6d920029ffa6ede59543f48360321e266e0269fa`，兼容 `digest` 为 `440f3eac349db06a1971a4e1022fd36cb788fa231ad44259abc1abbe8ba41b18`，均与候选自检逐字一致。

## 证据与工作树

- 原基线日志为 `/private/tmp/c.RMawFu/candidate-test.log`，最终证据目录为 `/tmp/loom-baseline.cx52Cw/`。全量输出及对比见 `full.log` 和 `compare.json`，构建和摘要见 `build.log`、`self-check.json`、`digest.json`。
- 专项输出见 `session-green.log`、`memory-green.log`、`agy-green.log`、`hardening-green.log`、`liveness.log`、`supervisor-retry.log` 和 `delivery-final.log`。
- 两轮全量、构建与自检的最终进程核查均为零残留。构建返回时采样到一个 holder，随后的复核确认该进程已退出。记录见 `full-processes.json`、`full-initial-processes.json`、`build-processes.json`、`build-processes-recheck.json` 和 `self-check-processes.json`。
- 项目变更在本地 `fix/test-baseline`，`main` 指向基线 `482cd808`。`TASK-TESTS.md` 保留为未跟踪文件。

## 变基后结果

- `fix/test-baseline` 已变基到 `e1b5901c`。`main` 已包含 `320c5194` 的 AGY 记忆注入夹具，Git 自动去重。`daemon/memory-injection.test.mjs` 和 `lib/agent-memory` 与 `main` 一致，旧宿主提取用例保持删除。记忆模块的 `MANIFEST.sha256` 校验通过。
- `agent-delivery/test/delivery.test.mjs` 和 `agent-session/test/session.test.mjs` 已同步到 `/Users/sun/Code/exp-relay/` 下的对应原件，逐文件 `cmp` 和 SHA-256 校验一致。两个原件目录均无 `MANIFEST`。仓内根 runner 将投递测试的进程调用接入仓库夹具执行器，独立模块测试通过 38/38。
- `supervisor` 和 `idle-alarm` 的模拟时钟夹具禁用无关的宿主账号自动刷新。验证自动刷新的用例继续使用注入探针。首轮全量 1,944/1,944 通过，`idle-alarm` 的一条 OpenCode 进程守卫诊断使 runner 退出码为 `1`。本地定位并修复后，`idle-alarm` 单文件通过 9/9，第二轮全量无守卫诊断。
- 第二轮全量 1,943/1,944 通过，Claude 压缩回放夹具发生同毫秒事件排序抖动。夹具现在按录制顺序逐毫秒分配时间戳。PTY 专项通过 22/22，单例连续通过 12 次。
- 根 runner 文件专项通过 254/254，恢复专项通过 18/18，账号刷新相关专项通过 12/12。最终一次宿主机全量 `npm test -- --test-concurrency=4` 退出码 `0`，1944/1944 通过，失败 0，跳过 0。lint 检查 474 个文件并通过。
- 候选源码为 `fa13037270f8d4a5d2e60c4092215cc230bda958`，release 构建于 `/Users/sun/.loom-cell/releases/fa130372`。`bin/build-release` 退出码 `0`，smoke 通过 4/4，`bin/loomd --self-check` 退出码 `0`。
- 用 `/Users/sun/.loom-cell/releases/0e426d65/daemon/release.mjs` 的 `releaseDigest` 独立核对。完整 `releaseDigest` 为 `ec8aec7be1e8ea9e831a6efa24621a6b89827e07e4ae959b69871bcd725ebe88`，兼容 `digest` 为 `e9a2add40fa045417d61b069011d742a24561ef49181992a307282b40f76342a`，均与自检一致。
- 测试、构建与自检最终残留进程 0。日志及进程记录在 `/tmp/loom-rebase.fwwSkX/`，全量见 `full.log`，前两轮见 `full-initial.log` 和 `full-compaction.log`，构建见 `build.log`，摘要见 `digest.json` 和 `self-check.json`。
