# Cell 间订阅额度协调

**2026-11-29 · CELL-QUOTA-R1 · C 级调研**

当 Mac 上的 Cell A 用尽某 CLI 的订阅额度，而 Linux 上的 Cell B1 还有独立、获准使用的额度时，优先把**任务续作权**交给 B1，在 B1 的原生登录环境执行。Mac 操作员可远程查看 B1 的执行。任务必须留在 Mac、目标额度归属不明或授权不匹配时，进入等待队列。两个 cell 若实际计入同一个已耗尽的账号或工作区额度，迁移、换设备和代理都无法恢复该额度。

C45 保持 cell 拓扑未决。C12/C15 只记录历史讨论。一台机器可承载一个或多个 cell，cell 可用原生进程隔离、容器或 VM。本文用 Mac A 与同一 Linux 主机上的 B1/B2 作例子，按任务能力、登录边界和主机故障域分别判断。C52 只批准三项 Codex 手动原语，旧策略稿中的自动轮换、选号顺序和自动用卡仍待裁决。

**证据版本**

| 来源 | 固定版本与取证范围 |
| --- | --- |
| Loom 派工基线 | `research/agy-usage-stale` 起点 `a4662f678ce2b049a5e26a6baaa1abc92a91318a`。裁决账本 SHA-256 `4d359b7a6b5513d219cdb416dc0704e2a5e2c35ba634fa61f3af4fe86b0c4366` 与派工一致。 |
| Loom `main` | `9ff30554a97df2af6ea6000cbea65632ee08859d`。下文的 Loom 研究、原语源码及验收证据均按此快照读取。 |
| Magpie（M） | 本地只读镜像 `yetone/magpie`，`v0.1.4971`，`3b7a657e73025373ab5d6e85a2ea4a6fbc178458`。 |
| cc-switch（C） | 本地只读镜像 `farion1231/cc-switch`，`src-tauri/Cargo.toml` 版本 `4.0.43`，`3a400d533c06d0de9f53e1104e810ab4c26d58a3`。 |
| Codex 与 agy | Codex `rust-v0.172.0`（`3d86e43b075adeba2193ec5c22ac92f55afd82e6`），另注明安装标识的历史源码 `7c7b4861d88960f7e3bd5b7f30f8351be666dd84`。agy `1.5.18` 的登录存储观察来自 Loom 既有报告。 |
| 外部标准、产品文档及条款 | Git 参考版本 `2.52.0`。OAuth 安全依据 RFC 9700（2025-01）。在线文档以 `2026-11-29` 查阅快照及文中列出的生效日期为准。 |

参考仓只作为被动数据。结论来自静态源码、既有取证及公开原始资料。延迟是相对估计。原语实现证据与真实双账号、真实跨主机部署的验证状态分别列明。

## ① 成型方案与理论技术对比

