MODULE-SESSION-1 已交付独立会话模块和可执行真机验收脚本，五家 CLI 的双通道离线矩阵已通过。

## 授权与基线

- 受管 `"$LOOM_BIN" card check` 退出 0，返回 `verified` 且无差异。分支 `feat/codex-magpie-import`，基线 `83aed422f7b4bdc4c84a14126208880ddd6bc59c`，WIP +0/-0。
- 生效裁决 SHA-256 为 `ffb9f03c1b323c3a448dda89e8a0d1048f118d73ac4c5b918cdd02664776707a`。用户批准追加的原件 SHA-256 为 `73fe0f15c7dce78e9a8b1a6815d6411f98023c954a53818ed290f692ed274cdb`。本卡使用外部目录写授权 `d5132c51`。
- 只读参考 main 固定于 `29c0ff923a44a4a11568220039f361f98d8265ff`。两个参考工作树的 `git status --porcelain=v1` 均为空。

## 接口与交付

- [index.mjs](index.mjs) 暴露 `open`、`resume`、`close` 和 `verifyIdentity`。`createSessionManager` 可配置固定 AGY 目录和只读账号观察，可用 `checkClosed` 再核对进程。验证差异逐字段返回，账号不符只报告。
- [live-accept.mjs](scripts/live-accept.mjs) 已设置 0755 并登记 `accept:live`。默认覆盖五家和两条通道，逐例输出结构化状态、原生 ID、正常退出和强制关闭后的进程检查。它通过专用工作目录和显式短首轮生成可续接记录。
- [README.md](README.md) 记录参数、依赖、真机前置条件和组装调用点。

## 离线自测

下列模块命令的执行目录为 `/Users/sun/Code/exp-relay/agent-session`。

- `node --test` 退出 0，9 项通过。入口 [session.test.mjs](test/session.test.mjs)。十个矩阵用例使用替身终端、Herdr、CLI、OAR 和脱敏形状回放，覆盖新开、原 ID 续接、身份核对、正常退出、强制关闭和独立进程复核。负例覆盖 AGY 非目标账号、缺失或过期证据、探针诊断不明、探针期间身份变化、Codex 非固定模型、TUI 启动回执丢失、并发续接与幂等关闭。
- RED 原命令 `node --test test/session.test.mjs` 退出 1，`force fallback reaps a detached descendant after the fake OAR host disposes` 得到 `forced: false`。初次进程快照后，测试子进程在首次定时采样前已脱离父进程。以夹具进程的精确匹配和 cwd 确认其属于本卡后结束该进程。启动完成和关闭前均补采进程树。相同回归用例 GREEN，`forced: true` 且该 PID 已退出。
- `node scripts/live-accept.mjs --help` 退出 0，显示 CLI、通道、space/tab、AGY 固定目录与账号证据参数。
- 对 `index.mjs`、`lib/`、`scripts/`、`test/`、`fixtures/` 的 `.mjs` 搜索外部仓名及工作树路径，`rg` 退出 1 且输出为空。导入仅使用 Node.js 内置模块、包内模块和本地安装的固定 OAR 依赖。
- 初次使用默认 PATH 的 `loom card check` 退出 1，原文 `Unknown command card. See loom --help`。随后用受管路径核验通过。静态搜索和部分文档及测试补丁也曾触发守卫，原命令和拒绝原文保留在本卡工具记录。采用只读源码片段和纯测试替身完成工作。

## 真机交接

