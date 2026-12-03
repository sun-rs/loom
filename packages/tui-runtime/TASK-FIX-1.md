# TUI-RUNTIME-FIX-1：修复审计 REJECT 的 9+1 项回归（两包一起）
审计结论：/Users/sun/Code/exp-relay/gates/TUI-RUNTIME-1-2-AUDIT.md（逐条必读，含文件:行与复现方法）。原卡：本目录 TASK.md 与 /Users/sun/Code/exp-relay/agent-tui-runtime-agy/TASK.md。
范围：/Users/sun/Code/exp-relay/agent-tui-runtime（骨架+Claude）和 /Users/sun/Code/exp-relay/agent-tui-runtime-agy（agy），两包都由你改。
逐条修复，每条先把审计的复现探针写成会失败的测试，再修到通过：
1. 派生终态与原生锚点身份约定（agy 10 项失败）；两包 profile.ts/pty-host.ts 修后逐字节一致。
2. 同窗口迟到的重复标记必须使旧归属降级（区分本窗口迟到重复 vs 已证实新轮复用）。
3. Claude 草稿检查器：忙碌画面（esc to interrupt 等）不得判 empty；尾空格/纯空格精确比较；修正只断言 !== exact 的弱测试。
4. 写前复核异常（Enter 未发）记为零 Enter，不得记为可能已提交；对齐上游 onSubmitWritten 时序（PTY 写成功后才通知）。
5. Enter 被扣住时普通 prompt 不得以 native 接纳发布；让上层入口与流明确表达"效果未知/未提交"，且不触发重投。
6. 原生收件独立于终态发布；dispose/重开后未决尝试账本可查询、可核销，并给出带证据的人工处置出口；保留禁止重投。
7. 明确零写的 busy 不得永久缓存；只对在途/未知保持同一请求。
8. dispose 失败后重试必须再次执行清理，不得报告虚假 released。
9. 共用宿主接受 profile 提供的原生路径（如 agy transcript_full.jsonl）；整秒时间按区间处理，结合水位、步序和同秒歧义。
10. 两步写入主流程尽量回到上游 terminal-agent-prompt.ts 的控制流（提交守卫、回执），PROVENANCE 写清沿用与有意改写的边界。
另：agy 包原 REPORT 声称 49/49 全绿但审计实测 39/49，修后在两包 REPORT 写明真实结果。agy 只断言"无结果"的反例需补正向对照，确保终态被丢弃时会失败。
注意：PtyHost 接口之后会新增 Orca daemon 实现（并行卡 ORCA-PTY-HOST-1），接口语义保持宿主无关。
验收：两包 npm test 全过、严格 tsc 过、审计 9 条复现全部转为通过测试。只跑两包专项测试，约 1 小时。
纪律同原卡：不启动 claude/agy；不读凭据；不碰 ccp、Solars、loom_new、线上 release。完成后把修复对照写进两包 REPORT.md 的“FIX-1”节，hc send t46x 一行，然后可退出。
