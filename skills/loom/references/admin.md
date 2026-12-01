# Super 运维

1. Host 授权与账号
2. 换班例外
3. 发布与排障
4. Claude CCP 与恢复

## Host 授权与账号

当前 Leader 或 Auditor 用 `loom grant host "$TASK" --reason "$WHY" --uses "$N"` 自签，逐条加 `--write /绝对路径` 可授权项目外写入。默认 30 分钟、1 次，每张最长 8 小时、默认最多 3 次（两角色共用 `roles.leader.hostGrantMaxUses`）。签发自动记账并知会 Super。凭据、钥匙串、CCP、Solars、`.project` 和系统目录受保护，路径按实际目标校验。

Leader 可用 `--request` 向 Super 申请，`--unconfined` 由 Super 签发或由 Leader 按常设授权兑换。具名波可在 `roles.worker.tiers` 预授权 host。

`loom admin accounts --json` 读脱敏快照。只有已认证 Super 或持有效 host 授权的 Worker 可按授权用 `loom admin accounts refresh --json` 实时核对。外部 Super 需使用 `LOOM_EXTERNAL_SUPER=1`。

## 换班例外

对现任目标用 `loom role rotate leader|auditor`，需要时加 `--prepare` 或获准的 `--cli`、`--model`、`--effort`。v2 阶段锁由 loomd 判定。

## 发布与排障

先跑 `loom admin upgrade --project "$PROJECT" --release "$RELEASE" --check`。通过后按授权升级。用 `loom admin upgrade --status` 查回执；TUI 或布局用 `loom status`、`loom internal layout get` 检查。

R59 现场验收在升级提交后 30 分钟内由 Super 执行 `loom admin upgrade --post-check --project "$PROJECT" --json`。该命令共用 `loom admin delivery check` 的只读 inbox 检查，模型请求为零。保留 `ok: true` 与 `protectedCount: 0` 的回执后再登记通过。按原投递 ID 处置保护项。

## Claude CCP 与恢复

项目恢复顺序和 `up`、`project recover`、`project up`、`role resume` 的适用场景见 `references/role-quickref.md`「中断与恢复」。

按用户 2026-11-27 裁决，所有 Claude Code 调用必须经 CCP 入口（默认 `/Users/sun/.local/bin/claude`，禁止直接执行 `~/.local/share/claude/versions/*` 或 realpath 绕过，非 CCP 入口由 loomd 硬拒绝 `ccp-required`）。经 CCP 启动的 Claude 不注入 loom hooks/statusLine，loom 改读 `~/.claude/projects/<编码后的 cwd>/<sessionId>.jsonl` 追踪回合、投递与上下文。已结束的常驻 Claude 会话可用 `LOOM_EXTERNAL_SUPER=1 loom role spawn "$ROLE" --project "$PROJECT" --cwd "$PROJECT" --resume-session "$SESSION_ID"` 经 CCP 恢复原会话上下文。
