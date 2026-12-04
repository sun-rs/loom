# Cube 验收

## Claude 真机冒烟

**启动预检阻断，真机调用 0 轮。** 在 `cube/integrate-1` 快进到 `cube/integration@3c3164e7499b083acfa7b0f479884f8cd81e55cd` 后，按追加 78 检查 Claude 的托管启动。

预检使用空临时工作目录。独立 Node holder 原样继承父环境，以 v68 接收 `cubeRuntimes().require('tui')` 的启动请求，在创建 PTY 子进程前拦截。捕获到入口 `/Users/sun/.local/bin/claude`、参数 `--settings` 与 `--session-id`，以及启动请求中显式设置的环境键 `CLAUDE_CONFIG_DIR`。只记录参数名和环境键名。读取入口符号链接本身显示目标为 `/Users/sun/Code/ccp/bin/claude-protected`。这条证据只证明请求路径和链接目标，实际 Claude 进程链尚未产生。

当前 Claude 启动代码以注入的 hooks 建立授权转录和可信会话状态。其启动参数固定加入 `--settings`，并向子进程环境写入 `CLAUDE_CONFIG_DIR`，与追加 78 冲突。预检以 `CLAUDE_SMOKE_PREEXEC_STOP` 截止。问答收件与结案、跨 Node 接管中断、原 inputId 重投三项均待实测。 [启动接线](../pty-holder/managed/launch.ts) · [Hook 设置](../pty-holder/managed/hooks.ts) · [SessionStart 授权](../pty-holder/managed/state.ts)

复现入口为 `node /tmp/cube-claude-preflight.VUaG7g/probe.mjs <新建私有临时目录> <worktree>`。原始预检记录位于 `/tmp/cube-claude-preflight.VUaG7g/evidence.json`。

### CCP 零注入复验

2026-12-04 CST，CCP 使用固定入口 `/Users/sun/.local/bin/claude`，启动参数只有 `--session-id <uuid>`。独立 v68 holder 的进程创建预检确认参数总数为 2、ID 与 holder 会话相同，且启动请求没有环境覆盖。CCP 默认使用 `~/.claude/projects/<cwd 转义>/<session-id>.jsonl`。非 CCP 的 Claude 启动可选 hooks。

无 hooks 的状态来自 holder 已解析画面中的 Orca Claude 标题锚点、工作标记和现有 blocked-text 规则。原生转录仍由既有 `end_turn` 和因果链校验决定结案。若没有观察到独立的 working 状态，结果保留待核实。 [启动 profile](../pty-holder/managed/launch.ts) · [holder 状态](../pty-holder/managed/state.ts) · [Orca 画面规则接线](../pty-holder-write/screen-draft.ts)

假 CLI 通过收件、正文和结案、换进程重投去重、换进程接管后 Esc 与信任弹窗拒写。受影响三包共 44 项测试通过，holder 与写包类型检查通过。生产差异为新增 41、删除 15，净增 26 行。按新增侧剔除导入、类型声明和纯块边界后，为 30 行生产行为改动。

**真机启动已核实，原生交互弹窗阻断，提示发送 0 轮。** 独立 holder PID `13148` 原样继承父环境。实际 `ps` 观测到其直接子进程 PID `13206`、PPID `13148`，命令入口为 `/Users/sun/.local/bin/claude`，参数只有 `--session-id`。入口符号链接指向 `/Users/sun/Code/ccp/bin/claude-protected`。holder 画面规则将当前启动弹窗判为 blocked。验收未采集弹窗全文，具体类别未细分。按卡面在首条提示前停止，两个进程均已回收。真机问答、跨进程中断与重投三个场景仍待验证。

本机证据见 `/tmp/cube-claude-smoke.mXW5ow/live-evidence.log`。日志只保留进程关系、参数名、弹窗状态和发送轮数。

### 弹窗只读复验

**类别为工作区信任。** 在同一临时目录 `/private/tmp/cube-claude-smoke.mXW5ow/cwd` 再次经 CCP 零注入启动。弹窗说明 Claude Code 获信任后可在此目录读取、编辑和执行文件。当前高亮为 `No, exit`，另一项为 `Yes, I trust this folder`。

