# Orca 源码出处

上游为 `/Users/sun/Code/exp-relay/orca-upstream` 的 StablyAI Orca 提交 `60f0d45851bd1ec1c630dc151082478f205988b6`。按追加 56，先逐个整文件 `git show` 复制，再裁剪。每个直接提取的文件带上游相对路径、提交及完整 MIT 声明。比较方法和两步写入器的同源差异见共用宿主的记录。[共用 PROVENANCE](../tui-runtime/PROVENANCE.md)

上游 blob 没有变化的复制件沿用原文件头的出处提交。

## agy 原生读取与提交

| 本地文件（`src/agy/orca/`） | 标记 | 上游相对路径 | 保留、删改及理由 |
| --- | --- | --- | --- |
| `brain.ts` | 裁剪 | `src/main/native-chat/transcript-decoding/transcript-line-decoders-antigravity.ts` | 原文保留步号、用户与模型角色条件和消息字段构造。共用读口已经解码 JSONL，故传入对象并将 `NativeChatMessage` 缩为 text 子集。 |
| `transcript-lines.ts` | 裁剪 | `src/shared/agent-hook-listener/transcript-lines.ts` | 保留 `<USER_REQUEST>` 识别，裁掉其他提供方与逐行读口。封套只移除外层和两侧记录换行，保留用户尾空格和正文中的字面标签供摘要校验。 |
| `trimmed-string.ts` | 原样 | `src/shared/text/trimmed-string.ts` | 保留整个 `extractString`，用于结构字段，正文空白走原始字节。 |
| `session-record-time.ts` | 裁剪 | `src/main/ai-vault/parsing/session-record-time.ts` | 原文保留 `timestampMs`。附加时间精度由 `profile.ts` 按原时间格式判定。 |
| `paste.ts` | 裁剪 | `src/shared/agent-launch/startup/agent-prompt-injection.ts` | 原文保留 `isCompleteAgentPromptDraft` 及其 ESC 处理作为纯判定；删除本地粘贴字节构造、清稿计数和提交延时，物理路径归 holder。 |

## 画面、失败、OSC 和 Stop

| 本地文件（`src/agy/orca/`） | 标记 | 上游相对路径 | 保留、删改及理由 |
| --- | --- | --- | --- |
| `permission.ts` | 裁剪 | `src/main/runtime/terminal/wait/antigravity-permission-prompt.ts` | 保留权限标题、页脚、选项编号、光标及换行次序判定。裁掉选项提交资格、指纹、详情脱敏及点击逻辑，宿主只需要关闭写口。 |
| `permission-context.ts` | 裁剪 | `src/main/runtime/terminal/wait/antigravity-permission-prompt-context.ts` | 保留水平分隔线及非空行扫描，裁掉 Orca 渲染行元数据和自动授权环境才用到的提示详情。 |
| `readiness.ts` | 裁剪 | `src/main/runtime/terminal/wait/antigravity-readiness-screen.ts` | 保留登录中、公告、选项页脚和输入框识别，裁掉其他 renderer/viewport 读口和投影。 |
| `program-sign-in-screen.ts` | 原样 | `src/main/runtime/terminal/wait/program-sign-in-screen.ts` | 保留整份登录菜单与 spinner 的区别。 |
| `blocked-text-layer.ts` | 裁剪 | `src/main/runtime/agent-state-rules/blocked-text-layer.ts` | 保留 `findBlockedSignalInLiveWindow` 的信任提示词和目录限定条件，输出布尔值给本模块的画面否决规则。 |
| `executor-error.ts` | 裁剪 | `src/main/acp/acp-dialects/antigravity-executor-error.ts` | 保留 executor 错误语法及 provider 根告警谓词。裁掉模型替换和 ACP 诊断文案，错误类型由 TUI profile 投影。 |
| `quota-notice.ts` | 裁剪 | `src/main/acp/acp-dialects/antigravity-quota-notice.ts` | 原文保留单行额度告警语法和长度上限，裁掉 ACP 重置时间及结果构造。 |
| `quota-words.ts` | 原样 | `src/shared/agent-accounts/antigravity/antigravity-quota-words.ts` | 保留整份额度词规则。 |
| `osc-protocol.ts` | 裁剪 | `src/shared/program-status/protocol.ts` | 正文及 wire 规则原样保留，只调整 UTF-8 限制工具的本地 import 路径。 |
| `osc-scanner.ts` | 裁剪 | `src/shared/program-status/osc-scanner.ts` | 保留原分片、BEL／ST、取消和重置扫描，调整两个本地 import 路径。 |
| `utf8-byte-limits.ts` | 裁剪 | `src/shared/text/utf8-byte-limits.ts` | 原文保留码点测量与 OSC 用到的上限判断，裁掉其他截取与分片函数。 |
| `own-retained-string.ts` | 裁剪 | `src/shared/text/own-retained-string.ts` | 保留 V8 retained slice 的原生复制及 fallback，裁掉用于上游测试的重置函数。 |
| `owned-utf16-suffix.ts` | 原样 | `src/shared/text/owned-utf16-suffix.ts` | 原样保留 V8 fallback。 |
| `stop.ts` | 裁剪 | `src/shared/agent-hook-listener/providers/antigravity/antigravity-event-rules.ts` | 保留仍忙、失败及取消谓词。根事件的 camelCase 与 snake_case 同时出现时核对冲突，裁掉子代理、子会话及 subagent 工具编排。 |

