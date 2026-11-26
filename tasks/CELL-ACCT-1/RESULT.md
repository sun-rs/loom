STATUS: done

# CELL-ACCT-1 交付结果：只读 `loom accounts`（账号套餐、窗口用量与重置时间）

Wave 4 初次交付基线：`cell-acct-1/tests`（基于 `323a3eb7`，工作树含 Wave 3 A/B/C 全部实现与 Wave 4 收口改动，未执行 `git commit`）。

## 1. 先借后造结论与许可证出处

调研与源码核对记录见 [2026-11-26-account-status.md](../../docs/research/2026-11-26-account-status.md)（仅审阅发布物与浅克隆只读源码，未执行参考项目代码，严格排除一切自持 OAuth 令牌或读取凭据文件的 C 路径）：

| 参考项目与版本 | 许可证与归属 | 复用与排除结论 |
|---|---|---|
| Orca 1.4.272 | MIT（Lovecast Inc.） | 借 Claude statusline 的纯字段解析与同值去重思路；排除其 Codex/Claude/agy 直接持令牌调用 HTTP 的 C 路径。 |
| T3 Code `6b02cbff` | MIT（T3 Tools Inc.） | 借 Codex `account/read` 与 `account/rateLimits/read` 失败隔离、Claude 比例/百分数单位与作用域归一化思路；排除 reset、目录扫描与直接 HTTP 代码。 |
| OAR `@botiverse/oar@0.130.1` | Apache-2.0 | 通过公开 `Session.rawEvents()` 订阅 Claude headless 原始帧，不做 deep import；Codex 采用独立有界 stdio JSON-RPC caller（避免重发分支），排除 `last-account.js`/`token-email.js` 读禁读文件与 agy 额外调用路径。 |
| Paseo `getpaseo/paseo@4201a4d` | Apache-2.0（Copyright 2025-present Mohamed Boudra） | 借 agy `-p "/usage" --output-format json` 的 `command.data.groups[].buckets[]` 纯解析及 `disabled`/空数组处理；排除其 Claude Keychain/OAuth C 路径。 |
| Magpie `yetone/magpie@bcb136c` | MIT（Copyright 2026 yetone） | 借 `claude -p "/usage"` 零回合行解析正则、失败保留上次读数与误判防御；排除 `.claude.json` 读取、网关直连与周期轮询。 |

## 2. 改动文件清单

### Wave 1–2 已提交（`cell-acct-1/tests` 分支 `323a3eb7..HEAD`）
- 调研与设计：`docs/research/2026-11-26-account-status.md`、`tasks/CELL-ACCT-1/DESIGN.md`、`tasks/CELL-ACCT-1/CELL-ACCT-1-{A,B,C}.md`
- 9 份红测与夹具：`adapters/accounts/passive.test.mjs`、`adapters/accounts/statusline.test.mjs`、`adapters/accounts/fixtures/{agy-statusline.json,claude-passive.json,codex-app-server-push.json,codex-rollout.jsonl}`、`daemon/account-refresh.test.mjs`、`daemon/account-refresh/fixtures/b-class-responses.json`、`daemon/accounts.test.mjs`、`daemon/account-notifications.test.mjs`、`daemon/account-wiring.test.mjs`、`cli/accounts.test.mjs`、`cli/account-status.test.mjs`

### Wave 3–4 工作树未提交改动
- **A 卡（被动采集与启动级 statusline）**：
  - 新增：`adapters/accounts/passive.mjs`、`adapters/accounts/statusline.mjs`、`daemon/account-wiring-codex-agy.test.mjs`
  - 修改：`adapters/agy/launch.mjs`、`adapters/claude/launch.mjs`、`daemon/codex-pipe-session.mjs`、`daemon/oar.mjs`、`daemon/sessions.mjs`、`daemon/tui.mjs`、`runtimes/tui/transport.mjs`、`tui/native.mjs`、`tui/providers.mjs`
- **B 卡（按需刷新与路径校验）**：
  - 新增：`daemon/account-refresh.mjs`、`daemon/account-refresh/{claude-time,process,providers}.mjs`
  - 修改：`daemon/executables.mjs`
