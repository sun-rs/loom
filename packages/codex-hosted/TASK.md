# CODEX-HOSTED-1：loom 托管 Codex app-server，OAR 与原生 TUI 共连（仓外模块）
裁定：/Users/sun/Code/loom-pilot2/.project/notes/super-decision-2026-11-30-state-from-hc.md 追加 45、53、54（必读）。前置实测：/Users/sun/Code/exp-relay/codex-remote-probe/REPORT.md（转接器与 runtime 草图、实测事件、Luna 标题问题）。共用骨架参考 /Users/sun/Code/exp-relay/agent-tui-runtime（同风格，cubeRuntimes 注册）。
要做（独立 TS 包，依赖只许 Node 内置、本包、@botiverse/oar 精确 0.130.1；WebSocket 客户端若必须用库，优先 Node 内置能力，确需第三方须在 REPORT 说明理由）：
1. AppServerHost：按（project, account/CODEX_HOME）托管一个 `codex app-server --listen unix://<sock>`；启动、就绪探测、健康、重启、回收；loomd 重启后能重新发现并接回已在跑的 server（server 不随 OAR 客户端退出）。不读 auth.json 等凭据，只传路径/环境。
2. codex-hosted runtime：defineRuntime 包 OAR 公开的 codexRuntime.session，命令指向本包转接器（stdio JSONL ↔ unix WebSocket），参数校验不符即报错退出。新建线程由宿主完成（thread/start → 立即 thread/name/set 预命名 → 必要时首轮），再交 OAR resume 与 TUI 接入。
3. TUI 启动器：生成 `codex resume --remote unix://<sock> -m gpt-6.2-sol <thread>` 的参数数组（供 hc run）。
4. 两路输入策略：线程空闲时 OAR prompt；已 working 时 OAR 侧走 steer（expectedTurnId）或原生 thread/queue（按 OAR 能力），不盲发 turn/start；TUI 侧输入经 clientId/item 归属为"人类输入"，在 OAR records 中可区分来源。
5. Luna 守卫：验证"预命名"是否足以阻止 TUI 的自动标题调用（gpt-5.6-luna）；不足则找可用配置开关，或在 socket 前加过滤代理拒绝非 gpt-6.2-sol 的 thread/start/fork。必须给出实测结论。
6. 测试：模拟 app-server 的契约测试为主；允许小规模真机（Codex 默认账号、只 gpt-6.2-sol、无副作用小问题，hc 起 TUI）覆盖：OAR 发→TUI 见；TUI 发→OAR 见且归属为人类；一方 working 另一方输入（steer/排队）；双向中断；OAR 客户端退出后 server 与 TUI 不受影响并可重连；server 重启后的恢复；Luna 守卫。
7. 交付 REPORT.md（中文，第一行一句话结论，含实测命令与结果、缺口）。
纪律：约 1 小时；只跑本包专项测试，不跑全量；禁止 Codex b 号 BillieFitser、免费档、Luna（如再触发须立即停并披露）；不读/打印凭据；不启动 claude/agy；不碰 ccp、Solars、loom_new、线上 release；不动本机已存在的 managed app-server daemon（pid 26721）。实验进程全部回收。完成 hc send t46x 一行，然后可退出。
