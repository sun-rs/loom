# T181-ROLE-TEXT-1-IMPL 实现回执

实现基线为纯 RED `726f14c42ed903041a584c806e312ada49c36862`。五份正文使用终稿第 2 节及第 5 节的已审定过渡替换，沿用各角色的全局独立编号段。角色版本从 2 升至 3，由现有正常投递路径送达。命令放在按需速查，抽查原件和权限拒绝留在门禁原件内，退回事项纳入 Leader 的整批回执。

## 启动注入实测

| 角色 | RED 基线字节 / token | 实现字节 / token | 旧 lint 上限 | 新 lint 上限 |
| --- | ---: | ---: | ---: | ---: |
| Super | 3328 / 1199 | 2461 / 837 | 3345 / 1209 | 2698 / 918 |
| Leader | 3226 / 1148 | 2558 / 868 | 3238 / 1153 | 2805 / 952 |
| Auditor | 4130 / 1493 | 2701 / 918 | 4144 / 1499 | 2962 / 1007 |
| Worker | 2965 / 1049 | 2569 / 882 | 2991 / 1059 | 2817 / 968 |

四角色均为 15 行。8 个两位数规则编号使装配结果比终稿的单数字示例多 8 字节和 2 个估算 token。冻结生命周期夹具捕获 Leader 启动、续接、压缩及下一次普通投递，平均 698.5 字节及 237.75 个估算 token，每条消息额外模型请求为 0。

## 既有断言迁移

| 原验收 | 现验收 |
| --- | --- |
| `daemon/cli-skill-budget.test.mjs` 的四组预算上限按 f17cdf64 设定 | 四组仍各检查实际字节与估算 token，使用本次生产 lint 上限。冻结验收另外校对历史尺寸、终稿尺寸和上限。 |
| `daemon/cli-skill-budget.test.mjs` 的每个角色从注入共用正文找到 `todo add` | 每个角色仍须能找到可达速查。速查「共用」验收 `todo add` 和新增的 `todo` 查询。 |
| 同文件 Worker 注入正文验收 `card check` 和 `card handoff` | Worker 速查逐项验收同一组命令。 |
| 同文件 Leader 注入正文验收 `card start`、`log`、`status`、`send`、`gate escalate`、`mem search` | Leader 速查逐项验收原命令和新增的阶段完成、门禁包、卡片生命周期、宿主申请与精确候选登记命令。 |
| 同文件 Auditor 注入正文验收 `log`、`gate finding`、`send`、`status`、`mem search`、`role mark`、`grant tool` | Auditor 速查逐项验收同一组命令，门禁结论回原包，`send` 用于获准的非门禁协调。 |
| 同文件 Super 注入正文验收 `admin daemon`、`role spawn`、`todo`、`internal notifications`、`send`、`todo add`、`up`、`project recover`、`project up`、`role resume` | Super 速查逐项验收同一组命令，包含带绝对 CLI 入口的通知领取。 |
| 同文件逐角色正则在注入正文检查旧别名 | 逐角色通过实际 CLI 别名解析器检查速查调用。冻结验收仍检查所有注入正文无命令调用，另用 alias lint 检查整个技能目录。 |
| `daemon/lifecycle-resume.test.mjs` 在 Super 正文查「中断与恢复」、`up`、`project recover`、`project up`、`role resume`、`handoff.md` | 保留入口索引检查，验收正文指向速查和速查同名节中的全部原项。冻结生命周期用例原样保留。 |
| `lint/skill.test.mjs` 在 Worker 正文查 `card check` | 正文查明确的任务绑定核验与速查入口，Worker 速查查 `card check`。原角色隔离及模块检查保留。 |
| `daemon/supervisor.test.mjs` 首派夹具用 Leader 与 Auditor 旧正文关键词识别注入 | 逐角色检查其完整装配正文。Auditor 英文权限标题对应到已审定的定点取证上限及交给 Worker 的操作。原记忆预算和范围断言保留。 |
| 同文件四种 TUI 交接夹具通过 Auditor 旧正文中的「门禁包」定位正文 | 简报同时检查引导标题与完整 Auditor 正文。单次写入、交接确认及来源断言保留。 |
| 同文件 v2 门禁桩以旧 `rotation-policy spot-check` 提示识别需要显式终止回执的门禁 | 门禁桩识别人工抽查提示。已有精确 SHA 验收检查实时投递中的人工抽查提醒和原投递 ID，保留候选授权的拒绝、签发、一次性消费检查。 |

