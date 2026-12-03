# TUI-RUNTIME-1：Claude 的 hc-tui OAR 自定义 Runtime（仓外模块，MVP）
目标：顶层是 OAR Session API，内部是 hc 托管的 Claude 原生 TUI。用户原话与裁定见 /Users/sun/Code/loom-pilot2/.project/notes/super-decision-2026-11-30-state-from-hc.md 追加 49–52（必读）。
必读设计与依据：
- /Users/sun/Code/exp-relay/tui-oar/DESIGN.md（主设计，本卡按它实现 Claude 部分）
- /Users/sun/Code/exp-relay/agent-cube/调研报告-统一AgentAPI-Cube-2026-12-03.md、agent-cube/oar-source/REPORT.md（含已通过类型检查的 createHcTuiRuntime 草图）
- /Users/sun/Code/exp-relay/agent-lib-compare/REPORT.md 第 6 节
- /Users/sun/Code/exp-relay/final-design/FINAL-DESIGN.md（v3，A/B 层只消费本模块的 OAR 接口）

要做：
1. 在本目录建独立 TS/Node 包。依赖只许 Node 内置、本目录文件、@botiverse/oar 精确锁 0.130.1（参照 /Users/sun/.loom-cell/active/node_modules/@botiverse/oar）。用 defineRuntime({id:'hc-tui',session}) + @botiverse/oar/kernel 实现 AdapterSession，导出 cubeRuntimes() = createRuntimeRegistry([...defaultRuntimes.list(), hcTui])。
2. PTY 宿主接口 PtyHost（status/subscribe 带 seq 与快照、paste、submit、interrupt、读取原生会话记录路径），hc 为第一个实现（参数数组调用 hc CLI，不经 shell），另附内存 MockPtyHost 供测试。以后换 loom holder 只换实现。
3. 从 Orca 抽取复制（不要从零写）：两步写入（粘贴→复核→Enter，前后各复核、遇弹窗扣住 Enter）、分段回执 input_accepted/turn_started、Claude 会话记录读取器（根输入、最终回复、登录/API 错误、end_turn）。源码在 /Users/sun/Code/exp-relay/orca（优先检出提交 05129c1；本地若无该提交，用当前 HEAD 并在 PROVENANCE.md 记下实际提交）。每个抽出文件头保留 MIT 声明与源路径+提交。用户已获作者个人使用授权。
4. 我们的补充：输入账本（inputId、随机标记、正文摘要、发送前原生水位）→ 在 transcript 中回认唯一根用户输入，排除旧回合、助手复述、重复候选、人工并行输入；证据不足或冲突一律 verifying/unknown，未知时绝不重投；回合边界按 DESIGN.md（working→blocked→working 同一轮；最终消息/取消/失败才结案）；abort 用原生中断。
5. 测试：只用既有录制回放（/Users/sun/Code/exp-relay/fixture-lab、tui-host-0 下的 Claude 样本，及 tui-oar/DESIGN.md 列出的录制）+ MockPtyHost 合成反例：两次 idle 间换代、人工草稿后换轮、粘贴后弹窗、Enter 或回执丢失、手动输入同样文字、助手复述、重复标记、断流后补快照。验收：零错绑输入、零完成误判、未知回执零重投、回合结束精确归属。
6. 交付 REPORT.md（中文，第一行一句话结论；含反例逐条结果、抽取文件清单与出处、已知缺口）。

纪律：
- 时限约 1 小时；只跑本包专项测试，禁止全量/大范围测试，禁止跑 loom_new 全套。
- 不启动 claude、agy 真机（agy 停用中；Claude 额度要省）；不读/打印任何凭据；不读不改 /Users/sun/Code/ccp；不碰 Solars；不改 loom_new 与线上 release。
- agy 部分不在本卡（后续 TUI-RUNTIME-2），但接口要预留 profile。
- 完成后 hc send t46x 一行（结论+REPORT 路径），然后可退出。
