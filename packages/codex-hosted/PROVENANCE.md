# CODEX-HOSTED 来源和裁剪依据

Orca 固定提交 833d887e，授权为 MIT。先从该提交逐文件复制，再裁剪。表内 Git blob 对应裁剪前的原件，可用下列命令复核单文件差异。本包直接运行 TypeScript，参数属性展开为显式字段，ESM 导入使用 .ts 后缀。

    upstream=/Users/sun/Code/exp-relay/orca-upstream
    git -C "$upstream" show "833d887e:$source" | diff -u --label "$source" - "src/orca/${source##*/}"

## Orca 原件

| 本包 src/orca/ | 分类 | 上游路径（提交内） | 原始 Git blob | 裁剪理由 |
| --- | --- | --- | --- | --- |
| LICENSE | 原样 | LICENSE | fbf46fc17dacb1f65e03e2b6290eb53ba94b149d | 与上游字节一致。 |
| atomic-file-publication.ts | 裁剪 | src/main/filesystem/atomic-file-publication.ts | 37d7af366133c42b4e6bdda06703445599a3a424 | 保留临时文件、原子 rename 及硬链接不覆盖声明。移除 Windows ACL、Chromium 缓存和配置编辑接口。PID 登记使用独占临时文件与 flush。 |
| bounded-utf8-prefix.ts | 原样 | src/shared/json-stream/bounded-utf8-prefix.ts | 1d5a1944715d6a4fd7816b069d12fe2774e8801c | 与上游字节一致。 |
| browser-screencast-binary-control-test-harness.ts | 裁剪 | src/main/runtime/browser/screencast/browser-screencast-binary-control-test-harness.ts | 216c8514178dcc370f5365516f1c73c07998562f | 仅取 createDeferred 及类型，兼容项目 ES2023 严格检查。 |
| codex-app-server-connection-types.ts | 裁剪 | src/main/codex/app-server/codex-app-server-connection-types.ts | 8b59be81b1b84b1e354583d79e4d5009be5f6fb0 | 保留通用请求、通知和连接类型。去掉 provider relay 的工作负载与回放接口。 |
| codex-app-server-connection.ts | 裁剪 | src/main/codex/app-server/codex-app-server-connection.ts | 19033e5729afd31c46d6d0484cc839167691b9f1 | 保留请求编号、等待表、截止和握手结构。将 stdio 接到原生 Unix WebSocket。连接关闭只结算 RPC。 |
| codex-app-server-exit-error.ts | 裁剪 | src/main/codex/app-server/codex-app-server-exit-error.ts | 9cd8e71dd04ad685919134ed00a5a233c8436151 | 保留可区分协议失败的退出错误。删去 Electron UI 诊断与 stderr 摘要。 |
| codex-app-server-frame-size-error.ts | 裁剪 | src/main/codex/app-server/codex-app-server-frame-size-error.ts | a076341e766b9dbf54ae840da72bb887b4a5d6fb | 保留大小错误与 JSONL 拒收类型。移除 UI 诊断依赖。 |
| codex-app-server-handshake-exit-proof.ts | 裁剪 | src/main/codex/app-server/codex-app-server-handshake-exit-proof.ts | d3090b84946c7c4cc37cfaf2cee91a8815ac8f35 | 保留退出未证实错误。仅依赖 close，监督进程在退出证据不足时保留原代。 |
| codex-app-server-handshake.ts | 裁剪 | src/main/codex/app-server/codex-app-server-handshake.ts | a5415703d8dfa4225c1b6acd3599c85f783fc85e | 保留 initialize 和 initialized。换成包客户端身份与所需 capabilities，从 native reply 提取版本。 |
| codex-app-server-process-tree-kill.ts | 裁剪 | src/main/codex/app-server/codex-app-server-process-tree-kill.ts | d618dd39a8b764080baa46bbf3191d0d330bd701 | 保留 spawn 接口。POSIX 分组信号与确认直接调用 Orca process-host 原件，移除 Windows taskkill 和按 shim 父 PID 回收。TERM 和 KILL 前通过登记身份重新核验。 |
| codex-app-server-record-dispatch.ts | 裁剪 | src/main/codex/app-server/codex-app-server-record-dispatch.ts | 95ec221d821b18bd5fb074d9bbfbbe5fca9b5919 | 保留响应、通知、服务器请求与超限分类。裁去 Electron 诊断与未匹配原生错误文本输出。 |
| codex-app-server-request-error.ts | 裁剪 | src/main/codex/app-server/codex-app-server-request-error.ts | 4361b99df8218e6f6cddbd8768ecc81307fbddb4 | 保留结构化请求失败、未支持和超时类型。移除界面诊断。 |
| codex-item-field-readers.ts | 裁剪 | src/main/codex/app-server/codex-item-field-readers.ts | ff82fa6ed6a6a8e6f1c8d61c582a1cbcdba6bb46 | 保留读取 JSON 对象的基础函数并复用 Orca 的对象检查，供上游复制件及适配层共用。 |
| codex-shared-host-process-reading.ts | 裁剪 | src/main/codex/app-server/shared-servers/codex-shared-host-process-reading.ts | 90b65fa571cf235c20e0bfb8ce1b87facc2f5b20 | 保留 coalescedReading 供进程组复核。移除用于 Linux 工作负载标记扫描的父子索引。 |
| codex-shared-lease-host.ts | 裁剪 | src/main/codex/app-server/shared-servers/codex-shared-lease-host.ts | 39bf3ba3068725b44f2f81a50ce61d769ba0a6d0 | 保留 quiet detach 的承诺清理。native server 持有线程工作和未答的 server request。 |
| codex-shared-lease-queue.ts | 裁剪 | src/main/codex/app-server/shared-servers/codex-shared-lease-queue.ts | 79052bd8ed3fe8412e808440680f371a57269ca8 | 保留有序队列、分批 drain 与线性清空。接 Unix WS 文本，发送完成前暂停下一帧。 |
| codex-shared-server-frames.ts | 裁剪 | src/main/codex/app-server/shared-servers/codex-shared-server-frames.ts | d1dc51f889881501a82c1b1718df90974c19014e | 保留 frame 和字段识别。删去 Orca 聊天归并需要的子代理推断。 |
| codex-shared-server-hang-watch.ts | 裁剪 | src/main/codex/app-server/shared-servers/codex-shared-server-hang-watch.ts | b41363481e6a20bd814c05cfc7ed0890f7916139 | 沿用 120 秒静默截止值。裁去会退休整个后端的 stdio 包装，超时只结束该 peer。 |
| codex-shared-server-keep.ts | 裁剪 | src/main/codex/app-server/shared-servers/codex-shared-server-keep.ts | a695970b988411e58e8c895a299f43909f0f2b13 | 保留逐后端读取许可与截止。原生 thread/read 和 thread/resume 提供状态，裁去 Orca daemon hand-back。 |
| codex-shared-server-key.ts | 裁剪 | src/main/codex/app-server/shared-servers/codex-shared-server-key.ts | 55be1ab225b0989afd917f5ebd2482e48ddd9f83 | 保留基于启动参数、可执行版代及排序环境建立兼容身份的结构。显式环境使用 HMAC。移除 Orca 专属逐聊天环境和配置目录选择。 |
| codex-shared-server-lease.ts | 裁剪 | src/main/codex/app-server/shared-servers/codex-shared-server-lease.ts | 90a87f267af0a72c0bcc9dd71a9ba54a77605eb6 | 保留逐 peer 的订阅、退出状态和 quiet detach。删去单 stdio 链接的工作负载、路由改写和聊天接管接口。 |
| codex-shared-server-open-work.ts | 裁剪 | src/main/codex/app-server/shared-servers/codex-shared-server-open-work.ts | 45c2ef5b980cfb0f1b1ce70381d9796b49dba781 | 保留受限 native thread/read 快照。删去全局命令目录扫描与 daemon hand-back 状态。 |
| codex-shared-server-pool.ts | 裁剪 | src/main/codex/app-server/shared-servers/codex-shared-server-pool.ts | 7c162f6a322336cea6a2d068554a210645de2120 | 保留按 key 选用 live server、记录停止、保留未证实退出及删除已退休实例。裁掉 Electron、Windows job 与 Orca 空闲回租。 |
| codex-shared-server-requests.ts | 裁剪 | src/main/codex/app-server/shared-servers/codex-shared-server-requests.ts | 62e26e9bf325ba75890bf3e243e37c5abaa97021 | 保留 server request 去重、一次应答和 resolved 识别。各 native socket 自带服务端路由，裁掉跨聊天转让。 |
| codex-shared-server-turns.ts | 裁剪 | src/main/codex/app-server/shared-servers/codex-shared-server-turns.ts | 8370430fafb0492ac71c9eb5760e1b526d056c5f | 保留 running、在途和未应答 start、已完成集合。原生 active 快照缺 turn ID 时复用未应答集合保留占用，原生 idle 结算。移除未使用的 waiter 和逐输入历史匹配。 |
| daemon-audit-eligibility.ts | 原样 | src/shared/terminal/daemon/daemon-audit-eligibility.ts | 4a5d28ca740353042fea0dfde02a467c478366d4 | 与上游字节一致。 |
| daemon-endpoint-ownership.ts | 裁剪 | src/main/daemon/endpoint/publication/daemon-endpoint-ownership.ts | 1ade6cc52d40833caa24dbf9df53a980e0b7bb45 | 保留私有绑定、硬链接发布、死亡探测后二次复核、设备与 inode 证明。正常退出用相同 inode 证据清理本代的路径。 |
| daemon-endpoint-probe.ts | 原样 | src/main/daemon/endpoint/publication/daemon-endpoint-probe.ts | 6f49163a1564a0deeabfa7a1fa46dac869edf499 | 与上游字节一致。 |
| daemon-incarnation-evidence-types.ts | 裁剪 | src/main/daemon/endpoint/identity/daemon-incarnation-evidence-types.ts | cd5cda8890d3368598de68bddcac05092ed2c8ef | 保留三态证据与 POSIX 取证接口，移除 Windows，适配已登记的 PID 结构。 |
| daemon-incarnation-evidence.ts | 裁剪 | src/main/daemon/endpoint/identity/daemon-incarnation-evidence.ts | 50bd696425c30cf58432d15baa8d3c08f5a14e62 | 整文件复制后裁除 Windows。保留 Linux boot ID、start ticks 和 zombie 证据，以及 macOS 参数和启动时间三态裁决。WS 注入相应进程入口与实例标记。 |
| daemon-pid-file-parse.ts | 裁剪 | src/main/daemon/endpoint/identity/daemon-pid-file-parse.ts | f6be318ae90e96f6e14987e5806f781dd6c5db7e | 保留结构化 PID 和旧整数解析。移除 PTY ceiling 类型并要求正安全整数。 |
| daemon-pid-identity.ts | 裁剪 | src/main/daemon/endpoint/identity/daemon-pid-identity.ts | 7ddc03500caa9105f12b9ad8716e54cb34504569 | 取原件的进程参数检查，接入 WS 入口名与每代标记。 |
| daemon-process-identity-query.ts | 裁剪 | src/main/daemon/endpoint/identity/daemon-process-identity-query.ts | a6ba6cc897e8c89308e3d00b3b400de5d4ae5541 | 保留 BSD ps 启动时间解析，使用绝对 /bin/ps 和宽输出。argv 只在内存中与随机标记比对。 |
| daemon-process-inspection.ts | 裁剪 | src/main/daemon/endpoint/identity/daemon-process-inspection.ts | cc548a1ea2b7de07b6baab017019662b2deb2c93 | 保留 kill(0)、Linux procfs、macOS ps 证据。裁去 Windows 与 Electron 进程表，固定绝对路径、宽输出和 UTC。 |
| daemon-process-start-time.ts | 裁剪 | src/main/daemon/endpoint/identity/daemon-process-start-time.ts | b62715ab51fae562674615846ad382ec745e62a3 | 保留 Linux stat 起始 tick 与 BSD 启动时间，选择固定 UTC 避免调用环境时区漂移。 |
| daemon-ready-identity.ts | 裁剪 | src/main/daemon/endpoint/identity/daemon-ready-identity.ts | 519783894d74c154ad2747402356d0f1ba452747 | 复用 Linux PID 的 start ticks 和 boot ID 读取。裁掉 Orca 就绪消息和自身登记。 |
| json-rpc-record-prefix.ts | 原样 | src/shared/json-stream/json-rpc-record-prefix.ts | 551d41096a6e3ca19e84ea317de75f291e3988d7 | 与上游字节一致。 |
| main-process-ndjson-framer.ts | 裁剪 | src/shared/json-stream/main-process-ndjson-framer.ts | 824e4a33c476916b12ccbe1df30df594db91b781 | 保留增量分帧、暂停和上限，供 OAR 桥入站流控。调整 ESM 导入和 strip-only 语法。 |
| managed-hook-owner-identity.ts | 裁剪 | src/main/agent-hooks/installation/locking/managed-hook-owner-identity.ts | bfbfb948fe8450a797cce7fa34f0d43fa795ae76 | 保留上游 Linux start ticks 和 boot ID 读取，裁除 hook 安装和 Windows 逻辑。 |
| node-websocket-lifecycle.ts | 裁剪 | src/main/runtime/rpc/transports/websocket/node-websocket-lifecycle.ts | 7893702072294019dc56c81bdc4c7b9a92a17c06 | 保留 close 截止和连接收敛，裁去远程鉴权、心跳与容量 UI。接 Orca lease 队列和 Unix WS flush。 |
| own-retained-string.ts | 裁剪 | src/shared/text/own-retained-string.ts | 6389eec63cb0a267a50541f6bdccfd35f48dfac0 | 只调整 ESM 导入后缀。 |
| owned-utf16-suffix.ts | 原样 | src/shared/text/owned-utf16-suffix.ts | 19d623db60ef5a1ac56b476b3dd6d02478b3516d | 与上游字节一致。 |
| priority-semaphore.ts | 原样 | src/shared/concurrency/priority-semaphore.ts | f63435f81992b642b84cf9c33779a55d6b4c55fe | 与上游字节一致。 |
| process-output-field-scanner.ts | 原样 | src/shared/process-observation/process-output-field-scanner.ts | efe64b7eb2540590eb8c55aee2d7e4be7aa0ed58 | 与上游字节一致。 |
| process-tree-kill-gate.ts | 原样 | src/packages/process-host/src/process-tree-kill-gate.ts | d6555a8a9679eb8e89275f4c8d8e2301bffc2461 | 与上游字节一致。 |
| process-tree-termination.ts | 裁剪 | src/packages/process-host/src/process-tree-termination.ts | 4d7e054aabea06d03789ec72499126bd8a17fe78 | 保留 POSIX 信号、进程表、等待及 zombie 退出证据。去掉 Windows，复用 Orca coalescedReading。增加 ps 的 PID 列以识别已被新实例占用的进程组号。 |
| provider-json-record.ts | 原样 | src/main/provider-process/provider-json-record.ts | cc57d7a36dd369f4e3b1def813e729f0771c1aa3 | 与上游字节一致。 |
| ps-locale-environment.ts | 原样 | src/shared/process-observation/tables/ps-locale-environment.ts | c6e500c29958ee64351306974afc1abd829fa92a | 与上游字节一致。 |

