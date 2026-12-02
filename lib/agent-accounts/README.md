# agent-accounts

独立 ESM 模块，用于观察 Codex、Claude、AGY、OpenCode 的账号与额度、DeepSeek 与 Kimi Open 的余额，以及 Kimi Code 的订阅窗口。Node.js 24+，零依赖。模块目录内 `npm test` 使用离线 npm 配置。

## 公开接口

| 签名 | 结果及副作用 |
|---|---|
| `await collect({ kind, payload, context?, provider?, profile? }, options?)` | 返回脱敏的 observations、diagnostics、可选 probe outcome。提供 storageDir 时原子写入。无效 kind 或绑定以 TypeError 拒绝，存储错误向调用方传播。 |
| `readSnapshot(options)` | 只读，返回 version、snapshots、accounts、diagnostics。文件缺失返回空快照，文件损坏标 snapshotUnavailable，目录配置无效时报 TypeError。兼容旧 v1 账号快照。 |
| `formatView(snapshot, options?)` | 默认 JSON，format 设为 text 时返回文本。显示账号、套餐、5h/周/模型窗口、卡数与到期日、证据时间、陈旧/过期及错配标记。参数支持 now、timeZone、staleMs、aliases，文本另支持 summary 和 color。 |
| `await refresh(options)` | 可调用适配器并写快照，返回快照、refreshed_at 及逐 profile 的 outcomes。错误以 not-signed-in、no-credentials、usage-unavailable、unsupported-version-shape、account-mismatch、access-token-expired、cli-timeout、api-timeout、storage-error、billed-usage-detected 等结构化原因返回。未知 provider 或模式以 TypeError 拒绝。 |

被动 kind 支持 codex-rollout、codex-app-server-push、claude-headless、claude-transcript、claude-statusline、agy-statusline，payload 为对象或 JSON。transcript 支持 Codex 与 Claude 的 JSONL 或行数组，传 sessionId、startedAt，Codex 同批需含匹配的 session_meta，并检查已知 cwd。增量调用可把绑定后的行交给单行 kind，提供序列和已核实版本。observations 接收规范化样本，incident 接收 quota-wait、auth-expired、recovered 事件。需要保存内部绑定时，在同一次 collect 调用内落盘，公开返回值会剥离绑定 ID。

用 kind 为 probe 回放显式探针。Codex app-server 输入 `{ initialize, account, limits }` 应答帧，Claude 输入 `{ version, auth, usage }`，AGY 和 OpenCode 输入 `{ version, usage }`。authReply、usageReply 可给出退出码和标准输出、错误流。余额或 Codex 直读输入 `{ response, cards? }`，应答形状同 transport。

## 可注入配置

- storageDir 为绝对路径。accounts.json 与短事务锁在 storageDir 下。lockDir 缺省为 storageDir 下的 .locks，存刷新去重、退避和 C44 停刷状态。多调用方通过共享 lockDir 协调。
- now 是毫秒数或函数。普通窗口默认两小时后标陈旧，越过重置时间也标陈旧，余额阈值半小时。aliases 支持按绑定、脱敏邮箱或 provider 提供。
- providers 默认四家，也可显式选择 deepseek、kimi-open、kimi-code。profile 支持 provider、accountRef、expectedIdentity、expectedEmail、expectedHome、active、direct、region。accountRef 应是不透明稳定标识。Codex 直读须显式选 direct，inactive Codex 跳过。Kimi Open region 可选 intl 或 cn。
- runner(request) 接收 provider、accountRef、signal、deadline、operation、args。command 返回 `{ code, stdout, stderr? }`。app-server 另有 requests，须在 initialize 成功后按给定顺序发送其余帧并返回 `{ initialize, account, limits }`。宿主通过已获准的 Claude 执行入口包装 Claude 查询。适配器负责限制输出、遵循取消并保持单次执行。
- transport(request) 接收 provider、accountRef、signal、deadline、operation、method GET 及 redirect error。余额另含 region。返回 `{ status, body, identity? }`，body 为解码后的响应，identity 可含 identity、email、expiresAt。宿主将 balance、codex-usage、codex-reset-cards 映射到其获准的只读请求，认证保留在适配器内部。
- refresh 默认手动单次。自动触发需同时设置 mode 为 auto、autoRefresh 为 true，由宿主定时调度。手动普通冷却 60 秒，自动新鲜阈值 15 分钟，自动失败从 15 分钟退避至 4 小时。force 可越过普通冷却与退避，计费停刷和并发去重仍适用。signal 可取消，timeoutMs 缺省 50 秒。onHalted 接收 `{ cli, reason, haltedAt }`。

