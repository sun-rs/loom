# Cube 验收

## Claude 真机冒烟

**启动预检阻断，真机调用 0 轮。** 在 `cube/integrate-1` 快进到 `cube/integration@3c3164e7499b083acfa7b0f479884f8cd81e55cd` 后，按追加 78 检查 Claude 的托管启动。

预检使用空临时工作目录。独立 Node holder 原样继承父环境，以 v68 接收 `cubeRuntimes().require('tui')` 的启动请求，在创建 PTY 子进程前拦截。捕获到入口 `/Users/sun/.local/bin/claude`、参数 `--settings` 与 `--session-id`，以及启动请求中显式设置的环境键 `CLAUDE_CONFIG_DIR`。只记录参数名和环境键名。读取入口符号链接本身显示目标为 `/Users/sun/Code/ccp/bin/claude-protected`。这条证据只证明请求路径和链接目标，实际 Claude 进程链尚未产生。

当前 Claude 启动代码以注入的 hooks 建立授权转录和可信会话状态。其启动参数固定加入 `--settings`，并向子进程环境写入 `CLAUDE_CONFIG_DIR`，与追加 78 冲突。预检以 `CLAUDE_SMOKE_PREEXEC_STOP` 截止。问答收件与结案、跨 Node 接管中断、原 inputId 重投三项均待实测。 [启动接线](../pty-holder/managed/launch.ts) · [Hook 设置](../pty-holder/managed/hooks.ts) · [SessionStart 授权](../pty-holder/managed/state.ts)

复现入口为 `node /tmp/cube-claude-preflight.VUaG7g/probe.mjs <新建私有临时目录> <worktree>`。原始预检记录位于 `/tmp/cube-claude-preflight.VUaG7g/evidence.json`。