通过 holder 的可见终端快照重建屏幕，保留下列脱敏全文。既未按键，也未发送提示。采集后已关闭 holder 与 Claude 进程，并确认相关 PID 已退出。 [采集证据](</tmp/cube-claude-smoke.mXW5ow/popup-redacted.json>)

```text
────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
 Accessing workspace:

 /private/tmp/cube-claude-smoke.mXW5ow/cwd

 Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source project, or work from your team). If not, take a moment to review what's in this folder first.

 Claude Code'll be able to read, edit, and execute files here.

 Security guide

 ❯ No, exit
   Yes, I trust this folder

 Enter to confirm · Esc to cancel
```

### 获准确认信任后的真机复验

**工作区信任已确认，42 问答阻断于 holder 的两段写入围栏，实际发送 0 轮。** 仍使用同一空临时目录 `/private/tmp/cube-claude-smoke.mXW5ow/cwd` 和 CCP 零注入入口。成功确认这次的 `ps` 记录为 holder PID `14342` → CCP 入口 PID `14431`，参数只有 `--session-id`。holder 继承父环境，启动未带任何设置或代理覆盖。

首次方向键 `1b 5b 42` 未改变 `No, exit` 高亮，因而未发 Enter。重试先等原生菜单稳定，确认画面与上节全文一致，再经 holder 发送同一方向键。下方画面证明授权项获得高亮。复核同一弹窗、原生会话和高亮项后，才发送 Enter `0d`。两次试验均只向已核实的工作区信任弹窗按键。

方向键后、Enter 前的脱敏画面

```text
────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
 Accessing workspace:

 /private/tmp/cube-claude-smoke.mXW5ow/cwd

 Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source project, or work from your team). If not, take a moment to review what's in this folder first.

 Claude Code'll be able to read, edit, and execute files here.

 Security guide

   No, exit
 ❯ Yes, I trust this folder

 Enter to confirm · Esc to cancel
```

Enter 后，holder 报告 idle，脱敏画面如下

```text
 ▐▛███▛█   Claude Code v2.1.331
▝▜██████▀  Opus 5.5 with medium effort · Claude Pro
 ▝▝   ▝▝   /private/tmp/cube-claude-smoke.mXW5ow/cwd


────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
❯ 
────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  ⏵⏵ auto mode on                                                                                                                                                                                                           ◐ medium · /effort
```

| 场景 | 观察结果 |
| --- | --- |
| ① 只回复 42 | 第一次 paste 全写 203 字节，提交前检查返回 `submit_preflight_failed`，Enter 写入 0 字节。再次启动时直接进入已信任的目录。等画面稳定后复验，`paste_preflight_failed`，paste 和 Enter 均写入 0 字节。两次都未取得模型正文或原生结束。 |
| ② 长回复中途换 Node 进程接回并 Esc | 首轮发送阻断，真机场景未执行。 |
| ③ 换 Node 进程按原 inputId 重投 ① | 首轮没有原生接收，真机场景未执行。 |

各次 holder 和 Claude 进程均已退出。完整脱敏记录保存在本地。 [首次方向键记录](</tmp/cube-claude-smoke.mXW5ow/approved-trust-evidence.log>) · [确认前后画面及首次回执](</tmp/cube-claude-smoke.mXW5ow/approved-trust-retry-evidence.log>) · [稳定画面复验](</tmp/cube-claude-smoke.mXW5ow/approved-trust-settle-evidence.log>)

### Claude 真机冒烟补测

Claude Code v2.1.331 实际画面是边框内的 `❯ ` 空行，页脚有 `auto mode on` 和 `◐ medium · /effort`。脱敏回放确认，空闲画面的 normal buffer 光标隐藏且无反色。holder 原来的额外反色检查拒绝了 Orca composer 已识别的空框。查验 Orca 当时的 `origin/main`（`3bcb500e`），对应 composer 与占位规则相对 `60f0d458` 无变化。现有 Orca 规则通过空框及粘贴后草稿回放，alternate buffer 仍要求反色光标。录制回放夹具时扣住了所有 Enter。 [Composer 回放夹具](../pty-holder-write/fixtures/claude-2.1.331-composer.json)