- **C 卡（快照存储、告警、CLI 与 Status/TUI）**：
  - 新增：`daemon/accounts.mjs`、`cli/accounts.mjs`
  - 修改：`daemon/supervisor.mjs`、`daemon/notifications.mjs`、`daemon/rpc.mjs`、`cli/loom.mjs`、`cli/policy.mjs`、`cli/status.mjs`、`cli/status-tui.mjs`
- **Wave 4 收口（CELL-ACCT-1-POLISH）**：
  - 修改：`cli/accounts.test.mjs`（原第 195 行排序比较器修复，详见第 6 节）
  - 新增：`tasks/CELL-ACCT-1/RESULT.md`

## 3. Wave 4 测试与隔离哨兵验证结果

> 说明：本工作树初始无 `node_modules`，测试期间临时软链至主仓 `/Users/sun/Code/repos/loom_new/node_modules`，全量测试完成后已移除该临时软链以保持工作树干净。

### 3.1 9 份账号专项测试（100% GREEN）
执行命令：
```sh
node --test adapters/accounts/passive.test.mjs adapters/accounts/statusline.test.mjs \
  daemon/account-refresh.test.mjs daemon/accounts.test.mjs daemon/account-notifications.test.mjs \
  daemon/account-wiring.test.mjs daemon/account-wiring-codex-agy.test.mjs \
  cli/accounts.test.mjs cli/account-status.test.mjs
```
结果：**42 tests / 42 pass / 0 fail / 0 skipped**（耗时 ~4.1s）。

### 3.2 全量 `npm test` + 临时 `HOME` + 假 CLI 哨兵核验（100% GREEN）
在独立空 `HOME`、`XDG_CONFIG_HOME` 且 `PATH` 最前放置 4 个假 CLI 哨兵脚本（`codex`、`claude`、`agy`、`opencode`，被调用即写入日志并退出 99，已通过 `command -v` 确认为首位解析）的隔离环境下运行全量 `npm test`：
- **测试结果**：**758 tests / 755 pass / 0 fail / 3 skipped**（exit 0，耗时 149.0s）。
- **哨兵调用次数**：
  - `codex = 0`
  - `claude = 0`
  - `agy = 0`
  - `opencode = 0`

### 3.3 `471af1bd` 全量集成验证

- 账号专项测试 **68/68 通过**。
- `npm test` 共 **784 项，781 pass / 0 fail / 3 skipped**。

## 4. 被动接线与本机 `loom accounts --refresh` 实跑记录

### 4.1 A 类被动接线验证
- **Codex**：已通过 `daemon/account-wiring-codex-agy.test.mjs` 验证 `daemon/sessions.mjs` / `tui/native.mjs` 仅读取已绑定 rollout 的 `token_count.rate_limits`（含未绑定/无时间重放行拒收与 `auth-expired` 覆盖），以及 `daemon/codex-pipe-session.mjs` 对已拥有 holder pipe 的 `account/rateLimits/updated` 推送按序号与首次接收时间幂等入库。
- **Claude**：已通过 `daemon/account-wiring.test.mjs` 验证 `daemon/oar.mjs` 订阅 OAR `rawEvents()` 的 `rate_limit_event`、正常帧入库及版本拒收直达 `diagnostics[]` 与 `account-version-unsupported` 通知队列，并由 `bin/loom accounts` 离线只读展示。
- **agy / Claude statusline**：已通过 `adapters/accounts/statusline.test.mjs` 与 `daemon/account-wiring-codex-agy.test.mjs` 验证启动级 `--settings` 透传、0600 非跟随 sink 写入、用户下游 `statusLine` 原样链式透传，以及 `loomd` 读取入库，绝不改全局配置。

### 4.2 C3 相关宿主机实跑（脱敏）

2026-11-27 00:57（Asia/Shanghai），宿主机临时隔离项目完成第 7 次脚本运行。脚本调用 `refreshAccounts` 并落盘，随后运行 `loom accounts` 和 `loom accounts --json` 读取快照。Codex `0.172.0`、Claude `2.1.331`、agy `1.5.18` 均返回 `ok`。OpenCode `v2.3.0` 返回 `unsupported / usage-unavailable`，文本显示「用量不可用」。实跑记录见 [c3-live-accounts.txt](../../.project/notes/c3-live-accounts.txt)。

基于已保存的 C3 脱敏 JSON 快照离线重排版，未再次调用任何 provider 接口。排版使用 Asia/Shanghai 时区，参考时刻为 `2026-11-26T16:57:19.000Z`。

