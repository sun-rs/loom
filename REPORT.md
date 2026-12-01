账号现场三项问题已修复，AGY 1.5.20 额度可入账，状态摘要恢复显示可用证据，三个历史门禁可由外部 Super 结案。

## 现场修复

- **AGY 额度。** 指定的 `hevroncandler434` 槽在 `agy -p /usage --output-format json` 返回 0 个模型回合、0 个令牌和 4 个额度窗口。1.5.20 的 statusLine 使用按桶 ID 索引的 `quota` 对象，包含 `remaining_fraction`、`reset_time` 和 `reset_in_seconds`。按字段白名单截取两个真实输出作为回归夹具，旧版数组形态继续通过测试。候选用独立项目和固定的 1.5.20 二进制再次刷新，成功写入四个额度窗口。初次探针沿用基线环境期间，共享 AGY 可执行文件由 1.5.20 更新为 1.5.21。后续验证使用临时目录中的官方 1.5.20 并设置 `AGY_CLI_DISABLE_AUTO_UPDATE=true`，候选也为 AGY 探针设置了该变量。 [官方 1.5.20 发布](https://github.com/google-antigravity/antigravity-cli/releases/tag/1.5.20) · [statusLine 字段文档](https://antigravity.google/docs/cli/statusline/)
- **摘要。** pilot-2 的 Codex 观测保存了 57% 周额度，观测时间已超过两小时，原摘要把对应窗口过滤掉了。默认 `loom status` 每家显示一条，优先取新鲜窗口中剩余额度最低的一项，必要时显示重置尚未到点的过期观测并标记时效。已过重置点的窗口不进入摘要。对同一份只读副本，基线显示 `codex —`，候选显示 `57% left (stale)` 和重置倒计时。
- **定时刷新。** 两个 pilot 于 12 月 1 日 16:06–16:07 升级至基线。pilot-cell 在 16:21:43（北京时间）产生了新的主动探针证据并更新 `accounts.json`，pilot-2 的首轮证据仍停在 12:14:29。共享成功时间戳让后到项目误判自己的快照已新鲜。现按各项目快照计算成功冷却，共享互斥锁、失败退避和计费停刷。测试验证两个项目各自落账，以及重启后经过默认 15 分钟自动更新 `accounts.json` 的修改时间。
- **历史门禁。** 两份原始账本中，三个待办确实已迁移，`not-ready` 来自仍存在的旧门禁包。外部 Super 可关闭已迁移、与门禁包 ID 相同、有可信终结回执且裁决版本已失效的待办。未送达、仍须审查的现行门禁继续拦截。两份完整账本副本经真实 CLI 验证，三个 ID 在基线均返回 `not-ready`，在候选全部结案。回归夹具保留原始项目名、门禁名、轮次、标识符、回执和门禁包。测试运行时仅映射项目根目录。

## 本轮验收

- 分支 `fix/accounts-live`，基线 `2ca40899`，RED `a3437e41`。受影响用例基线 118 通过、1 失败，失败是已迁移 statusLine 夹具的旧路径。候选修复了该路径，130 个用例通过，新增失败 0。两边 lint 通过。未跑全量。
- 候选完整 `releaseDigest` 为 `35ed005028b6a6d24269b4f913614226c97c6326d6aa80c6a4c408186db07d05`，旧版 `digest` 为 `61da560d0cf521e195119fc3f4a23303f570c758d4af0f60d2ed2c04efb2bfcc`。发布验证使用独立 detached worktree 和 `bin/build-release`，摘要由 `0e426d65` 的 `releaseDigest` 实算并与候选自检核对。

## 上一轮组装记录

账号模块、逐 CLI 水位、手动切号与历史门禁已交付候选，AGY 真机额度与双向切换因认证和现场隔离条件未验收。

## 提交与候选

分支 `assemble/accounts`，基线 `bd380add`。候选代码 `89364b0f`。所有提交留在本地分支，`main` 仍为 `bd380add`。`TASK-ACCOUNTS.md` 留在工作区。

| SHA | 改动 |
| --- | --- |
| `b0107c3c` | RED。已送达的旧消息仍阻止 Super 结案，基线复现 `not-ready`。 |
| `0ee15ebf` | GREEN。区分历史和现行门禁，接入 Magpie 独占交接。 |
| `a37ede65` | 组装账号模块，接入定时刷新、逐 CLI 水位、提醒和 AGY 手动切换，修复重启后的重复开放待办。 |
| `ffda8576` | 处理原生额度耗尽和旧 Worker 的切换交接。 |
| `89364b0f` | 核验原生额度耗尽重启后仍暂停新派活。 |

## 设计

- `quota.mjs` 和 `test/quota.test.mjs` 已同步回仓外原件 `/Users/sun/Code/exp-relay/agent-accounts`，两端的 `MANIFEST.sha256` 一并更新。模块负责采集、解析、快照、刷新与视图。CLI、status 和状态 TUI 共用 `.project/loomd/accounts.json`。
- `lib/account-runtime` 绑定项目、原生账号目录与子进程。loomd 默认每 15 分钟刷新，沿用模块的新鲜度、退避和计费停刷。旧停刷状态迁入模块的 provider 刷新状态。Codex 探针使用原生 app-server 的只读 RPC，重置卡详情使用独立预览入口。
- 项目默认水位为剩余 3%。`accounts.lowWaterPercent` 设置统一值，`accounts.lowWaterByCli` 覆盖单家。0% 表示耗尽才暂停。新开会话、续派和队列投递共用停工判定。已有回合继续执行。待办分别提醒项目内另一位高级角色和 Super。新额度证据解除对应账号的暂停并结案提醒。陈旧或缺失的额度样本保留既有暂停。
- AGY 的显式切换更新 `accounts.activeProfiles.agy`。持久切换队列等待角色空闲，复用现有交接和 agent-session 启动流程。同一角色用原模型新开原生会话，使用 `agyLoginEnvironment` 绑定目录。存在 `authAccount` 时可在角色详情核对原生日志的 `agyAuth`。
- Codex 复用专用 home 的手动切换协调器。排空已绑定会话后，停止凭据写入进程，原子替换文件并重启 app-server，通过 `account/read` 验证身份。TUI 保持打开并重连。Magpie 的导入与回交各有持久阶段和操作 UUID。Claude 切换由 CCP 办理。

## 删除清单

| 原路径 | 接替 |
| --- | --- |
| `daemon/accounts.mjs`、`daemon/account-service.mjs` | `agent-accounts` 的存储、投影和采集。 |
| `daemon/account-refresh.mjs`、`daemon/account-auto-refresh.mjs`、`daemon/account-refresh/` | 模块探针、解析和退避。子进程适配移到 `lib/account-runtime/process.mjs`。 |
| `lib/accounts/codex-direct-usage.test.mjs` 中的 `refreshCodexDirectUsage is exposed via providers adapter…` | `lib/agent-accounts/test/codex-direct.test.mjs` 中 `Codex direct probe parses usage and reset credits through read-only GET operations with sorting` 覆盖刷新、视图、重置卡、余额和脱敏。`Codex direct wire responses can also be collected without a runner or transport` 覆盖观测来源及账号掩码。 |
| `daemon/account-collection.mjs` | 已绑定会话的尾读和宿主适配移到 `lib/account-runtime/collection.mjs`，解析用模块实现。 |
| `adapters/accounts/passive.mjs`、`versions.mjs`、旧夹具 | 模块内的同类实现和夹具。宿主继续持有增量尾读与 statusline 命令链。 |
| `lib/accounts/view.mjs`、`lib/accounts/api-key.mjs`、CLI 的重复格式化和刷新代码 | 模块的视图、余额和探针接口。 |
| `daemon/codex-autoswitch.mjs`、`lib/cell/scheduler.mjs` 和 supervisor 的额度选账号、停原 Worker、重派流程 | 手动切换与派活暂停。历史持久队列仍可加载，现行配置恢复派活。 |

采集、失败保留旧样本、只读 GET/RPC、取消、并发锁、持久计费停刷、脱敏和非活跃 Codex 跳过的旧断言，由模块测试和宿主接线测试覆盖。基线的自动选账号和额度中断重派断言随功能撤下。

## 历史门禁复跑

只读加载两个 pilot 的 `.project/inbox/state.json` 和 `.project/loomd/todos.json`，复制三条对应记录到两个独立临时项目。保留原待办 ID、阶段、投递状态和回执形状，映射项目路径、门禁名称、角色、消息及回复正文。真实账本三条消息均为 `phase=received` 且有 `received`、`completion`。

| 项目 | 待办 ID | 结案前 | 结案后 UTC | 重启 |
| --- | --- | --- | --- | --- |
| pilot-2 | `gate:aac532b6-3a2d-593f-4d36-bed12c1af606` | `state-gate`，未结案 | `2026-12-01T07:39:44.707Z` | 保持结案 |
| pilot-2 | `gate:11561f59-b6d9-6188-d1f3-a9b8e84cfebd` | `state-gate`，未结案 | `2026-12-01T07:39:44.836Z` | 保持结案 |
| pilot-cell | `gate:77e49f2b-e562-24b5-98b9-20d1961b799d` | `state-gate`，未结案 | `2026-12-01T07:39:45.488Z` | 保持结案 |

三项均以 `external-super` 及理由“核对历史投递回执及门禁文件”结案，持久记录 `resolvedAt/resolvedBy/resolution`。重启后开放列表没有同 ID 的派生待办。非 Super 得到 `forbidden`，未终结的门禁夹具得到 `not-ready`。

现行消息按 `gateId`、项目和对应 ID 核对。失败终态、`received`、`completion` 或已送达的匹配回复表示消息已结束。门禁包须对应同项目轮次、有可验证的 `.project/gates/` 文件，且没有该轮的完成事件。

## 专项验收

| 运行 | 结果 |
| --- | --- |
| `npm run lint` | 通过。 |
| `npm run test:agent-accounts` | 104/104，含 0% 覆盖、正值恢复、陈旧样本和原生耗尽。 |
| CLI、status TUI、额度接线、策略和通知专项 | 72/72。用同一组旧测试文件对基线复跑为 89/94。一个失败是 AGY 离线刷新夹具缺少登录槽，另四个是已停用的 C6 自动重派场景。保留的行为用例 0 新增失败。 |
| loomd 刷新、水位、AGY 切换、历史门禁 | 5/5。 |
| Codex、Magpie、重置卡、socket 授权、迁移专项 | 70/70。 |
| `bin/build-release` 中的 release smoke | 4/4。 |

### Auditor 窄修验证

- 在基线 `bd380add` 和窄修前的 `a9653637` 分别对 `lib/accounts/codex-direct-usage.test.mjs` 运行 `bin/loom-node --test --test-name-pattern='exposed via providers adapter'`。基线通过，窄修前因已删除的适配器报 `ERR_MODULE_NOT_FOUND`。
- `bin/loom-node --test lib/accounts/codex-direct-usage.test.mjs lib/agent-accounts/test/codex-direct.test.mjs lib/agent-accounts/test/quota.test.mjs` 通过 25/25，`npm run lint` 通过。
- 对 `lib/agent-accounts` 和仓外原件执行 `diff -qr`，结果无差异。两端分别运行 `shasum -a 256 --quiet -c MANIFEST.sha256`，均通过 46 项。

### 现场与合成演示

- **真实 Codex**。独立临时项目用原生 `0.172.0` app-server 的账号和额度读 RPC，返回 Pro，主窗已用 **72%**、剩余 **28%**，重置时间 `2026-12-04T08:45:12Z`。探针没有提交模型回合。
- **真实 AGY**。独立项目用 AGY `1.5.20` 对 `letoffelamba` 槽运行本地 `/usage`，退出码 1，输出分类为认证相关，未得到额度。两个 pilot 正在使用 `hevroncandler434` 槽，因此没有用该槽启动或替换测试角色。真实双向切换和两次原生账号日志核验仍未完成。
- **水位**。注入绑定 AGY 账号、剩余 3% 的新快照，现有角色继续在线，新增 Worker 和对该账号的派活均返回 `account-low-water`。Auditor 和 Super 的独立提醒都进入其会话。注入剩余 80% 后，两条提醒结案，派活恢复。
- **AGY 合成切换**。Worker 忙碌时进入等待队列，空闲后以交接单新开 A→B→A 两个原生会话。夹具核对账号目录、不同会话 ID、原模型和空白 resume 记录。另由独立 loomd 的真实 CLI 入口完成策略引用的双向写入，并验证 Claude 返回 CCP 提示。
- **Codex 合成切换**。合成 Magpie 登录记录走独占导入、同 UUID 重试、阶段中断对账和回交夹具。合成 app-server 走文件切换、进程重启、headless 恢复与 TUI 重连。卡片夹具验证预览和显式确认。真实 Codex 导入、切换与消费均未执行。

## Codex 真机手册

按 [Codex 真机操作](docs/ACCOUNTS.md#codex-真机操作) 执行。先由用户指定两个 Magpie 记录 ID 并停源端续期，再按操作 UUID 独占导入。外部 Super 用 `LOOM_EXTERNAL_SUPER=1 loom accounts switch codex ACCOUNT_REF --json` 切换专用 home，核对 app-server 重启、TUI 重连与失败会话字段。中断先 `magpie reconcile`，回交使用同一 UUID 完成 `export` 和 `ack`。重置卡消费另需显式 `--card ID --confirm`。

## Release 摘要和清理

候选 `/Users/sun/.loom-cell/releases/89364b0f` 由独立 detached worktree 和 `bin/build-release` 构建。用 `0e426d65` 的 `releaseDigest` 对候选目录实算，与候选 `bin/loomd --self-check` 字段逐字一致。

- 完整 `releaseDigest` 为 `8fe15ef9ccb0f9a2f07a93c4b82d08d9ee1ecf0a7d3b699fe0c237fdb5dc286e`。
- 旧版 `digest` 为 `70aff7d97c8a392f5e806f8f9ab43b7b0865e62f51de3faa29842bb958da11ed`。

本任务的测试会话、子进程、临时项目和旧候选 worktree 均已回收。测试未创建 HC 空间。最终保留本地提交、任务原文及候选 release。
