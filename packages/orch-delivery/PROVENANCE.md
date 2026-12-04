# Cube 邮箱通道来源

Orca 固定提交 `665ee162a15a52f8238d81194b4689cdb9895ab6`。MIT 许可和版权见 [ORCA-LICENSE](./ORCA-LICENSE)。Orca 预约、邮箱和事件的源码记录位于 [orch-core](../orch-core/PROVENANCE.md)。

| 文件 | 分类 | 来源及实施边界 |
| --- | --- | --- |
| `channel.mjs` | 裁剪、胶水 | 沿用本仓库 `e4027690` 的 Cube 通道和 Hist 对账。结构化会话从 OAR `final_answer` 读正文，TUI 使用原生转录选定的最终答复。明确零写可重排，按旧 `openId` 接收可归属的迟证据。 |
| `contract.ts` | 胶水 | 保留 Cube 会话、证据坐标和协议类型，用 orch-core 的发送预约类型。 |
| `index.mjs` | 胶水 | 将 Cube 会话发送、Hist 订阅及 PTY `inputStatus` 组合成 Orca 的发送端口。 |
| `index.d.mts` | 胶水 | 声明发送端口入口。 |
| `ORCA-LICENSE` | 原样 | Orca `LICENSE`。 |
| `test/delivery.test.ts` | 胶水 | 延续本仓库的真实 Hist、SIGKILL 和 MockPtyHost 夹具，按 Orca 邮箱阶段验证重放、换代和回执。 |
| `test/scripted.ts` | 胶水 | 沿用 OAR 测试夹具记录写入和生成根回合证据。 |
| `package.json` | 胶水 | 声明 Cube、OAR 和 orch-core 的公开依赖。 |
| `package-lock.json` | 生成 | npm 锁定依赖。 |
| `tsconfig.json` | 胶水 | Cube 严格类型检查设置。 |
| `PROVENANCE.md` | 胶水 | 固定来源与逐文件记录。 |

## PILOT-FIX-1 清稿回执胶水

`channel.mjs` 将全写 paste、Enter 零写并已核验清稿的结果接到既有发送失败结算。 [逐项胶水统计](../../scripts/pilot/PROVENANCE.md)

## APP-P2-CUBE 队首停滞

全写 paste、Enter 零写且清稿未确认时，通道从直接回执或 Hist 重放恢复停滞原因。orch-core 沿用冻结预约及事务 outbox，以收件地址和队首尝试发出 `mail.stalled`，由既有 OA 故障源升级。未对账的停滞预约阻止向该会话登记下一次投递。完成对账或处置预约后，队列可继续。审批准入拒绝走已证实零写的可重排路径。 [审批事实及胶水统计](../tui-runtime/PROVENANCE.md)
