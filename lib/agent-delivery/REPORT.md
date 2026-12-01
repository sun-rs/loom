可用。独立投递模块通过单测，四家 TUI、Codex 和 Claude 无头、agy 一次普通投递均取到预期回复。

## 接口摘要

`createAgentDelivery` 提供 `send` 持久入队、`query` 查询和 `close` 释放资源。事件回调报告送达、未送达、放弃、回复和长排队。SQLite 保存消息、发送前基线、每次尝试、回复和回调事件。TUI 的发送正文带唯一输入标记，宿主用 `resolveTranscript` 提供对应会话的原生转录。OAR 普通消息按原生 `inputId` 绑定。接口及默认值见 [README.md](./README.md)。

## 单测与回放

`npm ci --ignore-scripts --offline && npm test`，12 项通过。覆盖普通投递限制、极短回合、原生输入复核、steer 窗口、重发上限、发送后强制终止与重启去重、长排队跨重启去重。三个回复反例为 Magpie 切号、Codex resume 和人工输入相同文本。通过 `agent-state` 公开接口回放 W1 HC、W3 Codex 和 Claude OAR 真实录制，以及 W3 Codex reopen 录制。HC 测试给发送回执安排了无关回合号，断言只采纳状态事件。

## 真机结果

2026-12-01 北京时间。HC 0.1.22、OAR 0.130.1。表中 `状态/回合` 来自 `agent-state` 的订阅，结束回合号含随后收到的回合推进帧。TUI steer 列另给出原生输入出现距发送的时间。Claude 使用指定的 `/Users/sun/.local/bin/claude` 包装入口和 `haiku`。Kimi 的测试专用等待命令出现权限门时，在测试终端批准一次。

| 通道与模型 | 普通投递 | 送达确认 | 取回复 | working 时排队 | steer |
| --- | --- | --- | --- | --- | --- |
| Codex TUI 0.172.0，GPT-6.2 Sol low | 通过 | 通过，`done/1 → working/1 → done/2` | 通过，`DELIVERY-CODEX-OK` | 通过，`working/2` 保留队列，`done/3` 后发送，结束 `done/4`，取到 `DELIVERY-QUEUE-OK` | 通过，发送前后均为 `working/2`，2.41 秒后在 rollout 找到原文和标记 |
| Claude TUI 2.1.331，Haiku 5.5 | 通过 | 通过，`done/4 → working/4 → done/5` | 通过，`DELIVERY-CLAUDE-OK` | 通过，`working/5` 保留队列，`done/6` 后发送，结束 `done/7`，取到 `DELIVERY-QUEUE-OK` | 通过，发送前后均为 `working/5`，0.21 秒后在原生 `queued_command` 附件确认 |
| OpenCode 2.4.3 完整 TUI，`--standalone`，Magpie DeepSeek V4.1 Flash | 通过 | 通过，`idle/9 → working/9 → idle/10` | 通过，`DELIVERY-OPENCODE-OK` | 通过，`working/10` 保留队列，`idle/11` 后发送，结束 `idle/12`，取到 `DELIVERY-QUEUE-OK` | 通过原生输入确认，发送前后均为 `working/10`，12.55 秒后在 OpenCode 导出找到原文和标记 |
| Kimi TUI 2.8.1，DeepSeek V4.1 Flash | 通过 | 通过，`done/4 → working/4 → done/5` | 通过，`DELIVERY-KIMI-OK` | 通过，`working/5` 保留队列，经权限门和内部处理到 `done/7` 后发送，结束 `done/8`，取到 `DELIVERY-QUEUE-OK` | 通过原生输入确认，发送前后均为 `working/5`，14.16 秒后在 wire 的 `turn.prompt` 找到原文和标记 |
| agy 现有 TUI `t2sb` | 通过，实际写入一条 | 通过，`done/9 → working/9 → done/10` | 通过，`DELIVERY-OK` | 范围外 | 范围外 |
| Codex 无头，GPT-6.2 Sol low | 通过 | 通过，`idle/0 → working/1 → done/1` | 通过，按 OAR 输入 ID 得到 `DELIVERY-OAR-CODEX-OK` | 范围外 | 范围外 |
| Claude 无头，Haiku | 通过 | 通过，`idle/0 → working/1 → done/1` | 通过，按 OAR 输入 ID 得到 `DELIVERY-OAR-CLAUDE-OK` | 范围外 | 范围外 |

