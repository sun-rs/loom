# agent-session

独立 ESM 包。用原生会话 ID 打开、续接和关闭 Codex、Claude、AGY、OpenCode、Kimi 会话，并核对账号和工作目录。TUI 由 Herdr Core 托管，无头使用本地 `@botiverse/oar@0.130.1`。

## API

```js
import { createSessionManager } from './index.mjs';

const sessions = createSessionManager({ observeAccount: readPublicAccountObservation });
const first = await sessions.open({
  cli: 'codex', model: 'gpt-6.2-sol', channel: 'tui',
  space: spaceId, tab: tabId, cwd: workspace,
  initialPrompt: 'Reply with READY only.',
});
await sessions.close(first, { mode: 'graceful' });
const next = await sessions.resume(first);
const identity = await sessions.verifyIdentity(next);
await sessions.close(next, { mode: 'force' });
const processCheck = await sessions.checkClosed(next);
```

| 方法 | 输入与返回 |
| --- | --- |
| `open(options)` | 必传 `cli`、绝对 `cwd`。`channel` 默认 `tui` 并需要 `space` ID，`tab` 可选。可传 `model`、`expectedAccount` 和一次显式 `initialPrompt`。 |
| `resume(record, overrides)` | 按原生 ID 和 cwd 重新启动。可覆盖 `channel`、`space`、`tab` 和 `initialPrompt`。先关闭上一实例。跨进程续接时使用持久化记录，并由调用方核实前一次会话已退出。 |
| `verifyIdentity(record, expected)` | `expected` 可指定本次比较基准 `sessionId`、`cwd`、`account`。`checks` 逐项返回 `match`、`mismatch` 或 `unknown`。账号差异仅报告，`ok` 取决于 ID 和 cwd。 |
| `close(record, { mode })` | `graceful` 请求正常退出，超时会回收本次启动的进程。 `force` 执行后端终止与进程清理。返回 `{ closed, mode, forced, remainingPids }`，同一记录可重试或幂等关闭。 |
| `checkClosed(record)` | 再核对已关闭记录的运行状态和已跟踪进程，返回 `{ ok, remainingPids }`。 |

统一记录含 `{ cli, model, sessionId, cwd, account, accountSource, expectedAccount, channel, launchId, hcAddress | oarId }`。TUI 附带放置 ID，AGY 附带固定目录。账号未知时 `account` 为 `null`。调用方可以通过 `observeAccount({cli,channel,cwd,sessionId,agyDataDir})` 提供与本次启动绑定的账号元数据。四个核心方法也直接从 `index.mjs` 导出。默认 manager 通过 `AGENT_SESSION_AGY_DATA_DIR` 接收 AGY 目录。可在工厂中设置 `stateDir`、`agyDataDir`、`startupTimeout` 和 `closeTimeout`。

## 通道与启动参数

- **Codex** 固定 `--model gpt-6.2-sol`。TUI 注入临时 SessionStart 观察，也可在首轮前用 `/status` 找原生 ID。续接用 `resume <id>`，空输入框用 Ctrl+D 正常退出。无头走 OAR app-server，设 `approval_policy="never"` 和工作区沙箱，校验模型回读。
- **Claude** 双通道固定使用 [受保护入口](lib/providers.mjs) 与 Loom entrypoint。TUI 传 `--session-id` 或 `--resume`，从原生转录核对，正常退出用 `/exit`。无头走 OAR stream-json 并禁用交互权限提示。
- **AGY** TUI 以 `--conversation <id>` 续接，按次注入 `statusLine`，显示 `agent_state` 和 `task_count`，正常退出用 `/quit`。无头走 OAR Antigravity ACP，每会话隔离并免审批。状态栏配置适用于 TUI。
- **OpenCode** TUI 优先使用帮助声明的 `--full` 或 `tui`。OpenCode v2 使用原生完整界面的 `--standalone` 入口，通过进程内联配置指定模型。续接用 `--session <id>`，退出用 `/exit`。无头走 OAR OpenCode ACP，隔离放置并免审批。
- **Kimi** TUI 用 `--session <id>` 续接并核对同 cwd 的原生列表，正常退出用 `/exit`。无头走 OAR Kimi KAP，隔离放置并免审批。

Herdr 的 space/tab 列表确认 TUI 实际放置。部分 CLI 版本在首次交互后才提供可核对的 ID 或转录，此时由调用方传 `initialPrompt`。回收以 PID、启动时间、执行文件和进程组约束本次启动的进程树与已观察到的脱离子进程。

