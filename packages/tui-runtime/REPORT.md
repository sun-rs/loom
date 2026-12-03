`packages/tui-runtime` 已迁入 `cube/tui-runtime`，在新位置通过 51/51 项专项和严格 TypeScript 检查，业务经 `PtyHost` 注入宿主。

## 装配

- `createTuiRuntime(resolve)` 用 `defineRuntime` 注册 ID `tui`，派生帧的前缀为 `tui/`。`cubeRuntimes(resolve)` 把这个适配器加入 OAR 的默认注册表。`isTuiSession` 用于从 OAR 会话取得扩展输入和对账接口。
- resolver 返回已授权的 `PtyHost` 和可选 profile。Claude 使用默认 `claudeProfile`，agy 从相邻包注入。`PtyHost`、`MockPtyHost` 和两份共用类型文件继续保留。真实进程、草稿读取及写回执将由 PTY holder 提供，本卡只验证 Mock 和录制。
- `prompt` 和 `promptVerified` 共用冻结请求。普通 `prompt` 沿用 OAR 的 `accepted` 或 `rejected`；`response.body.native` 带 Enter 状态与防重投信息，TUI 扩展 `promptVerified` 可返回 `verifying`。原生根收件可以先于终态发布。

## 移除项

- `src/hc-pty-host.ts` 与 `src/hc-wire.ts`，包括 `HcPtyHost`、`launchClaudeTerminal`、HC 原始帧／RPC、启动、附着、默认读屏及 PTY 专用写入。`hc-tui`、`HcTuiSession`、`createHcTuiRuntime`、`isHcTuiSession` 由相应的中性 `tui` 接口名称接替。
- 只被已移除 HC 读屏／传输引用的 `src/vendor/agent-prompt-injection.ts`、`terminal-composer-draft.ts`、`claude-model-wait-screen.ts`。当时保留的 Orca 两步写入器及守卫在 FIX-2 移交给 holder。
- `test/hc.test.ts`、`test/replay-hc.mjs`、HC 录制矩阵和 W1 状态断言，以及默认 Claude 读屏专项。原 `test/hc.test.ts` 的纯 Mock 提交时序用例迁入 `test/runtime.test.ts`，历史分页断言保留。新位置的测试读取包内 Claude 原生 JSONL 和 OAR NDJSON。 [Claude JSONL](fixtures/claude.jsonl) · [OAR NDJSON](fixtures/recorded-oar-claude.ndjson)

## 验证

分支以 `cube/base` 的 `03d68440` 为起点。两包分别在其目录重新离线安装锁定依赖，用 Node 25.9.0 执行 `npm test`，骨架 **51/51**、agy **76/76**，均为零失败和零跳过。TypeScript 5.9.3 用 `--strict --noEmit --allowImportingTsExtensions --target ESNext --module NodeNext --moduleResolution NodeNext --types node` 检查每包 `src` 和 `test` 的全部 `.ts` 及依赖声明。两份 `profile.ts`、两份 `pty-host.ts` 分别经 `cmp` 确认字节一致。依赖锁仍使用 OAR 0.130.1。 [agy 验证](../tui-runtime-agy/REPORT.md)

## FIX-1

迁移前审计得到骨架 43/43、agy 39/49，纠正了 agy 初报的 49/49。FIX-1 在原目录验证为骨架 56/56、agy 77/77。派生终态使用独立的事件 ID 和原生锚点，迟到同窗重复降级，零 Enter 与未知单独记录，原生收件独立于终态，未决尝试可重开对账和人工核销，明确零写可重试，失败的清理可重试，agy 时间按区间与步序核验。迁移后专项去掉了只验证旧传输和读屏的 5 项，保留其余回归路径。

## Orca 与已审批代码

