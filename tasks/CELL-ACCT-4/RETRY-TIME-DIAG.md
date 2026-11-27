# Claude 限额重试时间误记为 `2026-11-27T21:00:00.000Z` 根因排查与修复报告（ACCT-4J-CLAUDE-RETRY-DIAG）

## 结论摘要

- **结论**：**本仓代码解析缺陷（解析错），并非误取周窗口**。
- **真实限额窗口**：Claude 报告的是 **5 小时窗口**（`You've hit your 5-hour limit · resets 4pm (Asia/Shanghai)`），正确 UTC 重置时间为 **`2026-11-27T08:00:00.000Z`**（北京时间 16:00），Auditor 也确实在 `2026-11-27T08:01:20.014Z` 收到 `"Your claude.ai usage limit has reset. Continue the task..."` 自动恢复。
- **为何被算成 `2026-11-27T21:00:00.000Z`**：两处联动缺陷导致显式时区 `(Asia/Shanghai)` 丢失，只剩裸时间 `4pm`，随后按宿主机默认时区 `America/New_York`（EST，UTC-5）折算：`16:00 - (-05:00) = 21:00 UTC`（北京时间次日 05:00）。

## 原始离线日志样本（纯只读）

1. **`/Users/sun/Code/loom-pilot-cell/.project/loomd/notifications.json`**（触发通知）：
   - `id`: `loom-e515e5fa-f785-4409-9203-2e47e1dbaab4:liveness:quota-wait:1795760809730`
   - `at`: `1795760809859`（`2026-11-27T06:26:49.859Z`），事件 `since`: `1795760809730`（`2026-11-27T06:26:49.730Z`）
   - `text`: `auditor loom-e515e5fa-f785-4409-9203-2e47e1dbaab4 · quota-wait · CLI reported a rate or usage limit · retry 2026-11-27T21:00:00.000Z`

2. **`/Users/sun/Code/loom-pilot-cell/.project/relay/events/loom-e515e5fa-f785-4409-9203-2e47e1dbaab4.jsonl` 第 646 行**（Claude `StopFailure` hook 原始载荷）：
   ```json
   {
     "receivedAt": 1795760809730,
     "hook_event_name": "StopFailure",
     "session_id": "dd8f3c43-2781-4f75-8c80-7a259c3d3137",
     "last_assistant_message": "You've hit your 5-hour limit · resets 4pm (Asia/Shanghai)",
     "error": "rate_limit"
   }
   ```
   紧接着在 `receivedAt: 1795766480014`（`2026-11-27T08:01:20.014Z`，即 `08:00Z` 后 80 秒）记录了自动续跑：
   `"prompt": "Your claude.ai usage limit has reset. Continue the task..."`

3. **`/Users/sun/Code/loom-pilot-cell/.project/pty/pty-kXUohC/events-0000000000000024`**（offset `81404`–`81838`，Auditor 终端同屏多行限额提示）：
   ```text
     ⎿  You've hit your 5-hour limit · resets 4pm (Asia/Shanghai)
   ⏺ Usage limit reached · set to continue automatically at 4pm
   ────────────────────────────────────────────────────────────
   ❯ 
     ⚠ Usage limit reached · limit resets 4pm
       Continuing automatically at 4pm · Esc to cancel · /usage-credits to continue now
   ```

## 精确源码根因（文件与行号）