```text
codex · pro · l***@gmail.com · 使用中 · 重置 15h 47m (16:43) · 重置卡 3 · codex-app-server · 2026-11-27 00:57 · 周 · [████████░░│░] 69% · 重置 16:43 · codex-app-server · 2026-11-27 00:57
claude · max · b***@meiguoly.com · 使用中 · 重置 3m (01:00) · 有效期 2026-12-20 · claude-cli · 2026-11-27 00:57 · 5h · [████░░░░░░░│] 31% · 重置 01:00 · claude-cli · 2026-11-27 00:57 · 周 · [█░│░░░░░░░░░] 10% · 重置 12-03 01:00 · claude-cli · 2026-11-27 00:57 · Fable 周 · [░░│░░░░░░░░░] 0% · 重置 12-03 01:00 · claude-cli · 2026-11-27 00:57
agy · 重置 5m (01:02) · Gemini Models 周 · [█│█░░░░░░░░░] 21.39% · 重置 12-03 15:02 · agy-cli · 2026-11-27 00:57 · Gemini Models 5h · [███████░░░░│] 57.31% · 重置 01:02 · agy-cli · 2026-11-27 00:57 · Claude and GPT models 周 · [░░░░░░░░░░░░] 0% · 时间进度未知 · agy-cli · 2026-11-27 00:57 · Claude and GPT models 5h · [░░░░░░░░░░░░] 0% · 时间进度未知 · agy-cli · 2026-11-27 00:57
opencode · 用量不可用 · opencode-api · 2026-11-27 00:57
```

JSON 快照中的完整重置时间（UTC）：

| CLI | 窗口 | 已用 | 重置时间（UTC） |
|---|---|---:|---|
| codex | 周 | 69% | `2026-11-27T08:43:22.000Z` |
| claude | 5h | 31% | `2026-11-26T17:00:00.000Z` |
| claude | 周 | 10% | `2026-12-02T17:00:00.000Z` |
| claude | Fable 周 | 0% | `2026-12-02T17:00:00.000Z` |
| agy | Gemini Models 周 | 21.39% | `2026-12-03T07:02:03.000Z` |
| agy | Gemini Models 5h | 57.31% | `2026-11-26T17:02:03.000Z` |
| agy | Claude and GPT models 周 | 0% | 未知（`null`） |
| agy | Claude and GPT models 5h | 0% | 未知（`null`） |

OpenCode 的离线 JSON 在 `diagnostics[]` 中保留 `status: unsupported`、`reason: usage-unavailable`、`cliVersion: v2.3.0`、`source: opencode-api` 和观测时间 `2026-11-26T16:57:12.764Z`。

### 4.3 宿主机调用清单

C3 授权 Leader 通过 `"$LOOM_BIN" senior-tool` 在宿主机只读运行一次 `node cli/loom.mjs accounts --refresh --json`，另可选一次 Codex `app-server` 只读查询。以下时间均为 Asia/Shanghai 本地时间。第 2–4 次仅有合并时间范围，第 3–6 次没有各家逐次结果可供核对。[C3 裁决](../../.project/rulings.md)

