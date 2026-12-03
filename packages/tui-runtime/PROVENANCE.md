# Orca 源码出处

源码来自迁移前使用的 `/Users/sun/Code/exp-relay/orca-upstream` 的 StablyAI Orca 提交 `833d887e90db420292bc6613006c615cd7e9e9a1`。按追加 56，先用 `git show` 把每个上游文件完整复制到对应目标，再裁剪和接线。提取文件头保留提交、源路径和完整 MIT 声明。[ORCA-LICENSE](ORCA-LICENSE)

表中的原样指去除文件头的出处和许可证后，正文与 `git show` 的字节一致。裁剪包含删去未接入的分支和显式列出的接口替换。复核时用表中的路径或文件头的 `Source` 取原件。下列指令以写入器为例。

```sh
orca_checkout=/Users/sun/Code/exp-relay/orca-upstream
git -C "$orca_checkout" show 833d887e:src/main/runtime/terminal/input/terminal-agent-prompt.ts > /tmp/orca-terminal-agent-prompt.ts
sed '1,/^ \*\/$/d' src/vendor/terminal-agent-prompt.ts | sed '1{/^$/d;}' | diff -u /tmp/orca-terminal-agent-prompt.ts -
```

## 粘贴与提交

| 本地文件 | 标记 | 上游相对路径 | 保留、删改及理由 |
| --- | --- | --- | --- |
| `src/vendor/terminal-agent-prompt.ts` | 裁剪 | `src/main/runtime/terminal/input/terminal-agent-prompt.ts` | 保留 `beforeWrite`、`assertWritable`、一次完整 paste、`lastWrite`、`guardAgentPromptSubmit`、`withheldFor` 与同步 `checkNow`、写成功后记录 `enteredAt` 并调用 `onSubmitWritten`、写计数和 `buildAcceptedAgentPromptDelivery`、`onInputAccepted` 的顺序。Orca 类层和同步 `ptyController.write` 接到异步 `PtyHost`，保留明确拒写和效果未知两种回执。裁掉同帧提交的 OMP、Windows 临时文件、Electron render gate、自动补 Enter、通用输出活动核验和 Orca 队列登记。摄入由宿主复核可见草稿，账本以原生根输入推进 `turn_started`。 |
| `src/vendor/terminal-agent-prompt-guards.ts` | 裁剪 | `src/main/runtime/terminal/input/terminal-agent-prompt-guards.ts` | 保留 `createAgentPromptWritabilityGuard` 的围栏结构及 `guardAgentPromptSubmit` 的异步 `held`、同步 `checkNow` 回传。`PtyHost.status/inspectDraft` 提供夹在读屏两侧的状态检查以及焦点、弹窗、精确草稿证据。裁掉 Electron headless 屏幕追帧、权限等待和补提交类依赖。 |
| `src/vendor/agent-prompt-submission-verification.ts` | 裁剪 | `src/main/runtime/terminal/input/agent-prompt-submission-verification.ts` | 保留 `isTerminalSendSettlementAgent` 与 `buildAcceptedAgentPromptDelivery` 的提供方选择、请求和代次以及 `input_accepted` 构造。裁掉轮询、输出活动推断及 Orca 专用权限序号。`submit` 记录粘贴时间和成功、扣住或未知的 Enter，TUI 根轮证据由账本处理。 |

## Claude 转录

| 本地文件（`src/vendor/claude/`） | 标记 | 上游相对路径 | 保留、删改及理由 |
| --- | --- | --- | --- |
| `claude-transcript-root-prompt.ts` | 裁剪 | `src/main/claude/transcripts/claude-transcript-root-prompt.ts` | 保留根角色、侧链、父工具检查、`session_id` 封套及 `claudeTranscriptPrompt` 调用。返回经核验的文字供摘要校验，内部通知由 profile 记为边界。 |
| `claude-transcript-prompt.ts` | 裁剪 | `src/main/claude/transcripts/claude-transcript-prompt.ts` | 保留封套角色、工具结果过滤及内部事件判断。仅允许可逐字核验的用户文字。附件、Stop hook 回馈、日志 chat renderer 和 `hasWork` 留给上游完整 UI 路径。 |
| `claude-transcript-turn-end.ts` | 裁剪 | `src/main/claude/transcripts/claude-transcript-turn-end.ts` | 错误行及最终回复的两个谓词原文保留。裁掉已有生命周期追踪器，TUI 额外核对原生父链、HC 回合及精确 `end_turn`。 |
| `claude-structured-item-translation.ts` | 裁剪 | `src/main/claude/structured/journal/claude-structured-item-translation.ts` | 原文保留 `ClaudeMessageEnvelope`、对象／字符串读取及 `readClaudeMessageEnvelope`、`messageContent`。裁掉 journal 的 ID、UI、工具和思考转换。 |
| `claude-internal-message-content.ts` | 裁剪 | `src/main/claude/structured/journal/claude-internal-message-content.ts` | 原文保留 injected user、task notification 和 synthetic repair 文本过滤。裁掉 journal translator 包装。 |
| `claude-pasted-content.ts` | 裁剪 | `src/shared/agent-hook-listener/providers/claude/transcripts/claude-pasted-content.ts` | 原文保留 `unwrapClaudePastedContent`，裁掉 UI block 包装。 |
| `claude-tool-content.ts` | 裁剪 | `src/shared/agent-hook-listener/providers/claude/transcripts/claude-tool-content.ts` | 原文保留工具结果的类型检查和依赖，裁掉结果文本及工具调用 UI 展示。 |
| `transcript-turn-markers.ts` | 裁剪 | `src/main/native-chat/transcript-decoding/transcript-turn-markers.ts` | 原文保留 `claudeInterruptedMessageId`，接到本地原样复制的 `trimmed-string.ts`。裁掉 Codex 事件。 |
| `session-record-fields.ts` | 裁剪 | `src/main/ai-vault/parsing/session-record-fields.ts` | 原文保留 `asRecord`，裁掉模型、分支和其他字段工具。 |
| `trimmed-string.ts` | 原样 | `src/shared/text/trimmed-string.ts` | 保留全部 `extractString`。 |

