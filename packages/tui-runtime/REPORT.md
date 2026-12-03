`packages/tui-runtime` 已迁入 `cube/tui-runtime`，在新位置通过 51/51 项专项和严格 TypeScript 检查，业务经 `PtyHost` 注入宿主。

## 装配

- `createTuiRuntime(resolve)` 用 `defineRuntime` 注册 ID `tui`，派生帧的前缀为 `tui/`。`cubeRuntimes(resolve)` 把这个适配器加入 OAR 的默认注册表。`isTuiSession` 用于从 OAR 会话取得扩展输入和对账接口。
- resolver 返回已授权的 `PtyHost` 和可选 profile。Claude 使用默认 `claudeProfile`，agy 从相邻包注入。`PtyHost`、`MockPtyHost` 和两份共用类型文件继续保留。真实进程、草稿读取及写回执将由 PTY holder 提供，本卡只验证 Mock 和录制。
- `prompt` 和 `promptVerified` 共用冻结请求。Enter 被扣住或效果不明时返回 `verifying`，保留同 ID 查询与零重投。原生根收件可以先于终态发布，重开后的对账和人工核销仍走原账本。

## 移除项

- `src/hc-pty-host.ts` 与 `src/hc-wire.ts`，包括 `HcPtyHost`、`launchClaudeTerminal`、HC 原始帧／RPC、启动、附着、默认读屏及 PTY 专用写入。`hc-tui`、`HcTuiSession`、`createHcTuiRuntime`、`isHcTuiSession` 由相应的中性 `tui` 接口名称接替。
- 只被已移除 HC 读屏／传输引用的 `src/vendor/agent-prompt-injection.ts`、`terminal-composer-draft.ts`、`claude-model-wait-screen.ts`。共用 Orca 两步写入器、前后守卫及回执构造继续用于 `PtyHost`。
- `test/hc.test.ts`、`test/replay-hc.mjs`、HC 录制矩阵和 W1 状态断言，以及默认 Claude 读屏专项。原 `test/hc.test.ts` 的纯 Mock 提交时序用例迁入 `test/runtime.test.ts`，历史分页断言保留。新位置的测试读取包内 Claude 原生 JSONL 和 OAR NDJSON。 [Claude JSONL](fixtures/claude.jsonl) · [OAR NDJSON](fixtures/recorded-oar-claude.ndjson)

## 验证

分支以 `cube/base` 的 `03d68440` 为起点。两包分别在其目录重新离线安装锁定依赖，用 Node 25.9.0 执行 `npm test`，骨架 **51/51**、agy **76/76**，均为零失败和零跳过。TypeScript 5.9.3 用 `--strict --noEmit --allowImportingTsExtensions --target ESNext --module NodeNext --moduleResolution NodeNext --types node` 检查每包 `src` 和 `test` 的全部 `.ts` 及依赖声明。两份 `profile.ts`、两份 `pty-host.ts` 分别经 `cmp` 确认字节一致。依赖锁仍使用 OAR 0.130.1。 [agy 验证](../tui-runtime-agy/REPORT.md)

## FIX-1

迁移前审计得到骨架 43/43、agy 39/49，纠正了 agy 初报的 49/49。FIX-1 在原目录验证为骨架 56/56、agy 77/77。派生终态使用独立的事件 ID 和原生锚点，迟到同窗重复降级，零 Enter 与未知单独记录，原生收件独立于终态，未决尝试可重开对账和人工核销，明确零写可重试，失败的清理可重试，agy 时间按区间与步序核验。迁移后专项去掉了只验证旧传输和读屏的 5 项，保留其余回归路径。

## Orca 与待批代码

- **Orca 原样**。`src/vendor/claude/trimmed-string.ts` 和 `ORCA-LICENSE`。
- **Orca 裁剪**。`src/vendor/` 下的 `terminal-agent-prompt.ts`、`terminal-agent-prompt-guards.ts`、`agent-prompt-submission-verification.ts`。`src/vendor/claude/` 下的 `claude-transcript-root-prompt.ts`、`claude-transcript-prompt.ts`、`claude-transcript-turn-end.ts`、`claude-structured-item-translation.ts`、`claude-internal-message-content.ts`、`claude-pasted-content.ts`、`claude-tool-content.ts`、`transcript-turn-markers.ts`、`session-record-fields.ts`。
- **胶水**。`src/vendor/claude-transcript.ts`、`src/profile.ts`、`src/pty-host.ts` 组合上游解析器和 holder 端口。
- **待批自写**。原包已有的 `src/index.ts` 90 行、`src/session.ts` 795 行、`src/transcript.ts` 85 行、`src/claude-profile.ts` 68 行、`src/mock-pty-host.ts` 96 行、`test/runtime.test.ts` 600 行，共 **1,734 行**。其中生产 1,134 行，测试 600 行。逐文件必要性和 Orca／OAR 对照在出处记录。 [PROVENANCE](PROVENANCE.md)
