HOST-2 已交付可独立接入 holder 的两段写入、宿主内回执对账和统一输入队列，20 项专项测试通过，既有自写围栏和账本待 Super 审查。

## 交付

- [OwnerInput](owner-input.ts) 将自动粘贴、Enter、人工输入、resize 和终端应答交给每 PTY 的同一同步队列。最后一次可见画面、焦点、程序代、状态 fence 及人工和尺寸水位复核完成后，同一执行区内执行一次 PTY 系统写。
- [OrcaPtyHost](orca-pty-host.ts) 实现 inspectDraft、paste、submit 和 releaseWrite。释放写票据时保留草稿。conditionalInterrupt 为 false。接入侧可先以 beginWrite 设定持久 actionId，再用 lookupReceipt 查询该动作的两段结算。
- [ReceiptLedger](write-receipts.ts) 在写前落 SQLite 意图，写后持久化请求和实际字节数，分别记录零字节、全写、部分和未知。已存在的 actionId 和阶段直接读取回执。挂起意图被查到时返回 unknown，保留原意图。完整 Enter 的通知在物理写成功且结算落盘后触发。原生程序的轮次及归属由其原生证据确定。
- [会话工厂](owner-input-factory.ts) 直接接 HOST-1 Session 的 master FD、画面和人工写入入口。开窗、焦点、画面缺失或切换连接等条件由 owner 重新核验。人工租约交接通过同步失效钩子撤销自动写票据。业务运行依赖持有 PTY 的 holder，Orca v68 的 write 和 resize 继续使用 HOST-1 协议。

## 来源与迁移

按追加 58 迁到本 worktree 的 packages/pty-holder-write，假 CLI 随包放在 fixtures。跨 worktree 的 v68 和独立 PtyHost 契约暂以绝对路径导入，集成时改为仓内相对路径。按 Orca 833d887e 固定提交比对，30 份原样，32 份裁剪，另有一份 Orca 草稿读法含待批自写变更。假 CLI、现有同步队列、租约围栏、回执账本及其他待审部分已逐项标明，并说明 Orca 为什么只能供部分代码复用。 [PROVENANCE.md](PROVENANCE.md)

## 验证

- 在本包运行 npm ci --no-audit --no-fund、npm run check 和 npm test，均退出 0。专项 20/20，环境为 macOS arm64、Node 25.9.0。用本地假 CLI 驱动真实 Unix PTY、xterm 画面和 SQLite，未启动真实 Claude、agy 或 Codex。
- 弹窗、弹出又消失的权限画面及忙碌场景均扣住 Enter。人工键、resize、应答、焦点丢失与程序换代撤销票据。最后复核抛错时落盘零字节；画面落后原始输出时扣住 Enter。竞争人工键排在当前提交之后，检测到的部分写保留实际 UTF-8 字节数。
- 用独立子进程继承测试 master FD。在 Enter 已写且 SQLite 尚未结算时向该子进程发送 SIGKILL。重开账本为 unknown，同 actionId 的提交再次调用保持 unknown，假 CLI 最终只观察到一次 Enter。
- 草稿尾部空格用例修复前错误放行，修复后扣住 Enter。完整多行草稿保留前后空格后可提交。断开重接后可查已有回执，也能清理旧连接的空票据。

## 缺口

- v68 自动写和对账入口当前在宿主进程内。跨进程调用方接入、FD 热交接中账本串联，以及真实 Claude、agy 版本画面回放未在本卡验证。
- HOST-1 默认工厂挂载人工输入队列。自动写需要调用侧接入可信前台程序、焦点与状态证据；证据缺失时守卫拒写。agy 仅核验可确认的单行草稿；其他画面保留草稿交给人工。
- 同步围栏约束已交给宿主处理的输入和输出。CLI 自己在读取 PTY 字节前仍可能切换内部程序状态，原生轮次归属须独立核验。
