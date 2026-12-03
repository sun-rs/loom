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