长粘贴恢复 Orca `60f0d458` 的 UTF-8 分块和文本粘贴 chip。owner 继续短写的剩余字节，并在装载时间加 500 ms 的上限内重试背压。在贴满整帧、画面追平、票据和输入框守卫通过后，才允许单独写 Enter。Claude 和 agy 假 CLI 的 1、8、32 KiB 测试均注入 1,022 字节短写和一次 `EAGAIN`，核对整帧、回执和一次 Enter。另有折叠行数不符的拒写测试。Composer 修复增加 1 行生产代码。长粘贴增加 40 行生产逻辑与胶水（含调整过的 chip 两行，复用的分块函数及出处头另计）。 [写入侧来源](../pty-holder-write/PROVENANCE.md)

全程使用已信任空目录 `/private/tmp/cube-claude-smoke.mXW5ow/cwd`。外部 holder 原样继承父环境。三次 `ps` 记录 holder → 已批准的 Claude 入口 PID 对分别为 `51358 → 51411`、`3558 → 3567`、`32565 → 32580`。入口 `/Users/sun/.local/bin/claude` 为 `claude-protected` 软链，观察到的唯一参数为 `--session-id <uuid>`。三次启动均直接进入已信任工作区，弹窗按键为零。所有 holder 和 Claude 进程已回收。

| 场景 | 真机结果 |
| --- | --- |
| 短问答 | 两次短问答均写满 203 字节粘贴帧和 1 字节 Enter，均有匹配的原生输入回执，画面及转录均有 `42`，原生 assistant 行为 `end_turn`。OAR 仍报 `verifying / conflicting_native_turn_end`。本次转录还包含 Claude 2.1.331 的 `attachment` 和 `api-request-*` 等原生记录，当前 profile 对其未分类，白名单裁决无法证明整窗。 |
| 约 3 KiB 的长提示与中断 | 短问答结案阻断了同一个原生会话的下一轮，长提示在同一空目录的新 Claude 会话执行。提示正文 3,106 字节，holder 粘贴帧 3,291/3,291、Enter 1/1，取得原生输入回执。独立 Node 进程接回同一正在 working 的 Claude PID 32580，经 holder 发送 Esc（`1b`），返回 `accepted`。本次原生记录只有输入轮，无明确中断终态，`aborted` 未验证。 |
| 按原 inputId 重投 | 独立 Node 进程接回短问答所在 Claude PID 3567。返回同一 actionId 的 `accepted`，SQLite 两阶段回执记录逐项一致，转录中对应 inputId 只有一条原生输入。 |

实际提交 3 轮（两次短问答、一次长提示）。重投未写入。回放、holder、cube 与两套 runtime 测试共 290 项通过，holder、writer 与两套 runtime 的严格 TypeScript 检查通过。 [首次短问答](</tmp/cube-claude-smoke.mXW5ow/fixed-smoke-evidence.log>) · [短问答重投](</tmp/cube-claude-smoke.mXW5ow/fixed-smoke-reattach.log>) · [长粘贴与跨进程 Esc](</tmp/cube-claude-smoke.mXW5ow/fixed-smoke-long-only.log>)

### Claude 2.1.331 真机结案与中断

两份脱敏真机转录回放在 `58ab5b66` 均失败。短问答为 `conflicting_native_turn_end`。去掉结构化中断字段后，旧版把 Orca 原生中断文本当成新输入。修复后，两份回放通过。用 Orca `60f0d458` 的主链附件谓词与实录中的无 UUID 元数据类型做分类，且补入本机实录证实的 `session-owner`。附件标为 `neutral` 后，父链仍经过其原生边。中断文本复用 Orca 的精确标记，缺少中断证据时保持 `verifying`。生产新增与改写 30 行，另复制两段 Orca 原文与投影数据。 [来源](../tui-runtime/PROVENANCE.md) · [短问答实录](../tui-runtime/fixtures/claude-2.1.331-complete.jsonl) · [中断实录](../tui-runtime/fixtures/claude-2.1.331-interrupted.jsonl)

