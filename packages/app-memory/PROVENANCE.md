# CUBE-MEMORY-1 文件来源

本包从 `/Users/sun/Code/exp-relay/agent-memory` 整包复制。该目录为从 Loom 抽取的独立制品，抽取基线为 `29c0ff923a44a4a11568220039f361f98d8265ff`。选型报告在 Loom 固定提交 `ca8d7e629950e851154cecad9b32f9e4f951a85a` 上逐文件核对 `lib/agent-memory`，该目录最后一次提交为 `7bde2023e5be42de6066912538e548a3e32680a9`。Cube 施工基线为 `ee258a4466f3eeb628e4e98d70c2809b41bdb8af`，OAR 版本为 `0.143.0`。

[原抽取报告](LOOM-REPORT.md)和[原制品清单](MANIFEST.sha256)随包保留。清单记录抽取时的路径和哈希。复核时将清单中的 `REPORT.md` 映射到 `LOOM-REPORT.md`，将 `package.json` 与原目录清单核对。拆分时使用 `@loom/orch-memory` 包名。按追加 112 整包移至 `packages/app-memory` 并改名为 `@loom/app-memory`，同步更新 README 和测试的包名自引用。复核这两份文件时可使用拆分前的版本，其余来源路径和原件哈希仍由原清单记录。

