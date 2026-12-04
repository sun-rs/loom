# CUBE-DELIVERY-1 与 CUBE-DELIVERY-FIX-1 文件来源

Loom 原件取自卡面 `/Users/sun/Code/exp-relay/agent-delivery`。投递源码和测试与 Loom 对象 `ca8d7e629950e851154cecad9b32f9e4f951a85a` 的 `lib/agent-delivery/` 一致，卡面原件的 SHA-256 清单核对通过。Orca 固定为 `aeef02e0ce5d9d2196cfd84e7a06dd9f73725010`，版权与 MIT 许可见 [ORCA-LICENSE](./ORCA-LICENSE)。Cube 接线基线为 `ee258a4466f3eeb628e4e98d70c2809b41bdb8af`。

| 文件 | 移植方式 | 来源及实施边界 |
| --- | --- | --- |
| `journal.mjs` | 原样 | Loom `lib/agent-delivery/journal.mjs`，66 行，逐字节相同。独占 SQLite、事务、事件游标及 ack。 |
| `index.mjs` | 裁剪、胶水 | Loom `lib/agent-delivery/index.mjs`。保留写前冻结、逐目标 FIFO、先查所有旧尝试再重投、定时器、可查询失败、outbox 和关闭等待。剪掉 HC、转录、旧 State、合批和 steer。修复一从原件第 653–683 行裁回 `dispositionRecord` 和 `applyDisposition`，采用 Cube 当前尝试的 `inputId` 核对、保存办理依据、唤醒队列。保留取消和独立结案状态。队头超时及队尾期限接入同一个 outbox。 |
| `channel.mjs` | 裁剪、胶水 | Loom `lib/agent-delivery/channel.mjs`。保留 Session 渠道、根身份、冻结输入和水位核验以及写入超时。剪掉 HC 和原生转录解析。空闲门禁和 Codex 拒绝分类取 Cube `packages/cube-switch/src/{index,history}.ts`。托管 TUI 正文完整交给现有 `packages/tui-runtime/src/session.ts` 的 `promptVerified` 路径。 |
| `contract.ts` | 裁剪、胶水 | Orca `src/main/runtime/orchestration/db/messages/message-insert.ts` 的 `replyTo` 字段和原注释、`src/shared/terminal/runtime/runtime-terminal-send-contract.ts` 的阶段类型及 `incarnation_replaced` 值。重复返回与冲突分支取 `src/main/runtime/orchestration/db/questions/question-threads.ts`，代次围栏取 `src/main/runtime/orchestration/mailbox/terminal-pointer/mailbox-pointer-resume.ts`。运行时校验沿用 Loom `index.mjs` 的 `send` 入口，按 Cube 会话地址裁剪。 |
| `ORCA-LICENSE` | 原样 | Orca `LICENSE`，21 行。 |
| `journal.d.mts`、`tsconfig.json` | 胶水 | 声明未修改的 Loom 账本接口，类型检查沿用 Cube 严格设置，检查移植的 ESM、类型和夹具。 |
| `index.d.mts` | 声明 | 复用同包 `contract.ts` 的信封、状态、事件、配置和会话地址类型，公开 `index.mjs` 的控制器接口。 |
| `package.json`、`package-lock.json` | 裁剪、胶水 | 元数据取 Cube `packages/cube-hist/package.json` 的 Node ESM 包模式，锁文件由 npm 生成。OAR 0.143.0 仅通过公开 API 调用。 |
| `test/delivery.test.ts` | 裁剪、胶水 | Loom `lib/agent-delivery/test/delivery.test.mjs` 的迟到回执、SIGKILL、长排队、重试上限及 `held-queue.test.mjs` 的旧尝试和重投围栏，改为 scripted Session 和临时 Hist。长文往返使用现有 TUI runtime、Claude 转录格式和 `MockPtyHost`。人工处置夹具覆盖事件重放、队尾期限和迟到回执。 |
| `test/scripted.ts` | 胶水 | OAR 0.143.0 的公开 kernel 和 sealSession，用脚本记录实际写入，生成确定性的控制和根回合证据。 |
| `REPORT.md`、`PROVENANCE.md` | 胶水 | 卡面交付记录和来源登记。 |
| `../cube/src/index.ts`、`../cube/package.json`、`../cube/package-lock.json` | 胶水 | 当前 Cube 组合根加可选投递配置和生命周期绑定，复用已有 Hist 附着入口。 |
| `../cube/test/delivery.test.ts` | 胶水 | 复用当前 Cube 的假 Codex app-server，核对真实组合根走一次底层写入及 Session 释放后入队。 |
| `../../UPSTREAM.json` | 胶水 | 现有上游摘要增加本包来源路径。 |