同一已信任空目录走 `cubeRuntimes → 外部 holder → CCP Claude 2.1.331`，共实际提交两轮。 `ps` 显示 holder PID `3811` 启动 Claude PID `3927`，批准的入口唯一参数为 `--session-id <uuid>`。holder 继承父环境，弹窗按键为零，进程均已回收。

| 场景 | 真机结果 |
| --- | --- |
| 短问答 | 原生输入回执已取得。OAR 结案为 `completed`，正文 `42`。 |
| 长回复中断 | Claude 开始输出数字后，独立 Node 进程 PID `8327` 接回同一 Claude PID `3927`，经 holder 发出 Esc（`1b`）。holder 返回 `accepted`。原生 user 行同时包含 `interruptedMessageId` 和 `[Request interrupted by user]`，原调用方 OAR 结案为 `aborted`。 |

Claude runtime 119 项、agy runtime 118 项、cube 9 项测试通过。两套 runtime 的严格 TypeScript 检查通过。 [脱敏真机日志](</tmp/cube-claude-smoke.mXW5ow/settlement-smoke.log>)

### CUBE-CLAUDE-FIX-2 离线回放

| 场景 | 基线与修复 |
| --- | --- |
| 首条长粘贴 | 复现 `claude3/run-1` 的 994/4,282 字节及 0.508 秒 EAGAIN。按 Orca 的每次写进展续期规则调为 25 秒无进展上限，异步重试剩余字节。恢复可写的回放最终写满 4,282 字节，确认折叠后实写一次 Enter。超时与准入撤销分支保留部分回执，Enter 为零。 |
| 首条短提示 | 在假 PTY 中复现信任提示退出后，首次 idle 已可见、输入仍在行缓冲模式的时序。基线为 `submit_preflight_failed`，修复后等到 PTY 关闭行缓冲和回显，再核对空 composer、粘贴完整和草稿回读。真机短提示录制只包含实写和预检结果，输入模式切换由假 PTY 模拟。 |
| 跨进程 Esc | `claude3/run-short-stable` 实写 Esc 后 92 ms 回到 idle，转录只有输入行。`claude2/run-3` 有独立的原生中断行。两份录制在 integration `4a3e891c` 重放分别为 verifying 和 aborted。修复按 Orca 标题确认窗口关联同轮实写 Esc 与更新后的 idle。原宿主归档 aborted，Hist/State 回到 idle。随后出现的相反转录终稿触发冲突。 |

离线用例覆盖连续提交、之前通过的折叠长粘贴、同 inputId 重投和宿主接回。生产胶水新增或改写 39 行，另适配 Orca 写循环与行规程探针。 [claude3 录制报告](</Users/sun/Code/exp-relay/cube-live/REPORT-CLAUDE3.md>) · [claude2 录制报告](</Users/sun/Code/exp-relay/cube-live/REPORT-CLAUDE.md>) · [脱敏转录夹具](../tui-runtime/fixtures/claude-2.1.331-cross-process-esc.json)

### CUBE-CLAUDE-FIX-3 离线回放

| 场景 | 基线与修复 |
| --- | --- |
| 信任确认后首条输入 | 从 `claude4/run-1` 与 `run-short` 提取时间、写入计数和折叠行数。假 TUI 根据录制模拟启动重绘和提前粘贴后草稿无法核对。两份在基线分别写满 4,282 B 与 203 B，均停在 `submit_preflight_failed`、Enter 0。修复沿用 Orca 的括号粘贴与输出静默判定，2.5 秒静默窗覆盖长录制约 2.1 秒时的终端活动，等待预算 5 秒。首条均正常结束。 |
| 长粘贴背压 | 写端回放 `run-1` 的五段实际写入和 149 次 `EAGAIN`。验证括号帧逐字节一致，Enter 恰好一次。下一条可立即取得空 composer 票据。 |
| 提交预检与清稿 | 延迟出现的草稿通过预检重试，仅一次 Enter。持续无法精确核对的草稿按 Orca 的清除键规则清理，回读确认后返回 `submit_preflight_failed_draft_cleared`，保留全写正文与零 Enter 回执。同 inputId 重投复用回执，后续新提示从空 composer 开始。清理仍受原票据、画面和人工租约约束，无法确认清除时保留可见的失败原因。 |