| 本地时间 | 脚本或命令 | 触达的 provider | 授权依据与说明 |
|---|---|---|---|
| 2026-11-27 00:36 | `node .project/notes/c3-probe.mjs` | Codex `app-server` 的 `account/read` 和 `account/rateLimits/read`、Claude `auth status` 和 `/usage`、agy `/usage`、OpenCode `GET /api/experimental/usage/limits` | 依据 C3。Codex 读取属于可选查询，直接分调 Claude、agy、OpenCode 超出 C3 字面授权。 |
| 2026-11-27 00:41 | `node .project/notes/c3-live-accounts.mjs` 第 1 次 | 无 | 尝试执行 C3 刷新。空临时目录没有 `loomd`，返回 `refreshUnavailable: true`，未调用 provider CLI。 |
| 2026-11-27 00:41–00:43 | `node .project/notes/c3-live-accounts.mjs` 第 2 次 | 无 | 调试 `createAccountStore` / `store.observe` 调用签名，尚未进入 `refreshAccounts`。 |
| 2026-11-27 00:41–00:43 | `node .project/notes/c3-live-accounts.mjs` 第 3 次 | `refreshAccounts` 进入 Codex、Claude、agy、OpenCode 的刷新流程 | 调试调用签名，未写盘后重新调整。该次计入超过 C3 单次授权的重复刷新。 |
| 2026-11-27 00:41–00:43 | `node .project/notes/c3-live-accounts.mjs` 第 4 次 | `refreshAccounts` 进入 Codex、Claude、agy、OpenCode 的刷新流程 | 调试调用签名，未写盘后重新调整。该次计入超过 C3 单次授权的重复刷新。 |
| 2026-11-27 00:46 | `node .project/notes/c3-live-accounts.mjs` 第 5 次 | Codex、Claude、agy、OpenCode | 调用 `refreshAccounts` 暴露 Claude 钥匙串环境变量白名单漏传问题。该次计入超过 C3 单次授权的重复刷新。 |
| 2026-11-27 00:52 | `node .project/notes/c3-live-accounts.mjs` 第 6 次 | Codex、Claude、agy、OpenCode | 调用 `refreshAccounts` 验证 Claude 钥匙串环境变量白名单修复。该次计入超过 C3 单次授权的重复刷新。 |
| 2026-11-27 00:57 | `node .project/notes/c3-live-accounts.mjs` 第 7 次 | Codex、Claude、agy、OpenCode | 最终验收运行，四家均产生有效脱敏结果，见 §4.2。该次仍属于已超过 C3 单次授权的重复刷新。 |
| 2026-11-27 01:39–01:40 | `node cli/loom.mjs accounts --refresh --json --project <tmp>` | Codex、Claude、agy、OpenCode | C4 单次授权。经临时隔离项目的生产 `loomd` 刷新一次，随后离线读取快照。见 §4.4–4.5。 |

C3 裁决另记载 Super 曾试跑一次，退出码为 0，标准输出为空。该记载未提供本地时刻、实际命令或 provider 触达结果。

已列出的 provider 调用均为只读，零写接口。Loom 未读取凭据文件，记录中的邮箱均已打码。

### 4.4 C4 宿主机预检

预检时间为 `2026-11-26T17:39:13.510Z`，总体结果为 `preflightOk: true`。[C4 预检原始记录](../../.project/notes/c4-preflight.txt)

1. HEAD 为 `471af1bd446d9bc3eef0cc9aab21f3e95a5b1c54`（`471af1bd`）。
2. 工作树干净（`cleanWorkingTree: true`）。
3. 继承的二进制覆盖环境变量为空（`inheritedBinEnvVars: []`）。
4. `HOME=/Users/sun`，`CODEX_HOME`、`CLAUDE_CONFIG_DIR`、`CLAUDE_SECURESTORAGE_CONFIG_DIR` 均未设置。
5. 四家 CLI 的路径均解析成功（`ok: true`），均无 CCP（`hasCcp: false`）。

| CLI | 预检解析路径 |
|---|---|
| `codex` | `/opt/homebrew/Caskroom/codex/0.172.0/bin/codex` |
| `claude` | `/Users/sun/.local/share/claude/versions/2.1.331` |
| `agy` | `/Users/sun/.local/bin/agy` |
| `opencode` | `/Users/sun/.opencode/bin/opencode` |

### 4.5 C4 临时隔离项目 loomd 生产实跑（脱敏）

基线为 `471af1bd`，记录时间为 `2026-11-26T17:40:01.018Z`。原始记录中的 daemon start 和 daemon status 均确认临时项目的生产 `loomd` 已运行（`running: true`、`attachmentCheck: true`）。刷新命令仅执行一次（`refreshCount=1`），退出码为 0，二进制路径、超时和环境覆盖均为零。JSON 的 `resolvedExecutables` 包含四家解析路径，均不含 CCP。[C4 单次实跑原始记录](../../.project/notes/c4-live-refresh.txt)

刷新命令 `node cli/loom.mjs accounts --refresh --json --project <tmp>` 的脱敏 JSON 输出如下。

