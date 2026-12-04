# HOST-2 源码来源

CUBE-V2-FIX-4 清扫后保留 55 份上游源码或规则文件。现行逐文件状态、删除与拆分原因见 [边界清扫清单](../pty-holder/BOUNDARY-SWEEP.md)。下方来源表保留原审核记录。

Orca 基线为 `60f0d45851bd1ec1c630dc151082478f205988b6`。先从该提交整文件取出，再在 `upstream/` 内裁剪。TypeScript 保留 MIT、源路径和提交头。JSON 规则保持逐字节一致。MIT 全文见 [LICENSE](LICENSE)。

上游 blob 没有变化的复制件沿用原文件头的出处提交。

`src/…` 既是 Orca 源路径，也是本包 `upstream/` 下的相对路径。表中行数以去掉新增 MIT 来源头后的 diff 为准。可用 `git -C /Users/sun/Code/exp-relay/orca-upstream show 60f0d45851bd1ec1c630dc151082478f205988b6:<源路径>` 取原件，再与本地文件的 `tail -n +5` 做统一 diff。JSON 和 LICENSE 可直接用 cmp。

Super 批准的基线为 owner-input 五块共 321 行及写侧委托 59 行。按同批要求将水位块从 116 行减为 80 行，合并后 owner-input 五块共 284 行。 [裁决账本追加 62](/Users/sun/Code/loom-pilot2/.project/notes/super-decision-2026-11-30-state-from-hc.md:347)

CUBE-CLAUDE-FIX-1 复用 `agent-prompt-injection.ts` 的 Orca 分块和时间预算，以及 `agent-prompt-signals.ts` 的等待。背压等待让出事件循环后重验票据、准入和画面水位，只续写剩余字节。Claude 粘贴前复用写侧已有的有界画面轮询，等待可信空草稿。写侧与上游裁剪件改写 25 行。 [运行时来源](../tui-runtime/PROVENANCE.md)

CUBE-CLAUDE-FIX-2 沿用 Orca 的 UTF-8 分块，并移植 `native/orca-terminal-host/src/session.rs` 的逐次实写续期规则。Node 写端用异步重试等待可写，25 秒无进展即按实写字节结算。owner 队列沿用 Orca `terminal-agent-status-and-submission.ts` 的 Promise 尾部串行方式，保护整个括号粘贴帧。Claude 空草稿准入加验 PTY 原始输入模式。 [验收与录制来源](../cube/REPORT.md)

CUBE-CLAUDE-FIX-3 采用 Orca `833d887e` 的 `runtime-worktree-startup-readiness.ts` 括号粘贴与输出静默规则。首条 Claude 输入同时要求 owner 的空 composer 与追平水位，静默窗口按 `claude4` 录制延至 2.5 秒。失败清稿使用已收录的 `agent-tui-input-clear.ts`，沿用 Orca `native-chat-input-clear.ts` 的清除、等待 140 毫秒、回读和扩大清除规则。清除键在 owner 现有写队列内校验票据与准入。 [录制与验证](../cube/REPORT.md)

