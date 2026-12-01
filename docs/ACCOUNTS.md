# 账号额度和手动切换

`loom admin accounts --json`、`loom status --section accounts` 和状态 TUI 共用项目快照。用 `loom admin accounts refresh --cli codex,agy --json` 触发只读查询。联网刷新需要已认证的 Super 或持有效 host 授权的 Worker。外部 Super 在本机 shell 使用 `LOOM_EXTERNAL_SUPER=1`。

- `lib/agent-accounts` 负责归一化会话证据、执行探针协议、保存快照、计算水位和生成视图。原件接口是 `collect`、`readSnapshot`、`refresh`、`formatView`。快照位于 `.project/loomd/accounts.json`。
- `lib/account-runtime` 负责绑定项目策略和进程环境。AGY 账号目录通过 `agyLoginEnvironment` 注入，Claude 探针使用 CCP 入口。Codex 探针使用 app-server 的 `account/read`（`refreshToken: false`）与 `account/rateLimits/read`。Codex 离位存档使用留档读数。重置卡列表由独立预览命令核对。
- 项目默认每 900000 毫秒检查额度。用 `accounts.autoRefresh.intervalMs` 调整，`accounts.autoRefresh.enabled: false` 可关闭定时刷新。超过两小时或已过窗口重置时间的证据标为陈旧。发现计费信号时，该提供商进入持久停刷状态。
- 默认停工线是剩余 3%。`accounts.lowWaterPercent` 设置项目默认值，`accounts.lowWaterByCli` 覆盖单个 CLI。比如 `{"codex":0,"agy":3}`。已在运行的回合继续。达到水位时，暂停向该账号派新活。待办系统分别通知另一位高级角色和 Super。新读数确认恢复时解除暂停并结案提醒。

## AGY

在 `accounts.profiles` 中为每个已登录的槽设置 `cli: "agy"`、`accountRef`、绝对路径 `configDir` 和 `models`，可选 `alias` 与用于验证原生日志的 `authAccount`。多个 AGY profile 时用 `accounts.activeProfiles.agy` 指定当前引用。

运行 `loom accounts switch agy <accountRef> --json`。命令更新当前引用，按顺序处理现有角色。忙碌角色留在待切换队列，空闲后生成交接单并新开原模型会话。高级角色走交接确认。用 `loom status --section roles --json` 查看每个新会话的 `agyAuth`。Worker 使用交接单检查原卡和工作区。

## Codex 真机操作

1. 由用户指定 Magpie 中两个已保存账号的确切 ID。暂停 Magpie 对所选账号的续期，确认没有客户端继续写同一份登录。准备专用 `~/.loom/codex-home`，文件后端目录权限为 `0700`，凭据文件为 `0600`。
2. 为每个账号生成独立操作 UUID。进入目标 Loom 项目后执行下面的导入命令。使用绝对本机路径传入 Magpie 本机文件。保存脱敏结果中的 `accountRef` 和操作 UUID。

   ```sh
   LOOM_EXTERNAL_SUPER=1 loom admin accounts codex magpie import MAGPIE_ID \
     --from-logins /absolute/path/to/logins.json --operation-id UUID --confirm-source-paused --json
   ```

3. 导入中断时先执行 `loom admin accounts codex magpie reconcile --json`，并用原 UUID 重试。用 `loom accounts list codex --json` 核对已存档账号。需要在线保留 TUI 时，TUI 要连到这个专用 home 的 app-server。
4. 执行 `LOOM_EXTERNAL_SUPER=1 loom accounts switch codex ACCOUNT_REF --json`。等待回合排空、旧凭据写入进程停止、文件原子替换、app-server 重启和只读身份验证。核对返回的 `daemonRestarted`、`reconnectedTuiSessions`、`resumedSessions` 与 `failedSessions`。身份验证失败时用同一目标重试。审计位于 `.project/loomd/codex-switch-audit.jsonl`。
5. 查看重置卡可以运行 `loom admin accounts codex reset-card consume ACCOUNT_REF --json`。只有改用 `--card CARD_ID --confirm` 才提交消费。真实卡消费需要单独授权。
6. 回交前切离目标账号和排空会话。运行 `loom admin accounts codex magpie export ACCOUNT_REF --output /absolute/private/new.json --operation-id UUID --json`。接收目录需在同一文件系统且权限为 `0700`。确认 Magpie 接收后，执行 `loom admin accounts codex magpie ack --operation-id UUID --confirm-received --json`，再恢复该账号的 Magpie 续期。中断时先对账并沿用原 UUID 和路径。

Claude 账号使用 CCP 管理。Loom 的 Claude 切换命令会返回 CCP 提示。
