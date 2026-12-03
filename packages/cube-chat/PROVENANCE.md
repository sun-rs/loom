# Cube Chat 来源

Super 追加 85 批准复制 pi-tui，并允许新增自写不超过 350 行，含 Cube 接线与模拟交互测试。

| 文件 | 来源 |
| --- | --- |
| `vendor/pi-tui/dist/**/*` | 从 `@earendil-works/pi-tui@1.8.0` 的 npm tarball 原样复制所有 .js 和 .d.ts。裁掉 source map、可选原生扩展、上游包脚本和组件说明。运行代码保留发布包原有注释及 MIT 授权。 [npm tarball](https://registry.npmjs.org/@earendil-works/pi-tui/-/pi-tui-1.8.0.tgz) |
| `vendor/pi-tui/LICENSE` | 原样复制上游 v1.8.0 MIT 版权头和全文。 [许可证](https://github.com/earendil-works/pi/blob/867444aa64f64a5dd69efe74a620530fa5fd37ea/LICENSE) |
| `src/cli.ts` | Cube 注册表、启动参数和宿主配置接线。 |
| `src/chat.ts` | OAR 会话控制、observe 状态与 pi-tui 输入、渲染生命周期接线。 |
| `src/view.ts` | 将 OAR 投影映射到 pi-tui 组件。 |
| `test/chat.test.ts`、`test/scripted.ts` | 模拟交互与 OAR scripted 终端演示。 |

npm Tarball SHA-512 为 `e3h1m8G9t3D7YlbqjqrukVurH6aAuzzSepNbyP6b8xsyvxEUNe4IKLbxXKMd5g6nHhwbvgZmp8LeKdFZVan6gw==`。
