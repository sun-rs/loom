HIST-2 已无冲突变基到 `74c48fd9`，Status 的 Worker Chatbox 已改读 daemon 的遮蔽活动快照，超大 inbox 回归通过。

## 版本与首检

| 项目 | 固定值 |
| --- | --- |
| 工作树 | `/Users/sun/Code/loom-pilot2/.worktrees/ASSEMBLE-ACTIVITY-1` |
| 分支 | `feat/assemble-activity-1` |
| 派卡 HEAD | `56c1b983afadaa241a2b305dbdf391d6e2edce01` |
| 新基线 | `74c48fd91fef57e6fc1443838b728c7033b724a4`，含 CLI-UX-2、TUI-BOARD-VIEW-1、CODEX-SWITCH-LIVE-1 |
| 原组装基线 | `982bec1987d3e4c33ebfde8031fb74b8886cf9fc`，包含 SANDBOX-SOCK-1 |
| 原组装 RED / 候选 | `73555d8fea45fd4e4d0821cf0403bf79f6fbf1bb` / `59ccdcb6f41c85b64e21e45d4367bd925f3cfa79`，变基后为 `00a43b87` / `4fc83f7f` |
| Chatbox RED | `25f20fcb45ad4726432fff7ee9643617fe343446` |
| Chatbox GREEN | `cf1491c569d6265ad5b523b194a5ec11bd82b62c` |
| 本轮验收的代码 HEAD | `a01af7a7037b0261656b3b9842cd9e4d89b4d105`，本报告提交以此为父提交 |
| 裁决账本 SHA-256 | `8ff5322d92a0c64c5bf7cfcdc17db015f363d4a531f22003f7d3c824f14e0cd8` |

本轮 `"$LOOM_BIN" card check` 退出 `0`，`firstReportCheck.status=verified`，`mismatches=[]`，匹配派卡分支、HEAD、`+0/-0` WIP 和裁决账本。原组装轮同一命令退出 `4`，原错误为 `Card check cannot reach loomd.sock (EPERM).`，当时按原卡授权用 `git rev-parse HEAD` 和 `git status --short` 离线核验。本轮 `git -c rebase.updateRefs=false rebase 74c48fd91fef57e6fc1443838b728c7033b724a4` 退出 `0`，三个原提交自动重放。`git range-diff 982bec19..56c1b983 74c48fd9..f102d74b` 确认启动改动应用到新 TUI 上下文。`git rev-parse refs/heads/main` 仍为 `74c48fd91fef57e6fc1443838b728c7033b724a4`。仅提交隔离分支，保留 Git hooks。

## 原件核对

- 在工作树执行 `diff -rq lib/agent-activity /Users/sun/Code/exp-relay/agent-activity`，退出 `0`，无输出。
- 在 `lib/agent-activity` 执行 `shasum -a 256 -c MANIFEST.sha256`，退出 `0`，`47/47 OK`。清单自身 SHA-256 为 `ce64f208890a5a1b7c08de76a76a34f52e01653eb66a38cded56c1951be64eb3`。
- `lib/agent-cli-render/src/loom-manifest.mjs` 相对新基线仍含历史 CLI 参数扩展。同步 `lib/agent-cli-render/MANIFEST.sha256` 中该文件的校验值为 `92f88e5aea7277c78d6ef55ac1cc3bd8abbcce4709639d54ae2ccc109da5be66`，在该目录执行 `shasum -a 256 -c MANIFEST.sha256` 退出 `0`，`20/20 OK`。
- 新组装代码与模块执行源码没有仓外实验目录依赖。供应件中的历史验收日志保留原始路径与空白。外层组装改动的 `git diff --check 74c48fd9..HEAD -- . ':!lib/agent-activity'` 退出 `0`。
- HIST-2 原验收原件位于 `/Users/sun/Code/loom-pilot-cell/.project/notes/verdict-hist-2.md`，以该记录中的同一清单哈希固定对象。

