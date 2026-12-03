# TUI-RUNTIME-2：hc-tui Runtime 的 agy profile（仓外模块，与 TUI-RUNTIME-1 并行）
目标：让 hc-tui OAR Runtime 也能承载 agy 原生 TUI（高级角色用）。不用 `agy -p`。裁定见 /Users/sun/Code/loom-pilot2/.project/notes/super-decision-2026-11-30-state-from-hc.md 追加 49–53（必读）。
并行关系：TUI-RUNTIME-1（worker t49k）正在 /Users/sun/Code/exp-relay/agent-tui-runtime 做 Runtime 骨架、PtyHost 接口和 Claude profile。你只在本目录工作，不改它的目录。开工先读它的 TASK.md 和已有 src（若已有 profile/PtyHost 接口就对齐；没有就在本目录定义 `TuiProfile` 接口草案并在 REPORT 里写明，之后合并）。可 hc send t49k 一句话协调接口，别打断它太多。
必读：/Users/sun/Code/exp-relay/tui-oar/DESIGN.md（agy 各行）、agent-cube/tui-libs/REPORT.md、agent-lib-compare/REPORT.md 第 5–6 节、agent-cube/oar-source/REPORT.md。
要做：
1. 从 Orca 上游最新源码抽取复制（/Users/sun/Code/exp-relay/orca-upstream，HEAD 833d887e；注意 /Users/sun/Code/exp-relay/orca 不是 Orca 源码）：agy brain/会话记录解码、agy 弹窗与阻塞画面规则（权限、登录、信任、启动公告、额度/403）、OSC 7501 相关识别、agy 的两步写入差异。文件头保留 MIT 声明与源路径+提交。用户已获授权，不要从零写。
2. 我们的补充：agy 的输入回认（随机标记、发送前水位、排除复述与人工输入）、回合边界（需要收件证据+独立终态两者，只有正文不结案；后台仍忙、额度被拒却"正常结束"、输入被截断都要识别为非成功）、账号级 403/普通 429/连接故障/退出分别记录。证据不足一律 verifying/unknown，未知不重投。不把 agy 私有 SQLite 当权威。
3. 测试：只用既有 agy 录制（/Users/sun/Code/exp-relay/fixture-lab、tui-host-0 下 agy 样本、tui-oar/DESIGN.md 列出的录制）+ 合成反例（上述各类 + 粘贴后弹窗、Enter 丢失、断流补快照）。
4. 交付本目录 REPORT.md（中文，第一行一句话结论；反例逐条结果、抽取清单与出处、与 TUI-RUNTIME-1 接口的对齐情况、缺口）。
纪律：约 1 小时；只跑本目录专项测试，禁止全量；绝不启动 agy 或 claude（agy 停用中）；不读/打印凭据；不碰 /Users/sun/Code/ccp、Solars、loom_new、线上 release。完成 hc send t46x 一行，然后可退出。
