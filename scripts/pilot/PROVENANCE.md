# PILOT-FIX-1 来源

生产胶水按基线 `1d063b18` 至本卡改动的净增物理行计数，含类型、启动接线和测试入口，夹具、测试用例和文档单列。净增 150 行。

| 项目 | 生产胶水净增 | 复用与接线 |
| --- | ---: | --- |
| 原生审批 | 56 | Holder 复用 Orca 的 agy 权限框判定和 Claude 的阻塞判定及 `PermissionRequest` hook。TUI 按已验证的会话与回合记录审批开启和关闭。App 复用 OA 的 Decision 去重、用户归属与结案。 |
| agy 草稿恢复 | 31 | Holder 沿用 Claude 的 Orca 清稿键、画面核验、动作收据和一次重试；只补交与当前动作精确匹配的草稿。试点恢复器复用 TUI 的冻结前缀核验、agy Stop 判定和 Orch 事务，认领原 ID 后只补交一次。 |
| 启动与本地构建 | 12 | App 复用 `awaitTurnEnd` 和 native idle 观察。试点绑定同一启动回合的完成与 idle。依赖准备在本工作树构建 holder 和 Orch Core。 |
| OA 通知 | 10 | 从现有试点代理拆出锁定线程及预算判定，保留受预算的 `thread/queue/add`，补入锁定线程上的队列读取。 |
| 记忆提炼 | 11 | 组织器沿用脱敏、字节估算、请求预留和实测用量，按现有格式裁剪证据正文并保留 ID。试点每次输入预算上限 2,000，输出上限 512。 |
| 用量 | 29 | agy 通过已核验的原生 JSONL 回合归一化输入、缓存读和输出。Hist 标记来源，App 分列含缓存和扣除缓存读总量。 |
| 测试入口 | 1 | `--test-only` 同时运行试点回放和只读配置探针。 |

审批和投递夹具取自试点的批准弹窗证据、Hist 41–49 游标及补交记录。缓存用量使用已纳入仓库的 agy 录制字段。记忆提炼由本地假执行器实收并返回计量。只读配置探针使用同一 Seatbelt 规则和临时 Git 仓，项目仍使用现有 DeepSeek 模型、研究制品目录和临时目录的写入白名单。

## APP-P2-CORE

以 `a5aea824` 为基线，生产胶水按迁移前后物理行净差计算。测试夹具和文档单列。迁移原件包括 `pilot.mjs` 的编排、门禁、卡和 RPC 桥，`loom.mjs` 的 RPC 客户端，`senior.mjs` 的 agy 启动与 bootstrap，以及 `memory.mjs` 的 Hist 回链与 DeepSeek 执行器。迁移的行在原位置扣回。

| 项目 | 生产胶水净增行 | 来源与接线 |
| --- | ---: | --- |
| App 组合根、门禁与 RPC | 29 | 迁移到 App Roles，复用 Orch 冻结门禁、运行邮箱、原生签收。角色清单直接从同一张执行表生成。试点改用本工作树已构建依赖。 |
| App CLI | 4 | 复用现有状态和告警渲染。RPC 文件桥迁入 App CLI。 |
| Decision SLA | 33 | 复用 OA 同一待决 ID。授权和原生审批分别配置 15 和 5 分钟。试点缺省答案由试点配置开启。 |
| OA 事故 | 32 | 复用 OA 发现、去重和时限，复用 Orch 的 `audit_only` 投递约定。保留基础设施事故的账本证据，通过 Super 与用户的通知出口上报。 |
| App 策略接线 | 46 | 受管权限配置、Worker 临时运行目录生命周期、Decision 入口及用量绑定。 |
| 用量与状态 | 40 | 复用 Hist 与原生计数证据。回合维度按厂商计净输入、输出、响应和参考价。缓存读单列为诊断，计算等价价格时按各厂商缓存读价。 |
| 沙箱 | -12 | 复用受管 Seatbelt 启动，把 Senior 和 Worker 的读拒绝归入同一实现。移除重复的 agy 结尾转录统计，统一用 Hist 诊断。 |
| 记忆 | 13 | 从试点迁入 App，复用现有提炼、审核、发布和回忆接口。门禁时间使用 Orch 的毫秒事件时间。 |
| 试点配置与代理 | 8 | 保留受管供应商、试点开关与预算参数，代理只在隔离运行目录记录数据。 |

测试包括独立假角色的通过和驳回回放、每条公开角色命令的实调、门禁与回执原生签收、记忆审核后再次召回、事故分流与 macOS 读拒绝。全套离线测试使用临时目标仓。生产胶水净增 193 行。

PTY 分配扩展取自 Codex 的 [Seatbelt 基础策略](https://github.com/openai/codex/blob/main/codex-rs/sandboxing/src/seatbelt_base_policy.sbpl)。价格参数按 2026-12-05 查得的 [DeepSeek Flash 高峰价](https://api-docs.deepseek.com/quick_start/pricing/) 与 [GPT‑6.2 Sol 标准短上下文价](https://developers.openai.com/api/docs/models/gpt-6.2-sol) 固定。这些参考价统一用于等价成本，实际计费可能随时段、上下文和订阅而异。
