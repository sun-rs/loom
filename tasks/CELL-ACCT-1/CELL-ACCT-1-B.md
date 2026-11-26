# CELL-ACCT-1-B · Wave 3 按需刷新

按 [账号快照设计](DESIGN.md) 的 B 类调用和对外账号契约实施。

- 校验绝对路径，通过各 CLI 的一次性只读接口采集。以 `refreshAccounts` 返回归一化的 observations 与白名单 outcomes，由 C 负责 RPC 和入库。保持来源间的失败隔离、超时与输出上限。
- Codex 读当前账号和窗口，保留有效的 `rateLimitResetCredits.availableCount`。Claude 保留 `loginExpiresAt` 和 Fable 等模型窗口。agy 保留 Gemini 与 Claude/GPT 池各自的 5h、周窗口和名称。未知字段用 `null`，已知零值原样保留。
- 刷新仅由显式请求触发，每种读取各一次，stdio 与 CLI 探测保留原有只读限制。打码与错误白名单在输出 observation 和 outcome 前生效。
- 复用已有多登录管理提供的独立配置目录，使用子进程 `CODEX_HOME`、`CLAUDE_CONFIG_DIR` 等读取对应账号，禁止登录、登出和切换活动账号。按账号及 CLI 标识应用冷却，共用 C 提供的尝试记录，失败计入冷却，无轮询。
- 优先 JSON，按已知 CLI 版本验证输出结构并保存对应录制样本。明确未登录返回 `not-signed-in`，版本未知或结构不匹配返回 `unsupported`、`unsupported-version-shape` 和已知版本，供 C 展示和上报。未知数字不估算。返回窗口和账号元数据的观察时间及来源，保留按需刷新来源，由 C 与被动快照、实时错误合并。

## 独占写入文件

- `daemon/account-refresh.mjs`
- `daemon/account-refresh/` 下的实现文件，测试夹具保留供验收
- `daemon/executables.mjs`

验证使用 `daemon/account-refresh.test.mjs` 和其中的绝对路径 stub。