## 胶水

| 本地文件 | 标记 | 边界 |
| --- | --- | --- |
| `src/agy/orca/failure-notice.ts` | 胶水 | 汇出三份单源告警语法。 |
| `src/agy/index.ts` | 胶水 | agy profile 的公开装配入口。 |
| `src/profile.ts` | 胶水 | 共用 profile 端口，与 `tui-runtime` 字节一致。 |
| `src/pty-host.ts` | 胶水 | 两包一致的 holder 结构端口。`ActionReceipts`、`WriteReceipt` 来自 HOST-2 `write-receipts.ts`，`HolderSendResult` 来自 HOST-1 `holder-send-result.ts`。承载 `send` 与只读 `getSendReceipt`。 |
| `REPORT.md` | 胶水 | 本卡迁移、测试及留待审批记录。 |
| `PROVENANCE.md` | 胶水 | 本卡逐文件取证与审批记录。 |

## 获批自写

追加 62 批准原有组合代码和测试，`session.ts` 获暂行批准并要求在 FIX-2 去重。Super 在 FIX-2 授权消息中批准 ≤150 行新增或改写的生产逻辑与胶水、约 100 行复现测试。授权限于同窗反证再裁决、正文无关的跨 open 账本、官方 OAR 控制结果与原生回执、profile 路径拒写，以及 holder 端口和 Mock。条件是 `session.ts` ≤400 行、包内生产自写总量不增加；生产物理两段写由 holder 的统一 `send` 提供。

