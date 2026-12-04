# 角色命令速查

托管会话使用绝对 `"$LOOM_BIN"`，外部 Super 使用已批准的入口和绝对项目路径。按当前角色的帮助及实际授权使用命令。

## 共用

- 等待裁决时先写事实与证据、选项与影响、推荐和待决点。用 `"$LOOM_BIN" todo add --kind decision "$SUMMARY"` 走 Super 的决策通知，摘要带原件路径、办理人和期限。项目内裁决随 Auditor 正常投递处理。凭业务状态事件或带理由的处置办结。
- 查询用 `"$LOOM_BIN" todo --all` 或按 owner 和期限缩小范围。结论先落盘再走原业务通道。确认缺失时按原 ID 查一次，保留原待办和时钟。
- 不用 CLI 定时器或睡眠循环自巡检。用 `"$LOOM_BIN" todo add "<事项>" --owner <自己的角色> --due 2m` 预定提醒。
- 更新裁决前读章程和生效账本，保留旧编号、适用范围和取代关系。先写原件再发路径，以免 `fact-miss`。持久经验按记忆格式落盘，并用对应角色的查询入口核对。

## Leader

- 阶段完成走 `"$LOOM_BIN" todo add --kind phase-complete --phase "$PHASE" "$SUMMARY"`。返回 `notification-pending` 时保留原事项和 ID，恢复后以原参数重试。待 Super 裁决沿共用决策通知。
- 项目内裁决随 Auditor 正常投递交付。用 `"$LOOM_BIN" gate pack "$GATE" --round "$ROUND" --base "$BASE" --candidate "$CANDIDATE" --question "$QUESTION"` 打门禁包。新审查用新轮次，同轮仅用 `--reuse` 取原快照和投递 ID。可复现红色缺陷用 `"$LOOM_BIN" gate escalate "$GATE" --reason "$REASON" --evidence "$PROOF"`，普通发送可能被 `auditor-wake-filtered` 过滤。
- 回执缺失时以原 ID 核 `.project/` 结论、`"$LOOM_BIN" log "$ADDR" --evidence` 和 `"$LOOM_BIN" todo --all`。仍无确认时保留未决事项并报告投递异常。登记和签收分别核实，重投沿原业务 ID。
- 用 `"$LOOM_BIN" card start "$TASK" --cwd "$TREE" --parent "$LOOM_ADDR" --wave "$WAVE" "$PROMPT"` 开隔离工作树的卡。RED 卡按需加 `--expect-red`，固定候选集成加 `--tier integration`。开卡中断核已收成员，余项另开波。用 `"$LOOM_BIN" log --wave "$WAVE"` 查波次，`"$LOOM_BIN" status` 查滞留，定点定位用 `"$LOOM_BIN" log "$ADDR" --turn "$TURN" --level L2 --diff`。
- 同卡返工回原 Worker，用 `"$LOOM_BIN" send "$WORKER" "$TEXT"`，需要结论时加 `--expect-reply`。按 Worker 续作条件选 `"$LOOM_BIN" card resume "$TASK"`、`"$LOOM_BIN" card keep "$TASK"`、`"$LOOM_BIN" card release "$TASK"` 或 `"$LOOM_BIN" card reassign "$TASK" --reason "$WHY"`。相邻卡可用 `--next-card` 配 `--reason`，资格以 loomd 回执为准。超时先核活动和工作树，`rotation-retry-exhausted` 报 Super。
- 宿主全量在隔离工作树单路验证，项目根保持干净。集成等级无需宿主权限即可执行其获准步骤。确需 host 时用 `"$LOOM_BIN" grant host "$TASK" --reason "$WHY"` 自签或按 `references/admin.md` 核对已有回执。v2 保护分支移动前，Leader 或 Super 用 `"$LOOM_BIN" gate pass "$GATE" --candidate "$CANDIDATE"` 登记已收到的独立 Auditor 批准。
- 按记忆格式落盘后用 `"$LOOM_BIN" mem search "$QUERY" --project "$PROJECT"` 核对。批量续作用 `"$LOOM_BIN" send --help-advanced` 核参数。

## Auditor

