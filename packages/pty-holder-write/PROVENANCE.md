# HOST-2 源码来源

Orca 基线为 `833d887e90db420292bc6613006c615cd7e9e9a1`。先从该提交整文件取出，再在 `upstream/` 内裁剪。TypeScript 保留 MIT、源路径和提交头。JSON 规则保持逐字节一致。MIT 全文见 [LICENSE](LICENSE)。

`src/…` 既是 Orca 源路径，也是本包 `upstream/` 下的相对路径。表中行数以去掉新增 MIT 来源头后的 diff 为准。可用 `git -C /Users/sun/Code/exp-relay/orca-upstream show 833d887e90db420292bc6613006c615cd7e9e9a1:<源路径>` 取原件，再与本地文件的 `tail -n +5` 做统一 diff。JSON 和 LICENSE 可直接用 cmp。

Super 批准的基线为 owner-input 五块共 321 行及写侧委托 59 行。按同批要求将水位块从 116 行减为 80 行，合并后 owner-input 五块共 284 行。 [裁决账本追加 62](/Users/sun/Code/loom-pilot2/.project/notes/super-decision-2026-11-30-state-from-hc.md:347)

| Orca 源路径 | 分类 | 对比及裁剪依据 |
| --- | --- | --- |
| `LICENSE` | 原样 | 内容与上游相同。 |
| `src/main/daemon/emulation/headless-terminal-rows.ts` | 裁剪 | 只调整独立 ESM 的本地 import 后缀及 JSON 导入，算法保持。 `2+/2-`。 |
| `src/main/daemon/emulation/terminal-screen-projection.ts` | 裁剪 | 保留可见行投影和草稿复原。删滚屏尾部投影，改用结构化 emulator 接口。 `8+/36-`。 |
| `src/main/daemon/server/daemon-request-router.ts` | 裁剪 | 保留 Orca write/resize、record/clear input 与 session-lost。用 HOST-1 请求形状，转交 owner 队列。 `33+/284-`。 |
| `src/main/daemon/transport/client/daemon-client-notify-settlement.ts` | 裁剪 | 只调整独立 ESM 的本地 import 后缀及 JSON 导入，算法保持。 `3+/3-`。 |
| `src/main/daemon/transport/client/daemon-responsive-deadline.ts` | 原样 | 内容与上游相同。 |
| `src/main/runtime/agent-state-rules/active-agent-state-rules.ts` | 裁剪 | 保留随包规则与惰性编译缓存，删规则热替换。 `3+/21-`。 |
| `src/main/runtime/agent-state-rules/agent-state-rule-matchers.ts` | 裁剪 | 只调整独立 ESM 的本地 import 后缀及 JSON 导入，算法保持。 `1+/1-`。 |
| `src/main/runtime/agent-state-rules/agent-state-rule-pattern-safety.ts` | 原样 | 内容与上游相同。 |
| `src/main/runtime/agent-state-rules/agent-state-rules-bundle.ts` | 裁剪 | 只保留随包版本，删动态下载、覆盖及网络 bundle 校验。 `1+/61-`。 |
| `src/main/runtime/agent-state-rules/agent-state-rules-catalog.ts` | 裁剪 | 只调整独立 ESM 的本地 import 后缀及 JSON 导入，算法保持。 `15+/15-`。 |
| `src/main/runtime/agent-state-rules/agent-state-rules-release.json` | 原样 | 内容与上游相同。 |
| `src/main/runtime/agent-state-rules/agent-state-rules-schema.ts` | 裁剪 | 只调整独立 ESM 的本地 import 后缀及 JSON 导入，算法保持。 `5+/5-`。 |
| `src/main/runtime/agent-state-rules/agent-state-text-anchors.ts` | 裁剪 | 只调整独立 ESM 的本地 import 后缀及 JSON 导入，算法保持。 `6+/6-`。 |
| `src/main/runtime/agent-state-rules/antigravity-text-composer.ts` | 裁剪 | 只调整独立 ESM 的本地 import 后缀及 JSON 导入，算法保持。 `2+/2-`。 |
| `src/main/runtime/agent-state-rules/antigravity.json` | 原样 | 内容与上游相同。 |
| `src/main/runtime/agent-state-rules/blocked-text-layer.ts` | 裁剪 | 只调整独立 ESM 的本地 import 后缀及 JSON 导入，算法保持。 `5+/5-`。 |
| `src/main/runtime/agent-state-rules/claude.json` | 原样 | 内容与上游相同。 |
| `src/main/runtime/agent-state-rules/cline.json` | 原样 | 内容与上游相同。 |
| `src/main/runtime/agent-state-rules/codex.json` | 原样 | 内容与上游相同。 |
| `src/main/runtime/agent-state-rules/copilot.json` | 原样 | 内容与上游相同。 |
| `src/main/runtime/agent-state-rules/cursor.json` | 原样 | 内容与上游相同。 |
| `src/main/runtime/agent-state-rules/dsh.json` | 原样 | 内容与上游相同。 |
| `src/main/runtime/agent-state-rules/hermes.json` | 原样 | 内容与上游相同。 |
| `src/main/runtime/agent-state-rules/omp.json` | 原样 | 内容与上游相同。 |
| `src/main/runtime/agent-state-rules/opencode.json` | 原样 | 内容与上游相同。 |
| `src/main/runtime/agent-state-rules/opencode2.json` | 原样 | 内容与上游相同。 |
| `src/main/runtime/agent-state-rules/pi.json` | 原样 | 内容与上游相同。 |
| `src/main/runtime/agent-state-rules/prime-agent.json` | 原样 | 内容与上游相同。 |
| `src/main/runtime/agent-state-rules/unknown-pane.json` | 原样 | 内容与上游相同。 |
| `src/main/runtime/orchestration/terminal-authority/views/worker-terminal-redaction.ts` | 裁剪 | 只调整独立 ESM 的本地 import 后缀及 JSON 导入，算法保持。 `1+/1-`。 |
| `src/main/runtime/terminal/input/agent-prompt-signals.ts` | 裁剪 | 保留 Orca 的等待与活跃断言，删应用写入选项、signal 合并及观察 Promise 包装。 `0+/44-`。 |
| `src/main/runtime/terminal/input/terminal-agent-prompt-guards.ts` | 裁剪 | 保留画面的提交守卫。删 Runtime handle、异步追平和 hook 组合。仅排除证明属于本次的完整草稿，按整个可见画面扫阻塞。 `7+/260-`。 |
| `src/main/runtime/terminal/input/terminal-agent-prompt.ts` | 裁剪 | 保留整帧粘贴、同步 Enter 守卫及写后回调。剪去应用 Runtime 继承链、Windows 临时文件、OMP 合并写、应用等待和自动补 Enter。等待在宿主队列外，结算改按物理字节，原生轮次结算留在调用侧。 `25+/302-`。 |
| `src/main/runtime/terminal/wait/antigravity-permission-prompt-context.ts` | 裁剪 | 只调整独立 ESM 的本地 import 后缀及 JSON 导入，算法保持。 `2+/2-`。 |
| `src/main/runtime/terminal/wait/antigravity-permission-prompt.ts` | 裁剪 | 只调整独立 ESM 的本地 import 后缀及 JSON 导入，算法保持。 `3+/3-`。 |
| `src/main/runtime/terminal/wait/antigravity-readiness-screen.ts` | 裁剪 | 保留 agy composer 框、登录、忙碌和 announcement。删 title 探测入口，导出已有的 cursor 与 footer 规则。 `5+/24-`。 |
| `src/main/runtime/terminal/wait/blocked-tail-screen-clear.ts` | 裁剪 | 保留 Orca 的画面追平判定，删应用层 stale blocker 清除及等待。 `0+/37-`。 |
| `src/main/runtime/terminal/wait/claude-open-dialog-hold.ts` | 裁剪 | 保留可见 Claude 弹窗、选项及选中行检测。删 IPC hook 等候、超时和工具警告摘要。 `0+/68-`。 |
| `src/main/runtime/terminal/wait/launch-unexpected-composer-text.ts` | 裁剪 | 保留 agy 框内已有草稿的引导行、分隔行、busy 和 picker 检测，删 Runtime 等候缓存。 `0+/58-`。 |
| `src/main/runtime/terminal/wait/startup-dialog-blocked-signals.ts` | 裁剪 | 只调整独立 ESM 的本地 import 后缀及 JSON 导入，算法保持。 `1+/1-`。 |
| `src/main/runtime/terminal/wait/terminal-wait-tail-window.ts` | 原样 | 内容与上游相同。 |
| `src/shared/agent-launch/catalog/tui-agent-config-types.ts` | 原样 | 内容与上游相同。 |
| `src/shared/agent-launch/catalog/tui-agent-config.ts` | 裁剪 | 保留代理配置表、前台标记和启动信号，删桌面 launcher 环境映射。 `3+/17-`。 |
| `src/shared/agent-launch/catalog/tui-agent.ts` | 原样 | 内容与上游相同。 |
| `src/shared/agent-launch/startup/agent-prompt-injection.ts` | 裁剪 | 保留括号粘贴编码、精确草稿与摄入时序。删 OMP 合并写、Windows 输入突发重投预算、占位符近似匹配和分包。 `3+/167-`。 |
| `src/shared/agent-launch/startup/agent-tui-input-clear.ts` | 原样 | 原样保留清理与行计数。释放票据时保留草稿，粘贴时序使用行计数。 |
| `src/shared/agent-status/identity/terminal-agent.ts` | 裁剪 | 只调整独立 ESM 的本地 import 后缀及 JSON 导入，算法保持。 `1+/1-`。 |
| `src/shared/cli/orca-cli-command-name.ts` | 裁剪 | 保留平台 CLI 名函数供配置表，删桌面 AppEnvironment 判定。 `0+/12-`。 |
| `src/shared/json-stream/bounded-utf8-prefix.ts` | 原样 | 内容与上游相同。 |
| `src/shared/json-stream/main-process-ndjson-framer.ts` | 裁剪 | 只调整独立 ESM 的本地 import 后缀及 JSON 导入，算法保持。 `2+/2-`。 |
| `src/shared/schema/lazy-zod-schema.ts` | 原样 | 内容与上游相同。 |
| `src/shared/terminal/input/dsh-composer-draft.ts` | 裁剪 | 只调整独立 ESM 的本地 import 后缀及 JSON 导入，算法保持。 `1+/1-`。 |
| `src/shared/terminal/input/terminal-composer-draft.ts` | 裁剪＋获批自写 | 保留既有画面和游标判定。Super 已批准新增精确草稿读取 +48 行。上游普通显示投影会 trim，需保留空格、闭合边框和完整可见草稿才能决定同一草稿是否可提交。 `48+/2-`。 |
| `src/shared/terminal/input/terminal-composer-stock-placeholder.ts` | 原样 | 内容与上游相同。 |
| `src/shared/terminal/input/terminal-cursor-line-context.ts` | 裁剪 | 只调整独立 ESM 的本地 import 后缀及 JSON 导入，算法保持。 `3+/3-`。 |
| `src/shared/terminal/input/terminal-grid-cursor-line-context.ts` | 裁剪 | 只调整独立 ESM 的本地 import 后缀及 JSON 导入，算法保持。 `3+/3-`。 |
| `src/shared/terminal/input/terminal-input.ts` | 裁剪 | 保留既有 16 MiB 限制及 UTF-8 测量，删剪贴板预算、分块和 UI 错误消息。 `1+/71-`。 |
| `src/shared/terminal/pty/lifecycle/pty-write-settlement.ts` | 原样 | 内容与上游相同。 |
| `src/shared/terminal/runtime/runtime-terminal-contracts.ts` | 裁剪 | 只保留画面行、投影、读端和阻塞原因，移除其它终端 IPC 类型。 `2+/316-`。 |
| `src/shared/terminal/viewport/terminal-line-applied-columns.ts` | 原样 | 内容与上游相同。 |
| `src/shared/text/own-retained-string.ts` | 裁剪 | 只调整独立 ESM 的本地 import 后缀及 JSON 导入，算法保持。 `1+/1-`。 |
| `src/shared/text/owned-utf16-suffix.ts` | 原样 | 内容与上游相同。 |
| `src/shared/text/regex-escaping.ts` | 原样 | 内容与上游相同。 |
| `src/shared/text/utf8-byte-limits.ts` | 原样 | 内容与上游相同。 |

