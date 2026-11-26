STATUS: done

# CELL-ACCT-1 交付结果：只读 `loom accounts`（账号套餐、窗口用量与重置时间）

基线分支：`cell-acct-1/tests`（基于 `323a3eb7`，工作树含 Wave 3 A/B/C 全部实现与 Wave 4 收口改动，未执行 `git commit`）。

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
  - 修改：`cli/accounts.test.mjs`（仅第 195 行排序比较器修复，详见第 6 节）
  - 新增：`tasks/CELL-ACCT-1/RESULT.md`

## 3. 测试与隔离哨兵验证结果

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

## 4. 被动接线与本机 `loom accounts --refresh` 实跑记录

### 4.1 A 类被动接线验证
- **Codex**：已通过 `daemon/account-wiring-codex-agy.test.mjs` 验证 `daemon/sessions.mjs` / `tui/native.mjs` 仅读取已绑定 rollout 的 `token_count.rate_limits`（含未绑定/无时间重放行拒收与 `auth-expired` 覆盖），以及 `daemon/codex-pipe-session.mjs` 对已拥有 holder pipe 的 `account/rateLimits/updated` 推送按序号与首次接收时间幂等入库。
- **Claude**：已通过 `daemon/account-wiring.test.mjs` 验证 `daemon/oar.mjs` 订阅 OAR `rawEvents()` 的 `rate_limit_event`、正常帧入库及版本拒收直达 `diagnostics[]` 与 `account-version-unsupported` 通知队列，并由 `bin/loom accounts` 离线只读展示。
- **agy / Claude statusline**：已通过 `adapters/accounts/statusline.test.mjs` 与 `daemon/account-wiring-codex-agy.test.mjs` 验证启动级 `--settings` 透传、0600 非跟随 sink 写入、用户下游 `statusLine` 原样链式透传，以及 `loomd` 读取入库，绝不改全局配置。

### 4.2 本机实跑 `loom accounts --refresh` 与 `loom accounts --json`（脱敏）
2026-11-26 在当前工作树启动临时隔离项目 `loomd`，执行一次 `node bin/loom accounts --project <tmp> --refresh` 及离线只读 `node bin/loom accounts --project <tmp> --json`（零轮询、只读、无凭据文件读取、邮箱打码）。

本机 CLI 实际版本核对：
- `codex`（`/opt/homebrew/bin/codex`）：`codex-cli 0.172.0`（较 Wave 2 的 `0.171.0` 已升级；当前受管沙箱禁止写入 `~/.codex`，报 `Operation not permitted`）
- `claude`（`/Users/sun/.local/bin/claude`）：`2.1.331 (Claude Code)`（当前受管沙箱无法访问 macOS Keychain/`~/.claude`，`auth status --json` 报未登录）
- `agy`（`/Users/sun/.local/bin/agy`）：`1.5.18`（较 Wave 2 实探并列入白名单的 `1.5.17` 已升级）
- `opencode`（`/opt/homebrew/bin/opencode`）：`opencode v2.3.0`（未登录 OpenCode Go/Console，返回 `data: null`）

`loom accounts --refresh` 实际脱敏文本输出（exit 0）：
```text
agy · 该版本暂不支持解析 1.5.18 · agy-cli · 2026-11-26 10:37
codex · 刷新失败
claude · 未登录
opencode · 不支持
暂无快照 · 用 --refresh 刷新
```

