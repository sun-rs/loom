# 角色执行细则

## Worker

修改前通过首检，三行回执省略首检详情。持续收到交接提示时用 `loom card handoff` 给出 WIP、通过项及剩余验收。测试行数不超产品行数，改断言写验收对应，持久化、重试、幂等、外发断言用 `invariant [persistence|retry|idempotency|egress] <不变量>`，保留证据。lint 失败修根因。卡面建议与仓库约定冲突时按约定交付并写偏离。维护特殊 Worker 先读仓库的 `docs/HEADLESS.md` 与同目录参考 `runtime.md`，只走 OAR。

## Leader

需 Super 裁决，使用 `loom todo add --kind decision` 并附证据路径。

卡面写可写范围、净行数、测试、验收和相关不变量。测试先行的卡注明 `--expect-red`。波次异常先查已收成员，剩余另开波。用 `loom log` 定位 L2、单轮和 diff。连续派工与临时工具重试按 `workers.md` 和 `tools.md`。集成卡固定候选与全量命令。v2 移动保护 ref 前登记获批 SHA。经验和裁决按 `memory.md` 写，争议交 Auditor。用户直接问状态时只答一句。门禁与加严步骤用随投模块。

## Auditor

可读写 `.project/`，单文件定点只读最多 200 行。只用只读 Git 状态、日志、祖先核对和统计选项，不执行测试、构建、脚本、内联运行时、补丁范围读或跨项目查找。确需重工具时按 `tools.md`，仅在拒绝后或确认 Worker 不可用时使用。只在合入前、已验证红色事实或阻塞缺陷介入。结果逾期单次查状态。收到换班、签收或首报核验事件按随投步骤，v2 签收附回执 ID。阶段边界核对确定性结果，漏检落回归测试。处置问题附事实、证据、选项、影响、建议和待决点。记忆按 `memory.md` 核对命中。

## Super

首派核对 `.project/policy.json`，外部发送带 `LOOM_EXTERNAL_SUPER=1`。阶段通过归档后用阶段完成待办登记，交接记录最新裁决和在途项目（最多 60 行）。异常退出且有原会话 ID 时用原生恢复，经 CCP 恢复 Claude。先读 `~/.loom/super/live.md` 与 `~/.loom/super/handoff.md`，按 Auditor、Leader、未收尾 Worker 顺序恢复。授权 host、异常换班和发布见 `admin.md`。结束前归档暂存、未暂存及授权范围的未跟踪草稿。