| 本地文件 | 分类 | 作用及审批依据 |
| --- | --- | --- |
| `index.ts` | 胶水 | 导出宿主写入口、工厂、账本和 Orca 传输入口。 |
| `owner-input.ts` | 获批自写＋胶水 | Super 追加 62 批准水位、失效、取消、回执和两段编排。压缩后水位 80、失效 66、取消 15、回执 51、两段编排 72。追加 63 的统一 send 另经 HOST-1 转达 Super 批准，净增 10 行队列内 skipWrite 接线。动作票据使用 actionId，人工准入来自 HOST-1。逐块范围和上游差异见 REPORT.md。 |
| `owner-input-factory.ts` | 胶水 | 绑定 HOST-1 Session 的同步 screen/cursor、尺寸、master FD 和既有人工输入处理。唯一人工租约来自 HOST-1，工厂只消费其占用判断。 |
| `owner-queue.ts` | 获批自写（25 行） | 同步可重入入队，串联各写源。Orca 的应用提交序列可等待 Promise，provider 写队列面向异步 stdio，无法保证最后复核与系统写之间无让出。 |
| `pty-write-side.ts` | 获批自写（59 行） | Super 追加 62 批准。从重复适配裁出四个写侧函数。复用已抽取的摄入等待和回执读写。由 HOST-1 管理读、写动作 ID、取消和观察生命周期。 |
| `paste-payload.ts` | 胶水 | 兼容纯文本和已有括号粘贴帧，复用 Orca 编码和输入上限。 |
| `screen-draft.ts` | 获批自写（89 行） | 串联同步投影与现有 composer、权限规则。包括 agy 单行的光标绑定和逐字草稿回读；现有 Orca 规则只证明框或存在草稿。 |
| `write-receipts.ts` | 获批自写（原 136 行，本次净增 8 行） | 经 HOST-1 转达，Super 批准追加 63 的跳过阶段结算胶水。跳过阶段一次插入完整的零字节回执，主键冲突时读原行。Node 内置 node:sqlite 以 actionId 先落意图再结算，去重、查询并保存系统字节数。Orca 的 notify 回执只证明传输交接，Runtime 回执未落物理 owner 的 syscall 结果。 |
| `fixtures/fake-composer.ts` | 获批自写（测试夹具） | 模拟 composer、忙碌与弹窗的最小假 CLI。 |
| `test/owner-input.test.ts` | 胶水（测试） | 专项用例，接好真实 Unix PTY、xterm、SQLite 与本包假 CLI。 |
| `test/prepare-node-pty.ts` | 原样（原型） | 从 `/Users/sun/Code/exp-relay/orca-pty-host/src/prepare-node-pty.ts` 继承。原型据同提交的 `src/main/providers/local-pty/local-pty-executable-spawn.ts` 裁掉应用平台布局。 |
| `.gitignore` | 胶水 | 排除本卡安装依赖。 |
| `package.json` | 胶水 | 本卡运行、类型检查及测试入口。 |
| `package-lock.json` | 胶水 | npm 生成的依赖锁。 |
| `tsconfig.json` | 胶水 | 本卡类型检查及 v68 跨工作树的类型解析。 |
| `PROVENANCE.md` | 胶水 | 逐文件来源和裁剪依据。 |
| `REPORT.md` | 胶水 | 范围、验证及缺口。 |
