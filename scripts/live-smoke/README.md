# Cube / orch 真机短测

在 macOS 上从仓库根目录执行。使用 Node.js 24 或更新版本，沿用本机已登录的运行时。cube-chat 场景还需要 Python 3 和 tmux。

只在本工作树准备一次依赖和构建产物。之后场景只读复用该工作树及其 node_modules。

```sh
for lock in packages/*/package-lock.json; do
  npm ci --prefix "$(dirname "$lock")" --no-audit --no-fund || exit
done
npm run build --prefix packages/pty-holder
npm run build --prefix packages/orch-core
find packages/pty-holder/node_modules/node-pty -name spawn-helper -type f -exec chmod u+x {} +
node scripts/live-smoke/run.mjs
```

默认跑 Codex hosted、orch 主链与故障、agy、OpenCode、Kimi、Pi、cube-chat。使用 `--with-claude` 加跑 Claude Haiku。用可重复的 `--scenario` 选择场景。用 `--out` 指定工作树之外尚不存在的证据目录，默认在 `/tmp/cube-smoke-*` 下创建。

```sh
node scripts/live-smoke/run.mjs --with-claude
node scripts/live-smoke/run.mjs --scenario codex-tui
node scripts/live-smoke/run.mjs --scenario orch-main --scenario orch-fault
node scripts/live-smoke/run.mjs --scenario claude --with-claude
node scripts/live-smoke/run.mjs --scenario claude-followup --scenario claude-long --with-claude
node scripts/live-smoke/run.mjs --help
```

| 场景 | 验证内容 |
| --- | --- |
| `codex` | 使用默认 ChatGPT Pro、`gpt-6.2-sol`、low 和私有 app-server。短答在同线程 TUI 显示，另验同轮 steer、中断、新宿主接回在途回合和跨进程同 ID 重投。 |
| `codex-tui` | 单独复现 TUI 共连和短答显示，上限 5 个占位。使用同一宿主中的原生内存线程，SQLite 与日志留在临时目录。需要验证跨进程恢复时运行 `codex`。 |
| `orch-main` | 两任务 DAG、派发、ask、reply、交付、验收、正常宿主重启后零事故和零事故消息。 |
| `orch-fault` | 只杀自建且当时在途的 worker bridge，核对事故首报、真实窗口 ack、重复拒绝、重启后无升级。 |
| `agy` | 使用本机 Magpie 临时启动参数及私有 holder，核对短答、长粘贴、跨进程 Esc、重投零写入、接回和后台计时器回 idle。唯一自动放行的是私有测试目录内的 `sleep 35 && /usr/bin/touch timer.done`。 |
| `opencode`、`kimi`、`pi` | 短答、中断、宿主在途退出、跨进程同 ID 重投，重开后核对同一会话及上下文。OpenCode 使用 `opencode/deepseek-v4.1-flash-free`，Kimi 使用本机默认模型，Pi 使用 `aihubmix/deepseek-v4.1-flash`。 |
| `chat` | Kimi PTY 两轮，核对回显、Esc 和 Hist 顺序。 |
| `claude-esc` | 单独验证跨进程 Esc，需要 `--with-claude`。 |
| `claude-followup` | 单独验证连续提交与跨进程 Esc，需要 `--with-claude`。 |
| `claude-long` | 单独验证新会话首条长粘贴及原生正文逐字节对账，需要 `--with-claude`。 |
| `claude` | 只经 `/Users/sun/.local/bin/claude`。私有 holder 探针在启动 Claude 时传 `--model haiku` 和 Cube 会话 ID。验证首条约 4 KB 粘贴、紧接的两次提交、另一进程 Esc 和原生正文逐字节对账。 |

各场景顺序执行，分别在 /tmp 下创建自己的临时目录，容纳工作目录、Hist、SQLite、holder、socket 和 PTY trace。入口从临时数据核对 Hist 与 State 并提取原生回合数，场景退出后立即删除自己的临时目录。全套结束后将回合账本汇总到 JSON，再删除账本数据库。输出目录只保留场景日志 run.jsonl、机器摘要 summary.json 和人读摘要 summary.md。

托管 Codex 的冷启动窗口为 150 秒，`codex.preflight` 记录实际耗时。`codex-tui` 先由原生 app-server 在空临时 home 初始化私有 SQLite，随后共连同一宿主内的测试线程，避免扫描默认 home 中的既有转录。

运行额外磁盘使用目标为 500 MB 以内。摘要记录每个场景清理前的磁盘采样，含临时目录、公共账本和累计日志。任何必需的通过证据缺失、断言失败或回合预算被拒绝，入口均返回非零。

所有选择共用一个 SQLite 回合账本。Codex hosted 和 orch 共享 40 个占位，在私有 supervisor 转发模型输入 RPC 前计入，steer 也占一格。agy 上限 12，三种无头运行时各上限 8，Claude 上限 4。Kimi 和 cube-chat 共享额度。agy 和无头重投也预占额度，原生回合另查。Claude 另在 PTY 层拦截同输入的重复模型 Enter。自动后台续跑归入原用户输入。

探针来源为 LIVE-SMOKE-1 任务卡指定的既有真机证据。Codex 和 orch 沿用原有的启动及事故探针，agy 合并 AGY2 的重投与长粘贴和 AGY3 的流式 Esc 与后台计时，Claude 沿用 CLAUDE4 的连续提交与 Esc，入口和账本统一管理证据。
