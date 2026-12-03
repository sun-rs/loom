HOST-2 已通过共享 WritePort 收口，写包和共享协议包独立安装后类型检查及 22 项专项通过。

## L1 边界审计

按 cube/base 的 ARCHITECTURE.md 和追加 64，写包负责画面、队列、两阶段物理写围栏及账本。PtyHost 适配、人工租约和统一 send 归 holder，账本归写包。service.ts 是唯一组合根。 [架构裁决](/Users/sun/Code/cube-wt/_base/ARCHITECTURE.md)

| 审计发现 | 处理 |
| --- | --- |
| 写包的 snapshot、write/resize 类型及 PtyHost fence 曾通过绝对路径从 HOST-1 导入。 | 切到共享协议提交 545ed6e9 的 WritePort、OwnerWriteSession、PtySnapshot、画面与光标契约。删除绝对路径、仅为旧依赖所需的类型包及临时端口定义。 |
| 写包曾为专项测试复制 daemon write/resize 路由和 notify socket 结算，两个测试用入口经本包公开导出。 | 删除这两个入口及六份仅为其引用的依赖。路由和传输交给 holder。专项保留共享端口、授权人工键、resize 和原 owner 队列的验证。 |

同仓依赖使用 file:../pty-holder-protocol。共享契约提供数据类型与 fence 比对，写包的 createWritePort 把所有方法委托给同一个 OwnerInput。HOST-1 的核心通过 WritePort 使用它，service.ts 注入实现。账本仍在写包，路由层只转递回执。

## 单一适配和人工准入

- HOST-1 的 orca-pty-host.ts 是系统唯一 PtyHost 适配。HOST-2 的 [写侧委托](pty-write-side.ts) 从旧适配裁出 inspectDraft、paste、submit 和 releaseWrite。原实现 59 行，另有组合根使用的 createWritePort 接线，复用 Orca 的粘贴摄入估算与等待。HOST-1 持有 actionId 和连接生命周期，回执由 owner.lookupReceipt 查询。此前 124 行的重复适配已删除。
- HOST-1 的 owner-session-input.ts 负责连接与会话准入、人工租约及占用状态。HOST-2 的 [工厂](owner-input-factory.ts) 只把该占用状态接成自动写门禁，并在串行队列调用 HOST-1 传来的准入回调。HOST-2 的自动写票据以 actionId 和现有状态 fence 关联，释放票据时保留草稿。
- 每 PTY 的同步队列串联人工键、resize、自动应答、粘贴和 Enter。完成最后一次画面、焦点、程序代及水位复核后，在同一执行区执行一次 PTY 系统写。回执先落意图，结算记录请求及实际字节数。未知结果可查询并保持原状，同一动作及阶段保持幂等。

## R2 账本读取降级

Super 批准组合根复用写包的读账降级。readActionReceipts 接收同步回调，正常返回原回执。SQLite 打开或查询抛错时，两段沿用原有 unknown / receipt_store_unavailable，requested 和 written 均为 null。OwnerInput.lookupReceipt 与 service.ts 的延迟打开账本路径共用此入口。

## 跳过阶段的持久回执

Super 经 HOST-1 转达批准约 20 行只落账的胶水，用于追加 63 的统一 send。OwnerInput.skipWrite 在原 owner 队列内调用内置 SQLite 账本，单条 SQL 直接插入完成态零字节回执。paste 的 requested 为 0，submit 为 1。主键冲突时返回原回执，未结算意图继续返回 unknown。代码净增 18 行，其中 owner 10 行、账本 8 行。

## 本批审批与收敛

Super 在裁决账本追加 62 批准原 owner-input 的五块共 321 行和写侧委托 59 行，并要求尽量将水位压至 80 行。统一复用同一套画面与状态判定，把人工键和 resize 的失效水位合并为单一递增代号，粘贴前要求画面输出水位保持不变，粘贴后允许精确草稿的回显推进水位。观察端一旦发现粘贴前画面已经推进，就撤销旧票据。

