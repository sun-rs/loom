# Orca 源码出处

上游为 `/Users/sun/Code/exp-relay/orca-upstream` 的 StablyAI Orca 提交 `833d887e90db420292bc6613006c615cd7e9e9a1`。按追加 56，先逐个整文件 `git show` 复制，再裁剪。每个直接提取的文件带上游相对路径、提交及完整 MIT 声明。比较方法和两步写入器的同源差异见共用宿主的记录。[共用 PROVENANCE](../tui-runtime/PROVENANCE.md)

## agy 原生读取与提交

| 本地文件（`src/agy/orca/`） | 标记 | 上游相对路径 | 保留、删改及理由 |
| --- | --- | --- | --- |
| `brain.ts` | 裁剪 | `src/main/native-chat/transcript-decoding/transcript-line-decoders-antigravity.ts` | 原文保留步号、用户与模型角色条件和消息字段构造。共用读口已经解码 JSONL，故传入对象并将 `NativeChatMessage` 缩为 text 子集。 |
| `transcript-lines.ts` | 裁剪 | `src/shared/agent-hook-listener/transcript-lines.ts` | 保留 `<USER_REQUEST>` 识别，裁掉其他提供方与逐行读口。封套只移除外层和两侧记录换行，保留用户尾空格和正文中的字面标签供摘要校验。 |
| `trimmed-string.ts` | 原样 | `src/shared/text/trimmed-string.ts` | 保留整个 `extractString`，用于结构字段，正文空白走原始字节。 |
| `session-record-time.ts` | 裁剪 | `src/main/ai-vault/parsing/session-record-time.ts` | 原文保留 `timestampMs`。附加时间精度由 `profile.ts` 按原时间格式判定。 |
| `paste.ts` | 裁剪 | `src/shared/agent-launch/startup/agent-prompt-injection.ts` | 保留精确草稿比较、ESC 处理、完整 paste 拼装、分平台摄入、基础和逐行延迟。`resolveAgentPromptSubmitDelayForAgent` 裁为 agy 的包装，去掉其他 agent 的清稿、占位符、重新提交和分片入口。 |
| `tui-agent-config.ts` | 裁剪 | `src/shared/agent-launch/catalog/tui-agent-config.ts` | 保留 agy `antigravity.submitLineSettleMsPerLine: 45`。其余启动配置由宿主负责。 |
| `agent-tui-input-clear.ts` | 裁剪 | `src/shared/agent-launch/startup/agent-tui-input-clear.ts` | 原文保留 `countAgentTuiInputLines`。本模块保留需要人工查看的草稿，裁掉发送清除按键的函数。 |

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
| `src/agy/host.ts` | 胶水 | 装饰注入的 `PtyHost`，组合 Orca 的摄入时间和输入屏幕检查。 |
| `src/profile.ts` | 胶水 | 共用 profile 端口，与 `tui-runtime` 字节一致。 |
| `src/pty-host.ts` | 胶水 | 共用宿主接口，与 `tui-runtime` 字节一致。 |
| `REPORT.md` | 胶水 | 本卡迁移、测试及留待审批记录。 |
| `PROVENANCE.md` | 胶水 | 本卡逐文件取证与审批记录。 |

## 待批自写

以下为迁移前已经存在的代码，随原包复制。行数用 `wc -l` 按整文件计入，混有胶水的文件仍全量计入。迁移未新增待批业务逻辑。

| 本地文件 | 标记 | 行数 | 为什么 Orca／OAR 没有可直接复制的对应实现 |
| --- | --- | ---: | --- |
| `src/agy/profile.ts` | 待批自写 | 190 | Orca 解码器提供原生文本和步号，已整文件复制后接入。Orca 自身的会话状态和 OAR 的 agy ACP 终态没有原生时间区间、冻结水位、步连续性与独立 holder 根轮共同认证的契约。 |
| `src/agy/failure.ts` | 待批自写 | 47 | 已用 Orca 的原生告警和额度谓词。Orca 将它们用于 ACP 终态和界面提示。OAR 的通用 failure class 无法表达项目要求的停用 403／普通 403、配额／限流及连接失败的全部分支。 |
| `src/agy/osc.ts` | 待批自写 | 43 | 已用 Orca OSC 扫描器及协议。Orca `ProgramStatusRecordSet` 在上限进行 LRU 淘汰，且 `endProgram` 可保留记录。这里给 `backgroundBusy` 的语义要求记录溢出后一直保留不确定性直到明确重置。 |
| `src/agy/screen.ts` | 待批自写 | 65 | 已组合 Orca 的权限、登录、信任、公告和精确草稿识别。额外的原生屏幕尾部告警优先级和焦点／后台否决需映射到 `PtyHost.DraftState`，Orca 的界面入口面向其带游标与样式的渲染数据。 |
| `src/agy/stop.ts` | 待批自写 | 58 | 已复用 Orca 仍忙、取消及错误谓词。Orca hook listener 的来源判定没有匹配 holder 授权录制路径、精确输入及最后步号的复合范围，OAR ACP 不读此 Stop。 |
| `test/recordings.test.ts` | 待批自写 | 110 | 现有 Orca/OAR 录制回放分别测试各自协议。此用例组合 agy 原生步骤、屏幕和 Stop 的本项目语义。 |
| `test/session.test.ts` | 待批自写 | 529 | Orca/OAR 没有本项目的两路证据的时间区间和跨 open 输入账本；场景以注入的 `MockPtyHost` 检验 agy 与骨架实际组合。 |

本包待批 **1,042 行**，其中生产 **403 行**，测试 **639 行**。尚未将这些条目标记为获批自写。

## 迁移文件与样本

| 本地文件 | 标记 | 来源 |
| --- | --- | --- |
| `.gitignore` | 原样 | 迁移前的包规则。 |
| `package.json` | 原样 | 迁移前清单，继续固定 OAR 0.130.1。 |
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