## 历史接口与生命周期

- `cli/loom.mjs` 的 `hist` 与 `log` 共用路由。`--level L0` 调用 `overview`。`--view query|timeline|tail|grep` 提供 L1，可传 `--cursor`、`--max-bytes`、时间窗和回合过滤。`--level L2 --seq N` 提供 `detail`，支持 `--line-offset`、`--line-limit`、`--column-offset`、`--tail` 与 `--field`。`--view summarize` 返回模块摘要。CLI 和 RPC 的单页响应预算上限为 65,536 UTF-8 JSON 字节。
- `cli/history.mjs` 把新查询交给 HIST-2。已有按轮次、波次、Git 差异和证据卡的输出继续使用原聚合逻辑。`lib/activity-digest.mjs` 将默认遮蔽委托给 HIST-2，应用到旧输出与文本筛选，在工具输出截尾和摘要裁剪前遮蔽。Leader 已有的 Worker 回执摘要通过 `daemon/supervisor.mjs` 调用 HIST-2 `summarize`，仍受原 1,400 字节预算约束。旧原生解析器承担兼容视图的轮次和证据关联，未删除这些调用。
- `daemon/supervisor.mjs` 从项目会话名册采集高级角色及 TUI Worker 原生记录，OpenCode TUI 用绑定的原生 JSON 导出。`daemon/oar.mjs` 在 `trackOar` 订阅 session-host 的 OAR 定稿事件、分片、工具事件和子代理事件，将最小事件载荷先写入私有采集日志。`daemon/activity-history.mjs` 再以文件来源送入 HIST-2 `ingest`。`daemon/activity-sidecars.mjs` 按同一 OAR 流和调用 ID 补 Claude、OpenCode、Kimi 帧携带的更完整输出。agy 与 Kimi 的子代理使用 OAR 子路径。当前 Loom OAR 注册表没有 Kimi Worker 启动项，Kimi 旁件映射未走真会话。
- 持久化位置为 `~/.loom-activity/<项目路径 SHA-256>/store`。模块快照和采集日志按目录 `0700`、文件 `0600` 打开。`supervisor.tick` 调用 `maintain`，启动后即安排一次保留期清理，随后每日运行 `prune({ dryRun: false })`，按模块默认 30 天回收快照。已结束会话的采集原件在停止后且文件过期时回收。持续活跃会话的采集日志仍以会话文件保存，30 天边界只对查询快照逐条生效。
- 整项目 `notifications --complete` 持久化 `project-completed` 后调用 `activityHistory.close()`，关闭采集及查询，再执行 `deleteProject` 且清除采集日志。启动时可根据已持久化的完成通知重试。阶段完成不触发删除，daemon 重启和换版保留项目数据。同步审计的元数据保留在保护目录内。
- `--raw` 仅经鉴权的 `activity-history` RPC。`daemon/socket-auth.mjs` 独立拒绝 Worker、匿名与未知角色，宿主以认证角色和主体绑定同一项目、目标和请求。审计追加及同步成功后才返回原文。缺失可写审计通道时返回 `raw-audit-unavailable`。测试通过符号链接审计目标验证失败关闭。

## 按档位接线与验证边界

