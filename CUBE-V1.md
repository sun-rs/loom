# Cube v1（2026-12-04）
统一 Agent 底座：上层只见 OAR Session API（OAR 0.143.0 原版不改，Orca 60f0d458 复制件，见 UPSTREAM.json）。分支 cube/integration，独立于 loom，不合入 loom（用户裁定追加 78）。

## 能力
| 部件 | 内容 |
|---|---|
| packages/cube | 唯一入口 cubeRuntimes()：OAR 内置 runtime + codex-hosted + tui（Claude/agy）；默认启用 Hist（CUBE_HIST_PATH 或 XDG 缺省库），带 inputId 的投递跨进程幂等 |
| codex-hosted | loom 托管 Codex app-server，OAR codexRuntime 原样复用；原生 TUI `codex resume --remote` 共连；模型守卫只放行 Sol；接回活动回合可中断 |
| tui-runtime / tui-runtime-agy | Claude/agy 原生 TUI 跑在 holder；白名单正证明结案（零假完成为目标，拿不准即 verifying）；Claude 2.1.331 元数据/中断标记；agy Stop/托盘（“本轮已结束·等待后台”） |
| pty-holder（+protocol/write/mirror） | 复制 Orca daemon 的独立 PTY 宿主：活过 loom 升级、统一 send RPC、写前复核与写同串行区、持久回执（确定性 actionId，重投零写）、分块长粘贴与折叠占位符、唯一人工输入租约、镜像客户端、多代发现 |
| cube-hist / cube-state | SQLite WAL 单写者信息流存盘与查询（回放/续读/尾随/显式 gap，按会话整体 TTL）；基于流用 OAR observe 维护内存状态（跨段接管修正） |
| cube-switch | 同聊天跨 Agent 文本 handoff（T3 selectHistory 复制，预算裁剪，原输入完整） |
| cube-chat | 标准化简易 TUI（pi-tui，MIT）：任意 OAR Session 收发、状态行、Esc 中断、审批/提问 |

## 测试与证据
- `./scripts/upstream-follow.sh --test-only`：12 包 343/343，严格 tsc 通过。
- 真机：Codex（默认 Pro、gpt-6.2-sol）OAR↔TUI 共连、steer、中断、接回；Claude（经 CCP 零注入，入口仅 --session-id）短问答 completed、3KB 长粘贴、跨进程 Esc aborted、重投零写。agy 真机未做（账号停用）。
- 审计：各部件经 Codex astra 独立审计与复审；终审 /Users/sun/Code/exp-relay/gates/CUBE-V1-FINAL-AUDIT.md、复审 CUBE-V1-REAUDIT.md，末项修复 e7f85504 由 Super 核验（默认入口 recovery-both 原 ID/新 ID 均 1/1）。

## 已知缺口（不阻断）
agy 真机与多会话并发（agy #1884）；无头 agent 活过 loom 重启的会话宿主；OpenCode/Kimi 只用 OAR 内置；holder 物理崩溃与 FD 热交接、Linux；Claude/agy 混合时间精度/缺父链/转录重写时保守 verifying；Codex 后端崩溃期间在途轮续接、多客户端审批；镜像覆盖重绘可能重复显示部分历史；cube-switch 不迁移工具/权限状态；建连前故障与宿主健康尚未入 Hist。