| 文件 | 分类 | 来源或必要性 |
| --- | --- | --- |
| `MANIFEST.sha256` | 原样 | `agent-memory/MANIFEST.sha256` |
| `README.md` | 更新包名 | `agent-memory/README.md` |
| `LOOM-REPORT.md` | 原样 | 原 `REPORT.md`，仅改名以保留 Cube 交付报告的路径。 |
| `TEST-RESULTS.txt` | 原样 | `agent-memory/TEST-RESULTS.txt` |
| `fixtures/extractor.mjs` | 原样 | `agent-memory/fixtures/extractor.mjs` |
| `fixtures/injection.mjs` | 原样 | `agent-memory/fixtures/injection.mjs` |
| `fixtures/wiring.mjs` | 原样 | `agent-memory/fixtures/wiring.mjs` |
| `index.mjs` | 原样 | `agent-memory/index.mjs` |
| `index.test.mjs` | 更新包名自引用 | `agent-memory/index.test.mjs` |
| `lib/check-evidence.mjs` | 原样 | `agent-memory/lib/check-evidence.mjs` |
| `lib/classifier.mjs` | 原样 | `agent-memory/lib/classifier.mjs` |
| `lib/commands.mjs` | 原样 | `agent-memory/lib/commands.mjs` |
| `lib/delivery.mjs` | 原样 | `agent-memory/lib/delivery.mjs` |
| `lib/evidence-path.mjs` | 原样 | `agent-memory/lib/evidence-path.mjs` |
| `lib/project-facts.mjs` | 原样 | `agent-memory/lib/project-facts.mjs` |
| `lib/rulings.mjs` | 原样 | `agent-memory/lib/rulings.mjs` |
| `lib/state-file.mjs` | 原样 | `agent-memory/lib/state-file.mjs` |
| `lib/token-budget.mjs` | 原样 | `agent-memory/lib/token-budget.mjs` |
| `memory/access.mjs` | 原样 | `agent-memory/memory/access.mjs` |
| `memory/cas-cache.mjs` | 原样 | `agent-memory/memory/cas-cache.mjs` |
| `memory/delta.mjs` | 原样 | `agent-memory/memory/delta.mjs` |
| `memory/format.mjs` | 原样 | `agent-memory/memory/format.mjs` |
| `memory/identity.mjs` | 原样 | `agent-memory/memory/identity.mjs` |
| `memory/index-query.mjs` | 原样 | `agent-memory/memory/index-query.mjs` |
| `memory/index-row.mjs` | 原样 | `agent-memory/memory/index-row.mjs` |
| `memory/launch-config.mjs` | 原样 | `agent-memory/memory/launch-config.mjs` |
| `memory/ledger.mjs` | 原样 | `agent-memory/memory/ledger.mjs` |
| `memory/memory.test.mjs` | 原样 | `agent-memory/memory/memory.test.mjs` |
| `memory/project.mjs` | 原样 | `agent-memory/memory/project.mjs` |
| `memory/prompts.mjs` | 原样 | `agent-memory/memory/prompts.mjs` |
| `memory/sanitize.mjs` | 原样 | `agent-memory/memory/sanitize.mjs` |
| `memory/shipper.mjs` | 原样 | `agent-memory/memory/shipper.mjs` |
| `memory/store.mjs` | 原样 | `agent-memory/memory/store.mjs` |
| `memory/v1-core.test.mjs` | 原样 | `agent-memory/memory/v1-core.test.mjs` |
| `memory/v1-identity-launch.test.mjs` | 原样 | `agent-memory/memory/v1-identity-launch.test.mjs` |
| `memory/v1-read-auth.test.mjs` | 原样 | `agent-memory/memory/v1-read-auth.test.mjs` |
| `memory/v1-shipper.test.mjs` | 原样 | `agent-memory/memory/v1-shipper.test.mjs` |
| `memory/v1-validate-cas.test.mjs` | 原样 | `agent-memory/memory/v1-validate-cas.test.mjs` |
| `organizer/memory-events.mjs` | 原样 | `agent-memory/organizer/memory-events.mjs` |
| `organizer/memory-extractor-input.mjs` | 原样 | `agent-memory/organizer/memory-extractor-input.mjs` |
| `organizer/memory-extractor-state.mjs` | 原样 | `agent-memory/organizer/memory-extractor-state.mjs` |
| `organizer/memory-extractor.mjs` | 原样 | `agent-memory/organizer/memory-extractor.mjs` |
| `organizer/memory-extractor.test.mjs` | 原样 | `agent-memory/organizer/memory-extractor.test.mjs` |
| `organizer/memory-injection.mjs` | 原样 | `agent-memory/organizer/memory-injection.mjs` |
| `organizer/memory-injection.test.mjs` | 原样 | `agent-memory/organizer/memory-injection.test.mjs` |
| `organizer/memory-proposals.mjs` | 原样 | `agent-memory/organizer/memory-proposals.mjs` |
| `organizer/memory-wiring.test.mjs` | 原样 | `agent-memory/organizer/memory-wiring.test.mjs` |
| `package.json` | 裁剪 | 根入口和测试自引用使用 `@loom/app-memory` 包名。Cube 接入时增加了 `./cube` 导出、Hist 与 OAR 依赖和临时目录路径归一化测试入口。 |
| `index.d.mts` | 胶水 | 声明组合根用到的 JavaScript 接口，以便严格类型检查。 |
| `package-lock.json` | 胶水 | 锁定适配器依赖，供仓库全量脚本安装。 |
| `scripts/canonical-test-tmp.mjs` | 胶水 | 将测试进程的临时目录解析为真实路径。macOS 的路径别名会触发原证据路径校验，测试原件继续使用其现有校验。 |
| `src/history.ts` | 胶水 | 沿用 Cube State 使用的 OAR 会话归约，读取明确归属的完成根轮。在 Hist 游标缺口处重置归约，以 `turn.id` 保留回链。 |
| `src/index.ts` | 胶水 | 由宿主给出已认证的会话绑定，将原始根输入映射为可信投递，并调用 Loom 的本地写入、召回和详情入口。 |
| `PROVENANCE.md` | 胶水 | 文件级来源和改动说明。 |
| `REPORT.md` | 胶水 | Cube 使用说明和验收记录。 |
| `../app-roles/src/orchestrator.ts` | 胶水 | 在 App 组合根可选创建记忆接口，使用同一个 Hist 来源和 Orch 公开事件。 |
| `../app-roles/build-types.mjs` | 胶水 | 生成 `./cube` 的公开类型声明。 |
| `../app-roles/test/memory.test.ts` | 胶水 | 经组合根验证 Hist 导入、回链、写入和召回，以及缺口和未完成轮的处理。 |

## PILOT-FIX-1 组织器裁剪

`organizer/memory-extractor.mjs` 复用脱敏、字节估算和账本。在试点配置输入预算时裁剪正文，保留证据 ID 与输出预算。 [逐项胶水统计](../../scripts/pilot/PROVENANCE.md)