## 胶水

| 本地文件 | 标记 | 边界 |
| --- | --- | --- |
| `src/vendor/claude-transcript.ts` | 胶水 | 汇出各个单源模块，把原始单文字块交给冻结摘要校验。 |
| `src/profile.ts` | 胶水 | 用 OAR 的 `TurnOutcome` 描述共享原生记录、锚点、路径和毫秒精度的转换契约。 |
| `src/pty-host.ts` | 胶水 | 描述 holder 注入端口、绑定字段、快照围栏和三态写回执。 |
| `REPORT.md` | 胶水 | 本卡的迁移、测试及留待审批记录。 |
| `PROVENANCE.md` | 胶水 | 本卡逐文件取证与审批记录。 |

## 待批自写

以下为迁移前已经存在的代码，随原包复制。迁移仅调整装配标识、去除 HC 路径和重定位样本。行数用 `wc -l` 按整文件计入，混有胶水的文件仍全量计入，供 Super 逐项核验。生产与测试分别列出。

| 本地文件 | 标记 | 行数 | 为什么 Orca／OAR 没有可直接复制的对应实现 |
| --- | --- | ---: | --- |
| `src/index.ts` | 待批自写 | 90 | 已用 OAR `defineRuntime` 和 registry。OAR 把拥有者仲裁交给应用，Orca 的终端拥有权绑定其运行时与终端实例。这里的两种应用租约和同进程跨 open 未决账本槽是项目规则。 |
| `src/session.ts` | 待批自写 | 795 | 保留 OAR kernel、`sealSession` 和 Orca 写入守卫。OAR 的控制与等待使用自己的原生事件，Orca 的提交跟踪靠其终端生命周期。两者都没有将 holder 快照与两种 JSONL 的冻结标记、候选窗口、迟到撤销及人工核销关联成 OAR 会话的实现。 |
| `src/transcript.ts` | 待批自写 | 85 | 对照 Orca `claude-transcript-cursor.ts` 和 `transcript-poll.ts` 的轮询及偏移接口，其目标为读回 provider 历史。这里还需要授权文件的普通文件校验、文件代、LF 水位及冻结前缀 SHA-256 验证，OAR 没有通用 JSONL 对账端口。 |
| `src/claude-profile.ts` | 待批自写 | 68 | 已复用 Orca 的消息、错误和终态谓词。这里增加 `PtyBinding` 绑定过滤及字节坐标与原生因果链的 OAR 终态映射。Orca 现有读口输出 journal/UI 行，OAR 的 Claude adapter 消费结构化通道。 |
| `src/mock-pty-host.ts` | 待批自写 | 96 | OAR scripted/testing 提供已归一化 OAR 事件，Orca 测试依附其终端组件。此模拟器在 `PtyHost` 写前围栏与异步提交观察处注入断连、草稿和效果，供两包验证物理写次数。 |
| `test/runtime.test.ts` | 待批自写 | 600 | 沿用已录制 JSONL 与 OAR NDJSON，其他断言是本卡特有的 holder／OAR 组合与迟到对账回归，Orca／OAR 的专项测试没有这些跨源行为。包含从原 HC 文件迁来的纯 Mock 提交回调断言。 |

本包待批 **1,734 行**，其中生产 **1,134 行**，测试 **600 行**。尚未将这些条目标记为获批自写。

## 迁移文件与样本

| 本地文件 | 标记 | 来源 |
| --- | --- | --- |
| `.gitignore` | 原样 | 迁移前的包规则。 |
| `package.json` | 原样 | 迁移前的包清单，继续固定 OAR 0.130.1。 |
| `package-lock.json` | 原样 | 迁移前的精确依赖锁。 |
| `ORCA-LICENSE` | 原样 | Orca `833d887e:LICENSE`。 |
| `TASK.md` | 原样 | 历史任务卡，当前装配以 `REPORT.md` 为准。 |
| `TASK-FIX-1.md` | 原样 | 历史修复卡。 |
| `fixtures/claude.jsonl` | 原样 | `exp-relay/fixture-lab/samples/claude.jsonl`。 |
| `fixtures/recorded-oar-claude.ndjson` | 原样 | `exp-relay/agent-activity/test/fixtures/recorded-oar-claude.ndjson`。 |