## 已知缺口

- Kimi 和 OpenCode 实测先把追加输入放进各自的 CLI 队列，等它们写入原生记录才确认。真机复测将确认窗口设为 25 秒。OpenCode 在追加用例中把最终文字归给追加输入，原先的测试等待指令没有单独绑定的最终正文。
- HC 对 `done` 没有原子的条件发送参数。发送前状态与 HC 实际提交之间存在竞态。普通状态送达可能来自同时活动，最终回复仍需匹配本次输入 ID。
- 宿主中断发送或缺少完整转录时，投递保留未决。TUI 宿主需提供对应会话的原生路径，才能做输入级确认或回复读取。

## 回收

关闭测试空间 `spc273caf97867dd473c1518dc4e673853`，移除 t41w、t41x、t41y、t41z、t420。逐一清理 Codex TUI、Codex OAR、Claude TUI、Claude OAR、OpenCode 和 Kimi 的测试会话及临时目录。

`hc ls --all --json` 按测试空间、工作目录及登记地址复核，残留 0。按测试空间标签查询返回 `{"hidden_finished":0,"terminals":[]}`，Herdr App 同一空间 ID 残留 0。

## 2026-12-01 组装复测

新增两条 RED 后修复，原件自测 14 项通过。普通 HC 投递在确认窗口内周期性核对本次原生输入。转录先于 HC 回合帧落下最终回复时，按本次输入 ID 同步记下送达和回复。只有相同会话、原文和时间窗匹配的证据才可采用。

守护进程在发送回执前被 SIGKILL 时，保留已持久化的尝试。过确认窗口后，如果宿主以 `complete: true` 提供本次会话的完整原生记录且本次输入缺失，记录回到队列，保留业务 ID、计入次数限制，达到上限的记录放弃并释放后续队列。路径未知、转录不全或未明示完整时仍等待原生对账。原有发送后崩溃用例验证迟到证据能确认原尝试，外发仍为一次。

Loom 宿主接线通过可选的 `resolveHcTarget` 把入队时的稳定角色地址解析为本次绑定的 HC 地址。宿主可用 `canSend` 和 `wake()` 将项目隔离、升级冻结、调度和中断保护应用到尚未发出的记录。确认证据仍由状态和相同输入的原生记录提供。

受管 OAR 宿主可提供 `inspectDelivery`，从它自己持久化的原生事件核对本消息和尝试窗口。普通回合用稳定投递 ID，steer 用一次性尝试标记。原生明确拒绝 steer 且证实没有写入时，只在可写状态降级成普通排队，不在 working 时再次追加。

受管 OAR 的 steer 在事件流缺少原生输入标记时，可通过宿主提供的同会话转录核对原文与时间窗。宿主不给这条旁路的空记录赋予可重发含义。

## 追加 21

普通消息在目标可写时按原队列合并，每个业务 ID 分别保存尝试、送达和回复事件。物理输入使用共同的原生输入 ID，批次建档和终态一并提交。重启继续按原批核对。显式 steer 还需要 `urgent: true`。新增断言覆盖合并后重启与普通 steer 排队。旧写入前和写入后 SIGKILL、重试上限、回复先到及 steer 原生输入证明继续复跑。

普通 OAR 回合未见状态推进时也查同次尝试的可信原生转录。夹具使用空 OAR 记录和完整转录，核对一次原生写入、已送达和绑定回复。

OAR 交接时若原工作回合已送达、结束帧尚未投影，重启使用尝试原会话及原生输入 ID 核对回复，夹具确认补回绑定回复且原生输入仍为一次。