两个 AGY 通道共用固定、已存在的绝对 `agyDataDir`，通过 `ANTIGRAVITY_APP_DATA_DIR` 传递。`GEMINI_HOME` 为该目录的父级，标准 `.gemini/antigravity-cli` 布局的 `HOME` 为该账号槽的私有主目录。首次打开前，在临时 HOME 和 app-data 中检查 1.5.20 版本及 `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1` 的正向诊断。macOS 沙箱仅放行 CLI 所需的本地回环监听，禁止出站连接并限制外部文件内容和系统服务访问。缺少正向诊断时返回 `agy-file-storage-unconfirmed`。

## 离线自测与真机验收

需要 Node.js 24 或更新版本。离线测试直接运行 `node --test`。npm update-notifier 已在包内禁用。全权限 Worker 在此目录安装固定 OAR 依赖：

```sh
npm install --omit=optional --ignore-scripts --no-audit --no-fund
```

获准验收的 Worker 准备专用 Herdr space、可选 tab 和已授权的各家登录态。账号证据是可信观察者输出的只读身份元数据 JSON，包含各家 `account` 和 ISO 8601 `observedAt`。观察时间离读取不超过五分钟。AGY 的 `dataDir` 必须是和 `--agy-data-dir` 一致的规范绝对路径，账号必须对应 `hevroncandler434`。验收期间可由可信观察者刷新同一证据文件。

```json
{
  "agy": {
    "account": "hevroncandler434",
    "dataDir": "/absolute/approved/antigravity-cli",
    "observedAt": "2026-12-01T05:20:00.000Z"
  },
  "codex": { "account": "observed-account", "observedAt": "2026-12-01T05:20:00.000Z" }
}
```

```sh
npm run accept:live -- --space SPACE_ID --tab TAB_ID --agy-data-dir /absolute/approved/antigravity-cli --account-evidence /absolute/account-identities.json
```

脚本也可直接执行。默认跑五家和两条通道。用 `--cli codex,claude,agy,opencode,kimi` 指定范围，用 `--channel tui` 或 `--channel headless` 限定通道。真机验收固定 Codex 为 `gpt-6.2-sol`、Claude 为 `haiku`。DeepSeek V4.1 Flash 的默认入口是 OpenCode 的 `magpie/deepseek/deepseek-flash` 和 Kimi 的 `magpie/deepseek/deepseek-flash`，可用 `--opencode-model`、`--kimi-model` 指定本机配置的入口。若确认私有验收 cwd 可受信任，可为 Kimi 验收进程显式设置 `KIMI_CODE_TRUST_WORKSPACE=1`。

每个用例采用私有 cwd，执行新开、正常退出、原 ID 续接、身份核对、强制结束、再次核对进程。新开和续接各验证独立的短回复。验收给原生退出最多 30 秒完成。AGY 在存储探针前及每次新开和续接前核对账号，前置条件不成立即报告 `blocked`。AGY 的 Gmail 完整地址和同名短用户名按同一身份比较。若证据显示 AGY 账号不符，停止其后续用例。

标准输出含 `schemaVersion`、逐用例步骤和身份比较状态，省略账号值、读屏原文和供应商诊断原文。退出码 0 表示矩阵通过，1 表示包含阻断、未知身份、清理或其他验收失败，2 表示参数或执行环境错误。已观测到的账号差异在用例结束后报告；若清理未获确认，摘要保留 `evidenceDir`。

## Loom 后续组装调用点

参考版本为 `29c0ff923a44a4a11568220039f361f98d8265ff`。

- `daemon/tui.mjs` 的 `openTui` 及 `daemon/herdr-layout.mjs` 的放置。宿主给出 space、tab、cwd 与模型，保存模块返回的原生记录。
- `daemon/oar.mjs` 的 `openOar` 和 `daemon/session-host.mjs` 的启动与退出。使用无头 `open`、`resume`、`close`，由组装层连接状态与投递。
- `daemon/worker-environment.mjs` 的 AGY 和 Codex 环境及 `daemon/claude-ccp.mjs` 的 Claude 启动约束。组装层提供固定账号目录和可信账号观察。
- 恢复名册及 agent-lifecycle 的冷恢复和回收。按保存的 ID 续接，关闭后用 `checkClosed` 对账。