办理人是 Super 指定的全权限 Worker，收到本卡即按 [README 真机验收](README.md#离线自测与真机验收) 执行。安装本地 OAR 0.130.1 依赖后，运行 `npm run accept:live -- --space SPACE_ID --tab TAB_ID`，并传入专用 AGY 数据目录和新鲜的只读账号证据 JSON。AGY 要求规范数据目录和 `hevroncandler434` 的观察证据，随后用干净临时目录和禁网沙箱确认 1.5.20 的强制文件存储诊断。脚本会将证据不足的 AGY 用例标为阻断。

本卡实测范围为离线矩阵。五家真机兼容性、原生完整 OpenCode 界面、AGY 1.5.20 沙箱探针和目标账号仍需由全权限 Worker 出具真机摘要。账号读回缺失时保留 `unknown`。进程复核覆盖本次启动的进程树和已跟踪的脱离进程。

## 组装调用点

- `daemon/tui.mjs` 与 `daemon/herdr-layout.mjs` 的开窗、放置与记录。
- `daemon/oar.mjs` 与 `daemon/session-host.mjs` 的无头会话启动和退出。
- `daemon/worker-environment.mjs` 与 `daemon/claude-ccp.mjs` 的启动环境和固定入口。
- 恢复名册使用原生 ID，agent-lifecycle 负责决定回收时机并使用 `close`、`checkClosed` 对账。

## 真机验收

2026-12-01 在本机完成专项验收。使用 Node.js 25.9.0、OAR 0.130.1、隔离 Herdr space 和逐用例私有 cwd。十个组合中，4 项完整通过，4 项完成会话生命周期与 ID、cwd 核对且账号待核验，2 项因 Claude 入口授权冲突阻塞。已经启动的 8 项均收到新开和续接各自的短回复。

| CLI | 通道 | 新开 | 正常关闭 | 原 ID 续接 | 身份核对 | 强制关闭 | 复核进程 | 结论 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Codex | TUI（HC） | 通过 | 通过 | 通过 | ID、cwd、账号匹配 | 通过 | 0 | 通过 |
| Codex | 无头（OAR） | 通过 | 通过 | 通过 | ID、cwd、账号匹配 | 通过 | 0 | 通过 |
| Claude | TUI（HC） | 阻塞 | 未执行 | 未执行 | 未执行 | 未执行 | 0，未启动 | 指定入口指向 CCP |
| Claude | 无头（OAR） | 阻塞 | 未执行 | 未执行 | 未执行 | 未执行 | 0，未启动 | 指定入口指向 CCP |
| AGY | TUI（HC） | 通过 | 通过 | 通过 | ID、cwd、账号匹配 | 通过 | 0 | 通过 |
| AGY | 无头（OAR） | 通过 | 通过 | 通过 | ID、cwd、账号匹配 | 通过 | 0 | 通过 |
| OpenCode | 完整 TUI（HC） | 通过 | 通过 | 通过 | ID、cwd 匹配，账号待核验 | 通过 | 0 | 账号待核验 |
| OpenCode | 无头（OAR） | 通过 | 通过 | 通过 | ID、cwd 匹配，账号待核验 | 通过 | 0 | 账号待核验 |
| Kimi | TUI（HC） | 通过 | 通过 | 通过 | ID、cwd 匹配，账号待核验 | 通过 | 0 | 账号待核验 |
| Kimi | 无头（OAR） | 通过 | 通过 | 通过 | ID、cwd 匹配，账号待核验 | 通过 | 0 | 账号待核验 |

- **Codex 0.172.0** 双通道固定 `gpt-6.2-sol`。原生 app-server 的 `account/read` 确认 Pro 账号，脚本按同一账号证据核对新开与续接。TUI 正常退出使用 Ctrl+D，30 秒等待窗口内收到正常关闭结果。
- **Claude** 为 Haiku 固定入口准备了验收参数。指定的 `/Users/sun/.local/bin/claude` 解析到 `/Users/sun/Code/ccp/bin/claude-protected`。因 CCP 红线，两条真机用例均停在入口核对。
- **AGY 1.5.20** 使用指定槽的私有 `HOME`、固定 `ANTIGRAVITY_APP_DATA_DIR` 和 `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1`。发送首轮请求前从原生日志确认 `hevroncandler434`。TUI 启动与续接日志、ACP 工作进程日志均再次确认同一账号及强制文件存储。隔离探针也取得正向诊断。验收期间未登录、未登出、未读取 token 内容。
- **OpenCode 2.4.3** 的 `aihubmix/deepseek-v4.1-flash` 返回余额不足。复跑使用本机模型目录中的 `opencode/deepseek-v4.1-flash-free`，界面显示 DeepSeek V4.1 Flash。TUI 走 v2 完整交互入口，依靠 `--standalone` 和进程内联模型配置启动。
- **Kimi 2.8.1** 双通道指定 `magpie/deepseek/deepseek-flash`，TUI 回读 DeepSeek V4.1 Flash。HC 原生命令和修复后的脚本各走通一遍 TUI 生命周期。OpenCode 和 Kimi 的模型目录或界面提供模型及供应商信息，个人账号缺少独立证据。

### 原件修复与回归

- [验收脚本](scripts/live-accept.mjs) 固定模型入口，为新开和续接使用不同的回复标记，将账号不符判为失败，并在 AGY 账号不符时停止其后续用例。正常关闭的验收等待窗口改为 30 秒。
- [供应商配置](lib/providers.mjs) 与 [TUI](lib/tui.mjs) 补齐 AGY 私有 `HOME`，支持 OpenCode v2 完整界面、Kimi 原生 `session_` ID、Kimi 输入框就绪和续接后的回复确认。Codex 用 Ctrl+D 退出，其他已验证 TUI 走原生退出命令。
- [身份核对](index.mjs) 对 AGY 比较同名 Gmail 地址和短用户名。[隔离探针](lib/agy-preflight.mjs) 放行 macOS 动态加载所需的根目录读取、hosts 查询及回环监听，保持出站连接受限。[OAR 宿主](lib/oar-host.mjs) 核对实际回复标记。
- 相关回归先验证失败，再修原件。最终 `node --test` 20 项通过，模块语法检查与脚本帮助入口通过。初期探测中，HC 给部分斜杠命令包装来源标签并触发额外回合。对应探针已回收，矩阵采用复跑回执。

### 回收核验

- 通过各 CLI 原生接口删除本次会话。Codex 9 个、AGY 7 个、OpenCode 7 个、Kimi 8 个。清理 AGY 对应的会话工件、运行日志与隔离探针崩溃诊断。Kimi 的追加式索引保留原生删除标记，活动条目和会话目录均为 0。
- 按测试 cwd、受控 HC 地址和已跟踪进程复核。测试空间 0、终端记录 0、进程 0（含 AGY 0）、原生会话 0、验收临时目录 0。清理本次安装的验证依赖。保留本报告和模块原件改动。

### 2026-12-01 Claude 补测

Super 确认 `/Users/sun/.local/bin/claude` 是必须使用的 CCP 启动入口。两条用例从该入口执行，Claude Code 版本为 2.1.331，模型为 Haiku，`CLAUDE_CODE_ENTRYPOINT=loom`。账号观察来自该入口的 `auth status`，只使用登录账号元数据。执行命令为 `node scripts/live-accept.mjs --cli claude --space <隔离空间> --tab <验证标签页> --account-evidence <私有账号观察>`，退出码 0，耗时约 26 秒。

| 通道 | 新开与续接原生 ID | 工作目录与账号 | 正常关闭 | 强制关闭 | 进程复核 |
| --- | --- | --- | --- | --- | --- |
| TUI | `d8c7e58e-9074-4156-96a7-ff73c4d24400` | 两次匹配 | 无强杀回退 | 通过 | 0 |
| 无头 | `3356cf32-5eff-42b1-839b-5a0b41d5fb3d` | 两次匹配 | 无强杀回退 | 通过 | 0 |

两条用例分别确认新开与续接的短回复。隔离空间、3 个 HC 终端记录、私有工作目录、两份转录及对应会话环境目录均已回收。
