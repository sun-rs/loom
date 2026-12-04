# CUBE-INTEGRATE-1 文件来源

Orca 基线为 `60f0d45851bd1ec1c630dc151082478f205988b6`，OAR 实际解析版本为 0.143.0。以下 Orca 文件均从该提交整文件复制，再按表中理由裁剪。原件可用 `git -C <orca-upstream> show 60f0d458:<上游路径>` 检查。MIT 许可随 [holder](../pty-holder/LICENSE) 保留。

## 获批自写与胶水

生产接线获用户追加 74 批准。Orca 有本地桌面会话、OAR 有各自 runtime；现有代码未提供跨这些包的 v68 组合根、启动许可与 OAR 注册，因此只增加下列适配。统计口径为生产 diff 新增侧中用于行为的行，排除导入、类型、空行、注释、独立括号和 Orca 复制件。 四块分别为 10、73、118、30 行，共 231 行。追加 76 的版本摘要单列 17 行生产胶水，`UPSTREAM.json` 为生成数据。

| 获批块 | 文件 | 用途 |
| --- | --- | --- |
| 组合根（上限 25） | `packages/cube/src/index.ts` | 获批自写。通过 OAR 的公开 API 把默认 runtime、Codex hosted 和两个 TUI profile 注册到同一入口。 |
| 启动与授权转录（上限 75） | `packages/pty-holder/managed/launch.ts` | 获批自写。使用现成 `createOrAttach` 和 owner token 建立托管会话，使用 Orca 路径解析；按 UUID 或已经授权的原生 ID 连回同一个 live PTY。 |
| 启动与授权转录 | `packages/pty-holder/managed/hooks.ts` | 胶水，引用追加 74。组合 Orca hook 脚本、事件和配置定义；按每个 PTY 隔离配置，不编辑全局 hooks。 |
| 生命周期、写权限和中断（上限 160） | `packages/pty-holder/managed/state.ts` | 获批自写。验证 SessionStart 的根身份、cwd、启动票据与文件路径，必要时以独占创建锚定空转录。将工作与 Stop 边界绑定到 holder 当前 PTY。 |
| 生命周期、写权限和中断 | `packages/pty-holder/orca-pty-host.ts` | 胶水，引用追加 74。唯一适配读取 owner 快照及有序变化，使用既有写通道发送 Esc。 |
| 生命周期、写权限和中断 | `packages/pty-holder/service.ts`、`index.ts`、`server/daemon-request-router.ts`、`server/daemon-server-options.ts`、`server/daemon-server.ts` | 胶水，引用追加 74。已有 owner-only 快照携带托管会话证据，可信屏幕和原生 idle 注入现有写围栏。公开托管启动函数。 |
| 生命周期、写权限和中断 | `packages/pty-holder-write/screen-draft.ts` | 胶水，引用追加 74。确认 agy 原生边框后把多行输入的提示符交给 Orca 精确 composer 读取器；保留原两段写、模态拒写和单行规则。 |
| 生命周期、写权限和中断 | `packages/tui-runtime/src/session.ts`、两包的 `src/pty-host.ts` | 胶水，引用追加 74。托管会话用原生 Esc；保留旧端口的条件中断，双份接口逐字节一致。 |
| agy 状态投影（上限 40） | `packages/pty-holder/managed/agy-state.ts`、`packages/pty-holder/managed/orca/agent-state-rules-schema.ts`、`packages/tui-runtime-agy/src/agy/profile.ts` | 获批自写。接入 Orca Stop、空闲托盘与 lead fold；绑定原生末步，允许 continuation 字段缺失，并区分前台完成和后台仍在等待。类型仅表达已复制规则的输入形状。 |
| 测试与打包 | `packages/cube/test/integration.test.ts`、`packages/cube/test/fake-tui.ts`、`packages/cube/package.json`、`packages/cube/package-lock.json` | 胶水。模拟 PTY 来自现有 fake composer 并补官方形状的 hook／转录；Codex 重用宿主模拟 app-server。锁文件由 npm 生成。 |
| 上游摘要（追加 76，单列） | `UPSTREAM.json`、`packages/cube/src/index.ts`、`scripts/upstream-follow.sh` | 胶水。读取并更新同步版本和来源路径。跟进脚本用已安装的 lockfile 与 PROVENANCE 基线，不用仅供比较的远端 tip。 |

逐文件 Orca 复制来源及裁剪理由见 [holder PROVENANCE](../pty-holder/PROVENANCE.md#cube-integrate-1-orca-复制件)。
在 holder 中直接复用原有的 `agent-hook-scrub-safe-env.ts`、`shell-argument-quoting.ts` 和 `cross-platform-path.ts`，沿用既有出处。

SOLARS-PILOT-2 WIP 收口。`src/index.ts` 在调用观察者前为受管临时 Codex 会话声明非持久队列。托管角色各用自己的 AppServerHost，并共用同一 Hist 及会话观察者。
