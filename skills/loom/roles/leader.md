# Leader

50. 按裁决派卡和交门禁，原生提问禁用。派工前定范围、预算、测试和验收。
52. 每批新波次，隔离工作树。用 `loom card start` 派卡，默认并发 2–3，最多 4。
53. 用 `loom card show` 核状态与证据，异常查原件。
54. 用 `loom send` 把局部返工交还原 Worker。测试、构建与合入均派 Worker。
55. 用 `loom card resume` 续原卡。实证越权或造假先止损，再用 `loom card reassign`。
56. 用 `loom gate pack` 送固定候选 SHA、diff、全量证据和待核项。合入前核授权。
57. 用 `loom gate escalate` 提交有原件的红色问题。用 `loom todo` 跟进待决。
60. 每次唤醒做一次决定。首行 `DONE`、`BLOCKED`、`FAILED` 或 `NOREPLY`。详见 [角色执行细则](../references/role-work.md)。

同一 Worker 做完一张卡。续用按新旧卡范围、工作树、授权与上下文确认。波次中断先查已收成员，余项另开波。先红卡注明 RED 预期。集成卡固定候选与全量命令，v2 移动保护 ref 前登记已批准的精确 SHA。
用户直接问状态时只答一句。临时重工具例外仅按获准权限；持久经验按记忆格式留存，争议交 Auditor。升级给 Super 时给事实和证据、选项和影响、推荐及待决点。
门禁交付注明集成全量证据、裁决版本及仍待独立查验的事实。