`loom accounts --json` 实际脱敏 JSON 输出（exit 0，离线只读）：
```json
{
  "ok": true,
  "accounts": [],
  "diagnostics": [
    {
      "cli": "agy",
      "status": "unsupported",
      "reason": "unsupported-version-shape",
      "cliVersion": "1.5.18",
      "source": "agy-cli",
      "observedAt": "2026-11-26T15:37:29.091Z"
    }
  ],
  "project": "<tmp>",
  "projectId": "tmp-live-c5cbe053f178"
}
```
> 实跑结论：在当前受管沙箱内，4 个 provider 的降级、隔离与版本守门均如实生效——`agy 1.5.18`（未在 Wave 2 `1.5.17` 白名单内）被准确拒收并脱敏持久化到 `diagnostics[]`；`codex` 因沙箱禁写 `~/.codex` 安全返回 `error`；`claude` 因沙箱无 Keychain 态安全返回 `not-signed-in` 且不触发 `/usage`；`opencode` 安全返回 `unsupported`。Wave 2 宿主机已登录态的 `claude 2.1.331` 与 `agy 1.5.17` 零模型回合实探样本已完整记录于 [2026-11-26-account-status.md](../../docs/research/2026-11-26-account-status.md)。

## 5. `docs/ACCOUNTS-SCHEMA.md` 核查与分歧说明

当前分支工作树无 `docs/ACCOUNTS-SCHEMA.md`，但 `main` 分支已存在 `docs/ACCOUNTS-SCHEMA.md`（来自 TUI-STATUS-2）。逐项比对发现以下 2 处分歧（按任务卡要求保持当前实现与既有测试不变，明确上报）：
1. **数据过期阈值（stale threshold）分歧**：
   - `main:docs/ACCOUNTS-SCHEMA.md` 约定：**2 小时**（`two hours` / `7_200_000` ms）或已过重置时间标记过期；
   - 当前实现（`DESIGN.md`、`daemon/accounts.mjs::accountStaleMs`、`cli/accounts.mjs` 及对应单测）默认为：**1 小时**（`3_600_000` ms）。
2. **向后兼容的扩展字段**：
   - `main:docs/ACCOUNTS-SCHEMA.md` 定义的顶层 `accounts[]` 与每个账号/窗口的核心字段（`cli`、`accountMasked`、`plan`、`active`、`resetCredits`、`expiresAt`、`windows[].{id,label,kind,model,usedPercent,windowMinutes,resetsAt,source,observedAt}`）已 100% 对齐；
   - 当前实现为满足 5 项可靠性要求额外输出了向后兼容字段：顶层 `ok`、`diagnostics`（及刷新/离线状态字段）、账号级 `resetCreditsEvidence` / `expiresAtEvidence` / `status`、窗口级 `stale` / `status`。

## 6. 对 Wave 2 红测的唯一 1 处改动说明（回应 Auditor 门禁）

- **改动位置**：`cli/accounts.test.mjs:195`（仅此 1 处）。
- **原断言**：
  ```js
  assert.deepEqual(agy.windows.map(window => [window.kind, window.model, window.windowMinutes]).sort(), [
    ['model', 'Claude and GPT models', 300],
    ['model', 'Claude and GPT models', 10080],
    ['model', 'Gemini Models', 300],
    ['model', 'Gemini Models', 10080],
  ]);
  ```
- **新断言**：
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
- **改动理由**：JavaScript 默认 `Array.prototype.sort()` 将数组元素转为字符串比较，导致 `'model,Claude and GPT models,10080'` 按字典序排在 `'model,Claude and GPT models,300'` 之前，与期望数组中 `300` 在 `10080` 前的顺序矛盾。改为按 `model`、`kind`、再按 `windowMinutes` 数值升序比较后，完整保留原有全部字段与数值断言，未弱化任何检查。

## 7. 红线自查

- [x] **零凭据/令牌读取**：未打开、读取或打印任何 `~/.codex/auth.json`、`~/.claude.json`、Keychain 或 provider 凭据文件；
- [x] **邮箱全打码**：存储、JSON、文本与诊断路径均无明文邮箱与内部 `account_ref` 泄露；
- [x] **未改 `holder/`**：`holder/` 目录零改动；
- [x] **未改全局配置**：未触碰 `~/.claude/settings.json` 或任何用户级全局配置；
- [x] **未改 `main` 与 `pilot-cell` 引用**：未执行 `git commit`、`git checkout` 或分支引用变更，全部改动留在 `cell-acct-1/tests` 工作树。
