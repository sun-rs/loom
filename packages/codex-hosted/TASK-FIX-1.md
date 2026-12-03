# CODEX-HOSTED-FIX-1：以 Orca 的 Codex 共享 app-server 代码为基线重建宿主与代理，修复审计 10 项回归
审计：/Users/sun/Code/exp-relay/gates/CODEX-HOSTED-1-AUDIT.md（逐条必读）。裁定：/Users/sun/Code/loom-pilot2/.project/notes/super-decision-2026-11-30-state-from-hc.md 追加 54、56、57（必读）。
用户原话（追加 57）：“Codex 自己appserver方案成立，oar去适配，这里是尽最大可能复用oar组件，因为这个方式比oar原生只是多了一点接入方式代码。”
分工原则：
- **宿主、进程、端点、共享 server 管理、中继** → 复制 Orca：/Users/sun/Code/exp-relay/orca-upstream（833d887e，MIT，已获授权）src/main/codex/app-server/（connection、handshake、handshake-exit-proof、process-tree-kill、relay、relay-ack-floor、record-dispatch、exit-error、frame-size-error 等）和 app-server/shared-servers/（server-key、pool、lease、lease-host、lease-queue、keep、hang-watch、backlog、requests、frames、relay、open-work 等），端点所有权复制 src/main/daemon/endpoint/publication/daemon-endpoint-ownership.ts、daemon-endpoint-probe.ts、identity/daemon-pid-file-parse.ts。整文件复制再裁剪（剥离 Electron/DB/遥测），禁止按理解重写。
- **会话语义、事件投影、steer/queue/deliver** → 尽最大可能复用 OAR 0.130.1 公开组件（codexRuntime.session 等），本包只加“连接到托管 server”的接入代码。
- 本包已有代码中被 Orca 覆盖的部分删掉替换；保留的自写只限胶水。PROVENANCE.md 逐文件标 原样/裁剪/胶水 并写删改理由。
逐条修复审计 1–10（每条先把审计复现写成会失败的测试再修）：探测不确定≠失败、替换前须有该代退出证据；socket 私有绑定+可核验发布；PID 实例身份与原子登记、进程组回收确认；模型守卫改为白名单（只放行审核过的 RPC/字段/模型，其余明确拒绝，改路封禁跨宿主重启持久）；两侧共用同一准入判断、when_idle 语义符合 OAR deliver 约定；退订跟踪与按原生状态解冲突；队列条目创建者/最后修改者归属，不全标未知；接回宿主时比对显式启动设置身份（不落敏感值）；WebSocket 逐跳背压、分段收包、关闭握手、RFC 6455 校验（若 Orca 有现成实现优先复制）。
验收：npm test 全过、严格 tsc（不加 skipLibCheck）过、审计 10 条复现全部转为通过测试。允许一次小规模真机回归（默认账号、只 gpt-6.2-sol、无副作用小问题）复核共连、steer、双向中断、重连与 Luna 无调用。
纪律：约 1 小时；只跑本包专项测试；禁止 b 号 BillieFitser、免费档、Luna；不读/打印凭据；不启动 claude/agy；不碰 ccp、Solars、loom_new、线上 release、本机 pid 26721。REPORT.md 增“FIX-1”节写修复对照与真实测试结果。完成 hc send t46x 一行，然后可退出。
