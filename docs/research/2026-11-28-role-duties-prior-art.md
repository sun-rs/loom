# Loom 角色职责的前人经验与研究

调研于 2026-11-29 完成，承接 2026-11-28 的 t17w 改写。公开源码用实际审阅的 commit 和提交日期标识。滚动文档有版本则标版本，其余记访问日。下文的提示长度来自具名示例，按正文非空行、句子或字段计，计量单位随例注明。它们都只是示例的体量。

本地基线包括现行 [Super](../../skills/loom/roles/super.md)、[Auditor](../../skills/loom/roles/auditor.md)、[Leader](../../skills/loom/roles/leader.md)、[Worker](../../skills/loom/roles/worker.md) 和 [共用规则](../../skills/loom/roles/common.md)（`cc7c03c8`，2026-11-28），以及 [t17w 职责改写](2026-11-28-role-duties.md)（`60f63877`，2026-11-28）、[角色遵循深挖](2026-11-28-skill-adherence-deep.md)（`19afdfff`，2026-11-28）、[身份与流程遵从](2026-11-27-agent-identity-adherence.md)（`0fee1558`，2026-11-27）和 [统一待办与 SLA](2026-11-28-todo-sla-unified.md)（`fa9d402d`，2026-11-28）。

现有证据最支持三件事。把结果责任、裁决权限、交接产物写到角色开头。用工具权限和状态机执行越权、终止和门禁约束。只有可并行的高价值工作或需要独立签核的动作才增加角色交接。t17w 可以据此缩短职责，但它的 Super 相对消耗目标、Auditor 的审计独立性和十五行阈值各需要单独验证。

## A. 框架中的角色写法

### Anthropic · Building effective agents 与 Claude Code