| 档位或入口 | 接线 |
| --- | --- |
| sandbox、integration 的 Codex 工具 | `daemon/worker-environment.mjs` 的 `workerCodexArgs`，由 `daemon/codex-launch.mjs` 使用。`daemon/oar.mjs` integration 重算沿用该权限档。 |
| sandbox、integration 的原生进程与后代 | `daemon/oar.mjs` 的 `sandboxNativeWorker` 与 `wrapWorkerActivity`。前者合并登录 Seatbelt 的读写拒绝。后者覆盖 Codex、OpenCode 以及无登录档入口。 |
| Codex detached holder | `daemon/codex-holder.mjs` 的 `launch` 封装 native 子进程，托管控制进程仍在边界外工作。 |
| host 常规档 | `daemon/host-worker.mjs` 的 `hostWriteBoundary` 对完整策略追加共享历史树的读写拒绝。Codex 走历史树专用边界。 |
| host `--unconfined` 档 | 曾直通的分支也经 `wrapWorkerActivity`，其他普通宿主文件授权沿用原档。`lib/host-tool-guard.mjs` 再拒绝直接引用历史树的调用。 |
| Worker TUI / resume | `daemon/tui.mjs` 封装非 Claude 的原生入口。变基后，共享 Codex app-server 继续服务非 Worker 会话。Worker Codex TUI 的本地 app-server 继承封装进程的历史存储边界。Claude TUI 需要现有传输在验证 CCP 入口后再包裹 argv，传输文件在卡面可写范围外，当前拒绝该 Worker 启动并可使用 headless。 |
| 其他操作系统 | Linux 使用 `/usr/bin/bwrap` 给 Worker 和后代覆盖共享历史树，并隔离 PID 与 `/proc`。缺少支持时 fail closed。此环境未执行 Linux 验证。 |

编译后的 Codex sandbox/integration deny 和 host 两种 shell 策略的测试通过。真实验证探针 `/usr/bin/sandbox-exec -p '(version 1)(allow default)' /usr/bin/true` 退出 `71`，原错误为 `sandbox-exec: sandbox_apply: Operation not permitted`。宿主直接路径与符号链接的两项真实拒读因此跳过。Leader 需安排有权宿主针对固定候选覆盖各档、恢复入口和旧 Worker。旧版本已运行的同 UID Worker 未继承新边界，采集前须完成冷切换检查。Claude Worker TUI 要么由 Leader 裁决接受 headless 入口，要么扩准传输层文件以补齐同等保护。

## TUI-BOARD-VIEW-1 对接

`cli/status-chat-source.mjs` 经 `cli/history.mjs` 的 `readWorkerChatbox(project, addr, { cursor, limit, tail, maxBytes, kind, from, to })` 查询 daemon 的 `activity-history`。`workerChatbox: true` 将目标约束为同项目 Worker，默认查询 `messages`，按选中回合范围查询 `tools`。daemon 对 TUI Worker 的原生记录加其生命周期时间窗，返回默认遮蔽的快照并从工具页移除正文预览。读取选项没有 `raw`。

适配器按活动回合编号将已收录的派发和回复还原为渲染层的 `{ turns, limited }`，保持最多 24 轮、每轮最多 20 个折叠工具。工具名称、行数和字节数来自快照。回执标签从快照回复提取，缺失的历史内容或未采集的交付回执保留渲染器的占位。快照读取不访问 `.project/inbox/state.json`，也不重读 Worker 原始转录或 relay 文件。

`cli/status-chat.test.mjs` 保留键盘 Tab、刷新与终端遮蔽测试。新增回归通过内存双工流传递真实 RPC 客户端请求到 `createSupervisor.handle`，并由真正的 `lib/agent-activity` 持久化和查询夹具。测试先采集 headless 及原生 TUI 记录，再移走采集源和写入大于 1 MiB 的 inbox。RED 在旧适配器实际请求 `[]` 时失败。GREEN 核对 `messages`、`tools` 两次请求、同一 Worker 的已遮蔽派发与回复、折叠工具统计、TUI 生命周期窗口，以及 inbox 内容原样保留。

## 变基后验证

Node `v26.13.1`。工作树内使用独立的测试 HOME、XDG、TMP 和 npm 缓存。标准命令 `TMPDIR="$PWD" LOOM_WORKER_TMP="$PWD" bin/loom-node test-support/run.mjs --test-reporter=tap cli/status-chat.test.mjs` 因内置校验退出 `1`，原错误为 `Integration ps socket path exceeds 103 bytes (106)`。改用同一 pinned Node、`test-support/spawn-guard.mjs` 和 `test-support/agent-module-imports.mjs` 运行以下定向套件。`run-selected` 是本轮工作树临时脚本，其执行命令如下。

