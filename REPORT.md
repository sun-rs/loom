组装验收阻塞。两个原件已入库并通过自测，投递原件仍有两项关键验收失败，生产入口尚未切换。

## 提交

分支 `assemble/delivery-reminders`，基线 `29c0ff92`。

| 提交 | 内容 |
| --- | --- |
| `70a00248` | RED，复现原生回复先到和原生写入前崩溃 |
| `456da97c` | 投递原件、根目录测试入口及原件自测兼容 |
| `cdb5ce38` | OA 提醒原件及根目录测试入口 |
| `ebcd404d` | 验证投递模块在正常关闭后的 FIFO 交接 |
| `ff68fc5d` | 验证两个 SQLite 写入者的交接与提醒去重 |

`TASK-ASSEMBLE.md` 保持未跟踪，`main` 仍为 `29c0ff92`，本分支没有推送。

## 设计与实现状态

[设计说明](.project/notes/delivery-assemble-1-plan.md)包含调用点清单、热升级交接、在途迁移、转录绑定、删除与续接保留清单，以及冻结 T215 断言映射。现有路径仍由基线测试覆盖。T215 映射是后续接线的验收清单。

投递原件的 `channel.mjs`、`journal.mjs` 和自测逐字节一致，`index.mjs` 只改了一个 agent-state 相对导入。提醒原件的三个源码和自测均逐字节一致。两份清单只调整了宿主已提供的依赖。每份原件的 README 与原实证报告一并保留。为了保留投递自测的字节，测试启动器只为该原件自测解析裸模块名。lint 只对该路径与固定 SHA-256 一致的原件放行 `child_process` 导入，运行仍走夹具进程守卫。已验证改动任意字节后，lint 恢复检查。

待完成的范围包括 `loom send`、角色间投递、Leader 和 Auditor 的 worker 结果回报，旧投递与旧 OA 实现删除，R59 改读新 journal、OA 命令与 status 接线，以及现场台账副本迁移。仓内 T215 和 TODO-SLA-2 回放可以作为既有回归，完整现场台账副本暂缺。两份模块历史真机报告独立于本分支。

## 测试与构建

| 项目 | 结果 |
| --- | --- |
| `npm run test:agent-delivery` | 12 通过 |
| `npm run test:agent-reminders` | 9 通过 |
| `lint/project.test.mjs`、`test-support/spawn-guard.test.mjs` | 10 通过 |
| `npm run lint` | 447 个文件，0 错 |
| `bin/loom-node test-support/run.mjs test-support/delivery-acceptance.mjs` | 3 通过，2 失败 |
| `bin/build-release` | `456da97c` 和 `cdb5ce38` 各 4 项冒烟通过 |

受影响回归只运行 `inbox/inbox.test.mjs`、`inbox/agent-delivery.test.mjs`、`daemon/agent-status.test.mjs`、`daemon/supervisor.test.mjs`、`daemon/upgrade.test.mjs`、`daemon/node-runtime.test.mjs`、`cli/loom.test.mjs`、`daemon/hardening.test.mjs` 和 `relay/relay.test.mjs`。

- 基线 `29c0ff92` 共 411 项，405 通过、6 失败。
- 既有 6 项都是 `daemon/hardening.test.mjs` 的 SIGKILL 组。失败项为 `watch-stuck before`、`watch-stuck after`、`watch-stuck torn`、`notification before`、`notification after` 及父用例 `watch and handover recover published records across daemon SIGKILL`。
- 入库构建 `456da97c` 用相同命令共跑 411 项，404 通过、7 失败。基线 6 项重现，另有已存在的 status 耗时用例在并发运行时一次超阈值，中位值从 4.81 毫秒变为 20.04 毫秒。基线和双原件构建 `cdb5ce38` 各隔离复跑 3 次均通过，输出均为 401 B 人读和 584 B JSON。此次并发失败保留在结果里。

双原件构建样本在 `/Users/sun/.loom-cell/releases/cdb5ce38`，其源码构建和冒烟已通过，待守护进程接线后才能提交上线候选。用 `0e426d65` 版本的 `releaseDigest` 对此构建实算，结果逐字匹配 `loomd --self-check`。

| 摘要 | 实算 |
| --- | --- |
| full | `8f6d3ca068d5e77ef76b474f5648cbd6b4b13fff510f4d5deabbb1e15f18f6ed` |
| legacy | `670ebead0bfd2b06031590d02527c2244944b51f56aa3d52f22e86625ac1d75f` |

## 送达夹具与现场

| 用例 | 投递终态与外发次数 |
| --- | --- |
| 原生最终回复先于 HC 回合帧 | 原生转录已有匹配输入和最终回复，等待 1 秒时为 `pending`，原生写入一次。原件在确认窗口结束前没有查询普通投递的原生记录。 |
| HC 回合帧先到 | `delivered`，有同输入 ID 的回复，原生写入一次。 |
| 原生写入前 SIGKILL | journal 中尝试停在 `transport: started`。已绑定的完整转录可证明缺失，重启后仍只有一次尝试，原生写入零次，后继仍排队。 |
| 正常关闭交接时同时有待确认和排队项 | 两项都 `delivered`，每项一次原生写入。 |
| 双 SQLite 同目录交接 | 两个模块分别拒绝并发写入者。提醒保留原期限，`loom` 独立提醒终态 `delivered`，原生写入一次，结案重启后开放待办为 0。 |

守护进程接线被上述 RED 阻塞，因此没有启动候选真机演示。Leader idle、working、offline 的收件回执，预定提醒和投递放弃提醒的候选原生记录均待验收。两个阶段仍未到完成状态，无阶段完成通知。

## 已知缺口

- 原件的公开接口是 `send/query/close`。当前无法通过公开接口把先到的原生回复写成终态，也无法把崩溃后已经证实未写入的尝试恢复入队。需要修正仓外投递原件的原生证据检查及重启对账，然后按修正后的原件继续组装。对尚有在途写入可能的记录应继续隔离。
- 原件还缺少导入旧尝试、保留隔离和人工处置字段的接口。迁移需在旧队列排空或可靠导入后以现场台账副本验证。
- 结果滞留按状态与回合推断。提醒观察回调仅用于界面刷新，宿主重启从表重建。已知 HC 缺口包括 agy 定时器、OpenCode 完整界面要求、done 无条件发送竞态。

## 回收

这次执行使用隔离测试目录和夹具可执行文件。`hc ls --all --json` 按任务工作区及测试路径核对，唯一匹配项是原任务终端，测试终端 0。测试进程路径复核本任务残留 0。机器另有两个 `lw-*` 进程属于 pilot-cell 已有任务，依据进程的工作目录核实归属，保留运行。本任务临时目录、日志和中间构建 worktree 已清理，双原件构建样本保留在上列 release 路径。