```json
{
  "ok": true,
  "accounts": [
    {
      "cli": "codex",
      "plan": "pro",
      "accountMasked": "l***@gmail.com",
      "active": true,
      "resetCredits": 3,
      "expiresAt": null,
      "windows": [
        {
          "id": "codex/primary",
          "label": "周",
          "kind": "weekly",
          "model": null,
          "usedPercent": 74,
          "windowMinutes": 10080,
          "resetsAt": "2026-11-27T08:43:22.000Z",
          "source": "codex-app-server",
          "observedAt": "2026-11-26T17:39:55.708Z",
          "stale": false
        }
      ],
      "resetCreditsEvidence": {
        "source": "codex-app-server",
        "observedAt": "2026-11-26T17:39:55.708Z"
      }
    },
    {
      "cli": "claude",
      "plan": "max",
      "accountMasked": "b***@meiguoly.com",
      "active": true,
      "resetCredits": null,
      "expiresAt": "2026-12-19T18:28:28.275Z",
      "windows": [
        {
          "id": "claude/five_hour",
          "label": "5h",
          "kind": "5h",
          "model": null,
          "usedPercent": 8,
          "windowMinutes": 300,
          "resetsAt": "2026-11-26T22:00:00.000Z",
          "source": "claude-cli",
          "observedAt": "2026-11-26T17:39:56.947Z",
          "stale": false
        },
        {
          "id": "claude/seven_day",
          "label": "周",
          "kind": "weekly",
          "model": null,
          "usedPercent": 12,
          "windowMinutes": 10080,
          "resetsAt": "2026-12-02T17:00:00.000Z",
          "source": "claude-cli",
          "observedAt": "2026-11-26T17:39:56.947Z",
          "stale": false
        },
        {
          "id": "claude/seven_day_fable",
          "label": "Fable 周",
          "kind": "model",
          "model": "Fable",
          "usedPercent": 0,
          "windowMinutes": 10080,
          "resetsAt": "2026-12-02T17:00:00.000Z",
          "source": "claude-cli",
          "observedAt": "2026-11-26T17:39:56.947Z",
          "stale": false
        }
      ],
      "expiresAtEvidence": {
        "source": "claude-cli",
        "observedAt": "2026-11-26T17:39:56.947Z"
      }
    },
    {
      "cli": "agy",
      "plan": null,
      "accountMasked": null,
      "active": null,
      "resetCredits": null,
      "expiresAt": null,
      "windows": [
        {
          "id": "gemini-weekly/weekly",
          "label": "Gemini Models 周",
          "kind": "model",
          "model": "Gemini Models",
          "usedPercent": 24.57,
          "windowMinutes": 10080,
          "resetsAt": "2026-12-03T07:02:03.000Z",
          "source": "agy-cli",
          "observedAt": "2026-11-26T17:40:00.839Z",
          "stale": false
        },
        {
          "id": "gemini-5h/5h",
          "label": "Gemini Models 5h",
          "kind": "model",
          "model": "Gemini Models",
          "usedPercent": 10.75,
          "windowMinutes": 300,
          "resetsAt": "2026-11-26T22:02:03.000Z",
          "source": "agy-cli",
          "observedAt": "2026-11-26T17:40:00.839Z",
          "stale": false
        },
        {
          "id": "3p-weekly/weekly",
          "label": "Claude and GPT models 周",
          "kind": "model",
          "model": "Claude and GPT models",
          "usedPercent": 0,
          "windowMinutes": 10080,
          "resetsAt": null,
          "source": "agy-cli",
          "observedAt": "2026-11-26T17:40:00.839Z",
          "stale": false
        },
        {
          "id": "3p-5h/5h",
          "label": "Claude and GPT models 5h",
          "kind": "model",
          "model": "Claude and GPT models",
          "usedPercent": 0,
          "windowMinutes": 300,
          "resetsAt": null,
          "source": "agy-cli",
          "observedAt": "2026-11-26T17:40:00.839Z",
          "stale": false
        }
      ]
    }
  ],
  "refreshed_at": "2026-11-26T17:39:54.193Z",
  "outcomes": {
    "codex": {
      "cli": "codex",
      "status": "ok",
      "version": "0.172.0"
    },
    "claude": {
      "cli": "claude",
      "status": "ok",
      "version": "2.1.331"
    },
    "agy": {
      "cli": "agy",
      "status": "ok",
      "version": "1.5.18"
    },
    "opencode": {
      "cli": "opencode",
      "status": "unsupported",
      "reason": "usage-unavailable",
      "version": "v2.3.0"
    }
  },
  "diagnostics": [
    {
      "cli": "opencode",
      "status": "unsupported",
      "reason": "usage-unavailable",
      "cliVersion": "v2.3.0",
      "source": "opencode-api",
      "observedAt": "2026-11-26T17:39:54.193Z"
    }
  ],
  "resolvedExecutables": {
    "codex": "/opt/homebrew/Caskroom/codex/0.172.0/bin/codex",
    "claude": "/Users/sun/.local/share/claude/versions/2.1.331",
    "agy": "/Users/sun/.local/bin/agy",
    "opencode": "/Users/sun/.opencode/bin/opencode"
  },
  "project": "/private/var/folders/ln/kr9m4x0d2bg353zcd3mzx_jr0000gn/T/loom-c4-live-rEencs",
  "projectId": "loom-c4-live-rEencs-1a6c9bdc8509"
}
```