| Orca 源路径 | 分类 | 对比及裁剪依据 |
| --- | --- | --- |
| `LICENSE` | 原样 | 内容与上游相同。 |
| `src/main/daemon/emulation/headless-terminal-rows.ts` | 裁剪 | 只调整独立 ESM 的本地 import 后缀及 JSON 导入，算法保持。 `2+/2-`。 |
| `src/main/daemon/emulation/terminal-screen-projection.ts` | 裁剪 | 保留可见行投影和草稿复原。删滚屏尾部投影，改用结构化 emulator 接口。 `8+/36-`。 |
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
| `src/main/runtime/orchestration/terminal-authority/views/worker-terminal-redaction.ts` | 裁剪 | 整文件删除。Holder 审批检测不返回提示内容，因此无需 Orca 派发凭证遮盖。 |
| `src/main/runtime/terminal/input/agent-prompt-signals.ts` | 裁剪 | 保留 Orca 的等待与活跃断言，删应用写入选项、signal 合并及观察 Promise 包装。 `0+/44-`。 |
| `src/main/runtime/terminal/input/terminal-agent-prompt-guards.ts` | 裁剪 | 保留画面的提交守卫。删 Runtime handle、异步追平和 hook 组合。仅排除证明属于本次的完整草稿，按整个可见画面扫阻塞。 `7+/260-`。 |
| `src/main/runtime/terminal/input/terminal-agent-prompt.ts` | 裁剪 | 保留一对括号粘贴边界、同步 Enter 守卫及写后回调。剪去应用 Runtime 继承链、Windows 临时文件、OMP 合并写、应用等待和自动补 Enter。CUBE-SWITCH-1 恢复 Orca 分块的调用，在 owner 内按系统实际字节继续短写，并在有界背压内重试。提交前等待仍在宿主队列外。 |
| `src/main/runtime/terminal/wait/antigravity-permission-prompt-context.ts` | 裁剪 | 保留提示边界和正文长度检测，移除摘要、正文重组及派发凭证遮盖。 |
| `src/main/runtime/terminal/wait/antigravity-permission-prompt.ts` | 裁剪 | 保留活跃审批识别、单次选项和管理员权限判定，仅返回布尔值以避免暴露敏感正文、选项和原因。 |
| `src/main/runtime/terminal/wait/antigravity-readiness-screen.ts` | 裁剪 | 保留 agy composer 框、登录、忙碌和 announcement。删 title 探测入口，导出已有的 cursor 与 footer 规则。 `5+/24-`。 |
| `src/main/runtime/terminal/wait/blocked-tail-screen-clear.ts` | 裁剪 | 保留 Orca 的画面追平判定，删应用层 stale blocker 清除及等待。 `0+/37-`。 |
| `src/main/runtime/terminal/wait/claude-open-dialog-hold.ts` | 裁剪 | 保留可见 Claude 弹窗、选项及选中行检测。删 IPC hook 等候、超时和工具警告摘要。 `0+/68-`。 |
| `src/main/runtime/terminal/wait/launch-unexpected-composer-text.ts` | 裁剪 | 保留 agy 框内已有草稿的引导行、分隔行、busy 和 picker 检测，删 Runtime 等候缓存。 `0+/58-`。 |
| `src/main/runtime/terminal/wait/startup-dialog-blocked-signals.ts` | 裁剪 | 只调整独立 ESM 的本地 import 后缀及 JSON 导入，算法保持。 `1+/1-`。 |
| `src/main/runtime/terminal/wait/terminal-wait-tail-window.ts` | 原样 | 内容与上游相同。 |
| `src/shared/agent-launch/catalog/tui-agent-config-types.ts` | 裁剪 | 移除无人读取的 worker 启动标记，保留通用 composer 就绪和粘贴契约。 |
| `src/shared/agent-launch/catalog/tui-agent-config.ts` | 裁剪 | 保留代理配置表、前台标记和启动信号，删桌面 launcher 环境映射。 `3+/17-`。 移除 Claude 配置中的 worker 启动标记，保留现有 composer 就绪信号。 |
| `src/shared/agent-launch/catalog/tui-agent.ts` | 原样 | 内容与上游相同。 |
| `src/shared/agent-launch/startup/agent-prompt-injection.ts` | 裁剪 | 保留括号粘贴编码、精确草稿与摄入时序。CUBE-SWITCH-1 恢复 Orca 分包函数及折叠草稿的计数核对。删除其他 agent 的占位符、非占位符的近似正文匹配、OMP 合并写和 Windows 输入突发重投预算。 |
| `src/shared/agent-launch/startup/agent-tui-input-clear.ts` | 原样 | 原样保留清理与行计数。释放票据时保留草稿，粘贴时序使用行计数。 |
| `src/shared/agent-status/identity/terminal-agent.ts` | 裁剪 | 只调整独立 ESM 的本地 import 后缀及 JSON 导入，算法保持。 `1+/1-`。 |
| `src/shared/cli/orca-cli-command-name.ts` | 裁剪 | 保留平台 CLI 名函数供配置表，删桌面 AppEnvironment 判定。 `0+/12-`。 |
| `src/shared/schema/lazy-zod-schema.ts` | 原样 | 内容与上游相同。 |
| `src/shared/terminal/input/dsh-composer-draft.ts` | 裁剪 | 只调整独立 ESM 的本地 import 后缀及 JSON 导入，算法保持。 `1+/1-`。 |
| `src/shared/terminal/input/terminal-composer-draft.ts` | 裁剪＋获批自写 | 保留既有画面和游标判定。Super 已批准新增精确草稿读取 +48 行。上游普通显示投影会 trim，需保留空格、闭合边框和完整可见草稿才能决定同一草稿是否可提交。光标类型改由共享契约统一导出。 `51+/21-`。 |
| `src/shared/terminal/input/terminal-composer-stock-placeholder.ts` | 原样 | 内容与上游相同。 |
| `src/shared/terminal/input/terminal-cursor-line-context.ts` | 裁剪 | 只调整独立 ESM 的本地 import 后缀及 JSON 导入，算法保持。 `3+/3-`。 |
| `src/shared/terminal/input/terminal-grid-cursor-line-context.ts` | 裁剪 | 只调整独立 ESM 的本地 import 后缀及 JSON 导入，算法保持。 `3+/3-`。 |
| `src/shared/terminal/input/terminal-input.ts` | 裁剪 | 保留既有 16 MiB 限制及 UTF-8 测量，恢复 Orca 的 16 KiB UTF-8 分块迭代。删剪贴板预算、UI 错误消息和未调用的数组封装。 |
| `src/shared/terminal/runtime/runtime-terminal-contracts.ts` | 裁剪 | 只保留画面行、投影、读端和阻塞原因，移除其它终端 IPC 类型。画面行类型改由共享契约统一导出，移除重复的投影类型。 `2+/323-`。 |
| `src/shared/terminal/viewport/terminal-line-applied-columns.ts` | 原样 | 内容与上游相同。 |
| `src/shared/text/regex-escaping.ts` | 原样 | 内容与上游相同。 |
| `src/renderer/src/components/native-chat/session/terminal/send/native-chat-paste-landed.ts` | 裁剪 | 由 Orca `60f0d458` 整文件取出。保留文本粘贴 chip 形状，锚定到整条草稿并捕获行数／字数。删图片、近似正文及超时后仍提交的前端逻辑。 |
| `src/shared/text/utf8-byte-limits.ts` | 原样 | 内容与上游相同。 |

