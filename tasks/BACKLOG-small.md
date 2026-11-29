- rotate 交接单超过 60 行时 loomd 只报 rotation-note-required，应明确报超长与当前行数（pilot-cell 2026-11-27 实测）
- pre-tool 守卫把命令参数里的 `--cli codex` 误判为裸原生 CLI 调用并拒绝（pilot-2 T120，2026-11-27，见 loom-pilot2/.project/eval-g9/blocked-t120-pre-tool-hook.md）；应只检查可执行位置的 argv[0]
- loom recover 把早已收口、被正常 stop 的旧会话（pilot-2 共 66 个，含目标 1 时期的 worker）都列为"待恢复"；应只列异常中断或卡未收口的会话，正常结束/已收口的默认隐藏（--all 才显示）（2026-11-27 实测 e97556ae）

## 2026-11-28 DLV-CCP-1（优先）：投给经 CCP 恢复的 Claude Auditor 的消息卡在 waiting-writable
- pilot-2：2c0fc285 → auditor loom-3f4df1ff（t3rc，用 CCP resume 恢复）从 2026-11-27T21:30Z 起 waiting-writable 36614s，status 同时显示 "Hook gaps · auditor … hook-gap transcript"。窗口实际空闲可输入。
- 疑点：CCP-ROUTE-1 不用 hooks、靠 transcript 判状态；resume 后 transcript 路径/会话 id 变化，loomd 没跟上，判为不可写。
- Super 已手工救援投递一次。需修根因并补测试；停滞告警（IDLE-ALARM-1）上线后此类应自动报给 Super。

## 2026-11-28 CLI-CONSOLIDATE-1（已定稿，见 tasks/CLI-CONSOLIDATE-1/TASK.md）：命令体系清晰化
- 现状：`loom` 帮助里列出约 60 个子命令用法。用户的目标是让命令体系更清晰好用、降低复杂度，**不是**把所有功能都并进 status（用户已更正）。
- 做法：先由高级角色评估并设计（讨论信 ~/.loom-next/runs/loom-next/briefing/DISCUSS-cli-surface.md），用户定稿后再派实现卡。

## 2026-11-28 来自 pilot-cell Leader 职责讨论的现场缺陷（.project/notes/DISCUSS-ANSWER-cell-leader-role-duties-r2.md）
- GRANT-SELF-1：用户已批准 Leader 自签三类宿主机卡授权（R53/C49），loomd 仍拒（forbidden），只能走 --request。需要按 release 的常设授权机制（对象/TTL/次数/撤销/回执）。
- DLV-SUPPRESS-1：Auditor 门禁结论被 no-final-reply 抑制，未送达 Leader（gate-goal4-accounts r3 Turn 32）；发回 Auditor 的确认包被 auditor-wake-filtered 延迟。被抑制的结论必须进入待办，不能静默。
- ROT-LOOP-1：rotate --self 返回 rotation-retry-exhausted 后，status 仍持续报 self-rotation-overdue。C20 要求由 Super 触发，提示与规则互相矛盾。
- WORKER-SOCK-1：Codex sandbox worker 首步 worker-check 命中 loomd.sock EPERM，造成假 BLOCKED（ACCT-4O-R2-FIX、CODEX-SWITCH-2-VAULT）。
- LEADER-FF-1：已获 APPROVE 的 --ff-only 快进，以及纯只读的 rev-parse/diff --stat，被 pre-tool hook 拦截，需要 senior-tool 绕道。并入 STATE-GATE-1 的窄入口处理。

## 2026-11-29 SUPER-INBOX-1（优先，并入 TODO-SLA-1）：项目角色回给外部 Super 的消息没有送到
- 现象：2026-11-28 19:33，4 个 pilot 角色已经写好第 2 轮职责讨论的答复。我请他们"用 loom send super 回一句"，但 pilot-2 Leader 反馈 `loom send super` 返回 not-found。Super 直到用户来问才发现，比答复晚了约 10 小时以上。
- 要求：发给 Super 的消息、请求 Super 回复的消息，一律落成 owner=super 的待办。外部 Super（`LOOM_EXTERNAL_SUPER`）没有 hc 收件地址时，也要能在 status 和 TUI 里看到并收到提醒。`loom send super` 必须可用，或者明确提示应该走哪条路径。

## 2026-11-29 MEM-AUDITOR-1：Auditor 没有记忆写权限
- pilot-cell Auditor 报告无法写项目记忆（与 R59/C50 的经验积累要求冲突）。过渡期写 .project/notes/memory-candidates.md，由 Leader 代写。需要按角色核对 mem 写入权限并修复。
