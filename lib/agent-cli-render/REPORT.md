独立的 agent-cli-render 已实现单源帮助、参数诊断、skill 索引和双流渲染，23 项模块测试在全新离线副本通过，Loom 组装留待后续卡。

## 基线与交付

- 卡片 `MODULE-CLI-RENDER-1`。受管首检在 `/Users/sun/Code/loom-pilot-cell` 执行 `"$LOOM_BIN" card check`，退出 0，回执 `firstReportCheck.status=verified`、`source=worker`、`mismatches=[]`、`at=1796134458000`。分支 `pilot-cell`，基线 `304a5c000b9573f280a25b02f4398cbe057d6fc0`，WIP `+725/-0`。卡面旧账本摘要 `46ce759ab3604b8f578f3602c657c2866edd83d18005b37566331a00168f7e53`，首检与收尾读取得到的生效摘要为 `54f2e224f14d37e6cef3642e03ba7e21156375f954103033094118848f41d5cc`。以首检回执和 R79/C65 专项条件办理。
- 参考源仅通过项目笔记与固定 Git 对象读取。CLI 固定 SHA 为 `2ca40899ec5c471f890d75d206f299714495afe2`。审查报告 SHA-256 为 `f3c2256a1a82e28986b750fc642d476d3b3f03eb3f133776dbfa2adea73a4c72`。命令源及宽度数据 SHA-256 分别为 `aae34e2c7093e96ebdffbf51432ed46da644c12f83b2aee66edc3724906b84c9` 与 `44f2abab168a64043dbd9355eebd55bd9513d6fdf0c9acf3b00fc118144cc933`。
- 主工作树 `git status --short` 为空。核对时 main 为 `bd47bb55e4eb3f6b370b7dfa6f48e3f0eba19ddc`，`git merge-base --is-ancestor 2ca40899 main` 退出 0。固定版之后 `cli/status-layout.mjs` 无差异。主线的 `cli/loom.mjs`、`cli/surface.mjs`、`cli/status*.mjs`、`cli/state.mjs`、`cli/memory.mjs`、`cli/project.mjs` 和 `lib/role-skill.mjs` 已有后续改动，且新增 launch 相关文件。下表仍使用审查 SHA 的行号，组装时需定位到合入候选。pilot-cell 首检前后均只报既有的两项未跟踪路径。
- 交付目录为 `/Users/sun/Code/exp-relay/agent-cli-render`。使用 `shasum -a 256 -c MANIFEST.sha256` 核文件内容，使用 `shasum -a 256 MANIFEST.sha256` 核卡回执提供的清单摘要。清单排除自身，摘要随原卡回执记录。

## 接口

| 导出 | 用途 |
| --- | --- |
| `validateManifest`、`loadManifest` | 校验声明、关系与别名环，输出独立的冻结清单 |
| `parseInvocation` | 规范路径、参数重写、帮助早退、路由范围内校验和诊断 |
| `renderHelp`、`renderSkillIndex` | 生成角色可见的分节帮助及按需 Markdown 索引 |
| `renderOutput` | 返回 stdout、stderr、退出码。显式 JSON 只接收原生产者的单文档字符串或 Buffer |
| `renderList`、`displayWidth`、`wrapText` | 生成按显示列数处理的人读文本和窄屏字段列表 |
| `loomManifest` | 子路径导出。114 个规范条目含根与分组，91 个声明别名 |

通过调用参数注入显示角色与 stdout/stderr 的宽度、TTY 和配色条件。核心库无持久化、时钟、环境、TTY 或进程依赖。运行时授权、数据和原 JSON 生产者由组装方提供。Node 内置 `util.parseArgs` 和 `util.styleText`，第三方包依赖为零。 [README.md](README.md)

## 旧代码来源与对照

| 固定源位置 | 本模块实现 | 抽取范围 |
| --- | --- | --- |
| `cli/status-layout.mjs:1–7,11–36,65–96`，blob `f88b81a7d9956f07d4e62451ce022c4bd01fb82e` | `src/width.mjs` | 复用去 ANSI、单词及字形分段、超长 token 分级折行。沿用原文件所载 pi-tui v0.73.1 MIT 许可。 |
| `cli/status-layout.mjs:2–4` 的既有 `string-width@8.2.2` | `src/width.mjs`、`src/east-asian-width.mjs` | 内置 ANSI 剥离、Unicode 15.1 宽字符区间与 emoji 字形属性提供同一折行接口。运行时无需导入旧包。真实样本的最大行宽和超宽数与审查测量相符。Unicode 更新后某些字形在不同终端的列宽仍可能不同。 |
| `cli/surface.mjs:9–60,75–207`，blob `729128e749d75364154e33c531555b7eab0f6710` | `src/loom-manifest.mjs` | 从审查命令台账与固定源码转录命令拼写、角色范围和路由元数据。注入式授权保留在组装边缘。 |