- **Orca 原样**。`src/vendor/claude/trimmed-string.ts` 和 `ORCA-LICENSE`。
- **Orca 裁剪**。`src/vendor/claude/` 下的 `claude-transcript-root-prompt.ts`、`claude-transcript-prompt.ts`、`claude-transcript-turn-end.ts`、`claude-structured-item-translation.ts`、`claude-internal-message-content.ts`、`claude-pasted-content.ts`、`claude-tool-content.ts`、`transcript-turn-markers.ts`、`session-record-fields.ts`。
- **胶水**。`src/vendor/claude-transcript.ts`、`src/profile.ts`、`src/pty-host.ts` 组合上游解析器和 holder 端口。
- **迁移基线的审批记录**。追加 62 对 `src/index.ts` 90 行、`src/session.ts` 795 行、`src/transcript.ts` 85 行、`src/claude-profile.ts` 68 行、`src/mock-pty-host.ts` 96 行、`test/runtime.test.ts` 600 行，的合计 1,734 行作了审批，`session.ts` 为暂行批准。FIX-2 按下节裁剪和迁移，逐文件审批与 Orca／OAR 对照见出处记录。 [PROVENANCE](PROVENANCE.md)

## FIX-2

`c58c91a8` 上的四项复审探针先转为失败测试，然后验证修复。测试使用公开会话入口、Mock 和临时 JSONL。

| 复审阻断 | 修复及判定 |
| --- | --- |
| 迟到的同轮工具步 | 发现已结案转录新增记录后，从冻结水位复用相同的根候选和终态裁决。先落工具步和结案后才落工具步均无有效 completed；后一种追加撤销证据。已证实独立的新根轮保留原结案。 |
| OAR 顶层结果 | 直接返回 `sealSession` 的 `prompt`，让官方入口完成 UUID 检查和两态投影。适配器保留同 ID 在途控制，已写或部分写的细节进入 `response.body.native`。通过声明为官方 `Session` 的穷尽分支验证。 |
| 路径检查 | 写前先调用 profile 的路径谓词，拒绝错误命名的已授权转录。实际入口用 `fixture.other` 验证零写，合法路径继续覆盖 full／compact 与整秒对账。 |
| 跨 open 账本 | 未决状态只保存控制 ID、序号、摘要、原件范围和裁决引用。用户收件从已核验的原生输入恢复。完成正文由本 open 的 OAR 帧提供；关闭后将已完成状态缩为防重投记录。小缓冲新 open 无法取得旧正文，也不会为旧 ID 再写。 |

Orca 的 `agent-prompt-submission-verification.ts` 以 lifecycle、hook 和屏幕输出判断提交活动，`terminal-agent-status-and-submission.ts` 依赖 Orca 的终端状态、worktree 和进程代串行。复查两者后，将前者的本地裁剪副本与重复的本地两段写／许可守卫一起移除，转录资格继续使用相同候选窗口裁决。 [PROVENANCE](PROVENANCE.md)

### Holder 对接与验证