1. **[`watch/liveness.mjs`](file:///Users/sun/Code/loom-pilot-cell/.worktrees/acct-4h/watch/liveness.mjs#L24-L28)（`failureOf` 未读取 `StopFailure.last_assistant_message`）**：
   - 修复前第 26 行仅检查 `row.error_details ?? row.message?.content?.find?.(part => part.type === 'text')?.text`，遗漏了 Claude `StopFailure` hook 实际承载提示文本的字段 `row.last_assistant_message`。
   - 导致第 85–87 行 `nativeFailure.retryAt` 传入 `"quota "`，解析得 `null`，进而由第 177–178 行回退到 `screenFailure.retryAt`。

2. **[`watch/reset.mjs`](file:///Users/sun/Code/loom-pilot-cell/.worktrees/acct-4h/watch/reset.mjs#L42-L73)（`parseResetAt` 仅取最后一条命中 `rateMessage` 的行，丢弃上方显式时区）**：
   - 修复前第 44 行使用 `rows.findLastIndex(line => rateMessage.test(line))`，在同屏存在 3 条限额提示时，只选中最底部横幅 `⚠ Usage limit reached · limit resets 4pm`（该行无时区后缀），完全忽略上方同一事件的 `You've hit your 5-hour limit · resets 4pm (Asia/Shanghai)`。
   - `clockTime("4pm", 1795760809730)` 在 `timeZone === undefined` 时落入宿主机 `America/New_York`（UTC-5），将 `4pm` 解析为 `1795813200000`（`2026-11-27T21:00:00.000Z`）。
   - 此外，若底部横幅尚未渲染、末行为 `⏺ Usage limit reached · set to continue automatically at 4pm`（无 `resetMarker`），修复前会直接返回 `null`。

## 修复方案

1. **[`watch/liveness.mjs`](file:///Users/sun/Code/loom-pilot-cell/.worktrees/acct-4h/watch/liveness.mjs#L24-L28)**：`failureOf(row)` 将 `row.last_assistant_message` 纳入 `reason` 回退链（`row.error_details ?? row.last_assistant_message ?? ...`），使 `StopFailure` 直接从原生载荷解析出带显式时区的 `retryAt`。
2. **[`watch/reset.mjs`](file:///Users/sun/Code/loom-pilot-cell/.worktrees/acct-4h/watch/reset.mjs#L8-L91)**：`parseResetAt` 由单行 `findLastIndex` 改为自底向上扫描所有 `rateMessage` 行：
   - 末行本身含明确时间戳（ISO/GMT/epoch/相对时长/`Retry-After`/带显式时区的时钟）时直接返回；
   - 末行仅含无时区时钟（如 `limit resets 4pm`）时，继续向上查找同屏含显式时区的限额行（如 `(Asia/Shanghai)`），并用该显式时区限定最新时钟时间；若整屏均无显式时区则保持既有本地时区回退行为。
   - 末行无 `resetMarker`（如 `set to continue automatically at 4pm`）时继续向上匹配带 `resets` 的行。

## 验证记录（RED → GREEN，零真实 CLI）

- **新增回归测试**：
  - [`watch/watch.test.mjs`](file:///Users/sun/Code/loom-pilot-cell/.worktrees/acct-4h/watch/watch.test.mjs#L388-L414)：复现完整多行屏幕、无底部横幅屏幕、以及底部横幅更新时间但无时区三种场景（`TZ=America/New_York`）。
  - [`watch/liveness.test.mjs`](file:///Users/sun/Code/loom-pilot-cell/.worktrees/acct-4h/watch/liveness.test.mjs#L143-L171)：复现真实 Auditor `StopFailure`（`last_assistant_message`）单事件与叠加多行屏幕场景。
- **RED（修复前，`TZ=America/New_York` + 临时 `HOME` + 4 假 CLI 哨兵）**：
  - `node --test watch/watch.test.mjs watch/liveness.test.mjs`：**27 tests, 25 pass, 2 fail**（精准复现 `liveness` 得 `null`、`parseResetAt` 得 `1795813200000` / `2026-11-27T21:00:00.000Z` 而非 `1795766400000` / `2026-11-27T08:00:00.000Z`）；4 哨兵日志 `0` 字节。
- **GREEN（修复后，`TZ=America/New_York` + 临时 `HOME` + 4 假 CLI 哨兵）**：
  - `node --test watch/watch.test.mjs watch/liveness.test.mjs daemon/accounts.test.mjs daemon/account-wiring.test.mjs daemon/account-auto-refresh.test.mjs lib/accounts/view.test.mjs`：**51 tests, 51 pass, 0 fail, 0 skipped**。
  - `npm run lint`：**Loom lint passed (347 files)**。
  - 4 假 CLI 哨兵（`claude`/`codex`/`agy`/`opencode`）：`test ! -s` 通过（**0 字节，0 调用**）。
  - 临时 `node_modules` 软链已 `unlink`，临时目录已彻底删除；未改动 `holder/`，未执行 `git commit`。
