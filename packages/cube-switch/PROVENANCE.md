# CUBE-SWITCH-1 文件来源

| 文件 | 来源及调整 |
| --- | --- |
| `src/handoff-budget.ts` | 从 T3 Code 固定提交复制预算、归属渲染及 `selectHistory`。以本包最小类型替换 T3 合约，省略依赖其线程及模型服务的部分。省略 ID 改按 JSON 字节宽度预留，并加入纯文本上限，供托管 PTY 同时按粘贴字节预算选取。 [上游源码](https://github.com/pingdotgg/t3code/blob/caadd9d34fae185693823b1ae7ad28737b9a855c/packages/provider-core/src/server/handoffBudget.ts) |
| `test/handoff-budget.test.ts` | 从同一提交移植 7 个边界用例。测试框架替换为 `node:test`，历史来源用 Cube 覆盖文本，保留计量与边界断言。 [上游测试](https://github.com/pingdotgg/t3code/blob/caadd9d34fae185693823b1ae7ad28737b9a855c/apps/server/src/orchestration-v2/ContextHandoffBudget.test.ts) |
| `src/index.ts`、`src/history.ts` | 追加 80 批准的生产胶水，上限 230 行。按 Cube 既有口径，两文件共 197 行，排除导入、类型、空行、注释和独立括号。复用 OAR 0.143.0 的 Session、会话及任务投影，并经 Cube 返回的公开 TUI 方法走既有 holder 回执。 |
| `test/switch.test.ts`、Cube 的切换联跑 | 用 OAR kernel 产生记录夹具。Cube 联跑沿用既有模拟 app-server、模拟 TUI 和本地测试 holder。 |

T3 版权声明和 MIT 全文保留于两个移植文件的头部及 [LICENSE](LICENSE)。

空目标段保留交接种子、显式标记省略的做法参考 Paseo v0.19.0。实现使用 Cube 自己的段记录和 T3 历史选择。 [Paseo 交接文本](https://github.com/getpaseo/paseo/blob/8c2c5d510379de557721022f5af3c38e27960498/packages/server/src/server/agent/provider-switch/handoff-context.ts) · [Paseo 首投](https://github.com/getpaseo/paseo/blob/8c2c5d510379de557721022f5af3c38e27960498/packages/server/src/server/agent/provider-switch-turn.ts)

Orca 跟进脚本按出处里的 Orca 提交识别比较范围。本包的 T3 复制件以上表为准。