按 ARCHITECTURE.md 的 L1 职责收口，本包已移除测试用 daemon-request-router 和 daemon-client-notify-settlement 复制件及仅供其使用的六份依赖。服务路由、socket notify、v68 对外收发由 HOST-1 及其共享协议端处理。写包只从共享契约 545ed6e9 读取 WritePort、状态围栏、画面、光标/行和回执类型。本包保留 owner 内部的读屏、排队、物理写和回执测试。

| 本地文件 | 分类 | 作用及审批依据 |
| --- | --- | --- |
| `index.ts` | 胶水 | 导出同一宿主写端口、工厂、队列入口及账本。 |
| `owner-input.ts` | 获批自写＋胶水 | Super 追加 62 批准水位、失效、取消、回执和两段编排。压缩后水位 80、失效 66、取消 15、回执 51、两段编排 72。追加 63 的统一 send 另经 HOST-1 转达 Super 批准，净增 10 行队列内 skipWrite 接线。动作票据使用 actionId，人工准入来自 HOST-1。CUBE-SWITCH-1 将折叠证据用于同一已全写票据的两次画面核验。逐块范围和上游差异见 REPORT.md。 |
| `owner-input-factory.ts` | 胶水 | 实现共享契约的 OwnerWriteSession 输入，将同步 screen/cursor、尺寸、master FD 和既有人工输入处理接到同一 owner。唯一人工租约来自 HOST-1，工厂只消费其占用判断。 |
| `owner-queue.ts` | 获批自写（25 行） | 同步可重入入队，串联各写源。Orca 的应用提交序列可等待 Promise，provider 写队列面向异步 stdio，无法保证最后复核与系统写之间无让出。 |
| `pty-write-side.ts` | 获批自写（原 59 行）＋胶水 | Super 追加 62 批准原四个写侧函数。按 L1 裁定增加 createWritePort 接线，由 service.ts 组合根向 holder 注入。复用已抽取的摄入等待和回执读写。由 HOST-1 管理读、写动作 ID、取消和观察生命周期。 |
| `paste-payload.ts` | 胶水 | 兼容纯文本和已有括号粘贴帧，复用 Orca 编码和输入上限。 |
| `screen-draft.ts` | 获批自写（89 行） | 串联同步投影与现有 composer、权限规则。包括 agy 单行的光标绑定和逐字草稿回读；现有 Orca 规则只证明框或存在草稿。Claude 2.1.331 复用原有 normal buffer 隐藏光标判定，agy 多行保留原反色要求。agy 折叠后可能覆盖 `>`，仍要求光标位于两条边框之间且下方无阻塞。 |
| `write-receipts.ts` | 获批自写（原 136 行，追加 63 净增 8 行，共用契约类型，R2 共用读账降级） | 经 HOST-1 转达，Super 批准追加 63 的跳过阶段结算胶水。跳过阶段一次插入完整的零字节回执，主键冲突时读原行。R2 经批准抽出 readActionReceipts 供组合根和 OwnerInput 共用原有两段降级。Node 内置 node:sqlite 以 actionId 先落意图再结算，去重、查询并保存系统字节数。Orca 的 notify 回执只证明传输交接，Runtime 回执未落物理 owner 的 syscall 结果。 |
| `fixtures/claude-2.1.331-composer.json` | 测试夹具（脱敏录制） | Claude 真机的空闲与粘贴后光标、边框和页脚。保留排版，标记中的 UUID 和摘要替换成等宽值。录制粘贴帧时在系统写入口扣住 Enter。 |
| `fixtures/fake-composer.ts` | 获批自写（测试夹具） | 模拟 composer、忙碌与弹窗的最小假 CLI。 |
| `test/owner-input.test.ts` | 胶水（测试） | 专项用例，接好真实 Unix PTY、xterm、SQLite 与本包假 CLI。 |
| `test/prepare-node-pty.ts` | 原样（原型） | 从 `/Users/sun/Code/exp-relay/orca-pty-host/src/prepare-node-pty.ts` 继承。原型据同提交的 `src/main/providers/local-pty/local-pty-executable-spawn.ts` 裁掉应用平台布局。 |
| `.gitignore` | 胶水 | 排除本卡安装依赖。 |
| `package.json` | 胶水 | 本卡运行、类型检查及测试入口。 |
| `package-lock.json` | 胶水 | npm 生成的依赖锁。 |
| `tsconfig.json` | 胶水 | 本卡类型检查，通过 npm 的同仓共享协议包解析契约。 |
| `PROVENANCE.md` | 胶水 | 逐文件来源和裁剪依据。 |
| `REPORT.md` | 胶水 | 范围、验证及缺口。 |

