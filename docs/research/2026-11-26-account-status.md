# 账号状态与额度：各 CLI 的来源（2026-11-26，只读调研，未打开任何凭据）

版本：Claude Code 2.1.331、codex-cli 0.171.0、agy 1.5.17、OpenCode 2.3.0。来源分级：A=CLI 已写出的数据（零成本）；B=官方命令/接口（无模型回合，令牌由 CLI 自己持有）；C=需要令牌（只记录，不做）。

| CLI | A 被动 | B 按需 | 缺口 |
|---|---|---|---|
| Codex | rollout `token_count.payload.rate_limits`：`limit_id`、primary/secondary{`used_percent`,`window_minutes`,`resets_at`}、credits、`plan_type`、`rate_limit_reached_type`；每次模型响应都有。本机样本：pro，周窗口（10080 分钟）已用 58%，5 小时窗口为 null | app-server `account/read`、`account/rateLimits/read`（含 `rateLimitsByLimitId`）、`account/usage/read`；推送 `account/rateLimits/updated`。勿调 `account/rateLimitResetCredit/consume`（改变账号状态） | 当前账号无 5 小时窗口 |
| Claude Code | statusline stdin `rate_limits.five_hour/seven_day{used_percentage,resets_at}`；headless stream-json `rate_limit_event`（status、resetsAt、rateLimitType 含 seven_day_opus/sonnet、utilization）；被拒时 transcript `rate_limit_info` | `claude -p "/usage" --no-session-persistence --output-format json`（支持非交互，实探证实 `num_turns:0`、`duration_api_ms:0`、`total_cost_usd:0`、`local_command:"usage"`，无模型回合）；`claude auth status --json`（账号/订阅，邮箱需打码） | 被动来源没有按模型的周额度；`~/.claude/settings.json` 的 statusLine 已被 Orca 占用，loom 只能在自己启动的会话里用启动级 `--settings` 套一层透传 |
| agy | 自定义 statusline 载荷 `quota/quotas[]{display_name,used_percentage,reset_time}`、`plan_tier`；`[quota]` 低额度警告、429/RESOURCE_EXHAUSTED | `agy -p "/usage" --output-format json`（实探证实 `status:"SUCCESS"`、`num_turns:0`、`usage.total_tokens:0`，返回 `command.data.groups[].buckets[]` 含 `id/name/window/remaining_fraction/reset_time`） | 无本地额度文件，需 statusline 包装；未使用池（`remaining_fraction:1`）的 `reset_time` 为 `1970-01-01T00:00:00Z` 须归一化为 `null` |
| OpenCode | `session.status` retry 事件、`RateLimitError`/`QuotaExhaustedError`/`ExpiredKey`（仅事后） | 本地 server `GET /api/experimental/usage/limits`（含 `--standalone api GET /api/experimental/usage/limits`）：仅 OpenCode Go/Console 的 rolling/weekly/monthly；未登录 Go/Console 时返回 `{"location":...,"data":null}` | 上游是 Claude/Codex 登录时只有错误里的 retry-after |

loom 现状：只有事后识别（屏幕/失败字符串 → `quota-wait`、`auth-expired`，OAR `rate_limited` → stuck/rate-limit），没有读取上述任何额度字段。

**建议（CELL-ACCT-1）**：①被动快照，零额外请求：loomd 已在读的记录里提取 Codex `rate_limits`、Claude `rate_limit_event`/`rate_limit_info`、loom 启动会话的 statusline 透传（Claude、agy），按 (cli, 账号, plan, limit/bucket) 存最近值和观测时间；②`loom accounts --refresh` 才按需调 B 类（Codex app-server、`claude -p /usage` + `claude auth status --json`、`agy -p /usage`、OpenCode usage/limits），不轮询；③显示打码账号、套餐、各窗口已用比例、重置时间、数据新鲜度；旧快照不得覆盖实时的 `quota-wait`/`auth-expired`。

## Wave 1–2 · 先借后造