[第三方许可与 Unicode 数据来源](THIRD-PARTY-NOTICES.md)

## Loom 迁移映射与组装调用点

审查台账 302 行全部对账。已入清单 168 条，兼容别名 89 条，内部入口 27 条，暂留原适配器 18 条。顶层 61 条公开用法、29 条兼容展示项以及 212 条额外行已分别标记。暂留行逐条给出目标或原因，主要包括旧 spawn 多态启动、位置和选项互换、旧通知回执与未支持的 Claude 账号切换。 [逐行迁移表](README.md#loom-迁移映射)

| Loom 固定 SHA 调用点 | 组装时的替换或连接 |
| --- | --- |
| `cli/surface.mjs:9–60,75–207,226–251` | 以 `loomManifest` 替换手工公开入口、别名和全局近似选项表。通过 `parseInvocation` 接规范路径和错误元数据，按映射表保留特例分支。 |
| `cli/loom.mjs:26–167,289–307,415–465` | 将帮助分支、通用选项 spec、alias 警告和错误出口接至 `parseInvocation` 与 `renderOutput`。显式 JSON 使用原序列化和退出约定，包含可能出现的 `freshCommand` 字段。 |
| `cli/loom.mjs:315–409,663–728,820–959` | to-do、卡证据、gate/rule、state/status 的成功 DTO 分派到文本、列表或原 JSON。分页、证据路径、日期和状态转换仍由业务层处理。 |
| `cli/control.mjs:22–25,74–123`，`cli/send.mjs:10–12,33–56`，`cli/memory.mjs:4–53`，`cli/senior-tool.mjs:8–34`，`cli/upgrade.mjs:13–35` | 逐族删重复帮助/选项定义并接清单。业务约束、服务操作、会话启动和退出码保留在各 handler。 |
| `cli/status-layout.mjs:1–109`，`cli/status-summary.mjs:212–237`，`cli/status.mjs:394–420,521–535` | 照宽度对照将普通 CLI 视图接 `displayWidth`、`wrapText` 与 `renderList`。TUI 图元、事件与寿命继续由原 TUI 渲染。 |
| `cli/accounts.mjs:61–97,108–158,161–239`，`lib/agent-accounts/cli/accounts.mjs:128–144`，`cli/state.mjs:55–81` | 在现有脱敏、状态投影后构造人读字段。机器 DTO 沿原生产者。 |
| `cli/status-tui.mjs:74–78,234–248`，`lint/project.mjs:185–219`，`handover/cli.mjs:23–51` | 检查 pager 对人读行的消费，lint 接规范路径/别名元数据，交接继续按显式 JSON 读取 send 回执。 |
| `lib/role-skill.mjs:14–45`，`skills/loom/SKILL.md` 及角色/引用笔记 | 增加按需 `renderSkillIndex` 读取路径。运行时 core、模块预算、注入编号和回执处理保留在原调用方。 |
| `daemon/socket-auth.mjs:143–188`，`daemon/sessions.mjs:849–860`，`daemon/supervisor.mjs:2318` | 核对组装后的角色来源、鉴权和注入边界。 |

尚留原适配器的能力包括路径数据驱动的兼容分流、业务授权与 RPC、环境/项目选择、真实账号生命周期、交接、发布和 TUI 交互。这些需要服务或更晚的组装候选。原默认裸 JSON 的脚本消费者须先迁移到显式 `--json`。当前保留每个旧 JSON 生产者与别名 DTO 的接口边界，真实 handler 串接和全命令端到端等价留待组装验证。

## 回放证据

夹具为审查收录的 17 份双流原文。各 `source` 和 `sha256` 指原 `raw/*.txt` 的相对路径和完整文件摘要。筛选后移除执行头。部分包含合成项目的旧 JSON，将采样目录与衍生项目 ID 改为 `/example/project` 与 `example-project`，在对应条目标记 `normalized`。错误 JSON 黄金件 `error-root-xxx-json` 保持完整 stdout 字节。相关内容先筛查形态，再写入夹具。 [夹具与来源哈希](test/fixtures/audit.json) · [快照](test/replay.test.mjs.snapshot)

| 审查问题类别 | 修前原件 | 修后断言 |
| --- | --- | --- |
| 不换行或堆叠 | `variant-send-advanced`、`error-root-xxx` | 高级选项逐项折行，错误分块且进入 stderr |
| 缺分节 | `tty-40-root` | Usage、Commands、Options、Examples |
| 宽度不适配 | `tty-40-root`、`tty-40-todos` | 旧最大行宽及超宽数对照，窄屏保留完整待办主题 |
| 人读与 JSON 混杂 | `human-state`、`error-root-xxx-json`、`json-tty-legacy-ls` | 默认人读、显式 JSON 原字节与空 stderr，包括旧兼容警告场景 |
| 错误提示未给正确用法 | `error-root-xxx`、`error-root-typo`、`error-root-subcommand`、`error-status-json-option`、`error-card-show-missing`、`error-status-view-section`、`error-gate-pack-round` | 禁止把 `xxx` 猜成 `up`，精确作用域近邻，给当前路由用法和最小示例 |
| skill 文本结构 | `skill-topic-card` | 可选角色和主题索引，无旧角色术语、注入编号或模块标记 |
| 其他 | `role-worker-all`、`variant-help-verb-nonexistent` | 统一三种高级帮助拼写；未知主题给错误；高级帮助保留角色过滤 |
| 旧术语 | 审查计数 0 | 对生成索引做禁匹配断言 |

## 测试与旧测试映射

Node 25.9.0、npm 11.12.1。模块目录和新建副本分别运行 `npm test`，各退出 0，23 通过、0 失败、0 跳过。环境经 `env -i` 设置，使用卡内临时 HOME/cache 与两份空 npm 配置，并设 `npm_config_offline=true npm_config_audit=false npm_config_fund=false`。副本内另外运行 `node --permission --allow-fs-read=. --test-isolation=none --test`，没有为 Node 开启网络、子进程或写权限，退出 0，23 通过。宽度回放含 40/60/80/120 列、非 TTY 和 TTY `NO_COLOR`，所有人读快照逐行断言显示宽度。独立测试覆盖 `TERM=dumb`、CJK、emoji、组合字形、ANSI 与长路径。静态测试验证源码和测试引用限于内置模块与包内路径。 [模块日志](evidence/npm-test.log) · [副本和受限运行日志](evidence/npm-test-copy.log)

| 固定版专项旧断言 | 对应验证 |
| --- | --- |
| `cli/status-tui.test.mjs:60–68` 的三条 wrap 断言 | `layout wraps by word, measures CJK, and preserves whole emoji` 保留三个原输入及预期，并增加组合字形和不同列宽。该旧用例的 truncate/meter 断言属于 TUI 图元。 |
| `cli/status-tui.test.mjs:70–80` 的 `NO_COLOR`、`TERM=dumb` | `independent stdout and stderr terminal settings honor NO_COLOR and TERM=dumb` 检查两个流的实际 ANSI 输出。palette 对照和 changedLines 留在 TUI。 |
| `cli/consolidate.test.mjs:327–374` 的角色帮助、扩展选项和错误用法 | `visibility scopes presentation…`、`audit fix for all-help spellings…`、`audit fix for misleading command…`。旧高级帮助扩大角色可见范围，新断言要求视图保留角色范围。旧裸错误 JSON 断言由显式 JSON 原字节与人读 stderr 双断言替代。 |
| `cli/consolidate.test.mjs:421–459,558–587` 的列表、状态和别名回执 | 对应六组 `audit replay at …`、`audit fix for implicit JSON and cross-stream alias warning`。分页、托管别名审计与 send RPC 留在主仓专项。 |
| `cli/loom.test.mjs`、`cli/account-status.test.mjs`、`cli/schedule-status.test.mjs` 的数据/业务和 TUI 交互用例 | 无抽取的产品入口。读真实工作区、RPC、daemon 或会话的断言由原套件保留，宽度及通道行为由回放覆盖。 |

最早的 RED 在模块目录运行 `npm_config_offline=true npm test`，10 项中 3 项失败，分别定位到别名帮助被注入参数干扰、live 误接受 JSON、静态检查匹配普通文本。该诊断命令继承启动环境，未隔离 npm 配置及缓存。随后在隔离 HOME 与空配置下修正并 GREEN。第一次回放的待办主题断言错误要求一行内含末尾短语，修为把折行连接后逐字核对完整主题，同时保留每行宽度限制。随后用单项 `node --permission --allow-fs-read=. --test-isolation=none --test --test-name-pattern="option conditions" test/core.test.mjs` 的 RED 复现 live 下误建议 JSON，修为按已选选项和清单条件过滤候选，单项和全量模块测试均 GREEN。

## 凭据、外联与边界检查

JWT、密钥前缀、Bearer、完整邮箱、私钥块的形态扫描均为 0 命中。源码和测试的外联/外部进程扫描为 0。运行的业务相关命令仅为获准的受管首检，回放使用随包夹具。在模块目录执行 `python3 -B evidence/scan.py`，退出 0。扫描范围及表达式随日志存档。 [扫描记录](evidence/scans.log) · [扫描命令源码](evidence/scan.py)
