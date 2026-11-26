# CELL-ACCT-1-A · Wave 3 被动采集

按 [账号快照设计](DESIGN.md) 的 A 类接线和对外账号契约实施。

- 接入 Codex rollout、app-server 推送、Claude headless 原始帧与 transcript、Claude/agy 启动级 statusline。校验会话绑定，保留来源、事件时间和序号，入口处打码并按可信证据附带账号元数据。按模型或共享池的窗口应保留 `model` 和窗口长度。
- `ownedSessions` 接收 C 卡提供的 `observeAccounts(observations)`，将观察交给 supervisor 持有的 store。正式会话和测试注入的 OAR 会话复用 Claude 被动订阅。通过 OAR 公开的 `rawEvents()` 获取根会话帧，退出时取消订阅。
- 接线不引入额外 CLI 或模型请求。statusline 保持已授权命令的字节、环境和退出语义，改动限制在启动参数和项目内受控文件。
- 沿用会话已绑定的独立账号目录和账号身份采集，禁止切换活动登录。按来源对应的 CLI 版本校验结构并使用录制样本验证。遇到未知版本或结构不符，按设计的 `observeAccountDiagnostics(diagnostics)` 接线向 C 传递脱敏诊断，statusline 经受控 sink 转交，拒收该次数字。
- 给每个数值附上实际来源和观测时间，保持被动来源标记和原始时间。向 C 交付有可靠账号绑定的额度及认证报错和已知重置时间，由 C 决定报错优先级与过期展示。

## 独占写入文件

- `adapters/accounts/{passive,statusline}.mjs`
- `adapters/{claude,agy}/launch.mjs`
- `daemon/{sessions,oar,codex-pipe-session,tui}.mjs`
- `runtimes/tui/transport.mjs`、`tui/{providers,native}.mjs`
- 原生行解码确需扩展时使用 `adapters/{codex/transcript,claude/parse}.mjs`

验证使用 `adapters/accounts/{passive,statusline}.test.mjs` 和录制夹具。与 C 集成后共同验收 `daemon/account-wiring.test.mjs`。

合入门禁全量测试须在临时 `HOME` 与仅含测试工具和假 provider CLI 哨兵的临时 `PATH` 下全绿，并检查哨兵调用记录为空。Wave 3 须与 C 补齐 Codex 和 agy 从 loomd 被动读取到真实入库的接线测试或实跑证据。
