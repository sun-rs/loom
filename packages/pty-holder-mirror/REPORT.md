HOST-3 已交付基于 Orca v68 的通用终端镜像，专项验证通过，等待三张 holder 卡统一审计。

## 使用方式

在本包运行 `npm ci` 后，用 `./src/loom-pty-mirror.mjs attach <session> --runtime-dir <私有运行目录>` 连接手工镜像。加 `--observe` 接只读镜像。也可设置 `LOOM_PTY_RUNTIME_DIR`，或重复传 `--runtime-dir` 搜索指定代的 holder。连接经 HOST-1 的 socket、角色令牌和 v68 hello 配对，附着请求固定为 `attachOnly`。

手工镜像在确认 PTY incarnation 后以首次 `resize` 申请人工输入与尺寸租约。HOST-1 持有系统唯一表，调用 HOST-2 确认输入队列与票据撤销。镜像松开进程或断线时由 v68 `detach` 和连接清理释放。只读镜像可以按 Ctrl+] 退出，关闭终端或发送 SIGHUP/SIGTERM 可关闭任一镜像。在 raw 模式按 Ctrl+C 会向持租 PTY 转发按键字节，外部 SIGINT 则关闭镜像。

实时画面先恢复当前帧、滚屏和终端模式，再按 owner 水位投递增量。慢镜像丢掉自身连接，等本地输出通畅后重接并补快照。客户端按已有 incarnation 拒绝同名的新 PTY，人工输入发生传输错误后不回放。归档使用 `./src/loom-pty-mirror.mjs history <session> --history-dir <Orca归档目录>`，通过 Orca HistoryReader 回放 checkpoint 和增量。

## 抽取与审批

工作树为 `/Users/sun/Code/cube-wt/pty-host-3`，分支 `cube/pty-host-3`，起点 `03d68440`。功能提交为 `76006903`。从 Orca `833d887e90db420292bc6613006c615cd7e9e9a1` 复制 122 个带来源标记的源文件，47 个正文原样，75 个裁剪或重接导入。复用 DaemonClient、preserved endpoint 重探、incarnation 路由与 inputClosed、快照水位去重、待播上限、终端模式和 history 恢复。编排现为 202 物理行，查询及外层终端投影为 43 非空非导入行，均在 Super 批准范围内。见 [逐文件 PROVENANCE](PROVENANCE.md) 和 [Orca 复用评估](ORCA-REUSE-REVIEW.md)。

## 专项验收

在 `packages/pty-holder-mirror` 使用 macOS 上的 Node v25.9.0。固定复跑的 HOST-1 `dist/service.js` SHA256 为 `81507cdafc895a4f53213562605b18fb4be25bfb384b18ecc4192a7e67264e8a`，命令运行前后摘要一致。

| 实际命令 | 结果 |
| --- | --- |
| `npm ci --ignore-scripts --no-audit --no-fund` | 退出 0，按锁文件安装。 |
| `npm test` | 退出 0，3 项通过。验证 checkpoint 加增量恢复正常滚屏和备选屏，查询按每个可能切点分片，真实 Bash PTY 两镜像并行、只读写入和 resize 拒绝、租约竞争和转移、raw 粘贴/鼠标/焦点从镜像到 owner、DA1 只应答一次、客户端背压、v68 dataGap 触发补快照、真实 stream socket 断线恢复、关闭镜像后 PID/代际保留、旧镜像拒绝同名替代 PTY。 |
| `npm run test:hc` | 退出 0，1 项通过。仅对新建的测试终端 `t4bm` 执行 hc run/read/kill，实际读到 `HOST3-HC-SNAPSHOT` 与 `HOST3-HC-LIVE`。关闭该镜像后，由 bash 启动的 cat 保持同一 PTY PID `53202`。 |
| `git diff --cached --check` | 功能提交前退出 0。 |

并行期间的 HOST-1 构建 `39d99ea3776c…` 中，移除 transient-fact relay 后残留的 `onSessionData` 导致两项端到端命令 RED。HOST-1 移除旧调用后，以上同两条命令在固定修复构建上复跑均 GREEN。未跑全量，未启动 Claude、agy 或 Codex。

## 集成边界

- v68 协议与 holder 入口按并行约定临时使用 HOST-1 工作树绝对路径，统一审计合并时改为同仓引用。HOST-2 绝对引用只用于真实集成夹具。
- 补充严格 TypeScript 检查可通过本包代码的类型分析，但编译整个导入图退出 2，原因是 HOST-1 的两处上游远程类型模块当前缺 `tweetnacl`。运行专项已通过。
- 普通终端保留调用者的已有滚屏，因此覆盖重绘可能重复附加恢复的滚屏；镜像显示到同一 owner 网格，只读窗口更窄时仍由外层终端换行。专有 DCS/APC 等可能自动回复或改变外层终端的控制被过滤。DA1 已在真实 PTY 验证，扩展属性的回答依赖 owner 可用的属性证据。
