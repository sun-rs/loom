`packages/tui-runtime-agy` 已迁入 `cube/tui-runtime`，在新位置通过 76/76 项专项和严格 TypeScript 检查，与宿主无关的 OAR 骨架共同验证。

## 装配

- `src/agy/index.ts` 导出 `agyProfile`、`withAgyPtyHost` 与 Orca 来源的 agy 解码、弹窗、Stop 和 OSC 能力。resolver 把 `withAgyPtyHost` 装饰的 `PtyHost` 和 `agyProfile` 提交给 `tui`。
- agy profile 核对授权的 `transcript_full.jsonl` 或 `transcript.jsonl` 文件名。焦点、精确草稿、写操作、读取授权和快照来自注入的宿主。共用 `profile.ts` 和 `pty-host.ts` 与骨架字节一致。
- 收件由有覆盖的根 working 及唯一匹配的原生输入证实。完成另需匹配到同轮和末步的 Stop、宿主边界及后台覆盖。整秒记录以精度区间结合冻结水位与步序对账。同窗迟到重复会降级旧结果。

## 移除项与样本

- 移除了 `HcPtyHost` 的 agy 路径装配、旧 HC 投递矩阵及 W1 HC 状态断言。路径专项直接验证 `agyProfile` 接受其绑定的 full 和 compact 路径，拒绝错会话类型与名称。共用 HC 传输、启动及读屏的移除项列在骨架报告。 [骨架 REPORT](../tui-runtime/REPORT.md)
- agy brain、五张 agy 画面和 OAR NDJSON 原样进 `fixtures/`。从旧 400 画面仅取原生告警行，从两份 hook 样本只取用例所需的 Stop 字段。两条 Stop 的会话 ID、目录和路径改为测试值，`continuationActive` 仍保持原始缺失。测试运行只读包内样本。 [agy JSONL](fixtures/agy.jsonl) · [agy OAR NDJSON](fixtures/recorded-oar-agy.ndjson) · [Stop 样本](fixtures/agy-stops.jsonl)

## 验证

分支以 `cube/base` 的 `03d68440` 为起点。两包重新离线安装 OAR 0.130.1，在 Node 25.9.0 下分别执行 `npm test`。agy **76/76**，骨架 **51/51**，零失败、零跳过。TypeScript 5.9.3 使用 `--strict --noEmit --allowImportingTsExtensions --target ESNext --module NodeNext --moduleResolution NodeNext --types node` 检查每包全部 `.ts` 源码、专项测试及依赖声明，均退出 0。真实 PTY 写入和生产同轮 Stop 由 holder 装配，本卡的运行验证限 Mock 与录制。

## FIX-1

原 agy 报告声称 49/49，审计实际是 39/49。FIX-1 原目录修后是 77/77，共用骨架 56/56，覆盖完成、权限恢复、取消、停用 403、普通 403、429、配额、连接异常、迟到回执和半行补齐。无同轮 Stop、后台仍忙、工具仍有后步、输入截断和其他歧义反例具有成功正向对照。此次移除了 1 项旧 HC 矩阵断言，保留源协议及共用会话回归用例。

## Orca 与待批代码

- **Orca 原样**。`src/agy/orca/` 下的 `owned-utf16-suffix.ts`、`program-sign-in-screen.ts`、`quota-words.ts`、`trimmed-string.ts`。
- **Orca 裁剪**。`src/agy/orca/` 下的 `agent-tui-input-clear.ts`、`blocked-text-layer.ts`、`brain.ts`、`executor-error.ts`、`osc-protocol.ts`、`osc-scanner.ts`、`own-retained-string.ts`、`paste.ts`、`permission-context.ts`、`permission.ts`、`quota-notice.ts`、`readiness.ts`、`session-record-time.ts`、`stop.ts`、`transcript-lines.ts`、`tui-agent-config.ts`、`utf8-byte-limits.ts`。
- **胶水**。`src/agy/orca/failure-notice.ts`、`src/agy/index.ts`、`src/agy/host.ts` 及共用的 `src/profile.ts`、`src/pty-host.ts`。
- **待批自写**。原包已有的 `src/agy/profile.ts` 190 行、`src/agy/failure.ts` 47 行、`src/agy/osc.ts` 43 行、`src/agy/screen.ts` 65 行、`src/agy/stop.ts` 58 行、`test/recordings.test.ts` 110 行、`test/session.test.ts` 529 行，共 **1,042 行**。其中生产 403 行，测试 639 行。逐文件必要性和 Orca／OAR 对照在出处记录。 [PROVENANCE](PROVENANCE.md)