录制包含 PTY 写入账和折叠提示，假 TUI 补建启动重绘和光标行为。验证全程使用离线夹具。静默与清除规则的适配在 owner 内完成，跨层接线和入口改动共 29 行。 [claude4 录制报告](</Users/sun/Code/exp-relay/cube-live/REPORT-CLAUDE4.md>) · [提取数据](../pty-holder-write/fixtures/claude4-startup.json) · [Orca 规则来源](../pty-holder-write/PROVENANCE.md)

`./scripts/upstream-follow.sh --test-only` 通过 1,056 项，零失败、跳过或取消。Cube 边界门禁 3 项通过。外置 Cube、Orch 调用方按包名用 TypeScript 5.9.3、NodeNext、`strict`、`allowJs=false`、`skipLibCheck=false` 编译，均无诊断。

### CUBE-CLAUDE-FIX-4 离线回放

`claude5/run-short` 在首次 idle 调用后 2,515.985 ms 开始粘贴，203 B 写满后约 185 ms 出现 11 B 和 7 B 两笔额外写入。约 2,007 ms 后预检失败，模型 Enter 为零。录制从预检失败到读取残留的 191 B 草稿之间没有清稿写入。录制记录了写入时间和字节数。夹具用产生同样长度回复的两种设备属性查询补建终端活动，并补建预检前的光标重绘。FIX-3 回放中，两笔自动回复撤销了票据，导致清稿分支在发键之前退出。 [录制报告](</Users/sun/Code/exp-relay/cube-live/REPORT-CLAUDE5.md>) · [时序夹具](../pty-holder-write/fixtures/claude5-short.json)

完整的终端查询回复仍会撤销 Enter 准入。已完整粘贴的 Claude 草稿保留清稿权限，仍受原票据、画面和手动租约限制。清稿使用 Orca 的 Ctrl+U / Ctrl+K 连击，完整独立写入，等待 140 ms，在更新的画面上确认 composer 为空。只有得到零 Enter 回执与空 composer 证明后，holder 才用原文本和原 inputId 走一次完整的就绪、粘贴和提交检查。同一 actionId 对外返回最新一轮物理回执，两轮记录均持久化。首条输入沿用 2.5 秒静默窗，回放保留了粘贴后才到达的两笔终端回复。接线与入口改动共 29 行，按忽略缩进的新增行计数，清稿与准入逻辑位于 owner 内。 [Orca 清稿规则](</Users/sun/Code/exp-relay/orca-upstream/src/renderer/src/components/native-chat/session/terminal/send/native-chat-input-clear.ts>)

| 离线场景 | 验证结果 |
| --- | --- |
| 清稿后重试成功 | 首次草稿 191 B，清稿回读为 0 B，第二次仍正好 191 B。只写一次 Enter，原生转录只有一条带原 inputId 的完整输入。 |
| 清稿键被忽略 | 保留 191 B 草稿，返回 `submit_preflight_failed_draft_unconfirmed`，总粘贴一次，Enter 为零。 |
| 第二次预检失败 | 再次清稿并返回 `submit_preflight_failed_draft_cleared`，总粘贴两次，Enter 为零。 |

三种场景均检查了同进程重投和跨进程接回的回执与零额外写入。信任弹窗期间仍拒绝写入。

`./scripts/upstream-follow.sh --test-only` 共通过 1,059 项，零失败、跳过或取消。Cube 边界门禁 3 项全部通过。仓外 Cube、Orch 调用方均按包名以 TypeScript 5.9.3、NodeNext、`strict`、`allowJs=false`、`skipLibCheck=false` 编译通过。holder 和写入层类型检查通过。