## 核验与离线回放

- 修改前用 `git rev-parse HEAD`、`git status --short` 核对基线。六文件原始日志为卡私有 `$TMPDIR/role-text-1-red.log`，冻结 12 项全部失败。基线命令另外暴露本地依赖缺失和测试子进程继承施工身份。用已有 npm 缓存离线安装依赖，测试进程仅清理外层 `LOOM_ADDR`、`LOOM_CAPABILITY`、`LOOM_ROLE`、`LOOM_PROJECT` 和 `HC_TERMINAL_ID`。
- Node `v26.13.1` 下六文件 162 项通过，失败、取消、跳过均为 0。冻结 12 项原样转绿。日志为卡私有 `$TMPDIR/role-text-1-green.log`。
- `daemon/supervisor.test.mjs` 涉及首派、TUI 简报、门禁及换班的 9 项补充定向检查全部通过，失败、取消、跳过均为 0。
- `npm_config_offline=true npm_config_update_notifier=false npm run lint` 退出 0，诊断 0 项。技能目录另过 CLI alias lint，旧调用别名 0 项。
- [离线 A/B 报告](ab-results.json) 使用终稿指定的 `e4be5f8cb5f5b033fbe90ff6753d756e37ba5001` 作 A 臂。按 Codex、agy、Claude CCP 与首派、续接、压缩后首轮列出 9 个单元，每单元 13 对。每单元的脚本动作所需指令命中数为 3/13 → 13/13，包括 Leader 三事项、Auditor 门禁首行、Worker 三行和 Super 分流。每条样本保留两臂正文、事件附件、动作或缺失指令，报告也登记已由 daemon 覆盖的移除项。
- 回放使用实际规则装配和事件模块选择，动作由本地夹具脚本按指令是否可用触发。CLI 名称为配对报告的维度，原生 CLI 观察样本为 0。实际三 CLI 的动作正确率、原生续接、压缩信号和全链成本由后续宿主机卡验证。仓库全量验收也由宿主机集成卡执行。

```sh
env -u LOOM_ADDR -u LOOM_CAPABILITY -u LOOM_ROLE -u LOOM_PROJECT -u HC_TERMINAL_ID \
  node --test daemon/role-text-acceptance.test.mjs daemon/lifecycle-resume.test.mjs \
  daemon/cli-skill-budget.test.mjs cli/consolidate.test.mjs cli/loom.test.mjs lint/skill.test.mjs
npm_config_offline=true npm_config_update_notifier=false npm run lint
node tasks/ROLE-TEXT-1/replay.mjs | cmp tasks/ROLE-TEXT-1/ab-results.json -
```

## 改动文件

- 正文 `skills/loom/roles/{common,super,leader,auditor,worker}.md`
- 速查与事件 `skills/loom/references/{admin,role-quickref}.md`、`skills/loom/modules/{gate-judgment,needs-decision,reject-routing}.md`
- 版本、预算和门禁投递 `lib/role-skill.mjs`、`lint/skill.mjs`、`daemon/supervisor.mjs`
- 已有验收 `daemon/{cli-skill-budget,lifecycle-resume,supervisor}.test.mjs`、`lint/skill.test.mjs`
- 回放与回执 `tasks/ROLE-TEXT-1/{replay.mjs,ab-results.json,RESULT.md}`