## 裁剪后移除的 Orca 专属模块

| 上游文件 | 原件负责的范围 | 原生 Unix WS 对应点 |
| --- | --- | --- |
| codex-app-server-relay.ts | Orca provider relay launch、挂接和 daemon work markers | 复用 Orca 连接、记录分发和端点发布接入 native socket。app-server 负责订阅、进程和历史。 |
| codex-relay-ack-floor.ts | 以 daemon spool 序号决定落盘 ACK 下限 | 原生 WebSocket 无 spool 序号。连接按帧转发，断开后用 native resume 恢复。 |
| codex-shared-server-relay.ts | 向 Orca provider daemon 的逐聊天交回和恢复 | 按项目和 CODEX_HOME 接回宿主，native server 保存线程数据。 |
| codex-shared-server-backlog.ts | 单 stdio reader 的所有租约共享背压预算 | 每位客户端拥有 native WS 输入输出。按跳暂停读并使用 Orca lease 队列。 |
| codex-shared-lease-process-scan.ts | 从已知 leader 扫描 Linux 子孙环境定位 Orca lease | 由 Orca POSIX 进程组、启动时刻及原子 PID 证明身份。本包不读取子孙环境。 |
| ws-inbound-message-queue.ts | 通用 WS 入站异步队列 | 改用同提交的 Codex lease 队列。 |

