# Orca 源码出处

本次跟进基线为 `/Users/sun/Code/exp-relay/orca-upstream` 的 StablyAI Orca 提交 `60f0d45851bd1ec1c630dc151082478f205988b6`。按追加 56，先用 `git show` 把每个上游文件完整复制到对应目标，再裁剪和接线。提取文件头保留提交、源路径和完整 MIT 声明。[ORCA-LICENSE](ORCA-LICENSE)

上游 blob 没有变化的复制件沿用原文件头的出处提交。

表中的原样指去除文件头的出处和许可证后，正文与 `git show` 字节一致。裁剪包含删除未接入的分支及表列的接口替换。

```sh
orca_checkout=/Users/sun/Code/exp-relay/orca-upstream
git -C "$orca_checkout" show 60f0d45851bd1ec1c630dc151082478f205988b6:src/main/claude/transcripts/claude-transcript-turn-end.ts > /tmp/orca-claude-transcript-turn-end.ts
sed '1,/^ \*\/$/d' src/vendor/claude/claude-transcript-turn-end.ts | sed '1{/^$/d;}' | diff -u /tmp/orca-claude-transcript-turn-end.ts -
```

## 提交、状态与回执复用

| 原件 | FIX-2 结论 |
| --- | --- |
| OAR 0.130.1 `dist/shared/seal-session.js` | 直接通过公开 kernel 的 `sealSession` 使用 `identify` 和 `controlOutcomeOf`。幂等检查放在 adapter，普通 `prompt` 保留 OAR 返回契约。 |
| Orca `src/main/runtime/terminal/input/agent-prompt-submission-verification.ts` | `verifyAgentPromptSubmission` 判断 workbench 的生命周期钩子、输出进度或权限状态，`buildAcceptedAgentPromptDelivery` 构造 Orca 本地回执。转录标记、时间精度和迟到反证不是该原件的证据，物理回执已经来自 holder。移除原先的裁剪副本。 |
| Orca `src/main/runtime/terminal/input/terminal-agent-status-and-submission.ts` | `serializeAgentPromptSubmission` 按 Orca `ptyId` 和进程代串行；其余适配依赖 workbench hook、标题、前台进程和记录。写入串行及实写校验由 holder 负责；此处用注入的生命周期快照对账，无需移植这两层。 |
| Orca `terminal-agent-prompt.ts` 和 `terminal-agent-prompt-guards.ts` | 移除原先用于直连宿主的本地裁剪副本，统一由 holder 实写、复核草稿及处理回执。 |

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
| `claude-conversation-fork-boundary.ts` | 裁剪 | `src/main/claude/transcripts/claude-conversation-fork-boundary.ts` | 整文件复制后保留原样 `isClaudeConversationEntry`，用于核验附件行的主链身份。省去 fork traversal 和 journal 依赖。 |
| `agent-session-stopped-history.ts` | 裁剪 | `src/shared/agent-session/lifecycle/stopping/agent-session-stopped-history.ts` | 整文件复制后保留原样 `STOPPED_MESSAGE_INTERRUPTED_MARKER`，省去重投及 journal 逻辑。profile 沿用已有 `claudeInterruptedMessageId`，并识别仅含该原生文字的一条 user 消息。 |
| `claude-rewind-hook-metadata.json` | 裁剪（数据） | `src/main/claude/__fixtures__/claude-rewind-hook.jsonl` | Orca 的行过滤以对话类型及 UUID 为准，未单列无 UUID 内部类型。保留这份 Orca 实录中无 `uuid` 行的 `type`，按首次出现顺序去重，省去所有其他字段。Claude 2.1.331 实录额外证实 `session-owner`，profile 对此类型仍校验会话绑定。 |
| `session-record-fields.ts` | 裁剪 | `src/main/ai-vault/parsing/session-record-fields.ts` | 原文保留 `asRecord`，裁掉模型、分支和其他字段工具。 |
| `trimmed-string.ts` | 原样 | `src/shared/text/trimmed-string.ts` | 保留全部 `extractString`。 |

## 胶水

| 本地文件 | 标记 | 边界 |
| --- | --- | --- |
| `src/vendor/claude-transcript.ts` | 胶水 | 汇出各个单源模块，把原始单文字块交给冻结摘要校验。 |
| `src/profile.ts` | 胶水 | 用 OAR 的 `TurnOutcome` 描述共享原生记录、锚点、路径和毫秒精度的转换契约。 |
| `src/pty-host.ts` | 胶水 | 两包一致的 holder 结构端口。`ActionReceipts`、`WriteReceipt` 来自 HOST-2 `write-receipts.ts`，`HolderSendResult` 来自 HOST-1 `holder-send-result.ts`。承载 `send` 与只读 `getSendReceipt`。 |
| `REPORT.md` | 胶水 | 本卡的迁移、测试及留待审批记录。 |
| `PROVENANCE.md` | 胶水 | 本卡逐文件取证与审批记录。 |