A 是已有会话输出（含已经打开的 app-server 推送），B 是 CLI 持有凭据的一次性只读查询，C 是宿主自行读取或持有凭据的路线。用量读取为 B 且旁路访问禁读文件的混合实现，也不能作为整体调用。以下只查发布物与浅克隆只读源码，未执行任何参考项目代码。

| 项目及许可证 | CLI、来源和字段 | 复用结论 |
|---|---|---|
| Orca 1.4.272，随包 `LICENSE` 为 MIT（Lovecast Inc.） | Codex B：`out/main/index.js` 含 app-server 初始化和 `account/rateLimits/read`，取主/次窗口、百分比、重置和套餐；同 bundle 另有直接访问 Codex 用量接口的 C 分支。Claude A：`out/shared/agent-usage/rate-limits/claude-statusline-rate-limits.js` 提取五小时/周的 `used_percentage`（另容忍 0–100 的 `utilization`）、数字或字符串 `resets_at`、会话 ID；headless 限额事件用于拒绝识别。Claude C：宿主 OAuth usage 路径取窗口及附加额度。agy/Antigravity C：宿主携 bearer 调 `retrieveUserQuota`，把 `modelId`、`remainingFraction`、`resetTime` 归一化为已用比例、窗口及重置。 | 借 Claude statusline 的纯字段解析和同值去重思路。若移植代码，随分发保留 MIT 版权与许可。Codex 采用更明确的 OAR/原生 RPC 方案；避开所有直接 HTTP 回退。 |
| T3 Code `6b02cbff`，MIT（T3 Tools Inc.） | Codex B：`apps/server/src/provider/CodexProvider.ts` 初始化后读 `account/read`、`account/rateLimits/read`；账号响应与额度失败独立，额度取 `rateLimits`、`rateLimitsByLimitId`、套餐、账号 ID 和 reset credits。Claude A/B：`ClaudeAdapterV2.ts` 消费 `rate_limit_event`，`ClaudeProvider.ts` / `claudeUsageLimits.ts` 归一化 SDK `get_usage` 的五小时、周、模型范围和 extra usage；事件 utilization 是比例，控制响应是百分数。Claude reset 模块与 agy `antigravityUsageLimits.ts` 自持令牌访问后端为 C；agy 取模型额度的剩余比例、重置和周期。 | 借 Codex 失败隔离和 Claude 的单位/作用域处理。移植纯代码时保留 MIT 版权与许可。跳过 reset、目录扫描、凭据和 HTTP 代码。 |
| OAR `@botiverse/oar@0.130.1`，Apache-2.0 | Codex B：`@botiverse/oar/runtimes/codex` 的 runtime `accountUsage(installation, options)` 从绝对可执行文件起 app-server，依次做 `account/read` 和 `account/rateLimits/read`，投影 email、plan、window ID、durationMs、usedRatio、resetsAt、scope、credits 和 reset 元数据。Claude B 查询链用安全模式的 stream-json `initialize` / `get_usage`，输出同契约的窗口、套餐及账号，但 `last-account.js` 会读禁读的 `.claude.json` 补套餐或记忆账号。agy 的额度命令本身为 B；`accountUsage` 还做 `models`、账号探测及可能的 `/credits`，`token-email.js` 在适用环境读 OAuth 文件，亦不符合一次调用的约束。OpenCode runtime 未公开 `accountUsage`。A：`Session.rawEvents()` / `records()` 是公开原始流入口，Claude 常规投影只保留限额拒绝重置时间，未提供完整快照。 | 优先验证并直接用 Codex public runtime 或独立有界 stdio caller（避免 `excludeResetCreditDetails` 重发分支）。Claude / agy 只能借纯投影或原生控制协议；不做 deep import。可移植合规纯代码并保留 Apache-2.0 许可、归属与适用的 NOTICE。 |
| Paseo `getpaseo/paseo`（Wave 2 浅克隆实核 `4201a4d`），Apache-2.0（Copyright 2025-present Mohamed Boudra） | agy B：`plugins/antigravity-provider/server/usage.ts` 通过已解析可执行路径运行 `agy -p /usage --output-format json`，以 zod 校验 `status:"SUCCESS"` 与 `command.name:"usage"`，遍历 `command.data.groups[].buckets[]` 读取 `id/name/window/remaining_fraction/reset_time/disabled`，以 `(1 - remaining_fraction) * 100` 归一化已用百分比（`5h`→300m、`weekly`→10080m）。Claude C：`plugins/claude-usage-source/server/usage.ts` 直接读 Keychain（`Claude Code-credentials`）及 oauthAccessToken 调 Anthropic OAuth usage HTTP 接口（解析 `five_hour`/`seven_day`/`seven_day_opus`/`limits[]`）。OpenCode 无独立 B 类额度实现。 | 借 Paseo agy 的 `groups[].buckets[]` 纯解析与 disabled/空数组处理（保留 Apache-2.0 归属）；绝对不借其 Claude Keychain/OAuth C 路径。 |
| Magpie `yetone/magpie`（Wave 2 浅克隆实核 `bcb136c`），MIT（Copyright 2026 yetone） | Claude B：`internal/provider/claude_usage_cli.go` 运行 `claude -p /usage`（零模型回合）并用正则 `^Current (session\|week(?: \(([^)]+)\))?):\s*([0-9.]+)% used(?:\s*·\s*resets (.+))?$` 解析各窗口百分比与带时区重置时间（同时把 `claudeUsageBased` 读 `.claude.json` 的逻辑标为 C 排除）。`internal/provider/subscription_usage.go` 定义统一 `QuotaWindow`（`Name/Used/ResetsAt/Pool/Family/Credits`）与失败时保留上次读数策略。Codex/Antigravity/其他订阅由网关直连后端或代理响应采集（C）。OpenCode 仅作接入网关的 agent，无独立原生额度采集。 | 借 Magpie 的 `claude -p "/usage"` 行解析正则、失败保留上次读数及 `"temporarily unavailable"` / `"(not your usage limit)"` 误判防御（保留 MIT 归属）；排除 `.claude.json` 读取、网关直连与周期轮询。 |

