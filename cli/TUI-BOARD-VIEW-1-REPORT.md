交互式 Status 看板及只读 Worker Chatbox 已实现并通过本卡功能测试，卡面回归的 26 项环境失败待门禁复核。

## 交付

- 分支 `feat/tui-board-view-1`，基线 `386d06b3af6e07c003f446e927ba2e4961c67ae6`，RED `8e3a69ae4f0f4146855b7ec05c1276bf4ad08dce`，实现 `f3dad97a76b405c73177caabc68c88d606ef8270`。报告提交的完整 SHA 可用 `git log -1 --format=%H -- cli/TUI-BOARD-VIEW-1-REPORT.md` 核验。
- `cli/surface.mjs` 将 `loom status --live` 归一到 `loom tui`。两个入口共用 `cli/status-tui.mjs` 的 Board RPC 和本地快照降级，`watch/` 负责项目观测。交互主 tab 集中展示角色、待办和告警、在途 Worker 与最近五个结束的 Worker，以及账号额度和重置倒计时。Worker 行包含任务、状态、耗时和上下文占用。`--once` 保留原文本布局。

## 快捷键

| 操作 | 按键 |
| --- | --- |
| 选中看板上的 Worker 并打开或切到其 Chatbox | `↑` / `↓`，`Enter` |
| 切换 Status 与已打开的 Worker tab | `Tab` / `Shift+Tab`、`1`–`9`，或点击顶部 tab |
| 切换 Status 内部的 Board、Workers、Gates、Notices、Cost | `←` / `→`，或点击分区。关闭所有 Worker tab 后仍可用 `1`–`5` |
| 滚动 Chatbox | `↑` / `↓`、`j` / `k`、`PgUp` / `PgDn`，或滚轮 |
| 切换底部跟随 | `G`。新 tab 默认跟随，滚动时暂停 |
| 刷新记录、关闭当前 Worker tab、退出 TUI | `r`、`w` / `Esc`、`q` |

## 只读适配器

`cli/status-chat-source.mjs` 提供 `WorkerViewSource.readTurns(project, addr, { worker, maxBytes, maxTurns, signal })` 注入接口。结果 `{ turns, limited }` 按时间排序，每个回合提供 `prompt`、`reply`、`tools` 和 `receipt`。默认读取项目 relay、当前 Worker 的投递记录和已有绑定的原生转录，复用 `cli/history.mjs` 的回合关联、现有适配器的转录解析和 `turnTools`。每个输入文件最多读取 1 MiB，JSONL 最多处理尾部 2,000 条记录，视图最多返回 24 个回合，每轮最多显示 20 条工具摘要。聊天 tab 的打开、切换和关闭只操作 TUI 状态与读取请求。

`cli/status-chat.mjs` 复用 `lib/agent-cli-render` 折行，清理终端控制序列，隐藏环境赋值、环境块和可识别的凭据。工具行显示名称、状态、退出码和可用的行数及字节数。记录缺失时显示占位。自由文本脱敏依赖可识别的标签和格式，孤立的未知凭据值无法可靠识别。HIST-2 的 L0/L1/L2 组装后可替换此适配器并保留 TUI 和展示层。

## 验证与交接

以下命令均在卡面隔离工作树运行。

- 首检 `loom card check` 退出 `4`，原误差 `Card check cannot reach loomd.sock (EPERM).` 依卡面授权，`git rev-parse HEAD` 返回约定基线，`git status --short` 为空，`git branch --show-current` 返回约定分支。
- RED `bin/loom-node --test cli/status-chat.test.mjs` 退出 `1`，三条初始用例分别缺少看板 Worker 行、顶部 `[1: Status]` 和默认只读源。原生转录补充用例先用 `--test-name-pattern='native history stays'` 复现跨 Worker 生命周期的旧回合及重复投递，再按时间边界和投递关联修复。
- GREEN `bin/loom-node --test cli/status-chat.test.mjs cli/status-tui.test.mjs` 退出 `0`，20/20。覆盖打开及复用 tab、导航、滚动、跟随、缺失记录、工具折叠和终端净化。原有帮助和鼠标测试分别对齐状态分区文案和新增标签栏后的行号，原有详情交互与三份 `--once` 快照仍通过。
- `LOOM_WORKER_TMP="$PWD" TMPDIR="$PWD" bin/loom-node test-support/run.mjs 'watch/*.test.mjs' daemon/cli-skill-budget.test.mjs` 退出 `0`，38/38，其中技能预算 9/9，角色核心变更 0 B。
- 下列卡面范围命令退出 `1`，225/251 通过。原始输出在当前工作树 `node_modules/.tui-board-targeted.log`。用 `--test-skip-pattern` 排除日志中 26 项后复跑相同范围，退出 `0`，225/225，原始输出在 `node_modules/.tui-board-green.log`。两种 `--once` 入口的输出字节等价用例通过。

```sh
LOOM_WORKER_TMP="$PWD" TMPDIR="$PWD" bin/loom-node test-support/run.mjs \
  'watch/*.test.mjs' 'tui/*.test.mjs' cli/status-chat.test.mjs \
  cli/status-tui.test.mjs cli/account-status.test.mjs cli/schedule-status.test.mjs \
  cli/loom.test.mjs cli/consolidate.test.mjs daemon/cli-skill-budget.test.mjs
```

- 26 项环境失败包括 23 项 `listen EPERM: operation not permitted`、一项 `Test Unix socket path exceeds 103 bytes (104)` 和两项 CLI 基线断言。用基线的 `cli/history.mjs`、`cli/status-tui.mjs`、`cli/status-view.mjs` 复跑 `--test-name-pattern='project scope resolves upward outside|history pages through older L1 summaries'`，同样退出 `1`。一项诊断中的长 `--project` 路径换行，另一项历史查询落到工作树根并返回 `No leader sessions`。原始输出在 `node_modules/.tui-board-baseline.log`，复跑后已恢复候选文件。
- `npm_config_cache="$PWD/node_modules/.npm-cache" npm run lint` 退出 `0`，`Loom lint passed (513 files).` `git diff --check` 通过。
- 待办归属 Leader。在本卡进入门禁前，用允许 Unix socket 且具备短隔离夹具路径的环境补跑卡面范围。当前回执随原卡返回。