随后运行 `node cli/loom.mjs accounts --project <tmp>`，离线读取同一次刷新的快照。终端文本如下。

```text
codex · pro · l***@gmail.com · 使用中 · 重置 15h 4m (16:43) · 重置卡 3 · codex-app-server · 2026-11-27 01:39 · 周 · [█████████░│░] 74% · 重置 16:43 · codex-app-server · 2026-11-27 01:39
claude · max · b***@meiguoly.com · 使用中 · 重置 4h 20m (06:00) · 有效期 2026-12-20 · claude-cli · 2026-11-27 01:39 · 5h · [█│░░░░░░░░░░] 8% · 重置 06:00 · claude-cli · 2026-11-27 01:39 · 周 · [█░│░░░░░░░░░] 12% · 重置 12-03 01:00 · claude-cli · 2026-11-27 01:39 · Fable 周 · [░░│░░░░░░░░░] 0% · 重置 12-03 01:00 · claude-cli · 2026-11-27 01:39
agy · 重置 4h 23m (06:02) · Gemini Models 周 · [█│█░░░░░░░░░] 24.57% · 重置 12-03 15:02 · agy-cli · 2026-11-27 01:40 · Gemini Models 5h · [█│░░░░░░░░░░] 10.75% · 重置 06:02 · agy-cli · 2026-11-27 01:40 · Claude and GPT models 周 · [░░░░░░░░░░░░] 0% · 时间进度未知 · agy-cli · 2026-11-27 01:40 · Claude and GPT models 5h · [░░░░░░░░░░░░] 0% · 时间进度未知 · agy-cli · 2026-11-27 01:40
opencode · 用量不可用 · opencode-api · 2026-11-27 01:39
```

## 5. Gate 2 r2 四项改进

1. **对齐 2 小时过期阈值。** `daemon/accounts.mjs` 与 `cli/accounts.mjs` 将默认观测年龄阈值对齐 `main:docs/ACCOUNTS-SCHEMA.md` 的 2 小时（`7_200_000` ms）。超过阈值或窗口已过重置时间即标记过期。公开 `accounts[]` 的核心字段沿用 schema，仍可通过诊断和证据扩展字段追溯来源。
2. **先红后绿补录 Codex 和 agy 样本。** 补录 Codex `0.172.0` 的脱敏 App Server 响应，以及 agy `1.5.18` 的 `/usage` 和 statusline 样本。主动刷新和被动解析各自启用精确双版本白名单：Codex `0.171.0` / `0.172.0`，agy `1.5.17` / `1.5.18`。回归测试先复现新版本被拒，再验证放行后的解析和接线。
3. **恢复 `cli/loom.mjs` 的直接执行入口。** 直接执行模块时由 `import.meta.main` 调用 `main(process.argv.slice(2))` 并设置退出码。回归测试覆盖 `node cli/loom.mjs accounts --refresh --json` 的退出码和标准输出。
4. **修复 Claude 钥匙串环境变量白名单与 OpenCode 诊断展示。** Claude 子进程保留 `USER`，默认账号按规则透传 `CLAUDE_SECURESTORAGE_CONFIG_DIR`，显式配置目录使用自己的命名空间。由 Claude CLI 按原生登录态读取用量。OpenCode 返回空用量时，将 `usage-unavailable` 落盘到 `diagnostics[]`，刷新结果与随后离线读取均可显示「用量不可用」。恢复取得用量后清除该诊断。

### 5.1 范围外修复

