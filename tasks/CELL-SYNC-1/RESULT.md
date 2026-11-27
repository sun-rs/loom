# CELL-SYNC-1 合并结果

在工作树 `/Users/sun/Code/repos/loom-cell-sync` 的分支 `merge/sync-main-5dd8b2d6-r2` 上，从 `pilot-cell`（`f4a3f006`）执行 `/opt/homebrew/bin/git merge --no-ff 5dd8b2d6`（共同祖先 `f10db71d`，已包含 `INTEG-3` 与 `MERGE-ACCT-1`）。合并提交为 `6ae22e308c094a9b4e248d84442dcf1e5f69d3b0`；未 push，未修改 `main` 或 `pilot-cell` 分支，未触碰 `/Users/sun/Code/loom-pilot-cell`。

## 冲突解决记录

| 文件 | main 侧（`5dd8b2d6`） | pilot-cell 侧（`f4a3f006`） | 合并方案 |
| --- | --- | --- | --- |
| `daemon/host-client.mjs`（`launch.json`） | 存在 `pendingHostGrant` 时写入 `awaitHostGrant: true`，等待预检通过后再预留授权 | 存在 `job.account` 时写入 `account: job.account` 供子进程隔离账号目录 | 同时写入可选字段 `account` 与 `awaitHostGrant` |
| `daemon/oar.mjs`（`openOar` 签名） | 第 4 参数新增 `beforeLaunch` 回调，在原生启动前等待 host 授权 | 第 4 参数改为 `{ account } = {}` 接收调度账号绑定 | 统一为选项对象 `{ account, beforeLaunch } = {}`，兼顾账号隔离与预检后授权回调 |
| `daemon/oar.mjs`（Claude 登录环境与 host 写边界） | `host` 会话将 `CLAUDE_CONFIG_DIR` 还原为 `process.env.CLAUDE_CONFIG_DIR ?? null` 保留原生钥匙串命名空间 | 绑定 `account` 时将 `CLAUDE_SECURESTORAGE_CONFIG_DIR` 置为 `null` | 两条逻辑全部保留；若 `host` 会话同时绑定 `account`，向 `hostWriteBoundary` 传入叠加 `accountEnvironment` 的目录，未绑账号时保持原 `isolated` 目录 |
| `daemon/session-host.mjs`（读取 `launch.json`） | 解构 `{ row, awaitHostGrant }` | 解构 `{ row, account }` | 合并为同时解构 `{ row, account, awaitHostGrant }` |
| `daemon/session-host.mjs`（`openOar` 调用与校验） | 传入 `awaitHostGrant ? waitForHostGrant : undefined`，并在原生启动后复核 `grants.permitted` | 传入 `{ account }` | 传入 `{ account, beforeLaunch: awaitHostGrant ? waitForHostGrant : undefined }`，保留启动后的取消/授权有效性校验 |
| `daemon/sessions.mjs`（`prepareJob` 与 host 授权准备） | 在任务创建时以 `hostGrants.prepare` 绑定 `pendingHostGrant`（不预扣次数）并追加 host 提示词，启动后再 `reserve`/`claim`、失败 `release` | 拆分为 `prepareJob`/`persistJob`、写入 `scheduleRequest`，并将旧版即时扣次的 `reserveHostLaunch` 移至 `activate` | 保留 `prepareJob`/`persistJob` 与 `scheduleRequest`，在 `prepareJob` 内使用 `hostGrants.prepare` 设置 `pendingHostGrant`（不扣次、不落盘）并移除 `activate` 中的 `reserveHostLaunch`，确保失败的 host 任务重启后不会误用替换授权 |
| `daemon/sessions.mjs`（`openFixture`） | 启动前调用 `authorizeHostLaunch(job)` 并透传 `hostGrant = job.pendingHostGrant ?? job.hostGrant` | 绑定 `job.account` 时传递 `{ env: accountEnvironment(...), capability }` | 同时保留 `authorizeHostLaunch`、`hostGrant` 与 `job.account` 环境及 capability 透传 |

自动合并文件（`daemon/codex-holder.mjs`、`daemon/supervisor.mjs`、`daemon/supervisor.test.mjs`）已核对：保留 `ROT-AGY-1` 异步 `failHandover` 与失败继任即时回收、`AGY-HOST-1` 的 `pendingHostGrant` 判断，以及 `CELL-SCHED-1/2`、`C6` 续派唤醒父级/旧地址改投和 `GATE-PACK-SCOPE-1`；账号模块保持 `main` 的 `MERGE-ACCT-1` 边界，调度模块（`lib/cell/`）通过 `accounts.readScheduling` 与 `job.account` 对接。

## 验证

- `/opt/homebrew/bin/npm ci`：通过（`added 146 packages, and audited 147 packages`，0 vulnerabilities）
- `/opt/homebrew/bin/npm run lint`：通过（`Loom lint passed (340 files).`）
- `/opt/homebrew/bin/git diff --check`：通过
- 全量 `/opt/homebrew/bin/npm test`：0 失败

```text
ℹ tests 936
ℹ suites 0
ℹ pass 936
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 173407.22575
```

STATUS: done
