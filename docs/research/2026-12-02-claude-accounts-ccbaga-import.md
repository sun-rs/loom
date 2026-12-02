# CCBaga 本机身份库导入 Loom Claude 槽位

调研日期 2026-12-02。结论是可以从已暂停的 CCBaga-A 目录登记一个独立的 Loom Claude 槽位，认证由获准的 CCP 路线重新完成。本轮以静态资料和离线合成夹具验收。

## 证据与数据边界

- 跨项目只读原件是 `/Users/sun/Code/loom-pilot-cell/.worktrees/acct-4h/docs/research/2026-11-30-account-switch-magpie-ccbaga.md`，文件版本 `d5b76336158c902e025b52e3851e7b22d3169c5d`。其中 §② 将 CCBaga-A 0.2.50 和 CCBaga-B Chromium 148.0.7778.215 的应用行为追溯到发行源码 `568fed199dcdf22468186449116c9ab4cfa6de62`。其 CCP 观察来自原卡静态取证。
- Loom 对照基线是 `9a8a77bf9c580aaefb2a31fed63bcfeb0ee6c02b`。参见 [Codex vault](../../lib/accounts/codex-vault/index.mjs)、[存储](../../lib/accounts/codex-vault/storage.mjs)、[Magpie 交接](../../lib/accounts/codex-magpie-handoff.mjs) 和 [CLI 分派](../../cli/accounts.mjs)。Claude 槽位环境与服务名检查在 [Claude 槽位实现](../../lib/accounts/claude.mjs)，续接身份闸门在 [Claude 会话绑定](../../daemon/claude-slot.mjs)。

| 层 | 已核对的结构 | 对 Loom 的意义 |
| --- | --- | --- |
| A 的 SQLite 目录 | `identity-vault/identities.sqlite` 中的 `identities` 记录内部 `id`、可改名的 `name`、当前归档文件名 `archive`、`saved_at`、`bytes`、保留策略 `policy`、空槽标志 `empty` 和本机加盐的 `account_key`。另有 `state`（含 `active`、`recovery`）、`identity_summaries` 与 `browser_bindings`。账号匹配可用账号 UUID 与组织 UUID，也有邮件回退。SQLite 的匹配键为本机密钥下的 HMAC，摘要用于展示。 | 按精确内部 ID 选一条已识别的非空记录。匹配键存在只说明 CCBaga 做过本地身份归类。Loom 的 `expectedIdentity` 或 `expectedEmail` 由操作者提供，随后由 CCP 返回的身份核对。使用 v3 目录，拒绝未完成的恢复和活跃的 SQLite 边车。 |
| A 的归档 | `key.bin` 为 32 字节本机密钥。每个不可变代次为 AES-256-GCM 密封的 `*.baga`，发行版新归档内层是 Zstd，兼容旧 gzip。按归档政策，负载可同时含原生 Claude Code OAuth（`claudeAiOauth`、可能有 `trustedDeviceToken`）、`oauthAccount`、默认域 Keychain 快照、文件凭据、环境令牌/API key、MCP/插件、Desktop 登录和会话历史。源应用的恢复事务将这些数据映射回默认身份，有独立恢复点。 | 导入只核对密钥和所选归档的文件类型、权限与大小。登记使用 SQLite 数据，归档密文和密钥内容均留在源库，归档完整性及 OAuth 有效性未由该命令验证。 |
| B 的浏览器资料 | A 记录 `browser_bindings(identity,slot,seed)` 和 `browser.active`。B 的 Chromium 数据在 `browser/contexts/<slot>/profile/Default`，旧资料在 `browser/profile/Default`。cookie、站点存储、浏览器启动参数、代理和指纹配置由独立组件管理。 | 站点登录与 CLI OAuth 有各自的客户端和更新链路。导入范围只含 A 的身份目录，CCP 自行管理其获准的 OAuth 浏览器流程。 |