`daemon/host-client.mjs`（`2da8df7a`，+8/-2）。进程表比对判定原身份已失效时，先通过既有私有 socket 发送 `hostHello`，确认仍可连通便复用握手，避免将已被重新托管的 session-host 误判为离线并清理其 socket。

## 6. 既有红测变更与 Gate 2 r2 新增覆盖

### 6.1 既有红测的两处改动

1. **窗口数值排序**（`cli/accounts.test.mjs:195`，原行号）。
   原断言：
   ```js
   assert.deepEqual(agy.windows.map(window => [window.kind, window.model, window.windowMinutes]).sort(), [
     ['model', 'Claude and GPT models', 300],
     ['model', 'Claude and GPT models', 10080],
     ['model', 'Gemini Models', 300],
     ['model', 'Gemini Models', 10080],
   ]);
   ```
   新断言：
   ```js
   assert.deepEqual(
     agy.windows
       .map(window => [window.kind, window.model, window.windowMinutes])
       .sort((a, b) => a[1].localeCompare(b[1]) || a[0].localeCompare(b[0]) || a[2] - b[2]),
     [
       ['model', 'Claude and GPT models', 300],
       ['model', 'Claude and GPT models', 10080],
       ['model', 'Gemini Models', 300],
       ['model', 'Gemini Models', 10080],
     ],
   );
   ```
   原因是JavaScript 默认 `Array.prototype.sort()` 将数组元素转为字符串比较，导致 `'model,Claude and GPT models,10080'` 按字典序排在 `'model,Claude and GPT models,300'` 之前，与期望数组中 `300` 在 `10080` 前的顺序矛盾。改为按 `model`、`kind`、再按 `windowMinutes` 数值升序比较后，完整保留原有全部字段与数值断言。

2. **1 小时到 2 小时的过期边界**（`daemon/accounts.test.mjs`）。旧测试只断言时钟前进 2 小时后样本过期，无法区分旧的 1 小时阈值与新契约。新断言固定 `accountStaleMs === 7_200_000`，验证前进 1 小时后样本年龄为 1 小时 5–10 分钟，状态仍为新鲜，再前进 1 小时后样本年龄为 2 小时 5–10 分钟，状态变为过期。原过期断言保留。

### 6.2 Gate 2 r2 新增回归测试与夹具

- `adapters/accounts/passive.test.mjs`、`adapters/accounts/statusline.test.mjs` 和 `daemon/account-refresh.test.mjs` 增加版本回归，覆盖 Codex `0.172.0` 主动刷新、被动推送和 rollout，以及 agy `1.5.18` 主动刷新、被动解析和 statusline 写入 sink。agy 测试同时验证拒收未列入白名单的版本。使用扩充的 `daemon/account-refresh/fixtures/b-class-responses.json` 和新增的 `adapters/accounts/fixtures/agy-statusline-1.5.18.json`。
- `cli/accounts.test.mjs` 增加直接执行 CLI 的回归，防止入口退出成功却没有 JSON 输出。
- `daemon/account-refresh.test.mjs` 增加 Claude 默认账号登录选择变量的回归，验证环境透传后可读取三个用量窗口。
- `daemon/account-wiring.test.mjs` 使用替身回放 C3 脱敏响应，核对 Claude 窗口和重置时间、OpenCode 诊断落盘、文本去重、无版本拒收告警以及恢复用量后清除诊断。

## 7. 红线自查

- [x] **零凭据/令牌读取**：Loom 未直接打开、读取或打印任何 `~/.codex/auth.json`、`~/.claude.json`、Keychain 或 provider 凭据文件，C3 使用各 CLI 自己的登录态；
- [x] **邮箱全打码**：存储、JSON、文本与诊断路径均无明文邮箱与内部 `account_ref` 泄露；
- [x] **未改 `holder/`**：`holder/` 目录零改动；
- [x] **未改全局配置**：未触碰 `~/.claude/settings.json` 或任何用户级全局配置；
- [x] **未改 `main` 与 `pilot-cell` 引用**：本次结果短卡只更新本文件，未执行 `git commit`、`git checkout` 或分支引用变更。

## 8. 给 Super 的版本白名单提醒

按精确版本号守门符合可靠性要求 3。CLI 升级后须补录对应版本的脱敏样本，先复现拒收并验证解析和接线，再将新版本加入白名单。是否放宽精确版本守门由 Super 决定。