Wave 2 已在临时隔离目录浅克隆 `getpaseo/paseo@4201a4d` 与 `yetone/magpie@bcb136c` 完成源码与 `LICENSE` 实核（未执行任何代码），核对完毕后已删除临时目录。

## Wave 1–2 · B 类一次性只读实探

2026-11-26，使用本机绝对可执行路径，各执行一次、零轮询、未调用任何写接口、未读取任何凭据文件，所有邮箱均在输出前打码。

| CLI 与绝对路径 | 版本 | Wave 2 实探命令与结论 |
|---|---|---|
| Codex `/opt/homebrew/bin/codex` | `codex-cli 0.171.0` | Wave 1 在独立空临时 `CODEX_HOME` 下实证 `app-server` 握手 `initialize`/`initialized` + 单次 `account/read`（`refreshToken:false`）+ `account/rateLimits/read` 返回乱序 JSON-RPC 响应（未登录时 `account:null`、`-32600`）。Wave 2 在当前受管沙箱下以真实 `HOME` 启动 `app-server` 因沙箱禁止写入 `~/.codex` 报 `Operation not permitted (os error 1)` 退出 1；待无沙箱写入限制的宿主机验收阶段补录一次真实已登录样本。 |
| Claude `/Users/sun/.local/share/claude/versions/2.1.331` | `2.1.331` | **已登录实探成功**：① `auth status --json` 退出 0，返回 `loggedIn:true`、`authMethod:"claude.ai"`、`email:"b***@meiguoly.com"`、`subscriptionType:"max"`、`planTier:"max_5x"`、`loginExpiresAt`。② `-p "/usage" --no-session-persistence --output-format json` 退出 0，**实证零模型回合**：`is_error:false`、`num_turns:0`、`duration_api_ms:0`、`total_cost_usd:0`、`usage` 全 0、`local_command:"usage"`；`result` 含 `Current session: 10% used · resets Nov 26 at 12pm (America/New_York)`、`Current week (all models): 8% used · resets Dec 2 at 12pm (America/New_York)`、`Current week (Fable): 0% used · resets Dec 2 at 12pm (America/New_York)`。 |
| agy `/Users/sun/.local/bin/agy` | `1.5.17` | **已登录实探成功**：`-p "/usage" --output-format json` 退出 0，**实证零模型回合**：`status:"SUCCESS"`、`num_turns:0`、`duration_seconds:0`、`usage.total_tokens:0`、`command.name:"usage"`。返回 `command.data.groups[]` 两个共享池：`Gemini Models`（`gemini-weekly` 剩余 `0.8643`、`gemini-5h` 剩余 `0.7437`，均带 UTC ISO `reset_time`）和 `Claude and GPT models`（`3p-weekly` 与 `3p-5h` 剩余 `1`，`reset_time` 为 `"1970-01-01T00:00:00Z"`）。 |
| OpenCode `/opt/homebrew/bin/opencode` | `v2.3.0` | **只读实探成功**：`--standalone api GET /api/experimental/usage/limits` 退出 0，返回 `{"location":{"directory":"..."},"data":null}`（本机未登录 OpenCode Go/Console，明确无额度数据，可安全映射为 `not-signed-in`/`unsupported`）。 |

