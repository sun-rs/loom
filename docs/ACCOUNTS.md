# 账号额度和手动切换

`loom admin accounts --json`、`loom status --section accounts` 和状态 TUI 共用项目快照。用 `loom admin accounts refresh --cli codex,agy --json` 触发只读查询。联网刷新需要已认证的 Super 或持有效 host 授权的 Worker。外部 Super 在本机 shell 使用 `LOOM_EXTERNAL_SUPER=1`。

- `lib/agent-accounts` 负责归一化会话证据、执行探针协议、保存快照、计算水位和生成视图。原件接口是 `collect`、`readSnapshot`、`refresh`、`formatView`。快照位于 `.project/loomd/accounts.json`。
- `lib/account-runtime` 负责绑定项目策略和进程环境。AGY 账号目录通过 `agyLoginEnvironment` 注入，Claude 探针使用 CCP 入口。Codex 探针使用 app-server 的 `account/read`（`refreshToken: false`）与 `account/rateLimits/read`。Codex 离位存档使用留档读数。重置卡列表由独立预览命令核对。
- 项目默认每 900000 毫秒检查额度。用 `accounts.autoRefresh.intervalMs` 调整，`accounts.autoRefresh.enabled: false` 可关闭定时刷新。超过两小时或已过窗口重置时间的证据标为陈旧。发现计费信号时，该提供商进入持久停刷状态。
- 默认停工线是剩余 3%。`accounts.lowWaterPercent` 设置项目默认值，`accounts.lowWaterByCli` 覆盖单个 CLI。比如 `{"codex":0,"agy":3}`。已在运行的回合继续。达到水位时，暂停向该账号派新活。待办系统分别通知另一位高级角色和 Super。新读数确认恢复时解除暂停并结案提醒。

## AGY

在 `accounts.profiles` 中为每个已登录的槽设置 `cli: "agy"`、`accountRef`、绝对路径 `configDir`、`models` 和用于验证原生日志的 `authAccount`。`alias` 可选。多个 AGY profile 时用 `accounts.activeProfiles.agy` 指定当前引用。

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

## Claude

在全局账号表 `~/.loom/accounts.json` 的 `accounts.profiles` 中登记槽位。项目策略可覆盖全局默认指针。

```json
{
  "accounts": {
    "profiles": [
      {
        "cli": "claude",
        "accountRef": "team-a",
        "configDir": "/absolute/private/claude/team-a",
        "models": ["sonnet"],
        "expectedEmail": "team-a@example.test",
        "cellEgress": "cell-east"
      },
      {
        "cli": "claude",
        "accountRef": "team-b",
        "configDir": "/absolute/private/claude/team-b",
        "models": ["sonnet"],
        "expectedIdentity": "account-uuid:organization-uuid",
        "cellEgress": "cell-west"
      }
    ],
    "activeProfiles": { "claude": "team-a" }
  }
}
```

- `accountRef` 在 Claude 档案中唯一。保留的 `default` 引用用于未登记的旧默认槽。每个 `configDir` 使用规范绝对路径，目录及其上级和 `projects` 不能是软链接。槽位不能共享目录或相互嵌套。Loom 对路径做 NFC 归一化，用 SHA-256 前八位十六进制字符离线检查 macOS 服务名后缀碰撞。
- `expectedEmail` 是完整邮箱，比较时忽略大小写。`expectedIdentity` 是 Claude 返回的账号 ID，也可写成 `账号ID:组织ID`。两字段都有时均须匹配。受管会话和额度刷新要求已登记槽提供至少一种可核对的身份。账号表仅保存这些配置元数据。
- `cellEgress` 是可选配置标识，接受 1–128 位字母、数字或 `_.:-`，首字符须为字母或数字。该字段预留给账号所属 cell，当前仅校验和保存。
- `loom accounts switch claude team-b` 原子更新全局默认指针。手工 Claude、独立 Super 和新建项目会话读取适用的指针。在途会话保留启动绑定。登记多个槽位时，新会话需配置 `accounts.activeProfiles.claude`。
- 启动和探针均经 `/Users/sun/.local/bin/claude`，把 `CLAUDE_CONFIG_DIR` 与 `CLAUDE_SECURESTORAGE_CONFIG_DIR` 设为同一槽位。已登记会话使用 `loom resume` 或 `loom role resume`，会校验原登记、当前身份和原槽 transcript。
- `loom accounts --refresh --cli claude` 逐槽串行刷新，包括当前未激活的槽位。每槽额度按引用单独保存和显示。目录失效或身份未知、改变时保留上一次好值并标为陈旧。

### 从 CCBaga 登记 Claude 槽位

在获准的外部 Super shell 暂停 CCBaga 的备份、切换和源 Claude 客户端续期，选定一个已识别的身份卡内部 ID。为该次登记保留一个 UUID。

```sh
LOOM_EXTERNAL_SUPER=1 loom admin accounts claude ccbaga import CCBAGA_ID \
  --from-vault /absolute/private/identity-vault --account-ref team-a \
  --operation-id 00000000-0000-4000-8000-000000000001 --confirm-source-paused \
  --expected-email team-a@example.test --cell-egress cell-east --json
```

使用 `--expected-identity` 可指定账号 ID 或 `账号ID:组织ID`。命令认证 CCBaga 0.2.50 的 macOS 归档，并要求提供的身份字段全部与归档匹配。成功后在 Loom 账号表的私有目录下登记独立槽位，使用默认模型 `sonnet`。槽位 Keychain 写入成功时返回 `ready`，归档缺少 OAuth 时返回 `login-required`。导入保留既有选槽规则和默认指针。同参数、同 UUID 重试返回原回执。

获准现场验收时先验证 CCP 透传目标目录和身份。`ready` 表示槽位已写入，可交由 CCP 探测。`login-required` 的档案显式选中后，经 `loom claude auth login` 完成原生订阅登录。两种状态均须通过同槽身份检查后再用于受管会话。源客户端保持暂停，避免两个客户端同时续期。 [数据边界和回滚步骤](research/2026-12-02-claude-accounts-ccbaga-import.md)
