# Cube Chat

在仓库根目录用 Node 24 或更新版本安装全部包的依赖，再构建 holder。

```sh
for lock in packages/*/package-lock.json; do
  npm ci --prefix "$(dirname "$lock")"
done
npm run --prefix packages/pty-holder build

./packages/cube-chat/src/cli.ts --runtime opencode --cwd /path/to/project
```

包的可执行命令是 `cube-chat --runtime <id> [--resume <native-id>] [--cwd <directory>]`。在 `packages/cube-chat` 执行 `npm link` 可在 PATH 上注册它。省略 `--cwd` 时使用当前目录。

Cube Chat 默认将历史写入 `${XDG_STATE_HOME:-~/.local/state}/cube/hist.sqlite`，可用 `CUBE_HIST_PATH` 指定库文件。通过 Cube API 显式传入 `history: false` 会关闭历史和跨进程投递去重。

- OAR runtime 使用注册表 ID。原生会话 ID 从状态行或退出时的输出取得。
- `claude-holder`（也可用 `tui`）和 `agy-holder` 要求 `CUBE_HOLDER_DIR` 指向运行中的 Cube PTY holder 目录。重接使用同一个 holder、runtime 和工作目录。
- `codex-hosted` 新建时预命名线程为 `Cube Chat`。接回已有托管线程时传 `--resume`，并沿用原宿主 scope、cwd 和状态目录。scope 默认使用实际工作目录，可用 `CUBE_CODEX_SCOPE`（兼容 `CUBE_CODEX_PROJECT`）和 `CUBE_CODEX_STATE_DIR` 指定宿主。

Enter 发送，Ctrl+J 换行，Esc 中断当前回合，Ctrl+C 退出。PageUp、PageDown 浏览对话。忙时优先由 runtime steer，或进入队列。holder 的待发送队列在本次界面内存中。

支持 OAR 提问的 runtime 会显示请求和问题 ID。`/answer <请求ID> {"问题ID":"自由文本"}` 回复文字，`/answer <请求ID> {"问题ID":["选项"]}` 选择选项，`/decline <请求ID>` 拒绝。审批请求可按 OAR 记录显示，运行时的审批行为沿用其现有配置。

重接打开新的 OAR 观测流，屏幕显示该流提供的记录。输出增量精度由 runtime 提供，holder 的回复可能整段出现。退出使用 OAR dispose，holder 和托管 app-server 留存各自的会话。

运行 `npm test --prefix packages/cube-chat` 执行模拟测试。使用 `node packages/cube-chat/test/scripted.ts` 在终端启动同一界面的本地模拟会话。
