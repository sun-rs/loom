HIST-2-ACCEPT-1 的十项专项条件已逐条补齐。原目录与禁网独立副本各通过 114 项，待 Auditor 核验固定清单。

## 固定对象与运行结果

- 在 `/Users/sun/Code/loom-pilot-cell` 执行 `"$LOOM_BIN" card check`，退出 0，`firstReportCheck.status=verified`。分支 `pilot-cell`，基线 `304a5c000b9573f280a25b02f4398cbe057d6fc0`，派工工作区 `+854/-0`。裁决账本 SHA-256 为 `a3236cb82dcb05e81f7764453fe639e86aada80f3f5e1a5938fbaca57cfcb3d4`。专项条件 SHA-256 为 `fff11bf5e5b73170cd804407e4a7f3b9513afcfabc7804bfc95d2eb622ad36a5`。 [Auditor 条件](/Users/sun/Code/loom-pilot-cell/.project/notes/module-hist2-acceptance.md)
- 在授权的 `/Users/sun/Code/exp-relay/agent-activity` 执行 `shasum -a 256 MANIFEST.sha256` 及 `shasum -a 256 -c MANIFEST.sha256`，核得冻结基线 `caf11552c53866d099e3ea5db62ff11f64da6fab9580ffeb3326b87a0d30332e`，42 文件全通过。新清单固定源码、测试、夹具、文档及验证原件。Leader 按原卡回执将该清单及自身哈希交 Auditor 专项验收，送审后保持冻结。 [新清单](MANIFEST.sha256) [新清单摘要](MANIFEST.sha256.digest)
- RED 在模块目录执行 `/opt/homebrew/bin/node --test --test-reporter=tap test/hist2-acceptance.test.mjs`，进程使用空继承环境、卡内测试 HOME 和 TMPDIR，Seatbelt `(version 1) (allow default) (deny network*)`。最初 52 条中 33 过、19 败，退出 1。缺项覆盖根目录检查、原子改名、失败回滚、原文门禁、保留默认值、受限项目删除以及两种遮蔽遗漏。此后补测两种 JWT 变体。 [RED](hist2-acceptance-red.tap)
- GREEN 在模块目录执行下列命令，退出 0。114 过、0 败、0 跳过、0 todo。Node `v25.9.0`，npm `11.12.1`。 [GREEN](hist2-acceptance-green.tap)
- COPY 在模块目录下的 `.hist2-accept-verify-k5eu1wge/copy` 执行同一命令。用 Python `TemporaryDirectory` 与 `shutil.copytree` 制备独立副本，排除工作目录自身、`node_modules` 与本次两份运行日志。复制时 47 个文件逐个比对 SHA-256，通过，副本无 `node_modules`。退出 0，114 过、0 败、0 跳过、0 todo。运行后清理临时副本及合成测试数据。 [COPY](hist2-acceptance-copy.tap)

`run` 为本次运行的绝对临时目录。GREEN 和 COPY 各用独立空 HOME、TMPDIR、用户配置、全局配置与 npm 缓存。模块零依赖，禁网由 Seatbelt 实施。测试用合成输入与随包脱敏回放夹具。

```sh
runtime=/opt/homebrew/bin
/usr/bin/sandbox-exec -p '(version 1) (allow default) (deny network*) (deny file-read* (subpath "/Users/sun/.codex") (subpath "/Users/sun/.claude") (subpath "/Users/sun/.gemini") (subpath "/Users/sun/.config"))' \
  /usr/bin/env -i PATH="$runtime:/usr/bin:/bin" HOME="$run/home" TMPDIR="$run/tmp" \
  "$runtime/npm" --offline --no-update-notifier --userconfig "$run/user.npmrc" \
  --globalconfig "$run/global.npmrc" --cache "$run/cache" test
```

## 正式验收第 1–10 条证据

测试名与 TAP 原件一致。涉及原文的历史断言增加已认证角色、主体和回调夹具，保留原断言的内容、位置、约束与比较值。新增拒绝测试覆盖此前缺失的默认行为。 [历史回归](test/hist2.test.mjs) [增量测试](test/hist2-acceptance.test.mjs)