codex-shared-lease-host.ts、codex-shared-lease-process-scan.ts 和 codex-shared-host-process-reading.ts 均无持久 PID 登记。Orca 原生 provider-exec 通过 POSIX fd 接收 GO。这里沿用登记完成后才发 GO 的顺序，使用 Node IPC 与原生 Unix WS。

## 包接入与批准

Super 先按追加 59 批准三块业务代码，FIX-2 复核后批准① 123 行、② 78 行，并将收窄后的③上限定为 130 行。追加 68 批准 FIX-4 新增有效生产代码至多 32 行，总量至多 357 行。① Unix WS 登记与代际衔接，② 模型白名单与持久改路封禁，③ 跨客户端仲裁、退订状态和队列归属。批准采用与 Orca 同版本的 ws@8.23.1，随后明确接受其非最短扩展长度行为，未批准添加校验钩子。

| 文件 | 分类 | 依据 |
| --- | --- | --- |
| src/backend-entry.ts | 获批自写 ① | 承接 native WS 门控，收到 GO 后用原 PID exec。 |
| src/ownership.ts、src/process-registration.ts | 获批自写 ①、胶水 | 连接代文件、宿主身份和 GO 登记。PID 记录、取证、三态裁决和 POSIX 回收使用 Orca 原件。 |
| src/supervisor.ts | 获批自写 ①②③、胶水 | 组装 Orca 组件。登记后启动、按该代复核退出证据和持久改路封禁。FIX-4 沿用 nonce Unix 控制端点登记截止，监督进程持有投递状态。 |
| src/host.ts | 获批自写 ①②③、胶水 | 保留宿主、命名和 TUI 参数入口，接 Orca 所有权和持久改路封禁。原管理实例复用已验证的代际标记。FIX-4 复用现有控制请求及 AbortSignal 提交投递截止。 |
| src/rpc-policy.ts、src/rpc-policy-data.ts | 获批自写 ②、白名单数据 | 固定 Sol 的 RPC、字段及有效路由白名单，按本机 0.173.0 schema 与离线原生 TUI 的实际报文裁定空字段、关闭 hooks/plugins、只读查询及本地 Bedrock 提示。 |
| src/guard.ts | 获批自写 ②③、胶水 | 复用 Orca turn、lease、server request 与快照读取，连接独立的 native peer。跨 peer 编辑和确认丢失时归属设为 unknown。FIX-4 在转发前核对投递截止和未确认 ID。 |
| src/index.ts | 获批自写 ③、胶水 | 复用 OAR 0.130.1 公开 runtime/session、deliver、steerOrQueue、queue、rawEvents 和 runtime registry。只在跨 peer 准入拒绝后补充原生等待或投递，向 L3 暴露 Codex runtime factory。FIX-3 为 when_idle 增加单一截止，继续复用 OAR 的单次 prompt，避免无法取消的 OAR idle 等待。FIX-4 将截止传给守卫，作废已过期的 OAR prompt。 |
| src/app-server-client.ts | 胶水 | L2 接入提供 Unix WS 和 JSON 解码给 Orca RPC 连接，L0 连接及快照层无向上导入。 |
| src/unix-websocket.ts | 胶水 | 接 Orca WebSocket 生命周期和 ws@8.23.1，配置 Unix socket、upgrade 和 flush。删除原自写帧解析及构造。 |
| src/bridge.ts | 胶水 | 原生 WS 与 OAR stdio 的接点。JSONL 分帧由 Orca 处理。 |
| src/protocol.ts | 胶水 | RPC 类型、识别、命名和公开重导出。原自写握手和请求分发由 Orca 替代。FIX-4 在 POSIX 同机进程间复用 Node 单调时钟。 |
| test/mock-app-server.ts | 胶水 | 独立模拟 Codex。夹具管理调用只在测试走私有 mock socket。 |
| test/hosted.test.ts | 胶水 | 公开接口与审计复现。 |
| test/websocket.test.ts | 胶水 | 独立对端验证 close、UTF-8 和 Unix 逐跳背压。 |
| test/hosted-live.ts | 胶水 | 默认账号真机验收与不带凭据的离线原生 TUI 验收。真机验收的临时 launcher 收集原生日志，临时 WS 探针记录字段名并原样转发。生产代码无 hc 依赖。 |
| package.json、package-lock.json、.gitignore | 胶水 | 依赖版本、专项测试入口和工作树忽略规则。 |
| TASK.md、TASK-FIX-1.md、REPORT.md、PROVENANCE.md | 胶水 | 任务、验收及来源记录。 |