## 获批自写

追加 62 批准原有组合代码和测试，`session.ts` 获暂行批准并要求在 FIX-2 去重。Super 在 FIX-2 授权消息中批准 ≤150 行新增或改写的生产逻辑与胶水、约 100 行复现测试。授权限于同窗反证再裁决、正文无关的跨 open 账本、官方 OAR 控制结果与原生回执、profile 路径拒写，以及 holder 端口和 Mock。条件是 `session.ts` ≤400 行、包内生产自写总量不增加；生产物理两段写由 holder 的统一 `send` 提供。

Super 的 FIX-3 授权覆盖审计阻断 1–3，生产自写上限 40 行。本轮沿用原 profile、OAR 投影和 holder 端口，新增侧共 32 行，含改写及注释。变动限定于转录窗口与水位、读取既有 holder action 回执，以及按原生位置避免重复通知。这三项跨源组合在 Orca／OAR 中没有直接对应实现。 [FIX-2 复审](</Users/sun/Code/exp-relay/gates/TUI-RUNTIME-FIX-2-AUDIT.md>)

Super 的 FIX-4 授权限审计三项，新增或改写上限 30 行。本轮生产新增侧 30 行、删除侧 33 行。holder 负责最终结算，运行时只接 OAR 控制、取消信号与原生根归属。Orca／OAR 没有这个三方接口的直接组合实现。 [FIX-3 复审](</Users/sun/Code/exp-relay/gates/TUI-RUNTIME-FIX-3-AUDIT.md>)

Super 的 FIX-5 授权限于回执终态、统一输入投影及已证实根切窗，生产新增侧 30 行、删除侧 35 行。保持 Orca 原生规则、OAR kernel 与 holder 端口。变动只涉及项目的跨源证据组合。 [FIX-4 复审](</Users/sun/Code/exp-relay/gates/TUI-RUNTIME-FIX-4-AUDIT.md>)

Super 的 FIX-6 授权撤回 P3 按物理位置和新根步号切窗，新增自写上限 20 行。本轮新增侧与删除侧各 20 行。保留既有原生解码与回执结算。完整父链、根候选和缺失记录的保守复核仍属于项目的跨源归属规则。 [FIX-5 复审](</Users/sun/Code/exp-relay/gates/TUI-RUNTIME-FIX-5-AUDIT.md>)

Super 的 FIX-7 授权限定共用单链证明，新增自写上限 40 行。生产新增侧 40 行、删除侧 64 行。Orca 提供原生解析和终态识别，OAR 提供事件投影。以发送水位与 holder 终态统一证明两种原生转录的规则属于本项目。 [FIX-6 复审](</Users/sun/Code/exp-relay/gates/TUI-RUNTIME-FIX-6-AUDIT.md>)

追加 71 的 FIX-8 限于 Claude 工具轮耗时元数据。沿用 Orca `833d887e:src/main/claude/transcripts/claude-transcript-import-plan.ts` 的 `system/turn_duration` 原条件。新增侧共 15 行，其中生产接线 7 行，录制测试改写 8 行。 [FIX-7 复审](</Users/sun/Code/exp-relay/gates/TUI-RUNTIME-FIX-7-AUDIT.md>)

CUBE-CLAUDE-FIX-1 沿用 Orca 的终稿和耗时元数据识别。Cube 的父链复核仅在后续宿主轮次已观测到、根时间晚于旧边界、且根接在旧终稿之后时允许这条接续。已知部分粘贴且 Enter 为零时，旧动作仍可核销，下一条新动作重新经过物理空草稿检查。运行时接线 13 行，连同 holder、协议和写侧共 40 行非空生产改动。 [写侧来源](../pty-holder-write/PROVENANCE.md)

CUBE-CLAUDE-FIX-2 参照 Orca `claude-terminal-interrupt.ts` 的终端标题确认窗口。持有 PTY 的进程记录 Esc 实写，在同一轮由 working 到 idle 且收到更新画面时提供中断证据。运行时先证明转录输入归属并优先采用转录终态，缺少原生终态时再使用该中断证据。 [脱敏回放夹具](fixtures/claude-2.1.331-cross-process-esc.json)