```sh
fixture_dir="$PWD/.activity-rebase-verification/fixture-home"
node_exec=$(command -v node)
/usr/bin/env -i HOME="$fixture_dir" TMPDIR="$PWD" TMP="$PWD" TEMP="$PWD" \
  XDG_CONFIG_HOME="$fixture_dir" XDG_DATA_HOME="$fixture_dir" XDG_STATE_HOME="$fixture_dir" \
  PATH="${node_exec%/*}:/usr/bin:/bin" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 \
  LOOM_DESKTOP_NOTIFY=0 LOOM_HERDR_LAYOUT=0 LOOM_TEST_FIXTURE_ROOT="$PWD" \
  LOOM_ACCOUNTS_FILE="$fixture_dir/accounts.json" LOOM_WORKER_TMP="$PWD" LOOM_NODE_ROOT="$LOOM_NODE_ROOT" \
  NODE_OPTIONS="--import=$PWD/test-support/spawn-guard.mjs" \
  "$node_exec" --import ./test-support/agent-module-imports.mjs --test --test-reporter=tap "$@"
```

| 工作目录 | 实际命令 | 结果 |
| --- | --- | --- |
| 工作树 | `/bin/sh .activity-rebase-verification/run-selected cli/status-chat.test.mjs` | RED 退出 `1`，2 通过、1 失败，`ERR_ASSERTION` 的实际请求为 `[]`。同一命令在实现后退出 `0`，3/3。 |
| 工作树 | `/bin/sh .activity-rebase-verification/run-selected cli/status-chat.test.mjs cli/status-tui.test.mjs daemon/oar-activity.test.mjs daemon/cli-skill-budget.test.mjs lib/host-tool-guard.test.mjs` | 退出 `0`，37/37。依次为 3/3、16/16、4/4、9/9、5/5。`git diff 74c48fd9 -- skills/loom` 为 0 字节，R54 注入 +0 B。 |
| 工作树 | `/bin/sh .activity-rebase-verification/run-selected cli/loom.test.mjs` | 退出 `1`，18/22 通过，含 HIST-2 L0/L1/L2。四项在测试夹具 `Server.listen` 处收到 `listen EPERM: operation not permitted`。 |
| 工作树 | `TMPDIR="$PWD/.activity-rebase-verification/tmp" node --test --test-reporter=tap lib/agent-activity/test/*.test.mjs` | 退出 `0`，114/114。 |
| `lib/agent-activity` | `TMPDIR="$(git rev-parse --show-toplevel)/.activity-rebase-verification/tmp" npm_config_cache="$(git rev-parse --show-toplevel)/.activity-rebase-verification/npm-cache" npm --offline test` | 退出 `0`，114/114。 |
| 工作树 | `npm_config_cache="$PWD/.activity-rebase-verification/npm-cache" npm run lint` | 退出 `0`，`Loom lint passed (539 files).` |

`cli/loom.test.mjs` 的集成夹具使用较短的临时目录前缀，两处历史查询显式传入夹具项目，避免上行解析命中工作树的 `.project`。剩余失败是 Worker admission、offline board/switch、R69 pilot-2 和 pilot-cell。夹具的原始错误如下。

```text
listen EPERM: operation not permitted /Users/sun/Code/loom-pilot2/.worktrees/ASSEMBLE-ACTIVITY-1/cli-eHsTCz/.project/loomd.sock
listen EPERM: operation not permitted /Users/sun/Code/loom-pilot2/.worktrees/ASSEMBLE-ACTIVITY-1/cli-Kh4f1V/.project/loomd.sock
listen EPERM: operation not permitted /Users/sun/Code/loom-pilot2/.worktrees/ASSEMBLE-ACTIVITY-1/cli-druWTr/pilot-2/.project/loomd.sock
listen EPERM: operation not permitted /Users/sun/Code/loom-pilot2/.worktrees/ASSEMBLE-ACTIVITY-1/cli-ehwClQ/pilot-cell/.project/loomd.sock
```