## 脱敏与防计费

公开输出剥离原始账号、会话与代次 ID，邮箱仅保留首字符和域。重置卡的只读 ID、数量和日期随快照保留。模块对自由文本中的可识别敏感形态做脱敏，存储仅接受归一化字段。无适配器的刷新标未登录或未知，离位账号显示最后留档读数及时间。账号错配检测依赖预期绑定与探针中的可比较信息。

Codex 的 account/read 使用 refreshToken 为 false。每项直读 GET 最多一次，卡详情失败时使用已确认的卡数。Claude 和 AGY 在接收 /usage 结果前检查标准输出和错误流中的计费信号。计费结果弃用，先持久停刷该 provider，后尝试通知一次。停刷跨进程并覆盖后续手动触发，无自动恢复。刷新失败保留此前有效样本。

## 后续 Loom 调用点

行号固定在源 main 的 29c0ff923a44a4a11568220039f361f98d8265ff。

| 调用点 | 组装方式 |
|---|---|
| daemon/account-collection.mjs:41、adapters/accounts/transcript.mjs:5 | 保留可信路径和会话校验、增量尾读及轮转，将绑定证据交给 collect。 |
| daemon/codex-pipe-session.mjs:217、daemon/oar.mjs:215 | push 和 headless 事件改由 collect 采集，保留原序列与首次接收时间。 |
| daemon/tui.mjs:80、adapters/accounts/statusline.mjs:11 | 保留启动设置和用户 statusline 命令链，将已绑定的 sink 证据交给 collect。 |
| daemon/account-service.mjs:26、daemon/account-service.mjs:87、daemon/accounts.mjs:505 | 用 refresh、collect、readSnapshot 接管观测写读。宿主保留进程管理、鉴权和通知队列。 |
| daemon/account-refresh.mjs:158、daemon/account-refresh/api-key.mjs:73、lib/accounts/codex-direct-usage.mjs:834 | 执行、账号绑定和请求认证留在宿主注入适配器，模块接收只读应答。 |
| daemon/supervisor.mjs:217、daemon/supervisor.mjs:2952 | 宿主调度触发 refresh，board 取 formatView(readSnapshot(...))，原通知通道接 onHalted。启用前把既有 C44 停刷迁到对应 provider 的 refresh-state 文件，保留 halted 和 haltedAt。 |
| cli/accounts.mjs:425、cli/accounts.mjs:78、cli/status.mjs:116、cli/status-tui.mjs:165、cli/status-accounts.mjs:62 | CLI 保留参数和权限，调用 readSnapshot 与 formatView。TUI 消费 JSON 视图，沿用宿主布局。 |
| daemon/supervisor.mjs:1606、daemon/supervisor.mjs:1759 | 宿主继续管理调度内部引用、账号变更、卡消费和轮换。 |

### Registered Claude slots

A Claude refresh profile with `registered: true` expects an `accountRef` and
at least one of `expectedEmail` and `expectedIdentity`. The identity field
accepts a Claude account ID or an account and organization ID joined by a colon.
The runner must pin the provider executable and directory to this profile.
The module checks the subscription identity before and after the usage request,
serializes probes by provider, and reports the result under `claude:<accountRef>`.
The store keeps the last good windows and marks them stale after a slot directory
or identity failure.