| 本地文件 | 标记 | 行数 | 为什么 Orca／OAR 没有可直接复制的对应实现 |
| --- | --- | ---: | --- |
| `src/agy/profile.ts` | 获批自写 | 173 | Orca 解码器提供原生文本和步号，已整文件复制后接入。profile 输出统一原生记录并把已绑定的 Stop 转为终态。缺步或未知类型由共用读取标为未解释。原生链资格改由骨架统一证明。 |
| `src/agy/failure.ts` | 获批自写 | 47 | 已用 Orca 的原生告警和额度谓词。Orca 将它们用于 ACP 终态和界面提示。OAR 的通用 failure class 无法表达项目要求的停用 403／普通 403、配额／限流及连接失败的全部分支。 |
| `src/agy/osc.ts` | 获批自写 | 43 | 已用 Orca OSC 扫描器及协议。Orca `ProgramStatusRecordSet` 在上限进行 LRU 淘汰，且 `endProgram` 可保留记录。这里给 `backgroundBusy` 的语义要求记录溢出后一直保留不确定性直到明确重置。 |
| `src/agy/screen.ts` | 获批自写 | 65 | 已组合 Orca 的权限、登录、信任、公告和精确草稿识别。额外的原生屏幕尾部告警优先级和焦点／后台否决需映射到 `PtyHost.DraftState`，Orca 的界面入口面向其带游标与样式的渲染数据。 |
| `src/agy/stop.ts` | 获批自写 | 58 | 已复用 Orca 仍忙、取消及错误谓词。Orca hook listener 的来源判定没有匹配 holder 授权录制路径、精确输入及最后步号的复合范围，OAR ACP 不读此 Stop。 |
| `test/recordings.test.ts` | 获批自写 | 110 | 现有 Orca/OAR 录制回放分别测试各自协议。此用例组合 agy 原生步骤、屏幕和 Stop 的本项目语义。 |
| `test/session.test.ts` | 获批自写 | 703 | Orca/OAR 没有本项目的两路证据的时间区间和跨 open 输入账本。FIX-7 覆盖根前后缺步号、坏步号、未知类型和合法乱序。 |

## 迁移文件与样本

| 本地文件 | 标记 | 来源 |
| --- | --- | --- |
| `.gitignore` | 原样 | 迁移前的包规则。 |
| `package.json` | 依赖更新 | UPSTREAM-FOLLOW-1 将 OAR 升到 `^0.143.0`，lockfile 记录本次验收版本。 |
| `package-lock.json` | 原样 | 迁移前的精确依赖锁。 |
| `TASK.md` | 原样 | 历史任务卡，当前装配以 `REPORT.md` 为准。 |
| `fixtures/agy.jsonl` | 原样 | `exp-relay/fixture-lab/samples/agy.jsonl`。 |
| `fixtures/recorded-oar-agy.ndjson` | 原样 | `exp-relay/agent-activity/test/fixtures/recorded-oar-agy.ndjson`。 |
| `fixtures/screens/agy-after-interrupt.txt` | 原样 | `exp-relay/fixture-lab/samples/screens/agy-after-interrupt.txt`。 |
| `fixtures/screens/agy-busy.txt` | 原样 | `exp-relay/fixture-lab/samples/screens/agy-busy.txt`。 |
| `fixtures/screens/agy-idle.txt` | 原样 | `exp-relay/fixture-lab/samples/screens/agy-idle.txt`。 |
| `fixtures/screens/agy-sign-in-warning.txt` | 原样 | `exp-relay/fixture-lab/samples/screens/agy-sign-in-warning.txt`。 |
| `fixtures/screens/agy-trust-dialog.txt` | 原样 | `exp-relay/fixture-lab/samples/screens/agy-trust-dialog.txt`。 |
| `fixtures/screens/agy-executor-400.txt` | 裁剪 | `exp-relay/tui-host-0/matrix-hc-agy-delivery-error.jsonl` 的 400 画面，只取原生警告行。 |
| `fixtures/agy-stops.jsonl` | 裁剪 | `exp-relay/tui-host-0/hc-agy-ZcV4wi/tui-C7FcmV/hooks.jsonl` 和 `exp-relay/tui-host-0/hc-agy-6gs5Ix/tui-vYDJaK/hooks.jsonl`。保留两个 Stop 用到的字段及 `continuationActive` 的缺失，替换本机会话标识、工作目录和转录路径。 |

## PILOT-FIX-1 原生用量归一化

`src/agy/profile.ts`、`src/profile.ts` 在既有 JSONL 解码中保留模型响应的用量，并注明 `agy-transcript-jsonl`。 [逐项胶水统计](../../scripts/pilot/PROVENANCE.md)