| 条目 | 测试名与证据 |
| --- | --- |
| 1 注入、根检查、实际权限 | `store root must be injected for persistence`，`store rejects a symlink root and a symlink ancestor without writing to the target`，`store rejects a root owned by a different uid`，`store rejects a wider root without repairing its mode`，`invariant [persistence] real store modes under umask 077`，`invariant [persistence] real store modes under umask 022`。两档均以实际 `lstat` 检查根、会话目录及每个实际文件的 mode 和 UID。异 UID 用真实目录叠加 `lstat` UID 故障注入，便于在非 root 下复现。 |
| 2 原子发布、坏尾、并发、序号、幂等、半行、损坏 | `invariant [persistence] atomic snapshot rename precedes the visible revision`，`invariant [persistence] private snapshots retain original text and recover a damaged tail`，`invariant [retry] a competing commit cannot overwrite a published revision or skip a sequence`，`invariant [idempotency] native UTF-8 half-line does not advance the complete-line watermark`，`invariant [persistence] slow streamed deltas produce exactly one finalized record`，`invariant [persistence] damaged committed snapshot is preserved and never reset`。并发测试在外部旁件回调中交错两个实例的修订提交。损坏测试核对异常、清单及原件均保留。 |
| 3 限定写入 | `invariant [egress] package is self-contained and the core only uses scoped local I/O`，`invariant [persistence] project close deletes only its module files and preserves other projects and outside paths`，`invariant [persistence] project close refuses linked storage entries before deleting data`。全树写入边界扫描见下节。 |
| 4 各 Worker 档拒读 | 固定 `loom_new` SHA `386d06b3af6e07c003f446e927ba2e4961c67ae6`。只读核对 `lib/worker-tiers.mjs:3`、`daemon/sessions.mjs:801`、`daemon/oar.mjs:146–159`、`daemon/worker-environment.mjs:189` 与 296 行、`daemon/host-worker.mjs:21`、`daemon/tui.mjs:54` 及 Codex holder。README 逐档记录 `sandbox`、`integration`、`host` 和显式无约束分支、推荐根位置与同 UID 风险。沙箱现场验证随宿主组装。 [清单](README.md#沙箱拒读组装清单) |
| 5 原文默认拒绝与身份 | `invariant [egress] raw denies worker independently of authorizer`，`invariant [egress] raw denies unknown role independently of authorizer`，`invariant [egress] raw denies missing role independently of authorizer`，`invariant [egress] raw requires an explicit synchronous authorization and authenticated subject`，`invariant [egress] transient raw checks the caller before opening a source`。 |
| 6 原文审计拒绝与元数据 | `invariant [egress] raw audit missing, throwing or asynchronous fails closed at every level`，`invariant [egress] each raw response audits actor, session, scope, time, bytes and truncation without text`。后者用合成秘密作为搜索词和会话 ID，验证审计没有该原文，核对回执 JSON 字节数、范围、主体及截断标记。 |
| 7 项目、预算、游标 | `invariant [egress] raw keeps project isolation and rejects cursors in both mode switches`，`L0 turn directory, L1 grep and tail, and L2 Unicode line windows stay within serialized budgets`，`L0 pages the turn directory and L2 divides an oversized line without skipping Unicode`，`project isolation rejects cross-project bindings before I/O and prevents cross-project cursor use`，`invariant [idempotency] page cursors reproduce across instances and bind the complete query and source revision`。 |
| 8 保留及边界 | `invariant [persistence] retention uses the default cutoff inclusively and preserves unrelated files`，`invariant [persistence] retention refuses a symlink at an obsolete snapshot path`，`invariant [persistence] private snapshots retain original text and recover a damaged tail`。保留期覆盖默认 30 天和可注入时钟、保留期，验证 dry run、边界时刻、执行、重跑和去重序号。 |
| 9 关闭即删 | `invariant [persistence] project close deletes only its module files and preserves other projects and outside paths`，`invariant [persistence] project close refuses linked storage entries before deleting data`。验证其他项目可读、根外文件原样、保留非模块文件、拒绝路径式 ID 与错误绑定，并验证关闭重试。 |
| 10 体量、截断、写入故障 | `invariant [persistence] configured store cap rejects a batch and retains the last revision`，`invariant [persistence] buffer cap emits a truncated record without leaking fragments`，`invariant [retry] ENOSPC at writeFileSync preserves the previous snapshot and cursor`，`invariant [retry] EIO at renameSync preserves the previous snapshot and cursor`，`invariant [retry] ENOSPC at linkSync preserves the previous snapshot and cursor`。系统调用故障注入覆盖实际短写后失败、改名失败及发布标记失败，逐项核对旧文件字节、读回修订和重试序号。 |

### 方案 A 默认出口

- 每种形态均有独立测试，名称为 `invariant [egress] default masks <形态>`。形态逐条为 `private key block`、`JWT`、`JWT without a signature`、`encrypted JWT`、`Bearer`、`Basic`、`sk-`、`ghp_`、`gho_`、`ghu_`、`ghs_`、`ghr_`、`github_pat_`、`xoxb-`、`xoxp-`、`xoxa-`、`xoxr-`、`xoxs-`、`AIza`、`hf_`、`npm_`、`pypi-`、`kmi-`、`AKIA`、`ASIA`。逐项断言 L0、L1 和 L2 已遮蔽、默认搜索摸不到原值。
- `invariant [egress] default preserves email`、`invariant [egress] default preserves ordinary assignment`、`invariant [egress] default preserves ordinary argument` 验证方案 A 的默认保留项。
- 六种格式继续运行 `invariant [persistence] <format> stores verbatim text and parameters with selective masking at egress`，核对实际快照原值、L0／L1／L2 出口和授权原文。`invariant [persistence] masked legacy and verbatim records coexist in a version-one snapshot` 验证同一快照中的新旧记录。四家原生格式 Codex、Claude、agy、OpenCode 继续标记“合成未验证”。 [默认遮蔽和原文回调](README.md#方案-a-默认遮蔽与保留)

### 全树扫描

在模块根执行以下扫描，各退出 1、命中文件数 0。前两条核对全树，末条核对只允许 `store.mjs` 写盘的模块源码边界。只记录匹配文件数。 [扫描原件](hist2-acceptance-scan.txt)

```sh
rg --files-with-matches --hidden --no-ignore -i \
  -e 'eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}|(?:sk-(?:proj-|svcacct-|ant-api[0-9]+-)?|gh[pousr]_|github_pat_|xox[baprs]-|hf_|AIza|AKIA|ASIA|npm_|pypi-|kmi-)[A-Za-z0-9_-]{16,}|(?:bearer|basic)(?:[[:space:]]|\\[trn])+[A-Za-z0-9._~+/_=-]{16,}|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}|-----BEGIN ([A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----' \
  -e '(?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|secret[_-]?key|password|passwd|token|credential)["\x27]?[[:space:]]*[:=][[:space:]]*["\x27]?[A-Za-z0-9_+./=-]{12,}' .
rg --files-with-matches --hidden --no-ignore \
  -e '\b(?:fetch|WebSocket|XMLHttpRequest|spawn|execFile|createConnection|createSocket)(?:Sync)?\s*[(]|\bnode:(?:net|http|https|tls|dgram|child_process)\b' .
rg --files-with-matches --hidden --no-ignore -g '*.mjs' -g '!test/**' -g '!store.mjs' \
  -e '\b(?:appendFile|writeFile|write|unlink|mkdir|rename|link|symlink|rmdir|rm|copyFile|truncate|ftruncate|chmod|fchmod|chown|fchown)(?:Sync)?\s*[(]|\bO_(?:WRONLY|RDWR|CREAT|TRUNC|APPEND)\b|\bprocess\.(?:env|stdout|stderr|exit)\b' .
```

## 组装范围

当前交付止于模块。源由宿主以只读句柄注入，模块不使用网络、模型、真实会话或宿主测试。基于固定 SHA 的调用点和本地原文威胁模型见 README。Worker 沙箱规则、宿主 CLI `--raw`、项目关闭调用与真实转录联调均属于宿主组装阶段。 [接口与组装](README.md#旧-loom-hist-与组装调用点)

---

## 先前冻结版本的历史证据

以下各节保留原版本当时的实现、命令与结果。当前行为以本卡段落及 README 为准。

HIST-2-OPTION-A 按用户 2026-12-02 01:56 方案 A 裁决交付原样落盘、默认高危形态遮蔽和显式 `raw: true`。模块原目录与禁网独立副本各 60 项通过。

## HIST-2-OPTION-A 固定对象与验收

- 在 `/Users/sun/Code/loom-pilot-cell` 执行 `"$LOOM_BIN" card check`，退出 0，返回 `firstReportCheck.status=verified`。分支 `pilot-cell`，基线 `304a5c000b9573f280a25b02f4398cbe057d6fc0`，派工工作区 `+854/-0`，生效裁决 SHA-256 为 `a3236cb82dcb05e81f7764453fe639e86aada80f3f5e1a5938fbaca57cfcb3d4`。开工前在授权目录 `/Users/sun/Code/exp-relay/agent-activity/` 执行 `/usr/bin/shasum -a 256 -c MANIFEST.sha256.digest` 和 `/usr/bin/shasum -a 256 -c MANIFEST.sha256`，基线 `3eae45399c914904f47cdc3a7ed8253c490abf0c3fd058e836249936a2275303` 的 38 项均通过校验。
- 采集按原值保留定稿正文及工具参数。`store.mjs` 直接序列化这些值，继续以 `0700` 目录和 `0600` 数据文件发布原子快照。连续 `loomSeq`、旁件与子代理关联、流式单存、半行水位、并发重试、坏尾恢复、项目隔离及保留期清理由现有专项断言覆盖。旧快照继续可读，恢复其中已替换的正文需要从原始来源重新采集到新的存储根。
- 默认 L0／L1／L2 在查阅出口遮蔽列明的高危形态并保留邮箱、普通赋值及参数。遮蔽先于匹配、裁剪和分页。`raw: true` 仍绑定同一项目、来源与字节预算，L1 游标包含 `raw` 选项。L2 用 `field: 'command'` 或 `field: 'parameters'` 复用行列分页读取完整命令及原始工具参数。宿主 `--raw` 映射已在 README 记录，CLI 接线随宿主组装办理。 [接口](README.md#hist-2-渐进式查阅)
- 依据用户方案 A 裁决，六种格式的旧持久化断言由「合成值在磁盘与三个出口均不可见」改为检查快照权限与正文、参数原值相等。默认出口逐一覆盖私钥、JWT、Bearer 和全部列明的前缀，同时验证邮箱、普通赋值、参数、换行及其他正文保留。原文断言覆盖重启后还原、旁件和子代理、分片合并、Unicode 字节续页、模式切换拒绝旧游标和跨项目拒读。45 项旧只读契约断言予以保留。
- RED 在模块根使用下述 Seatbelt 与空环境，执行 `node --test --test-reporter=tap --test-name-pattern='stores verbatim text and parameters' test/activity.test.mjs`，退出 1。六种格式均在原基线的「快照正文等于原文」断言失败。最初的清理命令 `trap '/bin/rm -rf -- "$verify_root"' EXIT` 遭命令守卫拒绝，原错误为 `rm -f style commands are not permitted. Use a safer approach`。后续用 Python `TemporaryDirectory` 管理本卡私有目录。 [RED 原件](hist2-option-a-red.tap)
- GREEN 在模块根 `/Users/sun/Code/exp-relay/agent-activity/` 执行。COPY 在该目录下 `.hist2-option-a.p4r4riw0/copy` 执行，运行源码、包描述、测试与夹具共 23 个文件逐一核对 SHA-256，副本没有 `node_modules`。Node `v26.13.1`，npm `11.20.0`。两次退出 0，各 60 过、0 败、0 跳过、0 todo。临时副本和合成测试数据已清理。 [GREEN 原件](hist2-option-a-green.tap) [COPY 原件](hist2-option-a-copy.tap)
- 全树扫描在模块根执行 `rg --files-with-matches --hidden --no-ignore`，沿用下方两条凭据形态的表达式，并在外联扫描加入 TLS、UDP、套接字及子进程入口。凭据、外联和限定写入边界三项均退出 1，各 0 个匹配文件。合成值由测试运行时生成，源输入使用内存读取器，待测持久化快照位于测试专用目录。 [扫描原件](hist2-option-a-scan.txt)
- 本卡制品由 Leader 在现有 HIST 合并门禁提交前核对。新清单及摘要固定源码、文档、夹具、测试和验证原件。 [交付清单](MANIFEST.sha256) [清单摘要](MANIFEST.sha256.digest)

GREEN 和 COPY 使用以下命令，`trial` 分别为各自临时运行目录，命令的工作目录分别为上列模块根及独立副本。RED 使用相同沙箱和环境，直接运行上述 Node 子集。

```sh
runtime=/Users/sun/.loom-cell/runtime/node-26.13.1/bin
/usr/bin/sandbox-exec -p '(version 1) (allow default) (deny network*) (deny file-read* (subpath "/Users/sun/.codex") (subpath "/Users/sun/.claude") (subpath "/Users/sun/.gemini") (subpath "/Users/sun/.config"))' \
  /usr/bin/env -i PATH="$runtime:/usr/bin:/bin" HOME="$trial/home" TMPDIR="$trial/tmp" \
  "$runtime/npm" --offline --no-update-notifier --userconfig "$trial/user.npmrc" \
  --globalconfig "$trial/global.npmrc" --cache "$trial/cache" test
```

---

## HIST-2 历史证据

HIST-2 基线交付 OAR／原生定稿持久化及 L0／L1／L2 查阅，模块原目录与禁网独立副本各 60 项通过，全树凭据形态和外联入口扫描均为 0 命中。

## HIST-2 首检与交付对象

在 `/Users/sun/Code/loom-pilot-cell` 执行 `"$LOOM_BIN" card check`，退出 0，`firstReportCheck.status=verified`。Loom 分支 `pilot-cell`，基线 `304a5c000b9573f280a25b02f4398cbe057d6fc0`，派工工作区 `+854/-0`。受管卡状态确认为 HIST-2 Worker。生效裁决为 R79/C65，账本 SHA-256 `a3236cb82dcb05e81f7764453fe639e86aada80f3f5e1a5938fbaca57cfcb3d4`。追加 27 所在决定文件 SHA-256 `8c510ab0c210cdea6fe5ad0ddd32e6a3f5879c7b7dbbf336ef73b95245e50db9`。Auditor 补充验收文件 SHA-256 `3265a02895aae63da3273fda1d78abf73fb765c5251df274c2bdeb3209a58554`。 [追加 27](/Users/sun/Code/loom-pilot-cell/.project/notes/super-decision-2026-11-30-state-from-hc.md) [Auditor 裁决](/Users/sun/Code/loom-pilot-cell/.project/notes/verdict-module-activity-1.md)

获准写入目录为 `/Users/sun/Code/exp-relay/agent-activity/`。开工前在该目录执行 `shasum -a 256 -c MANIFEST.sha256.digest` 和 `shasum -a 256 -c MANIFEST.sha256`，均退出 0，28 项完好，固定的 HIST-1 清单 SHA-256 为 `793a4728c6dd2ed275e453d45d3b67ef1c554aa37d2cd6bcff548d484cfc8cde`。本卡新清单及摘要固定了更新后的模块、夹具、文档与验收原件。Leader 在 HIST-1/HIST-2 合并门禁提交这两份清单，由 Auditor 一次验收。 [交付清单](MANIFEST.sha256) [清单摘要](MANIFEST.sha256.digest)

## HIST-2 接口与存储安全

- `ingest` 从高级角色的原生完整行或已持久化的 OAR 文件／批次采集，复用五家解析和 Kimi 迁移。未闭合 UTF-8 行停在水位之后。流式文本与工具片段在内存收敛，合并后先脱敏再定稿。稳定 ID、原生来源三元组及原件散列支持重跑、追溯和幂等更新。落盘按会话分配连续 `loomSeq`，并保留清理后的高水位。
- 按家注入旁件适配器。Claude、OpenCode、Kimi 的原生长输出补入 OAR 主记录的同一序号。agy、Kimi 的子代理事件按 OAR 父关联和事件 ID 合并。每条记录保留脱敏后的原件位置和校验元数据。
- `overview` 默认 2,048 字节，目录可按回合续页。`timeline` 和持久化 `query` 默认 20 条、4,096 字节，支持回合、时间、分类、grep、tail 和绑定源视图的游标。L1 返回短预览、全文统计和序号。`detail` 默认 4,096 字节，支持向前调取任意行窗、向后续页、尾行及超长单行续读。旧只读 `summarize` 与 `query` 签名和形状由 45 项历史测试覆盖。
- 显式注入项目存储根目录。目录 `0700`，数据文件 `0600`。写盘前强制脱敏，快照同步后原子发布，竞争写入可重试。未发布的半写文件不参与恢复，可校验的有效正文保留并在下一次采集中修复坏尾。已发布正文校验失败时保留原文件并报错。会话存量有上限，`prune` 默认干跑，项目关闭时由宿主清理专用根目录。组装前将存储根添加到 Worker 沙箱拒读规则。
- OpenCode 持久化等待完整 JSON 及最终 LF，以满足行闭合约束。无头旁件及新流式路径使用合成夹具。四家原生格式仍标注合成未验证，实际长输出、子代理关联及沙箱挂载留给后续受管组装和授权样本复核。 [接口和组装调用点](README.md)

## HIST-2 验收记录

- RED。在模块根执行 `env TMPDIR="$PWD/.hist2-work/tmp" /opt/homebrew/bin/node --test --test-reporter=tap test/hist2.test.mjs`。HIST-1 缺采集与分层接口时，最初五项 TAP 均失败。随后增加六格式落盘测试，发现无工具分片的定稿分支读取未定义的缓冲区，修复后这六项全过。 [RED 原件](hist2-verification-red.tap)
- GREEN 与 COPY。Node `v25.9.0`，npm `11.12.1`，分别在模块根和 `.hist2-work/copy` 执行下列命令。两次均退出 0，各 60 过、0 败、0 跳过、0 todo。独立副本无 `node_modules`，用 SHA-256 比对了 23 个运行源码、包描述和测试/夹具文件。由原目录历史证据保留原 45 项，只读 I/O 的静态断言改为仅允许 `store.mjs` 内的受限写入，其他核心文件沿用禁止写入/网络/子进程的断言。 [GREEN 原件](hist2-verification-green.tap) [COPY 原件](hist2-verification-copy.tap)
- 执行路径只覆盖本模块。Seatbelt 拒绝网络及四个真实会话目录的读取。npm 使用空继承环境、测试专用临时目录、空本地配置和隔离缓存。副本与测试临时目录已清理。
- 扫描在模块根执行 `rg --files-with-matches --hidden --no-ignore`。凭据形态用下方 HIST-1 命令的两个 `-e`，外联另核 TLS、UDP 等入口。核心写盘扫描只排除测试和 `store.mjs`，与静态断言一起固定 I/O 边界。三项退出 1，各 0 个匹配文件。 [扫描原件](hist2-verification-scan.txt)

```sh
hist2_root=/Users/sun/Code/exp-relay/agent-activity
# hist2_run 分别为 original 和 copy，cwd 分别为模块根和 .hist2-work/copy。
/usr/bin/sandbox-exec -p '(version 1) (allow default) (deny network*) (deny file-read* (subpath "/Users/sun/.codex") (subpath "/Users/sun/.claude") (subpath "/Users/sun/.gemini") (subpath "/Users/sun/.config"))' \
  /usr/bin/env -i PATH=/opt/homebrew/bin:/usr/bin:/bin TMPDIR="$hist2_root/.hist2-work/$hist2_run-tmp" \
  /opt/homebrew/bin/npm --offline --no-update-notifier \
  --userconfig "$hist2_root/.hist2-work/npm-user.conf" --globalconfig "$hist2_root/.hist2-work/npm-global.conf" \
  --cache "$hist2_root/.hist2-work/npm-cache-$hist2_run" test
```

### HIST-2 专项测试名

- `invariant [persistence] slow streamed deltas produce exactly one finalized record`
- `invariant [idempotency] native UTF-8 half-line does not advance the complete-line watermark`
- `invariant [retry] OAR primary records merge delayed provider output and child events across restart`
- `invariant [egress] private storage and L0/L1/L2 scrub before budget and recover a damaged tail`
- `L0 turn directory, L1 grep and tail, and L2 Unicode line windows stay within serialized budgets`
- `invariant [persistence] turn end and tool completion settle their own buffers after duplicate frames`
- `invariant [retry] a competing commit cannot overwrite a published revision or skip a sequence`
- `invariant [retry] native replacement preserves earlier turns and OpenCode waits for a complete export`
- `L0 pages the turn directory and L2 divides an oversized line without skipping Unicode`
- `invariant [egress] <format> removes synthesized secrets from disk and all three history levels` 分别覆盖 `codex`、`claude`、`agy`、`opencode`、`kimi` 和 `oar`。

---

## HIST-1 历史证据

以下为 HIST-1 固定对象当时的说明和日志。当前接口和验收以本卡 HIST-2 段为准。

HIST-1 交付 agent-activity 的项目绑定历史查询、Kimi 迁移和脱敏事实分页，模块原目录及断网独立副本各 45 项通过。

## 首检与固定对象

在 `/Users/sun/Code/loom-pilot-cell` 执行 `"$LOOM_BIN" card check` 退出 0，firstReportCheck 为 verified。分支 `pilot-cell`，基线 `304a5c000b9573f280a25b02f4398cbe057d6fc0`，派工工作区 `+854/-0`，生效裁决 SHA-256 `a3236cb82dcb05e81f7764453fe639e86aada80f3f5e1a5938fbaca57cfcb3d4`。`card show HIST-1` 核到 Leader 自签 host 授权，仅写 `/Users/sun/Code/exp-relay/agent-activity`，有效期至结案。施工口径采用卡面所引 Super 决定 `b0869c24`、`f669735a` 和 R79/C65。

开工前在模块目录 `shasum -a 256 -c MANIFEST.sha256` 退出 0，21 项完好。旧清单自身 SHA-256 为 `f5995e487486b239c9890d52241da752ffd31f8f54f0df9fbb7a886fcbd2abcf`，Auditor 的 PASS 固定于此旧对象。本次固定对象为新 `MANIFEST.sha256`，自身哈希写在 [MANIFEST.sha256.digest](MANIFEST.sha256.digest)。两份清单文件按基线约定排除自身及摘要侧车。办理人 Leader 在后续组装或发起 Auditor 增量门禁前核对该固定对象。 [基线验收](/Users/sun/Code/loom-pilot-cell/.project/notes/verdict-module-activity-1.md)

## 接口与设计

- `createActivity({ projectId?, openSource, cursors?, … })` 注入项目、只读来源与进程内缓存。旧 `summarize(session, range)` 与 `query(session, { kind, range, limit, offset })` 继续支持无项目旧描述符。项目绑定调用要求会话与调用方同项目，先校验再打开。
- `query(session, { projectId?, kind: 'timeline', turn?, since?, until?, cursor?, maxBytes? })` 合并已投影事实并按 `(turn, at, byteOffset)` 排序。时间边界闭合，保留 `0/null/未识别`，缺时与相对时基单独计数。定位含逻辑文件名、回合、事件时间、偏移及行或指针，OAR 增加 `streamId` 和 `seq`。
- 游标绑定项目、会话、源身份/修订/字节水位、版本与筛选，换实例可重建。改写、追加、轮转及条件变化报 `cursor-expired`。项目绑定增长先验证旧前缀再增量解析，旧无项目路径继续短探针增量模式。适配器必须随内容改变报告修订。
- 先投影脱敏，再按 `JSON.stringify` 的完整 UTF-8 字节数分页。超限保留剩余事实与游标。首条超预算返回阻塞空页及原位置游标，增加预算后可重试，空页元数据也放不下时给固定错误。源错误消息和游标均不回显绑定参数。
- 证据索引在内存，文件只读。存储、采集、镜像、保留和来源取舍留待宿主组装。没有新增持久化存储目录。 [完整接口和错误码](README.md)

## Kimi vendoring

从 MoonshotAI/kimi-code 的 Kimi Code 2.8.1 固定提交 `62402f173c5a838a1c1f8fa263b637a22486fa39` 读取。获准外联仅为一次工具调用中的六个匿名 HTTPS GET。用 Python 3 `urllib.request.urlopen` 请求 GitHub raw 固定提交下的五个迁移文件和 `LICENSE`，请求未携带项目参数，退出 0。源文件以完整字节计算 SHA-256，迁移文件的前缀为 `packages/agent-core-v2/src/wire/migration/`。

| Upstream file | Adapted lines | SHA-256 |
| --- | --- | --- |
| `v1.1.ts` | 22–46 | `7862e1faf89f2845f3bdb0df58ce516daf425966f85dd8e577ac3043e7ca0c54` |
| `v1.2.ts` | 20–58 | `3ef8ed483cd6ab2356707aa4427f560d5bf58ef33c078c32b77223920d36f773` |
| `v1.3.ts` | 3–9 | `f45a05e10b7131a6626215f0dc6ab6e76281eb2006ee16e56ce1f60f292c8c0c` |
| `v1.4.ts` | 46–112 | `3f5afeca4371e5390fe5ea457972c427cb7f55e6820e040af2df6259ed943a66` |
| `v1.5.ts` | 3–21 | `664a36be25da6c7bde07d6723c4e049645f70d92cd69342cf7e07e6b111767e0` |
| `LICENSE` | 1–21 | `23cc68e17992e0b512ae2e80afc5787d7d8e0fbfbdb4fff54ec0245508fa400e` |

适配后的 `kimi-wire-migrations.mjs` SHA-256 为 `6cc41490d6767b93cd60f95c73264a25dbbb25b12982b1b45f73a19af30bce2f`。去除 TypeScript 类型和服务层注册依赖，为缺形的旧工具和审批记录补防护，仅从动作表的自身键查值。MIT 许可逐字节嵌入通知，提取后 SHA-256 与上表原件相符。字节位置和行号在迁移前分配，迁移状态随增量缓存。无头脱敏录制继续回放，显式版本头和跨版本转换用合成用例。对原生头的识别由已验证的宿主绑定提供 `wireVersion`。 [MIT 原文和适配说明](THIRD-PARTY-NOTICES.md)

## 四家金标与验证口径

以下均为合成未验证，按固定调研材料提炼格式和边界，以模块测试给出可复现断言。未导入四家的实现或第三方包。调研原件 SHA-256 为 `360978a3c225b2e010e3281f9c557b9486cddf02ea4ec2f6fded33b3e67b27b9`。 [固定调研](/Users/sun/Code/loom-pilot-cell/docs/research/2026-12-01-hist-oss.md)

| 参考 | 合成对照 |
| --- | --- |
| Codex `0.172.0`，`3d86e43b075adeba2193ec5c22ac92f55afd82e6` | 结构化退出优先于展示封套，patch 移动的两个位置，压缩标记去重 |
| claude-replay `0.11.0`，`b20ef4142f232b9fa582617ba24ef78bb62208c6` | 结果专用 user 行、多个结果独立配对、共有元数据不串用、裁剪结果和侧链 |
| OpenCode `2.4.3`，`4e517ca4987fd57daffef1b47dd16c31c165b114` | 单对象导出、状态元数据、JSON Pointer、中间工具步骤及后续完成回合 |
| Wake `v0.10.4`，调研另核 `58285c9d0fd3bb255e2f29f905eff113a7d4c960` | agy `USER_REQUEST`、`tool_calls[].args`、`CHECKPOINT` 的保守计数、并行结果有歧义时不猜配对 |

仅沿用已有 Kimi 与 OAR 脱敏录制。没有读取用户真实会话目录。OpenCode 覆盖 JSON 导出，SQLite/WAL 分项目读视图留给后续宿主适配。真实 Codex、Claude、agy、OpenCode 原生轨迹仍有待获准的脱敏样本。任意无标签且无可识别形态的文本可缺少机械脱敏条件。

## 固定参考与对照

Loom 参考基线为 `29c0ff923a44a4a11568220039f361f98d8265ff`。从派工目录的 Git 对象只读查看 `lib/turn-tools.mjs:1`、`evidence/transcript.mjs:95`、`adapters/agy/lib/parse-agy.mjs:171`、`adapters/claude/tool-evidence.mjs:23`。参考协议字段、结果封套和时间含义，独立实现读取、状态归并、证据索引与脱敏。

- `agent-state/transcript.mjs` 的 SHA-256 为 `6345e5e667f79a23d14aed5fb853bd9cc80c1db7e76070abc77e3da7987fdf90`。参考 27–88、106–155 行的结构与回合标记，172–192 行的只读位置读取。会话路径发现、回复识别、token 统计和终端状态留在原模块。
- `agent-state/oar.mjs` 的 SHA-256 为 `59c7363c27a0360c6c231f46bf514115bc4ed5fbaeccb90152171d9ae1c9bb3a`。参考 8–16、30–83 行的 root 事件与请求语义。OAR 版本 `0.130.1`，其 `agent-state/package-lock.json` 的 SHA-256 为 `5e081d8b4e8cc9f8cf7679c89276dbdb09058fa37f9d1a59339a3da64eaf2bbc`。实时订阅、状态归约、CLI 启动留在原集成层。
- `agent-delivery/test/delivery.test.mjs` 的 SHA-256 为 `bc7e6f822ea447864d069aad58c21fe9d5b258cc7257d8d07f4c9e149ea70143`。其 13 和 303–369 行引用了相同的 `agent-state` 录制。投递协议、重试和外发测试留在原模块。

`transcriptRows` 对应本模块的 `append seeks, partial last row, UTF-8, malformed lines and cursor reuse` 及 `truncation, inode replacement and in-place rewrite discard stale facts`。会话边界与 OAR 对应 `native evidence, source attribution, summary and unknown channels` 及 `recorded OAR … lifecycle replay`。工具回执和命令结果对应 `reported work requires execution or confirmed edits, with no guessed result or test totals`。状态、投递和宿主日志旧实现及测试各自在原模块继续维护。

## 夹具

原件来自 `agent-state/test/fixtures/`。Codex/Claude 的 W3 原件也是 `agent-delivery` 回放数据。读前扫描形态命中数均为 0。落盘只选取事件类型、顺序、相对时间及关联字段，移除原文、路径、用量和原始标识，以连续序数保留必要的关联。`MANIFEST.sha256` 固定脱敏后文件哈希。

- `w3-codex.ndjson`（Codex 0.172.0，OAR 0.130.1）→ `recorded-oar-codex.ndjson`。原件 SHA-256 `44a482c6d5e948d138c23df6600799b2294078459df2de007103df5f26f091d4`。
- `w3-claude.ndjson`（Claude 2.1.331，OAR 0.130.1）→ `recorded-oar-claude.ndjson`。原件 SHA-256 `9e82d8cd69915cbe7e54210e618be025beab1de27d9b4d0d98a018d27e9bbef4`。
- `w3-agy.ndjson`（agy 1.5.20，OAR 0.130.1）→ `recorded-oar-agy.ndjson`。原件 SHA-256 `6c8729c9ac305f5f7c0005dd687762f784e377c913c7072af06dc3ed933409b0`。
- `w3-opencode.ndjson`（OpenCode 2.4.3，OAR 0.130.1）→ `recorded-oar-opencode.ndjson`。原件 SHA-256 `7f13d6fa803668cb3b11260c7f85ed7f593410fe49c3d188eefec57556f4d328`。
- `w3-kimi.ndjson`（Kimi 2.8.1，OAR 0.130.1）→ `recorded-oar-kimi.ndjson`。原件 SHA-256 `77ee9074ab49b7b2b2db182fa44d8c57c9c777053c376ab2b5f1f6fa4f250163`。
- `w1-oar-relay.ndjson`（OAR 0.130.1）→ `recorded-oar-relay.ndjson`。原件 SHA-256 `aa914d7e2e1ec782ed470a0068b795b309777af6c527704f9e0f9f4fe5b0cfaa`。
- `kimi-native/agents/main/wire.jsonl`（Kimi 2.8.1）→ `recorded-kimi-wire.jsonl`。原件 SHA-256 `51ae45117ccc952db2dfc6bf22f7c13967ace77bc013a9f31ea8a932363e3963`。

版本固定在 `agent-state/docs/2026-11-30-state-acquisition-hc-oar.md:101`，该文档 SHA-256 为 `fb1325f76741884e700bc442aa401d8d200787f878ddd7cb0fdbe89f62bae8f6`。录制主要覆盖生命周期。`test/activity.test.mjs` 的 `native` 表按上述结构合成六类工具活动，独立用例构造合成秘密，检查摘要、切片和缓存。

## R79/C65 与 HIST-1 测试

基线 30 项均保留原名与原断言。六套原生/原始 OAR 的 egress 用例增加筛选、分页、字节截断、重放游标、错误和逻辑路径检查。下列名称或名称模板均在模块日志中可定位。

| 验收 | 用例 |
| --- | --- |
| R79/C65 13–15，零耦合、脱敏 | `invariant [egress] package is self-contained and the core only uses local read-only I/O`，`invariant [egress] recorded fixture text is free of credential shapes and email addresses`，`invariant [egress] <format> removes synthesized secrets from summary, slices and cursor`，`invariant [egress] argv preserves credential boundaries before rendering and masking`，`invariant [egress] bound logical fallback redacts a whole pathname before picking a basename` |
| R79/C65 16–19，事实、零/未知、覆盖 | `<format> native evidence, source attribution, summary and unknown channels`，`recorded OAR <cli> lifecycle replay`，`recorded OAR relay and Kimi wire retain distinct turn timing and unknowns`，`reported work requires execution or confirmed edits, with no guessed result or test totals` |
| R79/C65 20，增量、失败恢复 | `invariant [idempotency] append seeks, partial last row, UTF-8, malformed lines and cursor reuse`，`invariant [retry] truncation, inode replacement and in-place rewrite discard stale facts`，`invariant [retry] short reads and incompatible appends leave the previous cursor intact`，`OpenCode rereads changed exports and skips byte reads on unchanged revisions`，`invariant [retry] project-bound append verifies the old prefix and handles changed middle bytes deterministically` |
| R79/C65 21，旧模块合同 | `bounded ranges, paging and tails preserve the original evidence within the caps`，`legacy offset, range and summaries still support unbound sessions`，`unsupported versions and unknown, oversized or inaccessible sources use bounded errors` |
| HIST-1 时间、时间轴与定位 | `timeline combines closed turn and time windows, with ordered and separately counted unknown times`，`OAR sources retain stream, sequence and nested pointer while masking inputs and IDs` |
| HIST-1 隔离与分页 | `project isolation rejects cross-project bindings before I/O and prevents cross-project cursor use`，`invariant [idempotency] page cursors reproduce across instances and bind the complete query and source revision`，`maxBytes measures complete UTF-8 pages and a blocked item can resume without loss` |
| HIST-1 Kimi 与金标 | `Kimi legacy wire migration preserves original coordinates and validates versions before replay`，`vendored Kimi migrations retain upstream version boundaries and leave source records untouched`，`Kimi wire version persists across append and a conflicting header leaves an old index intact`，四条 `gold` 用例 |

### 执行日志

- RED。在模块根用 `/opt/homebrew/bin/node --test --test-reporter=tap test/activity.test.mjs`（Node v25.9.0）退出 1。26 过、13 败。新增断言覆盖旧版缺失的时间和分页、项目拒绝、OAR 坐标、Kimi 迁移及 agy 回合。后续为时间混合测试加入第二个真正缺时事件，单独核缺时事实计数。 [hist-verification-red.tap](hist-verification-red.tap)
- GREEN。在模块根用本机 Node v26.13.1 的 npm 运行模块 `npm test`，退出 0，45 过、0 败、0 跳过、0 todo。 [hist-verification-green.tap](hist-verification-green.tap)
- COPY。在本卡私有临时目录下全新复制模块，无 `node_modules`，使用同一环境执行模块 `npm test`，退出 0，45 过、0 败、0 跳过、0 todo。 [hist-verification-copy.tap](hist-verification-copy.tap)
- GREEN 和 COPY 均由 `sandbox-exec -p '(version 1) (allow default) (deny network*)'` 禁止网络，以空继承环境注入工具路径及临时 HOME、TMPDIR，并以 `npm --offline --no-update-notifier --cache "$verify_root/cache" test` 执行。只测试该模块。基线的 `verification-*.tap` 作为原交付证据保留。

### 凭据与外联扫描

模块根全树凭据形态及外联调用扫描返回退出 1、命中文件数 0。另扫核心写盘和宿主副作用入口，退出 1、命中文件数 0，并用静态导入测试核对依赖闭包。只报告匹配文件名，不输出内容。 [hist-verification-scan.txt](hist-verification-scan.txt)

```sh
rg --files-with-matches --hidden --no-ignore -i \
  -e 'eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}|(?:sk-(?:proj-|svcacct-|ant-api[0-9]+-)?|gh[pousr]_|github_pat_|xox[baprs]-|hf_|AIza|AKIA|ASIA|npm_|pypi-|kmi-)[A-Za-z0-9_-]{16,}|(?:bearer|basic)[[:space:]]+[A-Za-z0-9+/_=-]{16,}|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}|-----BEGIN ([A-Z0-9]+ )*PRIVATE KEY-----' \
  -e '(?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|secret[_-]?key|password|passwd|token|credential)["\x27]?[[:space:]]*[:=][[:space:]]*["\x27]?[A-Za-z0-9_+./=-]{12,}' .
rg --files-with-matches --hidden --no-ignore \
  -e '\b(?:fetch|WebSocket|XMLHttpRequest|spawn|execFile)\s*\(|\bnode:(?:net|http|https|tls|dgram|child_process)\b' .
rg --files-with-matches --hidden --no-ignore -g '*.mjs' -g '!test/**' \
  -e '\b(?:appendFile|writeFile|write|unlink|mkdir|rename|rm)(?:Sync)?[(]|\bprocess\.(?:env|stdout|stderr|exit)\b|\bO_(?:WRONLY|RDWR|CREAT|TRUNC|APPEND)\b' .
```

## 组装调用点和旧用法

- 本卡固定 SHA `304a5c000b9573f280a25b02f4398cbe057d6fc0` 的 `cli/loom.mjs:197` 处理参数和路由，165 行解码 `--since`，`cli/history.mjs:128` 为 reader 入口，140–151 行定位和读取源。组装由宿主传入项目绑定及来源，新事实查询从该边界调用模块。保留角色和任务路由、轮次窗口、级别、搜索、波次、Git diff、证据卡和 JSON 渲染。
- 旧 `--turn N` 对应单回合，`--turns N`、`--before`、`--page` 由现有宿主逻辑定出回合再给模块。旧 `--since` 支持 ISO 时间、轮次和 `turn:ADDR#N` 锚点，回合起点筛选继续由宿主处理，新增事实时间窗才传模块 `since/until`。旧 CLI 的单目标组合、输出及命令路由保留，模块分页只对事实条目。完整映射见 [README](README.md#旧-loom-hist-与组装调用点)。
- 基线 `29c0ff923a44a4a11568220039f361f98d8265ff` 的 `daemon/supervisor.mjs:2539` 和 `inbox/engine.mjs:368` 为投递预览调用 `summarize` 的入口。相关文件后续有改动，组装按符号重新定位。状态推断、交付、持久存储和原生文件发现由宿主负责。
