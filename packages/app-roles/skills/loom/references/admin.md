# Super 运维

1. Host 授权与账号
2. 换班例外
3. 发布与排障
4. Claude CCP 与恢复

## Host 授权与账号

当前 Leader 或 Auditor 用 `loom grant host "$TASK" --reason "$WHY"` 给卡自签，逐条加 `--write /绝对路径` 可授权项目外写入。签发记账并知会 Super。授权无时限和次数限制，结案或放弃时自动撤销。写入按实际目标校验，保护凭据、钥匙串、CCP、Solars、Loom 主仓库检出的 main 工作树和已安装的 release 目录。

进行中的卡可补签，新增路径在下次宿主机启动时生效。需要调整现有 Worker 的沙箱时，Leader 用 `loom card resume "$ADDR" --tier host` 重启并续接原生会话。复用 Worker 接新卡时，签发目标为该次投递的卡 ID。

Leader 可用 `--request` 向 Super 申请，`--unconfined` 由 Super 签发或由 Leader 按常设授权兑换。具名波可在 `roles.worker.tiers` 预授权 host。

`loom admin accounts --json` 读脱敏快照。只有已认证 Super 或持有效 host 授权的 Worker 可按授权用 `loom admin accounts refresh --json` 实时核对。外部 Super 需使用 `LOOM_EXTERNAL_SUPER=1`。

`loom admin accounts switch agy <accountRef>` 切换项目策略中的 AGY 登录槽，角色等空闲后用交接单新开会话。`loom admin accounts switch codex <accountRef>` 切换已独占导入的存档账号，并重启专用 app-server。Claude 从 CCP 切换。项目策略 `accounts.lowWaterPercent` 及 `accounts.lowWaterByCli` 控制停工线。恢复以新额度读数为准。重置卡消费需要显式 `--confirm`。

## 换班例外

指定项目角色、任务或会话地址时，必须显式传 `--project <DIR>`。Super 给现任 Leader 或 Auditor 换班时，用 `loom role rotate <ROLE> --project <DIR>`，例如 `loom role rotate auditor --project <DIR>`。需要时加 `--prepare` 或获准的 `--cli`、`--model`、`--effort`，v2 阶段锁由 loomd 判定。

自行换班用 `loom role rotate self`，由注入的 `LOOM_PROJECT` 绑定。Super 自身换班用 `loom role rotate super`，可省略 `--project`。自助流程和旧别名见 `references/lifecycle.md`。

## 发布与排障

先跑 `loom admin upgrade --project "$PROJECT" --release "$RELEASE" --check`。通过后按授权升级。用 `loom admin upgrade --status` 查回执；TUI 或布局用 `loom status`、`loom internal layout get` 检查。

R59 现场验收在升级提交后 30 分钟内由 Super 执行 `loom admin upgrade --post-check --project "$PROJECT" --json`。该命令共用 `loom admin delivery check` 的只读 inbox 检查，模型请求为零。保留 `ok: true` 与 `protectedCount: 0` 的回执后再登记通过。按原投递 ID 处置保护项。

## Claude CCP 与恢复

项目恢复顺序及 `loom up`、`loom project resume`、`loom worker resume` 的适用场景见 `references/lifecycle.md`「生命周期操作」。

按用户 2026-11-27 裁决，所有 Claude Code 调用必须经 CCP 入口（默认 `/Users/sun/.local/bin/claude`，禁止直接执行 `~/.local/share/claude/versions/*` 或 realpath 绕过，非 CCP 入口由 loomd 硬拒绝 `ccp-required`）。经 CCP 启动的 Claude 不注入 loom hooks/statusLine，loom 改读 `~/.claude/projects/<编码后的 cwd>/<sessionId>.jsonl` 追踪回合、投递与上下文。已结束的常驻 Claude 会话可用 `LOOM_EXTERNAL_SUPER=1 loom role spawn "$ROLE" --project "$PROJECT" --cwd "$PROJECT" --resume-session "$SESSION_ID"` 经 CCP 恢复原会话上下文。

用户会话用 `loom {agy|claude|codex|opencode|kimi} [原生参数…]`，在 hc 启动。详情见 `loom help <cli>` 和 `loom help accounts`。