| 本地文件 | 标记 | 行数 | 为什么 Orca／OAR 没有可直接复制的对应实现 |
| --- | --- | ---: | --- |
| `src/index.ts` | 获批自写 | 87 | 已用 OAR `defineRuntime` 和 registry。OAR 把拥有者仲裁交给应用，Orca 的终端拥有权绑定其运行时与终端实例。这里的两种应用租约和同进程跨 open 未决账本槽是项目规则。 |
| `src/session.ts` | 获批自写 | 393 | 保留 OAR kernel 和 `sealSession`，委托 holder 写入。直接结果与独立回查共用逐段结算及 OAR 输入帧。OAR 与 Orca 都没有将 holder 终态与冻结转录及人工核销关联成 OAR 会话的实现。 |
| `src/session-evidence.ts` | 获批自写 | 446 | Claude 与 agy 共用窗内单链证明、终稿资格和迟到撤销。耗时元数据从链证据排除，原生坐标和控制身份照常记录。 |
| `src/transcript.ts` | 获批自写 | 89 | 对照 Orca `claude-transcript-cursor.ts` 和 `transcript-poll.ts` 的轮询及偏移接口，其目标为读回 provider 历史。这里还需要授权文件的普通文件校验、文件代、LF 水位、冻结前缀 SHA-256 验证及解码失败标记。OAR 没有通用 JSONL 对账端口。 |
| `src/claude-profile.ts` | 获批自写 | 69 | 复用 Orca 的消息、错误和终态谓词。这里用 `PtyBinding` 核认已知原生记录并输出共用表示。FIX-8 沿用 Orca 的耗时记录谓词来输出 `neutral`。 |
| `src/mock-pty-host.ts` | 获批自写 | 134 | 仅供测试注入状态、草稿和物理写故障，OAR scripted 在已归一化事件处注入。统一发送结果投影函数从 HOST-1 `holder-send-result.ts` 复制，供 Mock 使用。 |
| `test/runtime.test.ts` | 获批自写 | 1053 | 沿用录制 JSONL 与 OAR NDJSON。Mock 覆盖回执、迟到竞争根与同根多条最终回复。FIX-7 加入成环、时间逆序、解码失败、终稿后工具和合法乱序对照。 |

## 迁移文件与样本

| 本地文件 | 标记 | 来源 |
| --- | --- | --- |
| `.gitignore` | 原样 | 迁移前的包规则。 |
| `package.json` | 依赖更新 | UPSTREAM-FOLLOW-1 将 OAR 升到 `^0.143.0`，lockfile 记录本次验收版本。 |
| `package-lock.json` | 原样 | 迁移前的精确依赖锁。 |
| `ORCA-LICENSE` | 原样 | Orca `60f0d45851bd1ec1c630dc151082478f205988b6:LICENSE`。 |
| `TASK.md` | 原样 | 历史任务卡，当前装配以 `REPORT.md` 为准。 |
| `TASK-FIX-1.md` | 原样 | 历史修复卡。 |
| `fixtures/claude.jsonl` | 原样 | `exp-relay/fixture-lab/samples/claude.jsonl`。 |
| `fixtures/claude-2.1.331-complete.jsonl` | 裁剪（实录） | 本次 CCP 真机短问答，保留记录类型、时间、父链、终态和正文 `42`，替换身份字段并省去请求载荷。 |
| `fixtures/claude-2.1.331-interrupted.jsonl` | 裁剪（实录） | 同一会话的长回复后缀，保留父链、原生中断字段和文本标记，替换身份和其他正文。 |
| `fixtures/claude-2.1.331-consecutive.jsonl` | 裁剪（实录） | `cube-live/claude2/run-1` 原生转录的前两轮，保留类型、父链、提交时间、终稿和尾部元数据。用替身 ID 与正文，省去附件及请求载荷。回放宿主时间取自同次 Hist。 |
| `fixtures/recorded-oar-claude.ndjson` | 原样 | `exp-relay/agent-activity/test/fixtures/recorded-oar-claude.ndjson`。 |

## PILOT-FIX-1 可信 Hist 帧

`src/pty-host.ts`、`src/session-evidence.ts` 记录绑定审批与用量事实，`src/profile.ts` 接受原生来源，`src/session.ts` 识别可靠的 agy 清稿收据。 [逐项胶水统计](../../scripts/pilot/PROVENANCE.md)

## APP-P2-CUBE 审批事实

`nativeStatus().approval` 和 `tui/approval` 共用 `TuiApprovalFact`，沿用 `tui/approval-closed`。事实包含会话、回合、请求 ID 和限长摘要。接入时已经阻塞的审批也能投影，宿主提供原生请求 ID 时用它区分同一轮同一命令的多个请求。Claude 和 agy 沿用 holder 的 hook 与 Orca 画面识别。Codex TUI 通过 `TuiResolver` 提供授权宿主和同一 `PtySnapshot.approval` 契约。本次用宿主事实回放 Codex，仓内 `openManagedTui` 仍提供 Claude 和 agy 启动入口。试点基线已经在 App 消费 `tui/approval`。

Claude 请求 ID 字段沿用 Orca `60f0d458:src/shared/agent-hook-listener/providers/claude/claude-events.ts` 的 `tool_use_id` / `toolUseId`。agy 沿用 `antigravity-permission-prompt.ts`，写侧继续对追平的屏幕检查草稿、粘贴和提交票据。

生产 diff 新增侧共 59 行。tui-runtime 32 行，holder、协议及物理写门 10 行，orch-core 与 orch-delivery 17 行。 [队列停滞](../orch-delivery/PROVENANCE.md)