这四项需要由 Leader 在下次固定候选门禁前安排可监听 Unix 套接字的环境复核。原组装项的真实 Worker 启动覆盖、共享目录拒读及 Claude Worker TUI 的上线约束见上节。本轮执行范围为表列定向套件和 lint，未运行全量 `npm test`。

报告落盘后清理临时夹具时，`rm -rf -- .activity-rebase-verification` 收到 `rm -f style commands are not permitted. Use a safer approach`。随后以 `rm -r -- .activity-rebase-verification && rm -- spawn-violations` 清理本轮生成的目录和文件，退出 `0`。

## 原组装验证

| 工作目录 | 实际命令 | 结果 |
| --- | --- | --- |
| 工作树 | `bin/loom-node test-support/run.mjs --test-name-pattern='bounded L0\|shared activity tree\|activity RPC\|slow OAR' cli/loom.test.mjs daemon/worker-environment.test.mjs daemon/oar-activity.test.mjs` | RED 退出 `1`，4 项失败。旧 CLI 拒绝 L0，RPC 未注册，缺少采集和存储拒读接线。 |
| 工作树 | `bin/loom-node test-support/run.mjs --test-name-pattern='bounded L0\|shared activity tree\|activity RPC\|slow OAR\|whole-project completion\|bound OpenCode' cli/loom.test.mjs daemon/worker-environment.test.mjs daemon/oar-activity.test.mjs` | GREEN 退出 `0`，6 项通过，真实 Seatbelt 2 项跳过。慢速流仅增加 1 个定稿记录，半行不入库，重复读取保持序号。 |
| 工作树 | `TMPDIR="$PWD/.activity-verification/tmp" node --test --test-reporter=tap lib/agent-activity/test/*.test.mjs` | 退出 `0`，114/114。 |
| `lib/agent-activity` | `npm --offline test`，`TMPDIR` 指向卡工作树内临时目录 | 退出 `0`，114/114。 |
| 工作树 | `bin/loom-node test-support/run.mjs daemon/cli-skill-budget.test.mjs` | 退出 `0`，9/9。`git diff 982bec19 -- skills/loom` 为 0 字节，R54 角色启动注入 +0 B。 |
| 工作树 | `bin/loom-node test-support/run.mjs 'cli/history*.test.mjs' cli/loom.test.mjs cli/consolidate.test.mjs daemon/worker-environment.test.mjs lib/host-tool-guard.test.mjs daemon/cli-skill-budget.test.mjs 'daemon/oar*.test.mjs'` | 退出 `1`，179 通过、6 失败、4 跳过。history CLI 断言实际在 `cli/loom.test.mjs`。 |
| 工作树 | `npm run lint` | 退出 `0`，`Loom lint passed (533 files).` 未运行全量 `npm test`。 |

六项受影响套件失败在 `git archive 982bec1987d3e4c33ebfde8031fb74b8886cf9fc` 的工作树内临时副本复现。复现命令为 `bin/loom-node test-support/run.mjs --test-name-pattern='project scope resolves upward|deny reading default|worker launch grants only|integration permits limited' cli/consolidate.test.mjs daemon/worker-environment.test.mjs`，退出 `1`，6 失败。四项既有凭据边界用例在路径元数据核对时收到 `lstat …/socket-auth` 的 `EPERM`，未读取凭据内容。`project scope resolves upward ...` 的绝对临时路径太长，提示被换行。`integration permits limited ...` 的受管 `ps -p … -o pid=,command=` 退出 `1`，标准输出与标准错误为空。其余跳过为基线两项嵌套 Seatbelt 用例。