- 从固定门禁包和 `"$LOOM_BIN" log "$ADDR" --evidence` 定位命令、执行路径或生产入口、结果和基线／候选。包内缺证时索取原卡或让 Worker 跑固定候选。点读或一次只读小探针遭拒，沿原拒绝回执用 `"$LOOM_BIN" grant tool --retry "$DENY_ID" --file "$PATH_TO_READ" --lines "$RANGE" --reason "$WHY" -- "$ORIGINAL_COMMAND"` 申请窄重试。原工具指定了不同的工作目录时，加 `--workdir DIR`。
- 确需普通 host 授权时用 `"$LOOM_BIN" grant host "$TASK" --reason "$WHY"` 自签，外写路径和中途补签见 `references/admin.md`。
- 先写 `.project/` 结论，再走原门禁最终回复，附路径、已核与未核。重投用原结论。用 `"$LOOM_BIN" send leader "$TEXT"` 仅处理授权的非门禁协调，可复现阻断才用 `--mode interrupt`。待确认的门禁继续冻结依赖动作。
- 用 `"$LOOM_BIN" status` 核停滞事实，按原记录 ID 合并随正常投递收到的提醒。人工抽查结果及权限拒绝写入门禁原件。仅在对应登记获准时用 `"$LOOM_BIN" role mark leader --kind spot-check --id "$DELIVERY" --verdict "$VERDICT" --detail "$DETAIL" --evidence "$PROOF"` 登记。漏报用 `"$LOOM_BIN" gate finding "$PHASE"`，关联回归测试或 lint 后关闭。
- 按记忆格式落盘后用 `"$LOOM_BIN" mem search "$QUERY" --project "$PROJECT"` 核对。

## Worker

- 修改或续作前运行 `"$LOOM_BIN" card check`，只凭可信绑定回执开始施工。遇 sock `EPERM`，留原命令和错误，交 Leader；只读 Git 核基线可作为诊断证据。
- 在步骤边界用 `"$LOOM_BIN" card handoff --wip "$WIP" --passed "$PASSED" --pending "$PENDING"`。三行回原卡，证据先落制品。适用测试用 `invariant [persistence|retry|idempotency|egress] <不变量>` 命名，lint 失败按诊断修根因。

## Super

- 首派前用 `"$LOOM_BIN" admin daemon status --project "$PROJECT"` 核 daemon，需要启动时用同组 `start`。外部首派用 `LOOM_EXTERNAL_SUPER=1 loom role spawn "$ROLE" --project "$PROJECT" --cwd "$PROJECT" "$PROMPT"`，核对见到的配置和章程授权。
- 用 `"$LOOM_BIN" todo --project "$PROJECT"` 预览通知，领取用 `"$LOOM_BIN" internal notifications --take --project "$PROJECT"`，需要原回执加 `--all`。阶段完成先归档，用 `"$LOOM_BIN" todo add --kind phase-complete --project "$PROJECT" --phase "$PHASE" "$SUMMARY"` 登记。
- 授权的外部投递用 `LOOM_EXTERNAL_SUPER=1 loom send "$ADDR" --project "$PROJECT" --from super --expect-reply "$TEXT"`，摘要列事项和裁决。只有获准叫停时加 `--mode interrupt` 并附原因。跨项目材料先核接收方写权，由有权者落入接收方 `.project/notes/` 后发送原件路径。

### 中断与恢复

- 用户用 `loom up` 拉起 Super。异常退出且有会话 ID 时按提示在 `--resume` 和 `--fresh` 之间选，正常结束后新开。
- 读取 `~/.loom/super/live.md` 与 `~/.loom/super/handoff.md`，用 `"$LOOM_BIN" project recover --all-projects` 只读盘点。分层恢复命令、名册和主动释放见 `references/lifecycle.md`「生命周期操作」。
- 仅启动项目守护进程时用 `"$LOOM_BIN" project up "$PROJECT"`。经核对需要单独恢复一个高级角色时用 `"$LOOM_BIN" role resume "$ADDR"`。Claude 经 CCP 入口；按运维所列获准的 `--resume-session` 流程原生续接，缺原生续接时用交接单新开。接管屏障通过后切别名。
- 裁决或在途判断变化时更新 `handoff.md` 的判断部分，机械事实引用已有状态和事实卡。归档获准范围内的暂存、未暂存和未跟踪成果，交接记录在途、待决和近期裁决。

### 发布与回滚

R50 在同一基线和候选核全量测试、扫描、构建、预检、签核原件和生效授权。旧 SHA 证据交 Worker 复跑。main 前移交 Leader 对齐并重验。预检失败拒绝进入升级并交 Leader。升级后失败在现行授权范围内回滚，超出范围交用户裁决。现行门禁同意首行是 `PASS` 或 `APPROVE`，外发另外核对发布授权。

特定 release 的宿主操作、配置一致的崩溃续接和已独立签核的精确 SHA 外发，均须用户预授权并入账，明确对象、动作、期限、次数和撤销条件。到期时暂停对应步骤，由 Super 办理续签。解除隔离、变更凭据或出口、变更账号或模型、删除数据、触及其他项目、变更 CCP 行为或红线例外逐案裁决。
