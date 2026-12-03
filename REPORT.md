UPSTREAM-FOLLOW-1 通过。OAR 升到 0.143.0，Orca 跟进到 `60f0d458`，六个包的 289 项测试全部通过。

## OAR 版本与 API

- `codex-hosted`、`tui-runtime` 和 `tui-runtime-agy` 从 `0.130.1` 升到 npm 查得的最新版本 `0.143.0`。清单使用 `^0.143.0`，三个 lockfile 均解析为 `0.143.0`。后续跟进时显式更新范围和 lockfile，包测试用 lockfile 重现。
- 对比发布包声明，OAR 新增 Bottega、建议版本查询和用户问答入口。Codex runtime 的声明改用公开的 `DefinedRuntime`，可拒绝会话选项新增 fallback 等成员。会话输入来源可传给支持 `InputOrigin` 的 runtime。现有 `codexRuntime.session`、kernel、observe 和 prompt/control 调用通过包测试，本次无需修改适配代码。

## Orca 复制件

Fetch 后 `origin/main` 为 `60f0d45851bd1ec1c630dc151082478f205988b6`，已超过卡面记录的 `fe0c8914`。以 `833d887e` 为旧基线核对七个包的 1,307 份已有复制件，发现 15 份对应上游 blob 有变动。按原裁剪规则同步，并从 Orca 补入 2 份新的本地依赖。七个包的 PROVENANCE 已更新基线，原件未变的复制件保留原文件头。

| 包 | 有变化的包内路径 |
| --- | --- |
| `pty-holder`（`upstream/src/` 下） | `main/pty/shell-startup/build-mode-env.ts`、`main/runtime/rpc/core.ts`、`shared/agent-launch/catalog/tui-agent-display-names.ts`、`shared/agent-launch/catalog/tui-agent-selection.ts`、`shared/agent-status/presentation/agent-type-label.ts`、`shared/bots/bot-automation-result-note.ts`、`shared/file-access/cross-platform-path.ts`、`shared/git/remotes/git-fork-sync.ts`、`shared/telemetry/schemas/telemetry-property-schemas.ts` |
| `pty-holder-mirror`（`vendor/src/` 下） | `shared/file-access/cross-platform-path.ts` |
| `pty-holder-protocol`（`upstream/src/` 下） | `shared/agent-launch/catalog/tui-agent-config.ts`、`shared/agent-launch/catalog/tui-agent.ts`、`shared/agent-status/process/agent-headless-command.ts` |
| `pty-holder-write`（`upstream/src/` 下） | `shared/agent-launch/catalog/tui-agent-config.ts`、`shared/agent-launch/catalog/tui-agent.ts` |

`pty-holder` 补入 `upstream/src/shared/workspace-layout/layout-owner-startup.ts` 的环境变量键名定义，供 Orca 的 shell 启动逻辑清理继承变量。`pty-holder-protocol` 补入 `upstream/src/shared/agent-status/process/reasonix-headless-command.ts` 原件。Orca 的 `rpc/core.ts` 新增桌面布局写入字段，超出 holder 原裁剪范围，该复制件仅刷新出处。

## 测试

| 包 | 通过 |
| --- | ---: |
| `codex-hosted` | 12/12 |
| `pty-holder` | 13/13 |
| `pty-holder-mirror` | 7/7 |
| `pty-holder-write` | 22/22 |
| `tui-runtime` | 117/117 |
| `tui-runtime-agy` | 118/118 |
| 合计 | 289/289 |

`pty-holder-protocol` 没有独立测试入口，由下游包测试覆盖。按卡面只执行包测试，真机与线上验证未执行。

## 下次跟进

运行 `scripts/upstream-follow.sh`。脚本查询 npm 最新版，fetch Orca，按各包 PROVENANCE 的基线列出复制件对应的上游差异，并用 lockfile 安装后运行各包的标准测试。可用 `ORCA_UPSTREAM` 指定 Orca checkout，用 `ORCA_BASE=833d887e` 重放本轮比较。同步按差异清单逐文件进行。