结构来源见 [CCBaga SQLite 目录](https://github.com/liseami/CCBaga/blob/568fed199dcdf22468186449116c9ab4cfa6de62/src-tauri/src/identities/database.rs)、[密钥及恢复](https://github.com/liseami/CCBaga/blob/568fed199dcdf22468186449116c9ab4cfa6de62/src-tauri/src/identities/store.rs)、[凭据边界](https://github.com/liseami/CCBaga/blob/568fed199dcdf22468186449116c9ab4cfa6de62/src-tauri/src/identities/credentials.rs) 和 [身份与浏览器存储说明](https://github.com/liseami/CCBaga/blob/568fed199dcdf22468186449116c9ab4cfa6de62/docs/identity-storage.md)。

直接移植 CLI OAuth 在确认原存储后端、匹配账号及组织、确认目标 CCP 命名空间、确保独占续期并具备可恢复的凭据写入时才有评估条件。CCBaga 归档的默认 Keychain 服务名和账号字段是源客户端地址。给 Loom 槽位设置 `CLAUDE_CONFIG_DIR` 不会把该 Keychain 记录映射到目标。macOS 的官方凭据后端及挂失和续期也由原生客户端控制。复制 `.credentials.json` 无法证明在本机 CCP 路径中可用。恢复整份归档会同时带入默认身份、受管配置和其他客户端状态。CCP 有自己的目录和出站校验，实际的自定义槽透传属于单独的现场验收。当前可交付路线是登记后在获准槽位经 CCP 做原生订阅登录，身份不符时保留现有续接及额度闭锁。[Claude Code 多账号与凭据管理](https://code.claude.com/docs/en/authentication#log-in-with-multiple-accounts)

## 独占登记流程

Magpie 的 `admin accounts codex magpie import/reconcile/export/ack` 经认证的 loomd 进入 vault。导入确认源续期已暂停，检查账号 lineage 和 refresh 指纹的重复，经过 `prepared → staged → committed → active`。中断时对账 archive 与索引。回交冻结 Loom 续期，导出给接收方并在确认接收后释放。Claude 此处借用暂停确认、操作 ID、互斥、重复检查和可重试提交。鉴于 OAuth 由后续 CCP 登录产生，导入阶段的独占是对源库读取窗口和 Loom 登记事务的约束，源库保留原来的 OAuth 保管权。本轮没有 Magpie 式的凭据回交步骤。

1. 后续获准的操作者先暂停 CCBaga-A 的备份/切换和相关源-Claude 客户端续期，确认没有待恢复事务。按身份卡内部 ID 选择目录记录。只有掌握已准备好的绝对私有目录和准确期望身份时，在 `LOOM_EXTERNAL_SUPER=1` 的外部 shell 调用 `loom admin accounts claude ccbaga import`，传 `--from-vault`、`--account-ref`、`--operation-id`、`--confirm-source-paused` 及至少一个期望身份字段。暂停是操作者声明，命令以只读 SQLite、恢复和边车检查以及文件快照复核作为额外约束。
2. 在全局账号表原有跨进程锁下预检来源、账号引用、期望身份、`cellEgress` 和槽位布局。目标是账号表私有目录下一条按操作 UUID 生成的独立 `0700` 目录，避开 CCBaga 源目录和默认 Claude 路径。新目录起始为空。登记中包含 CCBaga 来源的摘要键及操作绑定、档案身份和原有 `cellEgress` 字段。
3. 目录准备后，档案和已完成操作绑定随账号表同一次原子提交。原子发布前的失败回收此次创建的空目录。若进程中断留下空目录，原 UUID 可重试。相同输入重试直接返回既有登记，允许源在成功后移开。变更了目标、目录参数或身份的同 UUID 请求会冲突；换 UUID 重复导入同一源身份也会冲突。无法确认账号表是否已发布时保留目录供重试对账。
4. 登记保持原来全局指针和隐式选槽规则。导入的档案需显式选择，回执为 `login-required`。获准现场验收时先核实 CCP 给目标槽的目录及受管路由，再显式选择该档案并通过 `loom claude auth login` 使用原生订阅登录。只有经同一 CCP 槽位核对账号或组织身份后，才交给受管任务。已运行的 Claude 会话保留原绑定，默认路径及浏览器资料不参与这次导入。