## CUBE-V2-FIX-3 可达性清理

共删除 0 个复制文件、0 物理行。行数包含来源头、空行和注释。按实际引用合并 TypeScript 文件列表和 esbuild 输入元数据，检查 holder 的包入口与服务入口、protocol 和 write 的包入口，以及 mirror 的 CLI 入口与经 `tsImport` 启动的 TS 文件。自动回归实际引用的复制件也计为使用。

包内通配子路径供现有引用解析。可达性以被实际引用的子路径为准。

`test/prepare-node-pty.ts` 由 `postinstall` 调用。

现有回归单独使用以下复制件。

- `upstream/src/shared/terminal/input/terminal-cursor-line-context.ts`
- `upstream/src/shared/terminal/input/terminal-grid-cursor-line-context.ts`

## PILOT-FIX-1 审批摘要和清稿复用

`screen-draft.ts`、`index.ts` 使用 Orca 已复制的 agy 权限框判定。 `owner-input.ts` 将已有 Claude 清稿和空 composer 复核接到 agy。 [逐项胶水统计](../../scripts/pilot/PROVENANCE.md)

SOLARS-PILOT-2 将复制的 Codex composer 检查接入 `screen-draft.ts`，并复用精确游标前文本读取。测试夹具验证 Paste 已写且 Enter 被拒的收据。

PILOT2-FIX-1 新增 3 行生产胶水，补齐 Codex 0.174.0 下框之后依次出现模型状态行和快捷键提示的布局。继续复用 Orca 的提示符、光标与精确草稿判定。回放分别核对一次正常提交和一次 Paste 已写、Enter 为零的拒绝。
