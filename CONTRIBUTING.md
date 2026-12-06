# 贡献指南

这是一个**教学优先**的项目：它存在的意义是让人看懂 DSH 的骨架，而不是成为另一个 agent 框架。所有取舍都服从这一点。

## 什么样的改动会被接受

- 修正理解错误：文档里对 DSH 的描述与上游不符，或者代码行为与文档不符。
- 让骨架更清楚：删掉一层不必要的抽象、把隐式行为写成显式、把命名对齐 DSH。
- 补教学材料：新的示例、把踩过的坑写进 README 或代码注释。
- 修 bug，但前提是不破坏"能看懂"这个目标。

## 什么样的改动大概率不会被接受

- 为了功能而加依赖。当前只有 `@deepseek-ai/cordis` 与 `zod`；新依赖必须删掉比它带来的理解成本更多的代码。
- 加 GUI、沙箱、MCP、子 agent 等 DSH 已有、但会淹没主链路的能力。想加这些，请去读 DSH 本身。
- 把循环改复杂。`src/core/agent-loop/index.ts` 的复杂度是项目预算：新增分支要能说清"为什么它不属于策略插件"。
- 纯格式化改动（除非同时修了内容）。

## 本地开发

```bash
pnpm install
pnpm run typecheck     # tsc --noEmit
pnpm test              # node --test "tests/*.test.ts"
pnpm start             # 接真实模型（需要 .env 里的 DEEPSEEK_API_KEY）
```

Node >= 24（直接用原生 TypeScript 执行，没有构建步骤）。

## 代码约定

- **注释用中文，标识符用英文。** `@module`、`@param`、`@returns`、`@throws`、`@mode` 这些标签保留英文，因为它们是机器读的。
- **一个文件一个职责**，文件名对应 DSH 的包名（见 `README.md` 的目录结构）。
- **行为变更必须带测试。** 测试描述的是*行为*，不是实现；改行为时一起改测试，并在 PR 里说明为什么旧行为过时了。
- **错误要么是结构化失败，要么是给模型看的结果。** 工具内部的失败折成 `isError: true` 的返回值，不抛异常。
- **注册一律走 `ctx.effect()` 或 `ctx.on()`。** 没有 disposer 的注册会在卸载时泄漏。

## 提交与 PR

- 提交信息用祈使句，一行说清改了什么：`docs: 补充 turn/step 边界说明`。
- PR 描述里请回答三个问题：**动机是什么 / 对应 DSH 的哪个包或文档 / 你跑了哪些检查**。
- 如果改动会影响读者对 DSH 的理解，请同时更新 README 与相关注释。

## 发布流程

包名是 `@chengdureact/mini-dsh`（scoped，发布必须带 `--access public`）。使用的是 npm 官方 registry，注意本机 `~/.npmrc` 若指向 npmmirror 镜像，登录与发布都要显式带 `--registry`。

发布前的完整检查：

```bash
pnpm run check        # 类型检查 + 测试
pnpm run build        # 生成 lib/（Node 不允许在 node_modules 里擦除类型，必须编译）
pnpm run pack:check   # 打印 tarball 会包含哪些文件，并挡掉 private/缺文件/敏感文件
npm publish --registry=https://registry.npmjs.org/ --access public
```

`prepack` 钩子会自动跑一次 `tsc -p tsconfig.build.json`，所以直接 `npm publish` 也不会漏掉构建。

本地验证发布产物（不污染全局）：

```bash
mkdir /tmp/pack-test && cd /tmp/pack-test
npm init -y
npm install /path/to/mini-dsh-<version>.tgz
npx mini-dsh --help          # 等价于用户从 npm 装完后的体验
```

首次发布前记得把 `package.json` 里的 `repository`、`homepage`、`bugs` 从 `your-name` 占位符换成真实仓库地址。

## 许可

提交即表示同意以 [MIT](LICENSE) 许可发布。上游归属见 [NOTICE](NOTICE)。
