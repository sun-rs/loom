# GRANT-SELF-1：常设宿主机授权（2026-11-29，用户已批准 R53/C49，优先小卡）

## 现状
用户已经批准：全量测试、评测、实证这三类卡，Leader 可以自己签宿主机授权。但 loomd 只接受 Super 签发（`forbidden: not authorized for grant`），每张这类卡都要停下来等 Super。2026-11-28 至 11-29 期间，这种等待多次让项目停顿数小时。

## 范围
1. **签发。** Super 签发常设授权：
   `grant host --standing --kinds full-test,eval,proof --project P --ttl <期限> --uses <次数> --reason …`
   必须写明对象种类、项目、有效期、总次数，并可随时撤销（`--revoke ID`）。命令名以 `docs/research/2026-11-28-cli-surface.md` 为准，例如可以写成 `grant host … --standing`。
2. **Leader 自签。** Leader 在常设授权范围内为单张卡自签 `host --unconfined`，每次消耗 1 次，生成一次性回执，回执里引用常设授权 ID。超出种类、项目、次数或已过期时拒绝，并提示"向 Super 申请续签"。
3. **单路串行。** 同一项目同一时间只允许一个宿主机全量测试授权处于活跃状态。第二个申请排队，并告知还要等多久。
4. **可见性。** `status` 显示常设授权的剩余次数、到期时间和最近消耗记录。剩余次数不足 2 次或 24 小时内到期时，提醒 Super。TODO-SLA-1 上线后，这条提醒改为一条待办。
5. **不放宽的部分。** 开发卡仍在沙箱里跑。凭证、出口、CCP、跨项目这几项不在常设授权范围内。

## 验收
- 测试先行：签发、自签、越界拒绝、过期、撤销、排队、回执幂等。
- 两个 pilot 升级后，Super 各签一份常设授权，Leader 至少成功自签一次。
- 固定 Node 26，全量测试 0 fail、0 cancelled、0 skipped。