- **职责与上级。** 2024-12-19 的《Building effective agents》区分固定代码路径的 workflow 和动态选择过程的 agent。orchestrator-workers 的上级按输入拆解、派遣、综合，适用于无法预先枚举的子任务。evaluator-optimizer 适用于有明确标准、迭代有可测收益的工作。文章的职责描述各为一段，建议从最简单的结构开始，在任务表现证明有收益时增加层级。它给出模式和案例，未给出角色措辞消融。 [Building effective agents](https://www.anthropic.com/research/building-effective-agents)
- **结构与成本。** Claude Code subagent 的 Markdown 头部必填 `name` 与单独供主会话路由的 `description`，正文是 system prompt。简版 `code-reviewer` 正文两行，规定给可执行反馈，头部限定 `Read, Glob, Grep`。长例加操作步骤、核查清单和分级输出，口吻依任务而定。主会话按描述分派，也保留自己的工具。子会话配独立上下文、模型、努力级别、`maxTurns`、权限及 hooks。短描述降低主线程常驻负担，细节随任务加载。滚动文档记载子代理可向下再派，默认深度最多为主会话以下三层。文档示例未给遵循率。另有研究产品的 lead/subagent 指标，见 B。文档访问于 2026-11-29，公开变更日志快照 `0853251b4f1d68b64bd4d532775742194dc81f06`（2026-11-28，页首 2.1.332）。 [Agent 定义与委派](https://code.claude.com/docs/en/sub-agents) · [变更日志](https://github.com/anthropics/claude-code/blob/0853251b4f1d68b64bd4d532775742194dc81f06/CHANGELOG.md)

### OpenAI · Agents SDK 与 Swarm

- **Agents SDK。** `instructions` 写职责，`handoff_description` 给路由者，`tools`、`handoffs` 控制可用动作，`output_type` 可规定结果结构。`handoff` 转移处理权，`Agent.as_tool()` 保持 manager 对用户答复的控制。官方翻译样例的专家各一句，协调者三句，明确所有翻译都经工具。该约束写在样例 prompt，产品不要求每个 manager 只做路由。handoff 的 `input_type` 可校验交接元数据，`input_filter` 可裁历史。agent 输入和输出 guardrail 分别只在链首和最终输出运行。函数工具 guardrail 在受保护调用的边界运行，handoff 有自己的执行路径。`max_turns` 和代码路由控制额外模型回合。无统一汇报口吻，样例未比较角色措辞成本或效果。快照 `cecd9eb2152c5b1d617bacb7cedbec726cf7ab45`（2026-11-28）。 [翻译示例](https://github.com/openai/openai-agents-python/blob/cecd9eb2152c5b1d617bacb7cedbec726cf7ab45/examples/agent_patterns/agents_as_tools.py) · [Handoffs](https://github.com/openai/openai-agents-python/blob/cecd9eb2152c5b1d617bacb7cedbec726cf7ab45/docs/handoffs.md) · [Guardrails](https://github.com/openai/openai-agents-python/blob/cecd9eb2152c5b1d617bacb7cedbec726cf7ab45/docs/guardrails.md) · [编排模式](https://github.com/openai/openai-agents-python/blob/cecd9eb2152c5b1d617bacb7cedbec726cf7ab45/docs/multi_agent.md)
- **Swarm。** 教学框架，角色是 `instructions` 加 `functions`。triage 的一句话只要求判断去向并转办，所配函数只含两个转办。sales 用一句话写推销语气，refunds 用两句写任务和例外处理，专业角色配返回 triage 的函数。没有通用 manager、强制升级层或报告 schema。新角色的系统提示替代旧角色的，聊天历史传下去。`max_turns` 可设上限，README 所示默认无穷。示例含转办等任务的 eval 代码，未报角色文本前后成功率。快照 `6af0b4caf37dca4526dfd98e9fbd8ce36e7eeb22`（2026-04-15）。 [README](https://github.com/openai/swarm/blob/6af0b4caf37dca4526dfd98e9fbd8ce36e7eeb22/README.md) · [Triage 角色](https://github.com/openai/swarm/blob/6af0b4caf37dca4526dfd98e9fbd8ce36e7eeb22/examples/triage_agent/agents.py) · [示例评测](https://github.com/openai/swarm/blob/6af0b4caf37dca4526dfd98e9fbd8ce36e7eeb22/examples/triage_agent/evals.py)

### CrewAI

`role / goal / backstory` 分别写身份、结果、经验与表达方式。工具与 `allow_delegation` 在配置里，交付约束在 Task 的 `expected_output`、结构化输出或 guardrail。hierarchical process 的 manager 负责计划、委派和验证。内置 manager 模板为角色名、单句目标、三句背景，明确工人执行、manager 评价。此快照的自定义 manager 也受 `_create_manager_agent` 校验，普通工具会被拒绝，委派工具则可用。manager 仍进入任务执行循环，工具限制无法阻止其在文本里直接作答。`max_iter`、请求限速、模型选择、上下文摘要和缓存分别限制循环、速率、上下文及部分重复调用，RPM 只约束速率。官方层级文档未给相对 sequential process 的成本或成功率。文档 `v1.15.45`，源码快照 `77237aecacb204684a80e334dcd8eefa90d7ee60`（2026-11-26）。 [Agents](https://github.com/crewAIInc/crewAI/blob/77237aecacb204684a80e334dcd8eefa90d7ee60/docs/v1.15.45/en/concepts/agents.mdx) · [Hierarchical process](https://github.com/crewAIInc/crewAI/blob/77237aecacb204684a80e334dcd8eefa90d7ee60/docs/v1.15.45/en/learn/hierarchical-process.mdx) · [Manager 模板](https://github.com/crewAIInc/crewAI/blob/77237aecacb204684a80e334dcd8eefa90d7ee60/lib/crewai/src/crewai/translations/en.json#L2-L6) · [Manager 工具校验](https://github.com/crewAIInc/crewAI/blob/77237aecacb204684a80e334dcd8eefa90d7ee60/lib/crewai/src/crewai/crew.py#L1546-L1580) · [Task](https://github.com/crewAIInc/crewAI/blob/77237aecacb204684a80e334dcd8eefa90d7ee60/lib/crewai/src/crewai/task.py)

### Microsoft AutoGen 与 AG2

- **AutoGen AgentChat。** `SelectorGroupChat` 用成员的短 `description` 配合 `{roles}`、候选集、历史选下一位。成员的职责、限制、状态词和面向用户的表达写在各自 `system_message`。官方样例的 PlanningAgent 路由描述一句，执行提示用九个非空行，规定只计划与委派、按成员与任务的格式派工、完成后综合并用终止词结束。selector 本身只选人，独立的规划角色仍可综合发言。`selector_func` 可程序化直接选人，`candidate_func` 可缩小候选集，单候选跳过模型选择，另有 selector 尝试上限、上下文对象及终止条件。Magentic-One 另有带任务账本、进度账本、停滞重规划和最终综合的 Orchestrator。其公开消融见 B，普通 selector 文档未报告提示效果。源码 `8390985108cb1e3881f5f7297765758d8ad2540c`（2026-11-12）。 [Selector 实现](https://github.com/microsoft/autogen/blob/8390985108cb1e3881f5f7297765758d8ad2540c/python/packages/autogen-agentchat/src/autogen_agentchat/teams/_group_chat/_selector_group_chat.py) · [PlanningAgent 示例](https://github.com/microsoft/autogen/blob/8390985108cb1e3881f5f7297765758d8ad2540c/python/docs/src/user-guide/agentchat-user-guide/selector-group-chat.ipynb) · [Magentic-One Orchestrator](https://github.com/microsoft/autogen/blob/8390985108cb1e3881f5f7297765758d8ad2540c/python/packages/autogen-agentchat/src/autogen_agentchat/teams/_group_chat/_magentic_one/_magentic_one_orchestrator.py)
- **AG2 Classic。** `GroupChatManager` 收集并广播轮次消息，按转移规则或模型选择发言者。`auto` 用组内描述、历史及短选择提示，输出限一个角色名，无面向用户的措辞要求。多名或空响应才补提示重选。源码拒绝给 manager 的 `llm_config` 配 functions/tools。成员自己定义系统提示和输出，`max_round`、候选转移约束、`max_retries_for_selecting_speaker` 和可选历史转换控制开销，round-robin 等方式省去 selector 请求。新 AG2 的迁移文档把此责任转给 Hub 和 `WorkflowAdapter`，数据化转移图提供 `max_turns`。未见两者对照的角色效果数据。Classic `904b553a746f465c74322708223e889ad8629458`（2026-11-15），新 AG2 `49c4b052dc6de3d9a65412573c2403ef358d734d`（2026-11-28）。 [Classic 选择模板及重试](https://github.com/ag2ai/ag2-classic/blob/904b553a746f465c74322708223e889ad8629458/autogen/agentchat/groupchat.py#L139-L177) · [Manager 工具校验](https://github.com/ag2ai/ag2-classic/blob/904b553a746f465c74322708223e889ad8629458/autogen/agentchat/groupchat.py#L1181-L1210) · [迁移说明](https://github.com/ag2ai/ag2/blob/49c4b052dc6de3d9a65412573c2403ef358d734d/website/docs/user-guide/network/migration_from_group_chat.mdx)

### MetaGPT

基础 `Role` 用单句 `profile/name/goal` 和可选 `constraints` 生成前缀，动作与订阅事件承担 SOP。当前 Project Manager 示例另有一句工具指令和单轮 `max_react_loop`，从 PRD/技术设计拆任务、分析依赖，用 `WriteTasks` 产出具体清单，输出语言随用户。编程由工程角色承担。这里的 manager 亲自生成计划制品，流程靠角色订阅产物接力。`Team` 有费用预算检查和最大轮数，动作定义结构化字段。ICLR 2024 论文（arXiv v7，2024-11-01）做了框架级及角色消融实验，报告在 HumanEval/MBPP 的 `pass@1` 为 85.9%/87.7%，该成绩涵盖 SOP、工具与协作配置。ChatDev 的独立基线成本另见 B。快照 `11cdf466d042aece04fc6cfd13b28e1a70341b1f`（2026-01-21）。 [角色基类](https://github.com/FoundationAgents/MetaGPT/blob/11cdf466d042aece04fc6cfd13b28e1a70341b1f/metagpt/roles/role.py) · [Project Manager](https://github.com/FoundationAgents/MetaGPT/blob/11cdf466d042aece04fc6cfd13b28e1a70341b1f/metagpt/roles/project_manager.py) · [任务清单](https://github.com/FoundationAgents/MetaGPT/blob/11cdf466d042aece04fc6cfd13b28e1a70341b1f/metagpt/actions/project_management.py) · [Team 预算](https://github.com/FoundationAgents/MetaGPT/blob/11cdf466d042aece04fc6cfd13b28e1a70341b1f/metagpt/team.py) · [ICLR 2024 论文](https://arxiv.org/abs/2308.00352v7)

### ChatDev

1.0 的默认配置为九个角色，每个角色数组有五条，含共用公司背景、角色与专业职责、客户任务占位和作答要求。`PhaseConfig` 再定对话双方、阶段目标与输出标记，`ChatChainConfig` 配顺序、轮数和反思。CEO/CTO 亲自参与部分阶段判断，Reviewer 也可提出或参与修复，角色名本身没有操作性禁令。1.0 的聊天例程设轮限，结论标记可提前结束，也可能另触发反思。论文用的是自己的实验轮次和 `<SOLUTION>`，与维护分支例程里的 `<INFO>` 区分。2.0（2026-01-07 发布）以 YAML 节点和边定义工作流，公开样例的写作角色正文两行，含产出长度或输出要求，部分节点用 `max_tokens`、`context_window`，人类节点用 `ACCEPT` 控制反馈环。ACL 2024 的去掉角色消融和成本只对应论文中的 1.x 原型，见 B。1.0 分支 `31fd994416a251ecdeb1f0a73c329271743bfb56`（2025-09-23），2.0 主线 `464a681ba7bda869db97a50c5fa707c9a0fb57a0`（2026-10-30）。 [1.0 角色](https://github.com/OpenBMB/ChatDev/blob/31fd994416a251ecdeb1f0a73c329271743bfb56/CompanyConfig/Default/RoleConfig.json) · [阶段](https://github.com/OpenBMB/ChatDev/blob/31fd994416a251ecdeb1f0a73c329271743bfb56/CompanyConfig/Default/PhaseConfig.json) · [聊天链](https://github.com/OpenBMB/ChatDev/blob/31fd994416a251ecdeb1f0a73c329271743bfb56/CompanyConfig/Default/ChatChainConfig.json) · [2.0 配置例](https://github.com/OpenBMB/ChatDev/blob/464a681ba7bda869db97a50c5fa707c9a0fb57a0/yaml_instance/net_example_en.yaml) · [版本说明](https://github.com/OpenBMB/ChatDev/blob/464a681ba7bda869db97a50c5fa707c9a0fb57a0/README.md) · [论文](https://aclanthology.org/2024.acl-long.810/)

### LangGraph

`create_supervisor` 样例用三句 prompt 写团队、研究和数学的分派条件，工人各一句左右并绑定工具。可把研究、写作等子图各自的 supervisor 编成上层的被调用成员。历史 hierarchical teams 教程用三句描述上级职责，并用 `Router` 的结构化 `next` 字段把上级的动作限于选 worker 或 `FINISH`。成品库允许追加工具和生成最终输出，执行边界取决于节点设计。成本上可选 `last_message`（库默认）或 `full_history` 处理工作结果，可裁前向交接历史及关闭成对的交接消息。README 建议多数场景直接用工具实现 supervisor 以控制传递上下文。样例无固定用户口吻或对照成本、效果数据。库 `88859b34017ac3569bbd4a3092c7e77593a0a960`（2026-07-14），层级教程归档 `23961cff61a42b52525f3b20b4094d8d2fba1744`（2026-01-09）。 [Supervisor README](https://github.com/langchain-ai/langgraph-supervisor-py/blob/88859b34017ac3569bbd4a3092c7e77593a0a960/README.md) · [层级团队教程](https://github.com/langchain-ai/langgraph/blob/23961cff61a42b52525f3b20b4094d8d2fba1744/docs/docs/tutorials/multi_agent/hierarchical_agent_teams.ipynb)

### Google ADK

`description` 用于路由，源码推荐一行。`instruction` 写角色行为，辅以 `tools`、`sub_agents`、`output_schema` 和 `output_key`。root tutor 示例正文六个非空行，列分派规则及清晰、鼓励的表达。子代理控制转父级和同级的权限。转移处理权与通过 `AgentTool` 取回结果是不同路径。顺序、并行、循环 agent 把流程写进代码，循环可按次数或 `escalate` 事件退出。root 仍可答复，严格的只分派边界需由工作流或工具能力设定。成本手段含 `include_contents`、静态指令缓存配置、`RunConfig.max_llm_calls` 和循环上限。本例未给角色效果数据。源码 `bee78e7ce1bc1bfd16cccb0d0f8190ca6d401871`（2026-11-28）。 [Root tutor](https://github.com/google/adk-python/blob/bee78e7ce1bc1bfd16cccb0d0f8190ca6d401871/contributing/samples/multi_agent/multi_agent_basic_config/root_agent.yaml) · [LLM agent 字段](https://github.com/google/adk-python/blob/bee78e7ce1bc1bfd16cccb0d0f8190ca6d401871/src/google/adk/agents/llm_agent.py) · [AgentTool](https://github.com/google/adk-python/blob/bee78e7ce1bc1bfd16cccb0d0f8190ca6d401871/src/google/adk/tools/agent_tool.py) · [循环](https://github.com/google/adk-python/blob/bee78e7ce1bc1bfd16cccb0d0f8190ca6d401871/src/google/adk/agents/loop_agent.py) · [运行上限](https://github.com/google/adk-python/blob/bee78e7ce1bc1bfd16cccb0d0f8190ca6d401871/src/google/adk/agents/run_config.py)

### Orca

总入口用六行（源码折行）区分 worker 身份、提问并结束回合、交手和 effort 来源。任务规格另写目标、变更、可写范围、约束、交付物及证据。coordinator 主责分发就绪任务、回复问题、处理失联升级、把结果汇报给用户。规格指明把修复发回 worker，宿主负责按消息唤醒与 `worker_done` 结算，失败回报不标作完成。每批建议约四名并行，起派后结束回合，禁止轮询、直读 worker 终端和自行创建 worker checkout。结果口径是 outcome、evidence、open blockers，无专门口吻。成本收益来自并发限制、定向任务上下文和事件驱动，未见模型成本或职责遵循率对照。源码 `678308eacf3e845a35e2f5cf64b2c6fbf1def993`（2026-11-28）。 [Orchestration 角色协议](https://github.com/stablyai/orca/blob/678308eacf3e845a35e2f5cf64b2c6fbf1def993/skill-guides/orchestration.md) · [Coordinator loop](https://github.com/stablyai/orca/blob/678308eacf3e845a35e2f5cf64b2c6fbf1def993/skill-guides/orchestration/references/coordinator-loop.md) · [消息与决策门](https://github.com/stablyai/orca/blob/678308eacf3e845a35e2f5cf64b2c6fbf1def993/skill-guides/orchestration/references/messaging-and-gates.md)

### OpenHands

SDK 的 `AgentDefinition` 把 `name`、面向调用者的 `description`、`tools`、模型、权限、迭代和预算字段放在元数据，正文是 `system_prompt`。语法检查示例描述一句，正文两句并要求列出问题。主 agent 只给任务工具，由父会话向注册的子代理发送任务并阻塞等结果，返回值带任务 ID、子代理类型和状态。父角色是否同时做施工由配给它的工具与指令决定。SDK 提供工具约束、condenser 和运行上限。另一套 `DelegateExecutor` 支持并行子会话，默认 `max_children=5`。未见通用升级链或组织口吻。示例能汇总成本，未比较定义前后效果。源码 `992e46f30904f0a226e5726d838c64a03202dd5d`（2026-11-28）。 [子代理 schema](https://github.com/OpenHands/software-agent-sdk/blob/992e46f30904f0a226e5726d838c64a03202dd5d/openhands-sdk/openhands/sdk/subagent/schema.py) · [委派示例](https://github.com/OpenHands/software-agent-sdk/blob/992e46f30904f0a226e5726d838c64a03202dd5d/examples/01_standalone_sdk/42_file_based_subagents.py) · [Task 回执](https://github.com/OpenHands/software-agent-sdk/blob/992e46f30904f0a226e5726d838c64a03202dd5d/openhands-tools/openhands/tools/task/impl.py) · [DelegateExecutor](https://github.com/OpenHands/software-agent-sdk/blob/992e46f30904f0a226e5726d838c64a03202dd5d/openhands-tools/openhands/tools/delegate/impl.py)

## B. 研究文献

### 角色文字能改变哪些行为

- **表达与准确率分别测。** Jiang 等的 PersonaLLM（NAACL Findings，2024-06）给模型指定 Big Five 人格，使其问卷自评和写作措辞产生可测差异。Zheng 等（EMNLP Findings，2024-11）以 162 种 persona、4 个模型家族、2,410 道事实题检验系统角色，相对空角色对照整体没有改善。Kong 等（NAACL，2024-06，预印本 v2 为 2024-03-14）在 12 类零样本推理基准报告了经设计的角色扮演提示带来的提升。三项研究测量的分别是人格表达、事实判断、零样本推理。Loom 要测的是角色作出的实际动作，如证据不足时退回、该升级时升级、在授权内作决定。表达风格和任务成功须单计。 [PersonaLLM](https://aclanthology.org/2024.findings-naacl.229/) · [Zheng 等](https://aclanthology.org/2024.findings-emnlp.888/) · [Kong 等](https://aclanthology.org/2024.naacl-long.228/)
- **角色提示有领域内的正例。** ChatDev（ACL，2024-08）表 4 移除各 agent 的角色指派后，Executability 从 0.88 降到 0.58，复合 Quality 从 0.3953 降到 0.2212。该消融改变了整组角色提示，测不出哪一条文字起效。MetaGPT（ICLR 2024，arXiv 预印本首发 2023-08）表 3 两个任务中，四角色版对单 Engineer，Executability 从 1.0 到 4.0，实验费用从 $0.915 到 $1.385（约 1.51 倍），人工修订分从 10 到 2.5。这里同时增加了角色、工作步骤与阶段产物，样本仅两项。 [ChatDev 表 3–4](https://aclanthology.org/2024.acl-long.810.pdf) · [MetaGPT 表 3](https://arxiv.org/pdf/2308.00352v7)
- **分清职责跳过、信息未送达和门禁失效。** Cemri 等的 MAST（NeurIPS Datasets and Benchmarks，2025；arXiv v3，2025-10-26）取七个框架的 1,642 条标注轨迹，列出 14 种失效，分为规格与系统设计、互相失配、验证与终止。对 Loom 的映射是：超职责行动（FM-1.2）、重复复跑（FM-1.3）、历史丢失（FM-1.4）、未提供关键证据（FM-2.4）、过早办结（FM-3.1）、漏核验和核错（FM-3.2/3.3）。本地遵循研究已确认的交接故障发生在首报验证之前。把投递、规则版本、模型实际动作和门禁结果分别记证据，才能定位该修哪一层。 [MAST 论文与附录 A](https://arxiv.org/html/2503.13657v3) · [NeurIPS 发表记录](https://proceedings.neurips.cc/paper_files/paper/2025/hash/b1041e52d3be19f0a9bc491657488e4a-Abstract-Datasets_and_Benchmarks_Track.html) · [Loom 本地证据](2026-11-28-skill-adherence-deep.md)

### 层级的投入与收益

| 来源与版本 | 成本口径和结果 | 对 Loom 的含义 |
| --- | --- | --- |
| Anthropic Research，2025-06-13 | 内部研究评测中 Opus 4 lead 加 Sonnet 4 workers 比单 Opus 4 高 **90.2%**，比较同时改变模型组合和计算投入。产品经验里 agent 约用普通聊天的 **4 倍** token，多 agent 约 **15 倍**。用同一聊天基准相除约为 **3.75 倍**，这是两个典型用量的粗比值。 | 可独立并行的广域检索可能值得支付额外成本。lead 应交任务目标、产物和边界，让 worker 回传压缩结果。 [工程报告](https://www.anthropic.com/research/multi-agent-research-system) |
| Qian 等，ChatDev，ACL 2024-08 | 表 3 相对作者的单 agent GPT-Engineer 基线（7,183 token、15.6 秒），ChatDev 约 22,949 token、148 秒（**3.20 倍 token**），MetaGPT 约 29,279 token、154 秒（**4.08 倍 token**）。ChatDev 在作者的质量指标较强，生成的代码也更多。 | 职责分工与质量可同时上升，总耗时和 token 也可一起上升。任务体量、产物范围和评测方法会影响比值。 [正文表 1、3、4](https://aclanthology.org/2024.acl-long.810.pdf) |
| Fourney 等，Magentic-One，arXiv v1，2024-11-07 | GAIA 验证集上，以普通 GroupChat 选择器替掉带双账本、停滞检测、规划和定向指令的 orchestrator，作者报告表现下降 **31%**。实验替换的是整套编排，未隔离 supervisor 文本或其 token 成本。 | 分派以外的进度和终止判断能产生价值。Loom 已有固定规则的计时、催办、回执和状态，优先复用。 [论文 §5.3](https://arxiv.org/html/2411.04468v1) |
| Kim 等，*Towards a Science of Scaling Agent Systems*，arXiv v3，2026-04-08 | 260 个配置、6 个基准，在匹配总推理 token 预算与工具访问下，集中协调使 Finance Agent 从 0.349 升到 0.631（**+80.8%**），在 PlanCraft 约 **−50.3%**，在 SWE-bench Verified 约 **−3.1%**。表 5 集中组平均 27.7 轮，单组 7.2 轮（约 **3.8 倍轮次**）。 | 强依赖的顺序任务容易为交接付出推理容量。同一预算比较和真实账单比较分别做，轮次数不可换算成 token 倍数。 [论文 §4、§6、表 5](https://arxiv.org/html/2512.08296v3) |
| Tran 与 Kiela，多跳推理的等预算比较，arXiv v2，2026-04-11 | 在三类模型的受控多跳推理里，匹配 thinking token 后单 agent 持平或胜出。作者同时检查了 API 预算控制误差。 | 低耦合拆分和独立核验需要由任务证明。单条证据核对或连续依赖的工作适合留在当前负责人。 [论文](https://arxiv.org/abs/2604.02460v2) |

用户提到 raft 因数倍消耗被放弃。公开报告的约 3–4 倍 token 粗比值与这个量级相容。raft 缺乏可供本次核对的逐角色用量、任务构成、对照基线和质量收益。相近的消耗倍数只能作为量级参考。Loom 可分别以固定任务/权限/验收标准观察实际总消耗，以固定预算观察质量。用 `总 token / 合格交付数` 搭配中位数和尾部时延，并拆出路由、交接、等待唤醒、复跑和实质执行，避免角色间转账看起来像整体降本。 [Anthropic 用量](https://www.anthropic.com/research/multi-agent-research-system) · [ChatDev 表 3](https://aclanthology.org/2024.acl-long.810.pdf) · [等预算实验](https://arxiv.org/html/2512.08296v3)

### 指令长度、位置与职责写法

- **长度有三种量。** 规则数、上下文 token 和输出长度各自会影响表现。IFScale（arXiv v1，2025-07-15）在 20 个模型上测试至多 500 条关键词约束，最高密度下最强模型约 68% 逐条遵循，很多模型在中等密度偏重前部。LIFBench（ACL，2025-07）把指令遵循放在六组上下文长度上，20 个模型的表现与稳定性随任务、样本变化。Liu 等的 *Lost in the Middle*（TACL，2024-02）检验信息检索位置，相关信息在开头或结尾通常更易取用。它的任务是找信息。IFScale 的任务是满足约束。两者没有测系统职责合约的十五行阈值。 [IFScale](https://arxiv.org/html/2507.11538v1) · [LIFBench](https://aclanthology.org/2025.acl-long.803/) · [Lost in the Middle](https://aclanthology.org/2024.tacl-1.9/)
- **消息层级与行序分开测。** Wallace 等的 *The Instruction Hierarchy*（arXiv 首发 2024-04-19）通过训练来提高冲突时优先遵循高权限指令的能力。它检验消息的权限来源，行序研究检验同一输入内的内容位置。把职责放在可信消息的前段是有根据的假设。重新投递核心还需验证载体、版本与回执。初次回合、续接首回合和长会话压缩后分别测，避免平均数遮住交接问题。 [Instruction Hierarchy](https://arxiv.org/abs/2404.13208) · [Claude 上下文工程，2025-09-29](https://www.anthropic.com/research/effective-context-engineering-for-ai-agents) · [Loom 遵循研究](2026-11-28-skill-adherence-deep.md)
- **先定义结果和职责，再标出必须遵守的步骤。** Anthropic 工程报告主张在系统提示中写清行为，同时把脆弱的分支逻辑留给可执行流程。Agent Workflow Memory（arXiv v1，2024-09-11）在 Mind2Web、WebArena 为导航复用程序性工作流，相对各自基线成功率提升 24.6%、51.1%，说明可复用的做法在特定任务里有信息价值。SOPBench（EMNLP，2026-10）用可执行检查区分结果、单步和轨迹遵循。在 7 个领域、70 个 SOP、830 个用例、23 个模型中，即使提供真实约束判定，仍有 12–38% 的用例失败。三者均未对照同一组织里等长的「负责什么」和「怎么做」系统提示。对 Loom 的设计推论是，角色开头写触发条件、谁决定、交出什么和何时结束，重复操作按需查参考，受保护动作的先决条件由工具判定。 [Anthropic 上下文工程](https://www.anthropic.com/research/effective-context-engineering-for-ai-agents) · [Agent Workflow Memory](https://arxiv.org/abs/2409.07429) · [SOPBench](https://aclanthology.org/2026.emnlp-main.936/)

## C. 人类组织的可迁移做法

| 原则 | Loom 中的对应与限度 |
| --- | --- |
| **RACI 与 DACI。** AHRQ 的 RACI 指南（2017-10 复核）区分实际执行、最终负责、征询、知会。Atlassian DACI（滚动版，2026-11-29 查阅）为一项决定指定 Driver 和一名 Approver，并列 Contributors、Informed。 | 卡的 R 是 Worker，交付协调由 Leader 负责。门禁结论由 Auditor 签，受保护分支和全局例外由 Super 决。某项 decision 通常由 Leader 驱动，签发人按授权可能是 Auditor 或 Super。把交付责任、门禁结论和发布授权分别建项，避免一张卡挂两个同义的「最终负责」。 [AHRQ RACI](https://www.ahrq.gov/patient-safety/settings/hospital/resource/pressureinjury/guide/apa.html) · [Atlassian DACI](https://www.atlassian.com/team-playbook/plays/daci) |
| **管理幅度。** Graicunas 的《Relationship in Organization》（1937 合集版）区分单线、同级和群体关系。Rajan 与 Wulf 的企业面板研究（NBER 工作论文，2003-04，期刊 2006）观察到 CEO 的直属报告者增加、CEO 到事业部主管的层级减少与下放权力同时出现。 | 有效管理幅度取决于任务相互依赖、待办到达率与所需判断时间。Leader 的 2–3 名常态 worker、4 名硬上限是本地设定。Super 的关注对象是项目和升级队列。并发数相同，独立任务与共享候选的协调量也不同。 [Graicunas 原文扫描](https://www.nickols.us/relationship.pdf) · [Rajan 与 Wulf](https://www.nber.org/papers/w9633) |
| **由离工作最近的有权一级决策。** Townsend 等在美国陆军 *Military Review*（2019-09/10）讨论由具备能力的最低层级在明确意图和授权下行使判断。 | Worker 可决定卡面允许的施工细节，Leader 可做已授权的派卡、改派和排序，Auditor 在已批范围、方法和预算内做项目裁决，Super 处理跨项目、授权变更和保留事项。决定随授权走，信息抄送无转移效力。 [Mission Command 文章](https://www.armyupress.army.mil/Journals/Military-Review/English-Edition-Archives/September-October-2019/Townsend-Mission-Command-III/) |
| **执行与独立核验。** IIA《Three Lines Model》（2020-07，2024-09 更新）区分管理执行、支持监督和独立保证，要求避免审计自己负责的活动。Google SRE *Managing Incidents*（2016）让指挥者维护全局状态、分配责任并解除阻塞，由 Ops 修改系统，交接有确认。 | Worker 产证据，Leader 负责候选和交付，Auditor 可督办并独立否决，Super 自授权应有留痕。Auditor 如批准了可能影响本次验收的例外，需要另外的签核人或直接升级。事故接管也要先转移责任并保留原执行者及独立核验记录。 [IIA 原文](https://www.theiia.org/globalassets/documents/resources/the-iias-three-lines-model-an-update-of-the-three-lines-of-defense-july-2020/three-lines-model-updated-english.pdf) · [Google SRE](https://sre.google/sre-book/managing-incidents/) |
| **SLA 与 OA 待办。** Dynamics 365（2026-11-06 更新）按项目或 KPI 配工作时段、预警、失败条件与暂停。Power Automate 的顺序审批（2026-11-16 更新）按 `Assigned To` 生成审批中心待办，将前一步签核结果驱动下一步并通知申请人。 | 可迁移的是事件生成、责任人、环节计时、可暂停与办结凭证；同一事项上提醒、升级与用户通知各有条件。Loom 的代际别名、去重、等待时限、投递未确认与门禁冻结需要自身的状态合约。用户安静时段与模型唤醒预算分别配置。 [Dynamics SLA](https://learn.microsoft.com/en-us/dynamics365/customer-service/administer/define-service-level-agreements) · [Power Automate 审批](https://learn.microsoft.com/en-us/power-automate/sequential-modern-approvals) · [Loom 待办草稿](2026-11-28-todo-sla-unified.md) |

## D. 逐条对照 t17w

条号对应 t17w §3 的两份拟稿。现行 Leader 已负责派卡与集成准备，Worker 有卡面可写边界、停止条件和回执。改写需要把这两处与新职责接起来。决策分流、工具权限和门禁校验需要 loomd 或工具执行层配合。

| t17w 条目 | 支持它的证据 | 反例、风险或待补条件 |
| --- | --- | --- |
| **Super 1–3。五项保留权，交出测试、构建、排障、正文。** | CrewAI 默认 manager 的普通工具校验、LangGraph 只选下一位的路由节点、SRE 事故指挥与 Ops 分工，均支持限制高层的执行工具。MAST 把超角色行动与重复步骤列为独立失效。 | MetaGPT manager 亲自产计划，Anthropic lead 综合证据，低成本的决定与汇报仍是高层产物。现行 Super 签发策略、外部首派、接管恢复的归属要在正文或引用中可找到。`先记一条裁决` 需区分说明理由与已有授权，避免自己给自己开放例外。领导角色应能看到精确 SHA 与独立证据。 |
| **Super 4。24 小时消耗低于每位 Auditor。** | Anthropic 与 ChatDev 给出数倍消耗实例，等预算实验说明串行协调常吃掉收益。现行 Loom 可观察工具与唤醒，草案将成本写成约束是有方向依据的。 | 低于最闲 Auditor 的目标受空闲项目、跨项目突发和窗口边界影响，还可能诱发转移成本。先保留该目标为诊断信号，按活跃项目、常态/异常分别观察。比较 Super 的绝对 token 与整条链的每合格交付 token。分开记录未缓存输入、cache read、输出及可比费用。辅助看高层重工具调用/拒绝/例外、去重唤醒、升级退回率、门禁错误和决策时延。缺遥测的样本单列。 |
| **Super 5–6、8–9。按事件唤醒、项目决定退回、结论办结与简报。** | Orca 用有身份的消息、提问及完成回执唤醒，OA 审批有明确办理人和结果，DACI 把驱动者与签发人分开。 | 退回本身要消耗两个角色回合。能从项目授权和类型明确归类的决定，建单时直达办理人。已知保留事项直达 Super，事实不足或无法判断权限的事件保留明确补证/升级路径。结论引用待办 ID、裁决号、证据和适用范围。办结依赖状态推进或入账事件，单句回复或投递 ACK 只证明其自身。用户原话的逐字记录与可执行裁决字段各有用途。 |
| **Super 7、10 与 §4 R50。固定候选，证据一致后推 main，步骤外置。** | RACI/DACI 允许按操作分别指定签发人，SOPBench 支持用可执行检查约束路径，OpenAI SDK 的工具边界说明审核要覆盖真正产生副作用的出口。 | PASS、全量验证、扫描、构建和预检应指向同一候选 SHA 和适用授权。候选或支持该结论的证据改变就重走门禁。预检失败时尚未执行升级，状态应表示拒绝进入升级。已升级后失败的自动回滚仅能消耗预先授权，其他情况保留 Super 的回滚决定权。按 release 常设授权应能检查对象、动作、有效期、次数、撤销和回执。把发布执行交给 integration Worker 后，Leader 仍负责交付与证据齐备。 |
| **Auditor 1、4、7。质量加推进，按事件催、关、升。** | Orca coordinator 被就绪任务、问答和失联事件驱动。Magentic-One 的进度检测有系统级收益。OA 的处理人、预警和升级可负责计时。 | 推进责任应落到超时分流和状态真实性，实际施工及正常调度归 Leader。阶段边界和逾期可合并处理，故障投递直达有恢复能力的一方。Auditor 的待审门禁超时升级 Super。需给用户直接找 Auditor、红色事实、阻断缺陷以明确入口，免得草案的四种唤醒吞掉现行责任。每次一条汇总须允许及时报告独立的严重阻断。 |
| **Auditor 2–3、8、10。门禁、限审、定点核证与加严。** | MAST 区分漏验、误验、早停，IIA 支持审核独立。现行的固定 SHA 和 spot-check 是比 persona 更直接的可验证机制。 | 两轮是本地时限，没有通用效果证据。两轮用尽仍保持阻断，区分同候选补件、候选改变和证据投递失败。PASS/APPROVE 要有各自状态含义，异常缺可靠结束信号时冻结受保护动作。加严要有解除条件。窄取证需让 Auditor 可直接定位原件和来源，复跑才交 Worker，避免 Worker 自报代替核验。 |
| **Auditor 5、11–12。项目内裁决、逐字入账、标准决策材料。** | RACI/DACI 和授权下放都要求办理权明确。现行 Auditor 30 已写「裁决范围、预算和方法」，t17w 指出约 50 条待处理积压以及 Leader 默认上投。 | 把「预算内选择」与「增加预算」、项目内可逆改动与红线/跨项目/受保护分支分开。批准影响验收标准、证据豁免或自己主持设计的争议时，要走独立签核。先补账本中的权源、范围、取代关系和持久回执。避免 `needs-decision` 旧路径与新待办各唤醒一次。历史积压的构成和可下沉数量还需按记录盘点。 |
| **Auditor 6、9。十行状态汇总，设计由 Auditor 定框架。** | LangGraph 可只向上回传最后一条消息，Anthropic worker 回传压缩结果，MetaGPT 用结构化计划产物。 | 状态应有生成时间、阻塞原因、办理人、下一动作和原件指针。≤10 行能约束篇幅，必要细节由证据指针承载。Auditor 给出框架或意见后，Leader 仍负责正常派卡，Worker 写正文。若 Auditor 事实上成为验收设计的提案者，要启用上面的独立签核条件。短小日常事项额外设 doc 卡的成本需计入。 |
| **跨角色。短核心 ≤15 行、常用命令外置。** | Claude Code、ADK、OpenHands 都用短路由描述加按需正文，CrewAI 将角色字段与 Task 输出拆开。IFScale 与长上下文研究说明密度和位置会影响取用。Loom 本地研究给出了规则版本与回执思路。 | 十五行是编辑预算。把目标和决策权放在前面，同长度也可能因约束密度和不同消息位置而表现不同。需对照现行版、保留同一语义的职责优先短版，并单独测投递位置。把角色正文、共同核心、当前裁决包分别计 token，避免把拟稿的 10/12 条与运行时完整负载混为一谈。700–900 token 节省为草案估算。 |

### 最小授权与升级链

以下是研究对照得到的可讨论分流，供核对条目间冲突。待办 owner 是当前办理人，升级接收人帮助解阻。两者只有发生显式转办才合并。

| 事项 | 首位办理人 | 何时交上一级 |
| --- | --- | --- |
| 卡面内方法、施工与证据 | Worker | 卡面权限、预算或事实不符时交 Leader 改卡或请裁决。 |
| 波次、改派、候选集成与验证打包 | Leader | 授权范围内仍需裁决、卡/host-run/打包超时时，进入 Auditor 的审查或督办。 |
| 项目内裁决、门禁签核 | Auditor | 涉及保留事项、冲突回避、门禁久未结或两轮后仍阻断，交 Super。 |
| 红线、授权变更、跨项目优先级、main 最终确认、发布及回滚决定 | Super | 超过用户给定授权时转 `owner=user`。用户等候只暂停依赖该决定的事项。 |
| 投递故障 | loomd 记录并尝试按规则恢复 | 故障越过 SLA 后直达 Super，并保持原业务决定的 owner 和时钟证据。 |

当前待办草稿的前后规则里，部分 `decision`、`card-step`、`host-run` 仍直接指向 Super，t17w 则让 Auditor 先处理。有必要把**新建 decision 的分流**、**超时的一级接收人**、**决定后的办结证据**写成同一张表。手工待办、休眠提醒、迁移积压也应使用这张表。优先验证已知保留事项、权限缺失、重复或迟到回执、转办不重置计时，并保留不能确认投递时的业务状态。 [统一待办与 SLA §1–2、§6](2026-11-28-todo-sla-unified.md) · [t17w §2](2026-11-28-role-duties.md)

### 如何检验短文字的初始化作用

用同一组已脱敏样本和固定候选，标注首个可行动事件、授权级别、应由谁决定、应使用的证据和正确结束状态。先固定模型、工具能力、预算、任务和规则载体，只切换现行文本与保留相同义务的职责优先文本。单独对照位置和重送，再单独测路由或 guard 的效果。每个版本覆盖首派、续接首回合、长上下文、同时到达的门禁和逾期待办，以及证据投递失败。先核对首次实际动作，再看后续遵循与交付质量。

分母用能做出相应选择的事件数，记录角色误办、越权尝试和实际越权、错误升级、错误办结、门禁误签与漏签、决策耗时和全链 token。另记有效规则版本首次抵达、回执、压缩状态和每次判定的覆盖率。只汇报有观测依据的发生率。十五行与 150k 重送阈值可分别比较，允许按角色与运行时报告结果。这样才能判断开篇职责是否改变行为、改变持续多久，以及关键约束挪出正文后的风险。 [遵循研究的验证口径](2026-11-28-skill-adherence-deep.md) · [身份与流程遵从](2026-11-27-agent-identity-adherence.md)

### 供多方讨论的七个问题

1. Super 的五项保留权能否覆盖首派、灾难接管和外发？哪几种例外可由用户预授权，哪几种须逐案裁决？
2. Super 的 24 小时低耗目标按每位 Auditor、活跃项目中位数，还是按全链每合格交付衡量？紧急发布日和零活动项目怎样入统计？
3. Leader 可直接决定哪些卡面变更？Auditor 对预算内调整、易回滚改动与涉及验收的例外分别有多大裁决权？谁签利益冲突的门禁？
4. 已知的红线和发布事项是否应直接投 Super？分类依据缺失、Auditor 自己逾期、投递回执不可信时，谁是接收人和哪一项待办仍应保持打开？
5. 角色短核心中，哪几条必须随版本重发？同义务短版在首派、续接和压缩后需要达到怎样的行为改善，才值得采用十五行预算？
6. 什么时候新增一个 reviewer、doc Worker 或二次复核有可量化价值？哪些串行低风险事项留在现任负责人手里更省？raft 的比较基线能否从既有账单和交付恢复？
7. R50 的 PASS、push、升级预检失败与升级后回滚分别需要什么证据和授权？候选漂移、旧回执和按 release 的常设授权过期时，哪一步停住以及由谁继续？
