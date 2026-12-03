HOST-3 已交付基于 Orca v68 的通用终端镜像，专项验证通过，等待三张 holder 卡统一审计。

## 使用方式

在本包运行 `npm ci` 后，用 `./src/loom-pty-mirror.mjs attach <session> --runtime-dir <私有运行目录>` 连接手工镜像。加 `--observe` 接只读镜像。也可设置 `LOOM_PTY_RUNTIME_DIR`，或重复传 `--runtime-dir` 搜索指定代的 holder。连接经 HOST-1 的 socket、角色令牌和 v68 hello 配对，附着请求固定为 `attachOnly`。

手工镜像在确认 PTY incarnation 后以首次 `resize` 申请人工输入与尺寸租约。HOST-1 持有系统唯一表，调用 HOST-2 确认输入队列与票据撤销。镜像松开进程或断线时由 v68 `detach` 和连接清理释放。只读镜像可以按 Ctrl+] 退出，关闭终端或发送 SIGHUP/SIGTERM 可关闭任一镜像。在 raw 模式按 Ctrl+C 会向持租 PTY 转发按键字节，外部 SIGINT 则关闭镜像。

实时画面先恢复当前帧、滚屏和终端模式，再按 owner 水位投递增量。慢镜像丢掉自身连接，等本地输出通畅后重接并补快照。客户端按已有 incarnation 拒绝同名的新 PTY，人工输入发生传输错误后不回放。归档使用 `./src/loom-pty-mirror.mjs history <session> --history-dir <Orca归档目录>`，通过 Orca HistoryReader 回放 checkpoint 和增量。

## 抽取与审批

工作树为 `/Users/sun/Code/cube-wt/pty-host-3`，分支 `cube/pty-host-3`，起点 `03d68440`。功能提交为 `76006903`。首轮从 Orca `833d887e90db420292bc6613006c615cd7e9e9a1` 抽取 122 个源文件。分层收口后镜像包保留 83 个，29 个正文原样，54 个裁剪或重接导入。复用 DaemonClient、preserved endpoint 重探、incarnation 路由与 inputClosed、快照水位去重、待播上限、终端模式和 history 恢复。编排现为 202 物理行，查询及外层终端投影为 43 非空非导入行，均在 Super 批准范围内。见 [逐文件 PROVENANCE](PROVENANCE.md) 和 [Orca 复用评估](ORCA-REUSE-REVIEW.md)。

## 专项验收

在 `packages/pty-holder-mirror` 使用 macOS 上的 Node v25.9.0。固定复跑的 HOST-1 `dist/service.js` SHA256 为 `f5a4bab161b9263f238e7d0ec0fbccd96e8e4aef5d255289056226007e6f15a0`，命令运行前后摘要一致。HOST-1 通报该构建使用 HOST-2 `6173aa51`。

| 实际命令 | 结果 |
| --- | --- |
| `npm ci --ignore-scripts --no-audit --no-fund` | 退出 0，在包含共享 L0 包的验证布局按锁文件安装。 |
| `PTY_HOLDER_ENTRY=…/dist/service.js npm test` | 退出 0，3 项通过。验证 checkpoint 加增量恢复正常滚屏和备选屏，查询按每个可能切点分片，真实 Bash PTY 两镜像并行、只读写入和 resize 拒绝、租约竞争和转移、raw 粘贴/鼠标/焦点从镜像到 owner、DA1 只应答一次、客户端背压、镜像客户端收到注入的 v68 dataGap 后触发补快照、真实 stream socket 断线恢复、关闭镜像后 PID/代际保留、旧镜像拒绝同名替代 PTY。 |
| `PTY_HOLDER_ENTRY=…/dist/service.js npm run test:hc` | 退出 0，1 项通过。仅对新建的测试终端 `t4cn` 执行 hc run/read/kill，实际读到 `HOST3-HC-SNAPSHOT` 与 `HOST3-HC-LIVE`。关闭该镜像后，由 bash 启动的 cat 保持同一 PTY PID `21482`。 |
| `git diff --cached --check` | 分层收口提交前退出 0。 |
| `tsc --noEmit --strict`，Bundler 模块解析 | 退出 0，覆盖镜像生产入口和本包专项测试源码。 |

并行期间的 HOST-1 构建 `39d99ea3776c…` 中，移除 transient-fact relay 后残留的 `onSessionData` 导致两项端到端命令 RED。HOST-1 移除旧调用后，以上同两条命令在固定修复构建上复跑均 GREEN。未跑全量，未启动 Claude、agy 或 Codex。

## 分层收口

根据 `cube/base` 的 [ARCHITECTURE.md](../../ARCHITECTURE.md)（`47ce61ab`），核对并修正两处依赖边界。

- 生产入口、镜像编排和 Orca history 的一部分原先直接导入同层 HOST-1 的协议、端点与类型。收口后由 L0 的 `@loom/pty-holder-protocol`（`545ed6e9`）统一提供 v68 契约、端点和客户端，镜像删除了重复 transport 及相关 Orca 复制件。镜像保留 Orca 的显示、历史回放与重连装配。
- 原集成测试进程内导入 HOST-1 服务与 HOST-2 工厂、回执账本，并调用宿主内部对象观察输出。收口后启动外部 holder，经 v68 socket 建会话、读屏、验证租约和查询、比对 PID 及 incarnation。协议帧的 `dataGap` 测试从镜像客户端事件入口注入，另用真实流 socket 关闭验证重连。`PTY_HOLDER_ENTRY` 可指定外部构建，缺省查同仓的 `packages/pty-holder/dist/service.js`。

镜像保留普通终端查看和已有 v68 人工输入请求。PtyHost 适配、人工租约、统一 send 和动作回执账本的实现遵循 [架构分工](../../ARCHITECTURE.md)，本卡收口改动未扩展镜像功能。

## 集成边界

- 普通终端保留调用者的已有滚屏，因此覆盖重绘可能重复附加恢复的滚屏；镜像显示到同一 owner 网格，只读窗口更窄时仍由外层终端换行。专有 DCS/APC 等可能自动回复或改变外层终端的控制被过滤。DA1 已在真实 PTY 验证，扩展属性的回答依赖 owner 可用的属性证据。
