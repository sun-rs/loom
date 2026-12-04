# 来源记录

Orca 固定于 `665ee162a15a52f8238d81194b4689cdb9895ab6`。上游 MIT 许可及版权声明见 `ORCA-LICENSE`。

| 本包文件 | 状态 | 上游路径或适配范围 |
| --- | --- | --- |
| `ORCA-LICENSE` | 原样 | `LICENSE` |
| `src/upstream/orchestration-caller-identity.ts` | 裁剪 | `src/main/runtime/orchestration/addressing/orchestration-caller-identity.ts` · 保留本地 Run 协调者归属，以 Cube 地址替换 pane／Orca 会话标识，去掉远端 peer 和旧邮箱地址。 |
| `src/upstream/run-coordinator-orca-session.ts` | 裁剪 | `src/main/runtime/orchestration/db/runs/run-coordinator-orca-session.ts` · 保留协调者标记与消费者代次相等的校验。入参缩成最小字段，SQL 侧由持久账负责。 |
| `src/upstream/orchestration-compatibility-authority.ts` | 裁剪 | `src/main/runtime/orchestration/terminal-authority/orchestration-compatibility-authority.ts` · 本地 authority／caller 最小类型，PTY、pane 和宿主凭据字段换成 Cube 观察键及可信绑定。 |
| `src/upstream/verify-orchestration-compatibility-caller.ts` | 裁剪 | `src/main/runtime/orchestration/terminal-authority/verify-orchestration-compatibility-caller.ts` · 保留可信来源、实时 authority 和实例完全匹配的门槛。由 Cube 观察与宿主绑定替换 PTY launch/receipt 取证，裁去 SSH、WSL、旧恢复链及宿主继承链。 |
| `src/upstream/worker-terminal-process-liveness.ts` | 裁剪 | `src/main/runtime/orchestration/terminal-authority/release/worker-terminal-process-liveness.ts` · 精确匹配和未知判定逻辑原样保留，将 provider inventory 类型导入缩为本地测试所需字段。端口复用完整实例匹配规则。 |
| `src/upstream/worker-terminal-process-liveness.test.ts` | 原样 | `src/main/runtime/orchestration/terminal-authority/release/worker-terminal-process-liveness.test.ts` |
| `src/index.ts` | 胶水 | Cube 公开挂钩、内存名册、授权生命周期及通道端口。认领与准入复用已核实的 holder coreId、PID、programEpoch、nativeId。 |
| `test/roster.test.ts` | 胶水 | 端口验收用例，覆盖生命周期、隔离、Hist 重启和调度条件。 |
| `package.json` | 胶水 | 名册包入口及检查命令。 |
| `package-lock.json` | 胶水 | npm 生成的依赖锁。 |
| `tsconfig.json` | 胶水 | TypeScript 类型检查，包括上游原测。 |
| `README.md` | 胶水 | Dispatch／邮箱接入合同。 |
| `PROVENANCE.md` | 胶水 | 按文件登记本地改动与 Orca 来源。 |
