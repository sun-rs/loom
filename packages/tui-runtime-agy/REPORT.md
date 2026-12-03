`packages/tui-runtime-agy` 已迁入 `cube/tui-runtime`，在新位置通过 76/76 项专项和严格 TypeScript 检查，与宿主无关的 OAR 骨架共同验证。

## 装配

- `src/agy/index.ts` 导出 `agyProfile` 与 Orca 来源的 agy 解码、弹窗、Stop 和 OSC 规则。resolver 把 HOLDER-1 的 `PtyHost` 和 `agyProfile` 交给 `tui`。
- agy profile 核对授权的 `transcript_full.jsonl` 或 `transcript.jsonl` 文件名。焦点、精确草稿、写操作、读取授权和快照来自注入的宿主。共用 `profile.ts` 和 `pty-host.ts` 与骨架字节一致。
- 收件由有覆盖的根 working 及唯一匹配的原生输入证实。完成另需匹配到同轮和末步的 Stop、宿主边界及后台覆盖。整秒记录以精度区间结合冻结水位与步序对账。同窗迟到重复会降级旧结果。

## 移除项与样本

- 移除了 `HcPtyHost` 的 agy 路径装配、旧 HC 投递矩阵及 W1 HC 状态断言。路径专项直接验证 `agyProfile` 接受其绑定的 full 和 compact 路径，拒绝错会话类型与名称。共用 HC 传输、启动及读屏的移除项列在骨架报告。 [骨架 REPORT](../tui-runtime/REPORT.md)
- agy brain、五张 agy 画面和 OAR NDJSON 原样进 `fixtures/`。从旧 400 画面仅取原生告警行，从两份 hook 样本只取用例所需的 Stop 字段。两条 Stop 的会话 ID、目录和路径改为测试值，`continuationActive` 仍保持原始缺失。测试运行只读包内样本。 [agy JSONL](fixtures/agy.jsonl) · [agy OAR NDJSON](fixtures/recorded-oar-agy.ndjson) · [Stop 样本](fixtures/agy-stops.jsonl)

## 验证

分支以 `cube/base` 的 `03d68440` 为起点。两包重新离线安装 OAR 0.130.1，在 Node 25.9.0 下分别执行 `npm test`。agy **76/76**，骨架 **51/51**，零失败、零跳过。TypeScript 5.9.3 使用 `--strict --noEmit --allowImportingTsExtensions --target ESNext --module NodeNext --moduleResolution NodeNext --types node` 检查每包全部 `.ts` 源码、专项测试及依赖声明，均退出 0。真实 PTY 写入和生产同轮 Stop 由 holder 装配，本卡的运行验证限 Mock 与录制。

## FIX-1

原 agy 报告声称 49/49，审计实际是 39/49。FIX-1 原目录修后是 77/77，共用骨架 56/56，覆盖完成、权限恢复、取消、停用 403、普通 403、429、配额、连接异常、迟到回执和半行补齐。无同轮 Stop、后台仍忙、工具仍有后步、输入截断和其他歧义反例具有成功正向对照。此次移除了 1 项旧 HC 矩阵断言，保留源协议及共用会话回归用例。

## Orca 与已审批代码

- **Orca 原样**。`src/agy/orca/` 下的 `owned-utf16-suffix.ts`、`program-sign-in-screen.ts`、`quota-words.ts`、`trimmed-string.ts`。
- **Orca 裁剪**。`src/agy/orca/` 下的 `blocked-text-layer.ts`、`brain.ts`、`executor-error.ts`、`osc-protocol.ts`、`osc-scanner.ts`、`own-retained-string.ts`、`paste.ts`、`permission-context.ts`、`permission.ts`、`quota-notice.ts`、`readiness.ts`、`session-record-time.ts`、`stop.ts`、`transcript-lines.ts`、`utf8-byte-limits.ts`。
- **胶水**。`src/agy/orca/failure-notice.ts`、`src/agy/index.ts` 及共用的 `src/profile.ts`、`src/pty-host.ts`。
- **迁移基线的审批记录**。追加 62 批准了原包已有的 `src/agy/profile.ts` 190 行、`src/agy/failure.ts` 47 行、`src/agy/osc.ts` 43 行、`src/agy/screen.ts` 65 行、`src/agy/stop.ts` 58 行、`test/recordings.test.ts` 110 行、`test/session.test.ts` 529 行，共 **1,042 行**。其中生产 403 行，测试 639 行。逐文件必要性和 Orca／OAR 对照在出处记录。 [PROVENANCE](PROVENANCE.md)