以下物理行范围按边界收口提交 6173aa51 的 owner-input.ts 统计，范围互不重叠。该版文件 366 行，先前获批五块共 284 行，其余为导入、类型、接线等 72 行及获批的 10 行 skipWrite。人工租约由 HOST-1 持有。

| 获批块 | 行数与范围 | Orca 可复用部分及剩余理由 |
| --- | --- | --- |
| 水位与票据核验 | 80 行。52–59、63–85、286–321、353–365 | 已复用 Orca 的 isHeadlessScreenLagging、草稿和权限匹配，直接接 HOST-1 的 v68 画面水位与状态契约。Orca 的应用守卫分别用输出序列和最后打字时间，daemon write 不接收绑定程序代、状态、画面、人工键和尺寸的同一写前票据。 |
| 失效 | 66 行。104–105、109–147、260–284 | Orca 的画面与弹窗判定已复用。仍需在宿主输出事件上撤销两段写票据，防止粘贴之后出现又消失的弹窗恢复旧票，并让入队键、resize 和应答都撤销旧票。原 Orca 架构的提示守卫主要活在应用层，物理端没有这张宿主票据。 |
| 取消 | 15 行。149–158、233–237 | 已复制 Orca 的 agent-prompt-signals 等待及活跃断言。Orca 对应用请求提供 AbortSignal，宿主还需按当前 actionId 释放两段写票据，保留已粘贴草稿。写侧委托使用唯一适配给出的当前动作判断，停止等待失效的画面。 |
| 回执结算 | 51 行。87–98、249–258、323–351 | Orca notify 回执提供 socket 交付结果，应用回执给出提示与原生轮次。系统写的实际字节数由本块记录。本块对接获批账本，区分写前失败零字节、全写、部分及未知，查询挂起意图且不重放。 |
| 两段编排 | 72 行。160–231 | 复用裁剪后的 Orca 整帧粘贴、扣 Enter 与成功回调，接上本进程队列、分段复核和回执。上游最后复核之后调用 PTY controller，物理 daemon 写接口接收普通字节。 |

对比依据位于 Orca 833d887e 的 runtime/terminal/input/terminal-agent-prompt.ts、terminal-agent-prompt-guards.ts、agent-prompt-signals.ts、runtime/terminal/wait/blocked-tail-screen-clear.ts、daemon/server/daemon-request-router.ts 及 daemon/transport/client/daemon-client-notify-settlement.ts。逐文件状态见 [PROVENANCE.md](PROVENANCE.md)。

## 验证与缺口

- 在私有测试目录只放写包及 545ed6e9 归档的协议包，两包分别 npm ci，随后写包 npm run check 和 npm test，全通过。TypeScript 的 475 个输入文件均解析在两个包的测试目录内。22 项专项使用本包假 CLI、真实 Unix PTY、xterm 和 SQLite。保留弹窗扣 Enter、最后复核抛错零写、实际部分字节、人工准入、断线重查、SIGKILL 窗口及动作幂等。委托测试覆盖调用侧取消后丢弃旧画面结果。新增回归在提交最终读屏期间同步撤销票据，画面与程序状态保持一致，回执仍为零字节。跳过阶段实测在读屏不可用时仍可落账，重开账本可读到两个零字节阶段，重复跳过保留首次原因、既有全写和未结算意图。R2 用例覆盖 SQLite 打开失败、关闭后查询失败和正常查询。
- 获批的同步队列 25 行，账本原批准 136 行，现已共用协议回执类型，继续使用内置 node:sqlite，精确 composer 读增加 48 行，画面胶水 89 行，假 CLI 夹具获批。
- 本卡验证通过共享 WritePort 注入的工厂接口。跨进程 send 及回查由 HOST-1 验收，FD 热交接中的账本串联及真实 Claude、agy 的画面回放留待集成。
