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
