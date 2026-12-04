# APP-P2-SKILL 逐项改动

基线为 `a5aea824`。分工、审计和响应预算依据裁定账本追加 139、141，以及试点审查 M1、M9、§5 和 U4/U5。首轮试点记录了 Leader 派卡前自行取证、验收时补查以及高级角色响应次数的成本。 [裁定账本](/Users/sun/Code/loom-pilot2/.project/notes/super-decision-2026-11-30-state-from-hc.md#L544) · [试点审查](/Users/sun/Code/exp-relay/solars-pilot/OPUS-REVIEW.md) · [试点报告](/Users/sun/Code/exp-relay/solars-pilot/REPORT.md#用量记忆与人工介入)

| 位置 | 改动与依据 |
| --- | --- |
| [Leader 核心](skills/loom/roles/leader.md) | 取证交 Worker，Leader 在预算内定点核对，超出派卡。单卡验收只看三行回执与卡面证据行，综合 Worker 卡写报告和候选，Leader 审结论。按 U5 写入首轮派卡前 10、单卡验收 5、事故 5 的响应预算。 |
| [Auditor 核心](skills/loom/roles/auditor.md) | 取证和抽查交审计 Worker 卡，Auditor 在预算内定点核对，超出请协调 Leader 派卡。Auditor 继续负责独立裁决、回避、纠错和解阻。依据追加 139 和试点审查 §5。 |
| [共用核心](skills/loom/roles/common.md) · [决策模块](skills/loom/modules/needs-decision.md) | M9 排除章程已有答案的事项，按章程执行。压缩共用规则用语以满足核心预算，保留红线、升级顺序和受管回执要求。 |
| [集成门禁模块](skills/loom/modules/gate-pack.md) · [卡面](skills/loom/references/card.md) | 门禁包通过回执和卡面指定证据行核查可追溯性。将开卡、排序及下一步的细则移到卡面参考。依据 M1 和 U4。 |
| [门禁裁决模块](skills/loom/modules/gate-judgment.md) · [审查](skills/loom/references/review.md) · [工具](skills/loom/references/tools.md) | Auditor 指定抽样和证据行，Worker 核事实或复跑，Auditor 定点核对与裁决。现行开卡权限由协调 Leader 行使，抽查触发、次数、最小用例和审计回避要求继续适用。依据追加 139、试点审查 §5 与现行卡开卡权限。 |
| [校验清单](MANIFEST.sha256) · [组装及预算测试](test/role-skill.test.mjs) | 更新九份正文的 SHA-256，锁定组装后角色字节数并断言关键约束已进入角色核心及事件模块。以新增 Leader 验收断言在旧正文上失败为 RED，修订后定向套件 3/3 为 GREEN。 |

## 预算

| 组装后核心 | 字节 | 估算 token | 行数 |
| --- | ---: | ---: | ---: |
| Leader | 898 | 300 | 9 |
| Auditor | 877 | 294 | 9 |
| Worker | 863 | 291 | 9 |

13 个模块逐项估算，最大为 `gate-judgment` 的 140 token。生产胶水 0 行。Worker 核心的字节变化来自共用段。

## 验证

- `bash scripts/upstream-follow.sh --test-only` 在隔离 HOME 和 npm 配置下，使用本工作树的依赖安装与离线 npm 缓存，退出 0。Node 1,045/1,045，跳过 0，Vitest 49/49。[全量日志](/tmp/app-p2-skill.Hxq5fxnn/suite.log)
- `node --test scripts/cube-dependencies.test.mjs` 独立验证 Cube、Orch、Holder 三道门禁，3/3。复用 APP-P1 终审的四个包外 NodeNext 严格调用方，分别链接本工作树的 Cube、Orch、App Roles、App CLI，编译均退出 0。[边界门禁](/tmp/app-p2-skill.Hxq5fxnn/boundary.log) · [调用方](/tmp/app-p2-skill.Hxq5fxnn/clients.log)
- `node --test packages/app-roles/test/role-skill.test.mjs` 验证修订前后的组装要求，`shasum -a 256 -c MANIFEST.sha256` 在 `packages/app-roles` 核验 33 项通过。[RED](/tmp/app-p2-skill.Hxq5fxnn/skill-red.log) · [GREEN](/tmp/app-p2-skill.Hxq5fxnn/skill-green.log) · [SHA-256](/tmp/app-p2-skill.Hxq5fxnn/manifest.log)