## FIX-2

agy 在关键对照中仅收到一个 holder done，分别让同轮 tool step 在 done 前与初次结案后落盘。两种顺序最终均待核实。另一个被 holder 和原生记录共同证实的独立根轮，维持旧结案。增加以错误路径 `fixture.other` 调用公开写入入口的反例，profile 拒绝后宿主记录零写。独立收件、整秒候选窗口、迟到重复和回合中断继续使用共用会话路径。 [骨架 FIX-2](../tui-runtime/REPORT.md#fix-2)

Super 的 FIX-2 审批及 agy 适配保留的上游原件已写入出处记录。 [PROVENANCE](PROVENANCE.md)

**复跑。** agy 79/79、骨架 53/53，严格 TypeScript 检查及接口字节比对均通过。按 `ARCHITECTURE.md` 移除了 `withAgyPtyHost`、本包的粘贴字节构造和摄入延时。生产 agy 只提供解码及判定；焦点、真实草稿及统一 `send` 由 holder 提供。测试夹具在 Mock 内组合 agy 的纯草稿判定。 [共用 holder 对接](../tui-runtime/REPORT.md#holder-对接与验证)

### AGY-STATE-1 整合待办

- **接纳缺 continuation 字段的常规 Stop。** 本机 40 份录制中的 270 条 agy Stop 都缺少 `continuationActive`，其中 255 条是 `fullyIdle=true + NO_TOOL_CALL`。当前 `resolveAgyEnd` 要求 `continuationActive === false`，这会使证据齐备的正常轮也持续 verifying。整合时按 Orca 的 agy 根 Stop 规则判定同轮终态，覆盖缺字段的录制、真正续跑、失败与取消。 [AGY-STATE-1 第 1、2、5 节](</Users/sun/Code/exp-relay/agy-state/REPORT.md>)
- **显示「本轮已结束·等待后台」。** 整合时整文件复制再裁剪 Orca 的 `antigravity-events.ts`、`agent-lead-status-fold.ts` 和 `antigravity.json` 托盘规则。当前轮前台结束且定时器或后台任务仍挂起时显示该状态。同一根会话出现新的前台活动后恢复 working。验收用同一时间线覆盖根 Stop、OSC、可信托盘快照及复醒。 [AGY-STATE-1 第 1、2、5 节](</Users/sun/Code/exp-relay/agy-state/REPORT.md>)

## FIX-3

相同原生时间和步号的旧工具步在独立新根之后补落，仍由 agy profile 否决旧完成。没有旧反证的独立轮保留旧完成。agy 80/80，严格 TypeScript 检查与接口字节比对通过。 [骨架 FIX-3](../tui-runtime/REPORT.md#fix-3)

## FIX-4

独立新根与工具步同批或分批写入时，工具步的整秒时间均未撤销旧轮完成。无时间戳的旧步在第三轮开始后补落，仍由原 profile 否决旧完成。agy 83/83，严格 TypeScript 检查与接口字节比对通过。 [骨架 FIX-4](../tui-runtime/REPORT.md#fix-4)

## FIX-5

新根取得 holder working 证实时，按根与父链切窗，保留三轮混合精度下的旧结案。无新边界或根仍未落盘时，旧轮保持待核实。未知 Enter 即使有匹配原生根和 Stop 也保持 pending。agy 92/92，严格 TypeScript 检查与接口字节比对通过。 [骨架 FIX-5](../tui-runtime/REPORT.md#fix-5)

## FIX-6

回收步号的新根与旧工具同批或分批刷盘，旧完成均因反证转为待核实。缺时间或步号的工具记录保留作反证。三轮混合精度可能保守地保持待核实，这是已知缺口。独立且精确计时的正对照继续完成。agy 102/102，严格 TypeScript 检查和共用接口比对通过。 [骨架 FIX-6](../tui-runtime/REPORT.md#fix-6)

## FIX-7

agy 输出已知原生记录及已绑定的 Stop 终态，由骨架验证共用单链。根前或根后的缺步号、坏步号及未知类型都使完成待核实。正常单轮和父链齐备的合法乱序各发布一次完成。agy 118/118，严格 TypeScript 检查与共用接口比对通过。 [骨架 FIX-7](../tui-runtime/REPORT.md#fix-7)