| 方案 | 可行性、成本和边界 | 可核实的先例 |
| --- | --- | --- |
| **任务迁移／派往健康 cell** | 高。新任务可直接派往已就绪的 cell。在途任务在明确边界交接基线 SHA、已提交变更、审核过的 diff 和续作摘要。目标在其独立 clone 建 worktree，使用本地已授权的 CLI。远程代理只传控制、显示和获准的任务数据。人工交接成本低至中，跨主机自动派单需认证、任务归属和制品传输。 | Git bundle 传输已提交对象和引用，worktree 组织目标工作区。GitHub Actions 可按 OS、架构和 runner 组派工。Claude Remote Control 则演示远程交互、执行仍留在原运行环境。Loom `docs/research/2026-11-27-cell-isolation.md` 与 `2026-11-27-cell-substrate-pk.md` 提供隔离底座选项，`daemon/worker-handoff.mjs` 已有项目内交接记录。 [Git bundle](https://git-scm.com/docs/git-bundle) · [Git worktree 2.52.0](https://git-scm.com/docs/git-worktree/2.52.0) · [Runner 标签](https://docs.github.com/en/actions/how-tos/manage-runners/self-hosted-runners/use-in-a-workflow) · [Claude 会话运行位置](https://code.claude.com/docs/en/how-claude-code-works) |
| **模型请求代理／网关** | 有条件可行，复杂度高。cell 以自己的网关身份调用，网关通过获准的上游身份出站并持有该授权。可在保留本地 worktree 时切换有资格的上游。需要证明同产品、模型及协议兼容，尤其是 Responses/SSE/WS、工具事件、账号级状态、计费和日志边界。上游身份改变时须处置会话亲和性。 | M `internal/gateway/{responses.go,affinity.go,cap_careful.go,fallback.go}` 有响应转发、会话亲和、额度新鲜度复查及候选回退。C `src-tauri/src/proxy/provider_router.rs:24–26,77–116` 的队列和熔断支持供应商故障转移，但所选 Codex Official 路由保持单一，请求带原生授权时排除跨卡重试。两者都只能证明各自实现。 |
| **全局账号池＋独占租约** | 理论可行，复杂度最高。每份可轮换登录只有一个活跃写入者。跨 cell 转移前源端排空并交还最新世代，再建立目标端的唯一所有权。broker 必须能证明旧进程已失去写入和续期能力，网络分区或归还不明时冻结该账号。跨主机复制既有登录授权需单独取得支持和批准。 | M `internal/provider/logins.go:1453,1504` 为本地串行存档和换入，`codex_daemon.go` 把受管 daemon 陈旧状态与空闲重启分开。C `src-tauri/src/proxy/providers/codex_oauth_auth.rs:819,1152,1237,1907,2145` 有本地世代校验、刷新锁与拒绝分类。Loom `docs/research/2026-11-27-codex-account-hotswitch.md` 记录陈旧副本与刷新冲突。三者均缺少跨主机独占租约的证据。 |
| **集中出口／按账号固定出口** | 可作网络控制，复杂度中至高。显式映射登录域和授权出口，出口异常暂停相关流量，按认证、模型请求和子进程分别验证覆盖。原生客户端持证并维持到供应商的 TLS，出口只转运，集中部署会扩大出口故障的影响范围。A 与 B 同一公网 IP 仍可有多个登录和设备身份。 | M `internal/provider/proxy.go:82–103` 支持账号代理及订阅／全局回落，`internal/egress/egress.go` 有出口观测。Loom `docs/research/2026-11-27-claude-egress-guarantee.md` 比较 Mac 进程沙箱与 Linux 网络隔离，并指出代理环境变量存在覆盖缺口。Claude 的既有 CCP 入口约束适用于两种部署。 [Claude 企业网络配置](https://code.claude.com/docs/en/network-config) |
| **等待／混合基线** | 高。单 cell 将任务停在可恢复位置，按实际受限窗口展示恢复时间。混合模式允许可移植任务人工交接，环境绑定的任务留在原位。等待的编排成本最低，吞吐受恢复窗口限制。 | Loom `docs/research/2026-11-27-account-usage-protocol.md` 的观测来源、新鲜度和实时故障优先规则可复用。OpenAI 给出等待重置、变更套餐或使用符合条件的额度等原生途径。 [OpenAI 用量限制说明](https://help.openai.com/en/articles/20001625-understanding-chatgpt-and-codex-usage-limits) |

Magpie 的本地登录切换与网关转发是两条路径。普通写入 `auth.json` 后已启动的客户端可能保留原登录。Desktop app 有空闲时后端重启机制，CLI managed daemon 有手动重启及无附着会话时的追赶路径。cc-switch 的本地锁和旧世代拒绝可借鉴到写入者交接。两者均未给出 Mac 与 Linux 之间的原线程迁移保证。M `internal/provider/{logins.go,codex_app_server.go,codex_daemon.go}`、C `src-tauri/src/proxy/providers/codex_oauth_auth.rs`，以及 Loom `main` 的 `docs/research/2026-11-27-magpie-ccswitch-codex.md`、`2026-11-28-magpie-to-loom-port-map.md`。

## ② 设备指纹、出口 IP、遥测与条款风险

**Mac 有必要登录 Linux 那份 Codex 账号吗？** B1 原地执行时，Mac 只需连接 B1 的受权任务会话。若工作确实绑定 Mac，账号所有人可评估在 Mac 用官方流程重新登录。OpenAI 明确允许同一所有人使用多设备，额度仍按实际账号、套餐和工作区规则结算。复制 Linux 的登录文件会额外引入令牌世代、存储后端和身份边界问题。Linux 上容器共用主机时也要逐一确认登录归属、凭据卷与出站权限。 [OpenAI 账号共享政策](https://help.openai.com/en/articles/10471989-openai-account-sharing-policy) · [Codex 套餐与用量](https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan)

| 方案 | OS／设备／Keychain | 出口 IP | 轮换令牌与复用 | 供应商可见性（推断）与条款风险 |
| --- | --- | --- | --- | --- |
| 任务迁移 | 源与目标各有原生 CLI、安装标识及凭据存储。B1 的模型请求体现 B1 环境。 | 随目标登录的既有出口。B1/B2 可共享 NAT。 | 无任务引入的令牌副本。两 cell 若共享登录存储，既有写入冲突仍存在。 | Codex、Claude、agy 都能按各自登录及请求关联用量。原生路径的新增凭据风险较低。跨所有人、工作区或反复将同类请求切号以规避限额仍有风险。 |
| 模型网关 | 网关掌控上游客户端及凭据。原生客户端的认证、遥测或组件请求可能另行出站。 | 模型请求通常显示网关出口。登录等其他链路视实现而定。 | 一个持证网关可减少本地副本。网关副本、原生客户端与后台探针若复用同一 grant，风险上升。 | Codex 可关联账号、会话及接收到的客户端标识。Claude 消费订阅凭据中转受限，agy 第三方 OAuth 访问明文有停权风险。正式 API 或供应商已批准的通道须按各自独立协议评估。 |
| 账号池＋租约 | B1 的授权启用到 A 后，OS、UA、安装标识、存储后端可能变化。Mac Keychain 状态与 Linux 文件／Secret Service 生命周期不同。 | 随目标 cell 变化，除非另有受控出口。 | 旧持有人仍活着、归还丢失或磁盘回滚时风险最高。单活约束依赖可验证的旧持有者退出和最新世代交接。 | Codex 有明确复用错误及多设备信号。Claude、agy 的具体轮换与风控阈值未知。跨所有人共享、由中介持证或刻意规避套餐限制风险高。 |
| 固定出口 | 客户端 OS、架构、UA、安装和登录存储照常变化。 | 仅覆盖实际经该代理的链路。NAT、VPN 和代理故障可改变出口。 | 对同一授权的并行续期没有约束，需要独立的写入者控制。 | 三家仍可关联账号及收到的请求元数据。获准用于网络治理时风险取决于计划、区域和出口规则。用固定 IP 掩盖设备变化或绕过地理／访问限制风险高。 |
| 等待／混合 | 等待留在原环境。人工交接部分沿用任务迁移边界。 | 等待保留既有路径。 | 等待期间仍由原生客户端管理续期。 | 三家仍可记录正常会话与恢复。自然重置路线的额外条款风险最低，混合的交接部分仍需核对目标授权。 |

- **Codex** 在 `0.172.0` 的请求源码有 `x-codex-installation-id`、回合元数据及路由状态，默认 HTTP 客户端也构造带版本、OS 和架构信息的 `User-Agent`。历史安装标识实现把随机 UUID 放在 `CODEX_HOME`，应与硬件序列号区分。OpenAI 隐私政策列出设备信息与 IP 等数据。源码和政策无法推断具体风控权重、硬件取值或处置阈值。该版本会将 `refresh_token_reused` 分类为 `Exhausted`。停用该可疑授权并核对状态，避免继续提交旧世代。 [安装标识历史源码](https://raw.githubusercontent.com/openai/codex/7c7b4861d88960f7e3bd5b7f30f8351be666dd84/codex-rs/core/src/installation_id.rs) · [请求源码](https://raw.githubusercontent.com/openai/codex/3d86e43b075adeba2193ec5c22ac92f55afd82e6/codex-rs/core/src/client.rs) · [UA 源码](https://raw.githubusercontent.com/openai/codex/3d86e43b075adeba2193ec5c22ac92f55afd82e6/codex-rs/login/src/auth/default_client.rs) · [认证源码](https://raw.githubusercontent.com/openai/codex/3d86e43b075adeba2193ec5c22ac92f55afd82e6/codex-rs/login/src/auth/manager.rs) · [OpenAI 隐私政策](https://openai.com/policies/row-privacy-policy/)
- **Claude Code** 官方 OTEL 导出契约包含客户端版本、OS、架构，主机名与 ID 默认关闭。该契约描述配置的监控出口，无法推出 Anthropic 服务端接收的完整字段。Keychain 是本地可达性与续期边界，上传 Keychain 或硬件识别字段未获证实。实际操作限 CCP，现阶段只观测账号与额度。官方支持的 API 网关与替用户中转消费订阅 OAuth 受不同规则约束。 [Claude 监控](https://code.claude.com/docs/en/monitoring-usage#service-information) · [数据使用](https://code.claude.com/docs/en/data-usage) · [Claude Code 合规](https://code.claude.com/docs/en/legal-and-compliance)
- **agy** 的 `1.5.18` 既有证据区分 macOS 解锁 Keychain 和文件后备。Linux 还受 HOME、卷、Secret Service 可达性及远程启动环境影响。旧 statusline 或 `/usage` 的 0% 可能来自错账号，需根据身份、认证世代与采样时间判定。Google 表明关掉 Telemetry 后仍可为服务与安全处理数据，通用隐私政策列出设备、OS 和 IP 等数据。具体 agy UA、安装 ID、硬件信号和封禁阈值未知。个人订阅禁止以第三方工具访问 Antigravity，条款列举了第三方 OAuth 示例。按 Loom `docs/research/2026-11-29-goal6-agy-account-report.md` §本机换号分歧／Loom 额度与套餐决策评估原生登录和被动读取。 [Google 隐私政策（2026-10-16 生效）](https://policies.google.com/privacy) · [Antigravity 附加条款 §5–6](https://antigravity.google/terms) · [CLI statusline](https://antigravity.google/docs/cli/statusline/)

条款按账号所有人、计划、产品、区域和工作区确认。OpenAI 个人条款禁止共享账号凭据和规避速率限制。Anthropic 消费条款禁止把账号或凭据提供他人，Claude Code 的部署条款对开发者中转订阅有专门限制。Antigravity 企业路径由相应管理员所签条款约束。设备指纹差异和 IP 变化属于观测信号，不能单独预测封禁。工程上保留真实客户端身份、遵守供应商限额，并用账号、授权与运行环境的明确映射判断能否派工。 [OpenAI 个人条款（2026-01-01 生效）](https://openai.com/policies/row-terms-of-use/) · [OpenAI 欧洲条款（2026-01-16 更新）](https://openai.com/policies/terms-of-use/) · [Anthropic 消费条款（2025-10-08 生效）](https://www.anthropic.com/legal/consumer-terms) · [Antigravity 附加条款](https://antigravity.google/terms)

## ③ 高可用与不停机机制

先判断 A 的故障来自哪个账号／工作区、模型桶及窗口。以新鲜、匹配认证世代的观测和原生错误为准。若同时受多个窗口限制，等到所有阻塞窗口解除后才重派。认证过期、供应商故障、模型不匹配与本地网络故障分别排查。B1 的容量只有在账号有权处理此任务、模型与工作区匹配、运行环境可用时才可计入。B2 和 B1 同宿主可分担额度与负载，不能抵御该宿主宕机。

| 操作 | 相对恢复时间 | 在途回合、工作区与故障模式 |
| --- | --- | --- |
| **迁任务至 B1** | 新任务为派单加启动开销。续作付出排空、传输、准备和恢复时间。目标已有 checkout 与工具链时较短。 | A 停接新回合。已发回合正常结束或确认中断，先核对已执行工具与外部副作用。以冻结的 SHA 和制品清单建立 B1 工作区，目标确认接手后才恢复写入。若 Mac 专属能力是硬约束，Linux 仅接可独立验收的子任务。网络中断、补丁冲突或恢复 ACL 不明时保持单方所有权。 |
| **迁账号至 A** | 排空 B1 的受影响登录写入者和 A 的在途回合，加归还、目标激活、重载与身份验证。相对更长，跨机用官方登录还可能需用户交互。 | A 的工作区与 OS 能力继续可用。B1 使用该账号的工作会一并受影响。同一 `auth.json` 刷新世代在两个位置活跃、源端崩溃、租约过期但旧客户端仍在线，都可令两个 cell 一起失去可用性。不能确认授权撤回或最新世代时暂停。 |
| **网关改路** | 对已批准且预热的上游，新回合通常只付出选路及建连时间。协议状态不兼容时需显式重启回合或会话。 | 文件、PTY 和工具仍在 A。仅在确认尚未提交或上游明确拒绝且没有副作用时重派该请求。上游已接收、已产生输出／工具事件或结果不明时，先对账。跨账号 `previous_response_id`、工具调用 ID、缓存／亲和性及模型能力可能失效。网关故障可波及多 cell，超时也可能留下未知结果与用量。 [Codex 客户端回合连接与授权边界](https://raw.githubusercontent.com/openai/codex/3d86e43b075adeba2193ec5c22ac92f55afd82e6/codex-rs/core/src/client.rs) |
| **等待** | 约为最晚受阻窗口的剩余时间加重新确认时间。没有可信 `resetsAt` 时显示未知。 | 原环境和上下文可保留。已知副作用要先记入任务，重启后从已确认边界继续。机器损坏时依赖提前保存在获准位置的检查点。到时遇见新的限额或登录失效应继续分类处理。 |

**交接应当能够验收。** 源 cell 记录任务 ID、执行世代、回合边界、基线 SHA、分支、工作区差异和允许携带的未跟踪文件。bundle 只能携带已提交内容，其余变更按清单单独打包。摘要附任务约束、待做动作、已执行命令及不可重复的副作用。目标复核接收摘要、路径映射、依赖与权限，创建独立工作树并回执。两端通过任务世代控制唯一写入者，源端失联时按已核实检查点处理，结果不明的动作先对账。同一主机上的多个 cell 仍须限制共享 `.git` 和工作区写权限。 [Git bundle](https://git-scm.com/docs/git-bundle) · [Git worktree](https://git-scm.com/docs/git-worktree/2.52.0)

**原线程续接是条件能力。** 同机 C52 的重连依赖本地会话文件和 daemon 生命周期。跨机 `thread/resume` 还要满足目标上有兼容的会话历史、账号授权、路径及工具权限。默认用审核过的摘要开新线程，按项目授权再评估会话转移。登录存储、安装标识、Keychain、整棵 HOME 与原始会话文件不列入默认交接制品。macOS 特有构建、签名、GUI、自定义挂载及区分大小写行为须在目标明确验证。远程控制目标 cell 可以保留用户面板的连续性，计算和文件归属仍在目标侧。 [Codex App Server 协议](https://learn.chatgpt.com/docs/app-server) · [Claude 本机／云会话恢复](https://code.claude.com/docs/en/claude-code-on-the-web)

**租约的关键证据是旧写入者确已退出。** 设计评估应覆盖授权世代、旧节点停止回执、持久提交和不确定结果。控制面能禁止受管任务继续写，但 TTL 无法让分区中的原生 CLI 忘掉已持有的令牌。若无法在实际续期路径上约束旧持有人，自动跨主机接管就应停止。刷新响应已发出但持久写入未确认时也不能回退到陈旧副本。 [OAuth 安全最佳实践 RFC 9700 §4.14.2](https://www.rfc-editor.org/rfc/rfc9700.html#section-4.14.2)

## ④ 与 C52 三项 Codex 原语组合

Loom `main` 的 `tasks/CODEX-PRIMITIVES-1/RESULT.md` 记录实现、回归证据与待执行的双账号真机验证。C52 原语为本地操作员入口。现有 Codex 直查和重置依赖 `wham` 后端，调度器应消费 Loom 脱敏后的接口，并处理接口变化导致的未知。相同系统用户下未受沙箱约束的进程仍有其 OS 级文件权限。应用到真实跨主机环境之前仍需验证 TUI 与无头线程的连续性、额度归属和真实重置行为。

| 原语 | 现有行为和源码 | 与推荐架构的组合 |
| --- | --- | --- |
| **读账号信息** | `loom admin accounts` 展示打码账号、套餐、5 小时与周限用量／重置时间、重置卡数量、单卡 ID／到期日、来源和观测时间。显式读当前活跃专用登录，支持字段缺失原因与离位留档。受控直查只读且不刷新 OAuth。`daemon/accounts.mjs`、`daemon/account-refresh.mjs`、`lib/accounts/codex-direct-usage.mjs`。 | 人工交接时核对两端可用性。跨机控制面只接收脱敏后的容量、窗口、有效时间与来源，按认证世代隔离旧快照。过期、身份错配与不完整窗口只作未知。代理配额另经获准上游的用量接口取得。 |
| **手动切号并重载** | `loom admin accounts switch codex <account>` 指定本地账号。经认证的操作员触发，先等空闲，再停写入者、写回旧登录、原子替换 `auth.json`、清模型缓存、重启 app-server 并核验新身份。切换 journal 保留至验证完成。托管 TUI 不退出，无头原线程续接由现有实现与 fixture 支撑。`daemon/codex-manual-rpc.mjs`、`daemon/codex-hotswap.mjs`、`lib/accounts/codex-vault/index.mjs`。 | 作为 cell 内独立的手动维护动作。任务交接与远程派单均使用目标现有登录。若另选账号池，还需跨机授权与 broker，且本地热重载只能在旧写入者收回后承担最后的进程重载与身份校验。固定出口和网关都不能代替这一步。 |
| **指定卡重置** | `loom admin accounts codex reset-card consume` 预览，执行须显式传 `--card ID --confirm` 并验证活跃账号与卡仍匹配。先持久记录，再发一次提交。`pending` 或 `unknown` 阻断重发。调用与结果经认证、审计和脱敏。`daemon/codex-manual-rpc.mjs`、`lib/accounts/codex-reset-consume.mjs`、`lib/accounts/codex-resets-used.mjs`。 | 等待期间用户可在原登录域查看可用卡并明确指定一张。控制面只展示状态与结果，不持卡消费能力。重新观测到匹配账号和窗口的可用额度后再恢复派工。网关／账号池有自己的控制面时仍需保持确认和回执边界。 |

新增能力属于未来方案。人工交接需要规范化任务清单和目标接收回执。跨机派单还需要分离的主机与 cell 身份、匹配能力的注册、授权检查、容量预留、任务世代与幂等提交、持久状态和制品通道。账号池另外需要旧持有者退出证明及可恢复的世代归还机制。模型网关另外需要获准的每款 CLI／产品适配、协议和回合状态处理、租户隔离、审计与计费边界。固定出口需要网络执行层及故障回执。C52 没有授予这些编排器调用切号或用卡的权力。

## ⑤ 推荐方案与待用户决定的点

1. **近期采用人工任务交接＋按窗口等待。** 先派可移植的新任务到已有合格容量的 B1，运行中任务在可核对边界交接。Mac 专属任务或目标环境、授权、快照不足时留在 A，显示确切等待原因。账号留在现有登录域，C52 本地操作员可手动处理原语。部署面最小，重启线程或手工检查点会有恢复时间。
2. **中期采用按能力和授权派任务的跨机控制面，经批准后立项。** 控制面接收脱敏容量观测，按 provider、模型、工作区、OS／架构、权限和主机故障域筛掉不合格 cell，再对新任务及已检查点的任务做预留和移交。先验证 Mac A、同 Linux 宿主 B1/B2 和独立宿主失联，按授权选择部署拓扑。此方案可提高连续性，代价是可信控制面、数据传输、对账以及故障恢复的工程成本。只有另获批准且明确支持时才评估正式 API 网关或额外网络组件。Loom 的订阅轮换、自动选号和自动用卡继续默认关闭。

**实现前请用户明确选择**

| 决策 | 需要签定的边界 |
| --- | --- |
| **拓扑与能力** | 是否允许同机多 cell 和跨机执行，Mac 原生／Linux 原生／Linux 容器或 VM 的候选范围。指定哪些 OS、架构、硬件、工具链、网络或数据位置必须满足，哪些任务可拆成远程子任务。 |
| **账号归属与供应商授权** | 哪些所有人、计划、工作区、登录域和供应商准用于同一项目。B1/B2 的额度是否独立。若配额或许可无法核实，决定采用等待、计划内补充额度或供应商批准的独立 API 预算。跨主机账号转移、租约池、订阅代理各需要单独裁决。 |
| **调度和等待政策** | 仅人工、仅自动派新任务，或允许自动恢复已达检查点的任务。批准 freshness、容量预留、5 小时／周窗口资格、排队优先级、等待与迁移阈值，明确无同模型候选时的行为。C51 的周限重置排序需单独决定。 |
| **交接权限与制品** | 哪些项目和主机可互传源码、diff、工作摘要或会话历史，谁可发起、接收和查看，保留多久。确认单一写入权、失联、正在执行或副作用不明时的恢复责任。 |
| **网络与人工用卡** | 是否必须按账号固定出口、授权地点与故障时是否停派，Claude 一律经 CCP。决定谁可触发本地切号、是否允许使用重置卡、指定卡的确认人及异常回执处理。按 C52 排定真机验证的账号与时间。 |

可用性验收建议以具体故障场景定稿。A 耗尽、B1 同模型有授权额度时只续作一次。B1/B2 实为同一额度时进入等待。Mac 专属卡在 Linux 上不启动。接管回执丢失和目标宿主失联时保持唯一写入者，已提交副作用仍可核对。凭据与会话制品的授权边界可从审计记录追溯。恢复时间按排空、传输、启动和首次有效回合分段记录，现场数据用来确定目标时间。