### 脱敏实探样本摘录

Claude `auth status --json`（2.1.331，邮箱已打码）：

```json
{
  "loggedIn": true,
  "authMethod": "claude.ai",
  "apiProvider": "firstParty",
  "email": "b***@meiguoly.com",
  "subscriptionType": "max",
  "planTier": "max_5x",
  "loginExpiresAt": "2026-12-19T18:28:28.275Z"
}
```

Claude `-p "/usage" --no-session-persistence --output-format json`（2.1.331，关键字段）：

```json
{
  "type": "result",
  "subtype": "success",
  "is_error": false,
  "local_command": "usage",
  "num_turns": 0,
  "duration_api_ms": 0,
  "total_cost_usd": 0,
  "result": "You are currently using your subscription to power your Claude Code usage\n\nCurrent session: 10% used · resets Nov 26 at 12pm (America/New_York)\nCurrent week (all models): 8% used · resets Dec 2 at 12pm (America/New_York)\nCurrent week (Fable): 0% used · resets Dec 2 at 12pm (America/New_York)\n..."
}
```

agy `-p "/usage" --output-format json`（1.5.17，关键字段）：

```json
{
  "status": "SUCCESS",
  "duration_seconds": 0,
  "num_turns": 0,
  "usage": { "input_tokens": 0, "output_tokens": 0, "thinking_tokens": 0, "cache_read_tokens": 0, "total_tokens": 0 },
  "command": {
    "name": "usage",
    "data": {
      "groups": [
        {
          "name": "Gemini Models",
          "buckets": [
            { "id": "gemini-weekly", "name": "Weekly Limit Remaining", "window": "weekly", "remaining_fraction": 0.8642972111701965, "reset_time": "2026-12-03T07:02:03Z" },
            { "id": "gemini-5h", "name": "Five Hour Limit Remaining", "window": "5h", "remaining_fraction": 0.7436690330505371, "reset_time": "2026-11-26T17:02:03Z" }
          ]
        },
        {
          "name": "Claude and GPT models",
          "buckets": [
            { "id": "3p-weekly", "name": "Weekly Limit Remaining", "window": "weekly", "remaining_fraction": 1, "reset_time": "1970-01-01T00:00:00Z" },
            { "id": "3p-5h", "name": "Five Hour Limit Remaining", "window": "5h", "remaining_fraction": 1, "reset_time": "1970-01-01T00:00:00Z" }
          ]
        }
      ]
    }
  }
}
```

OpenCode `--standalone api GET /api/experimental/usage/limits`（v2.3.0）：

```json
{"location":{"directory":"[workspace]"},"data":null}
```

Codex `app-server` 未登录实录（Wave 1，0.171.0）：

```jsonl
{"id":2,"error":{"code":-32600,"message":"codex account authentication required to read rate limits"}}
{"id":1,"result":{"account":null,"requiresOpenaiAuth":true}}
```