- 按追加 63 注入 `OrcaPtyHost.send(sessionId, actionId, text, expect)`。`sessionId` 使用绑定的 PTY 地址，`actionId` 使用 OAR request ID。封套正文与预期快照只传一次。`response.body.native.write` 保留 holder 的 `{actionId,outcome,paste,submit}`，使用 holder 的 `zero/pasted/submitted/unknown` 总体判定。响应丢失时调用一次同 actionId 的只读 `getSendReceipt`；本包无额外写入、写锁或回执账本。
- 当前 `OrcaPtyHost.nativeSessionFile()` 返回 `null`。整合仍需给会话注入获准的转录路径和可信的原生 working/done/Stop。对照到的 HOLDER-1 使用 owner 连接，能力 `terminalSendReceipts` 控制 v68 帧中的 `terminal.send` / `terminal.sendReceipt`。这层协议、token 和人工输入租约由 holder 所有。本卡对照实现签名并执行离线 Mock，真实跨进程联测由 HOLDER-1 验证。
- 新探针修前骨架 50/53，agy 76/79。最终 `npm test` 骨架 53/53、agy 79/79。TypeScript 5.9.3 严格检查源码、测试及依赖声明通过。`profile.ts`、`pty-host.ts` 两套副本分别逐字节相同。`session.ts` 由 795 行减至 384 行，移入 `session-evidence.ts` 的是既有的观察与归属。删除了本地重复写入器、守卫和回执构造，两个包非空生产源码行数由 4,039 降为 3,688。按照去除逐字迁移、已复制 holder 定义、import 与注释的口径，新增或改写生产逻辑与胶水 149 行。
- 按 `cube/base` 的 `ARCHITECTURE.md`，L2 只声明结构端口并消费 holder 回执。清除第二份物理写入、守卫与回执构造。agy 也移除了 `withAgyPtyHost` 装饰器及本地粘贴延时，只保留纯原生规则。生产源码无同层跨包 import，agy→骨架的跨包引用只在离线集成测试中。
- AGY-STATE-1 中缺少 `continuationActive` 的普通 Stop，以及定时器和后台任务的「本轮已结束·等待后台」显示，列入整合待办。 [agy 整合待办](../tui-runtime-agy/REPORT.md#agy-state-1-整合待办)

## FIX-3

- 旧工具步即使在独立新根之后落盘，原生时间在旧轮边界内仍交由原 profile 裁决。审计水位止于首条排除记录之前。早落、结案后落和新根后落均使旧轮待核实。没有旧轮反证时保留完成。
- `submit=unknown/receipt_missing` 保持 Enter 暂未知。原 actionId 的后续只读回执可在原生 working 之前确认提交或明确零写。已有 working 覆盖的轮也可用唯一原生根输入和终态完成对账。Mock 时序测试中的原发送只调用一次。
- 独立轮的旧标记复用按 `generation/start/end` 发布一次冲突帧。追加该轮回复和普通人工输入后仍只有原通知，旧轮保持完成。

在 `a0e65e70` 上先复现三项失败。修复后两包 `npm test` 为骨架 57/57、agy 80/80。两包严格 TypeScript 检查包含依赖声明，`profile.ts` 与 `pty-host.ts` 的两份副本逐字节一致。`session.ts` 385 行，生产 diff 新增侧 32 行，含改写和注释。 [FIX-2 复审](</Users/sun/Code/exp-relay/gates/TUI-RUNTIME-FIX-2-AUDIT.md>)

## FIX-4

- 正常发送直接消费 holder 的终态。发送响应丢失后，原 prompt 返回待核实，运行时以同一 actionId 发出一次后台只读回查，等待 HOLDER-1 R1 的共享结算。未结算的尝试不认领原生根输入。模拟 Enter 明确为零的回执在人工根之前、之后和 done 之后到达，三种顺序均无收件、无结案，始终只有一次 paste。
- 删除刷新扫描内的回执轮询。后台回查的截止时间为 30 秒，人工核销或关闭会话会取消等待，超时后的迟到结果不再更新尝试。挂起回查时刷新可以返回，人工核销后下一条 prompt 可以执行。已结算但写效果未知时，仍可用可信且唯一的原生证据对账。
- 独立新根及其父链优先于时间区间。有单调步号时按下一根切分。工具步时间落在旧轮所在的整秒内，跟随新根同批或分批落盘均保留旧完成。属于旧根的无时间戳工具步在第三轮出现后补落，仍撤销旧完成。审计水位限于首条排除记录之前。

在 `e9e50cf8` 上先复现三项失败。修后骨架 62/62、agy 83/83，两包严格 TypeScript 检查及共用接口逐字节比对均通过。生产 diff 新增或改写 30 行、删除侧 33 行。`session.ts` 395 行。 [FIX-3 复审](</Users/sun/Code/exp-relay/gates/TUI-RUNTIME-FIX-3-AUDIT.md>)

运行时使用 Mock 验证 HOLDER-1 R1 的共享终态、取消与超时。核对 holder 提交 `86591038`，服务端在途回查已等待同一结果，`OrcaPtyHost.getSendReceipt` 客户端仍为双参数。运行时端口传入可选 `AbortSignal`，真实客户端向 v68 请求转发取消信号仍需 HOLDER-1 接通。

## FIX-5

- 逐段使用 holder 回执结算。只有确认的零写或全写组合进入终态，任何未知、部分写、缺行或读账错误都保持 pending。原生根与 Stop 齐备也不能认领 pending 请求。此政策取代 FIX-4 对未知写效果的处理。
- 直接返回与同 actionId 回查使用同一个结算函数。两种路径的全零回执都发出 `refused/not_sent` 输入帧，成功提交都发出 `written/native_receipt_pending` 输入帧。帧包含 holder 回执。
- 只有 holder 新 working 和独立原生根都已证实时才切窗。先切窗再判同窗根冲突，保留三轮混合精度下的旧结案。工具先落盘且归属未定时报告待核实，确认新根后复用旧结案，历史 `turn_ended` 只发一次。

在 `115d3dac` 上先复现失败。修后骨架 77/77、agy 92/92，包含审计 `lookup.log` 与 `multi.log` 的各变体。两包严格 TypeScript 检查和共用接口逐字节比对通过。生产新增或改写 30 行、删除 35 行，`session.ts` 393 行。另核对 holder 提交 `b8b1f034` 已向 v68 请求转发 `AbortSignal`。本轮回放使用 Mock 与临时转录。 [FIX-4 复审](</Users/sun/Code/exp-relay/gates/TUI-RUNTIME-FIX-4-AUDIT.md>)

## FIX-6

- 恢复 `115d3dac` 的根候选判据。只看到明确晚于旧 done 的人工根时，旧请求保持待核实，等旧根和最终回复补齐。同批出现两个可能属于旧轮的输入根，会在发布收件前报冲突。
- 在完整转录批次中沿父链核对旧轮。父记录晚于子记录落盘也可追溯。两条不同的最终回复、缺原生时间的额外记录，以及 agy 缺步号的记录都保留作反证。已发布的历史结束帧保持一条，发现反证后当前查询返回待核实。
- 三轮混合精度下，新轮工具的整秒区间可能与旧 done 重叠。证据不足以区分时保留待核实。毫秒时间和独立根证据齐备的对照继续完成。P1 的未知回执隔离与 P2 的单一结算保持通过。

在 `886e8c59` 上先复现审计 `attribution`、`extra` 和 `order` 探针。修后骨架 94/94、agy 102/102，严格 TypeScript 检查和共用接口逐字节比对均通过。生产新增或改写 20 行、删除 20 行。`session.ts` 393 行，已验证路径使用 Mock 和临时转录。 [FIX-5 复审](</Users/sun/Code/exp-relay/gates/TUI-RUNTIME-FIX-5-AUDIT.md>)

## FIX-7

Claude 与 agy 共用单链完成证明。发送前水位之后、holder 终态之前的每条原生记录都必须能从匹配根沿父链走到唯一终稿。链中标识唯一、每步后继唯一、原生时间按窗口内的可行区间单调，agy 所需的步号必须连续。JSONL 落盘顺序可以不同于链顺序。终稿必须为链尾，其后的同链记录使当前结果回到待核实。

转录读取保留解码失败这一事实。缺时间、缺父、缺步号、坏步号及未知原生类型均无法作为完成依据。Claude 解码原生终稿，agy 将已绑定的 Stop 信号和链尾记录转成统一终态。两包的链和终稿资格由同一处判定。混合精度歧义仍作待核实。

在 `eee48eb1` 上先运行 30 组审计用例。修后骨架 117/117、agy 118/118，涵盖正常单轮、合法乱序、审计反例及迟到解码失败。严格 TypeScript 检查和共用接口逐字节比对通过。生产新增或改写 40 行、删除 64 行，净删 24 行。`session.ts` 393 行。验证使用 Mock 和临时转录。 [FIX-6 复审](</Users/sun/Code/exp-relay/gates/TUI-RUNTIME-FIX-6-AUDIT.md>)

## FIX-8

Claude 将 `system/turn_duration` 解码为中性元数据，保留原生历史和转录水位。链验证从输入归属到终稿均略过这类记录。沿用 Orca `833d887e:src/main/claude/transcripts/claude-transcript-import-plan.ts` 的原有类型判定，范围限于本次录制中的耗时记录。

仓内样本与 fixture-lab 样本字节一致。第 8–12 行保留 UUID、父链、原生顺序和相对时间，适配 Mock 会话绑定及冻结输入。该正例修前为 verifying。修后全五行、终稿后迟到耗时行、省略耗时行及权限恢复四个回放均为一次收件、一次完成。终稿后追加真实工具仍使结果待核实。

骨架 117/117、agy 118/118，严格 TypeScript 检查及共用接口比对通过。生产新增或改写 7 行，测试改写 8 行。按追加 71，本轮交付范围限于这一项常见场景。 [FIX-7 复审及已知缺口](</Users/sun/Code/exp-relay/gates/TUI-RUNTIME-FIX-7-AUDIT.md>)
