# Changelog

格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [SemVer](https://semver.org/lang/zh-CN/)。

## [0.4.0] - 2026-12-06

按 `PLAN.md` 完成 M0 与 M1：从终端工具变成有浏览器界面的产品。

### 新增

- 宿主 HTTP 服务（`ctx.webServer`）：`/api/health`、`/api/events`（SSE）、`/api/rpc`、静态页面。
- RPC 层：会话（create/list/history/send/cancel）、设置（get/update）、模型列表、工作目录切换，统一错误包装。
- 浏览器单页：流式对话、工具卡片、停止按钮、模型下拉、目录切换；无框架、无构建。
- 设置服务（`ctx.settings`）：校验 + 原子写，损坏文件退回默认。
- 会话事件补全：`session/created`、`request/header`、`workspace/changed`（重放时应用最后一次目录变更）。
- `Agent.cancel()`：Web 与终端都能中断进行中的轮次。
- `--serve`：只跑宿主，不开 REPL。
- 会话管理：`session.list` 合并内存与磁盘、`session.open` 重开历史会话、`session.export` 导出 jsonl/markdown；Web 端会话列表与导出按钮；`Esc` 中断、`Ctrl/Cmd+K` 清屏。
- 自定义插件：`boot/plugin-manager`（发现 / 启停本地插件，入口 `miniDsh.host`，停用即卸载）、Web 端插件面板、RPC `plugin.*`。
- 目标：`goal/goal`（会话目标，写成 `goal/updated` 事件）、`goal/goal-round-driver`（自动续跑，到上限暂停）、`goal/tool-goal`（`goal` 工具）。
- 护栏：`guard/repeat-tool-reminder`（同参数连续 3 次加提醒）。
- MCP：`mcp/mcp-client`（stdio JSON-RPC 客户端）、`mcp/mcp-manager`（登记 / 连接 / 工具注入 `mcp__<server>__<tool>`）、配置 `~/.mini-dsh/mcp.json`；RPC `mcp.list`。
- 技能：`skill/skill` 接缝、`skill/skill-filesystem`（`SKILL.md` frontmatter、项目与用户两级目录、提示词目录）、`skill/tool-skill`（按需加载正文）；RPC `skill.list`。
- 后台作业：`jobs/jobs` 接缝、`jobs/jobs-local` 本机提供者（输出落盘、Windows 杀进程树）、`jobs/tool-jobs` 三个工具；`bash` 支持 `background`；RPC `job.*`；Web 端作业面板。
- 浏览器端改为 React 19 + Vite：`src/client/web` 引导内核 + `src/client/ui-chat` 界面，构建产物 `dist/client` 由宿主托管；Node 与浏览器分成两个 TypeScript 工程。
- 人工介入：`ctx.approval`（超时与取消都按拒绝处理）、`ctx.userQuestions`、审批策略插件（默认 `writes`：bash/write/edit 需确认）、`ask_user` 工具、前端确认与提问弹窗。

## [0.3.0] - 2026-12-06

新增可分发形态：包名 `mini-dsh`，发布后可直接 `npx mini-dsh` 运行。

### 新增

- `bin/mini-dsh.js` 启动器：检查 Node >= 24，加载构建产物并调用 `main()`。
- `tsconfig.build.json`：输出 ESM 到 `lib/`，用 `rewriteRelativeImportExtensions` 把 `.ts` 说明符改写成 `.js`。
- `scripts/check-package.mjs`（`pnpm run pack:check`）：列出 tarball 内容，检查 `private`、`files` 缺项、敏感文件。
- `prepack` 钩子：发布前自动编译，避免漏掉 `lib/`。

### 变更

- `main` / `exports` 指向 `lib/index.js`；`files` 增加 `lib`。
- 仓库内开发仍直接运行 TypeScript（`pnpm start`），只有发布产物需要编译：Node 不允许在 `node_modules` 内做类型擦除。
- README 补齐 `npx` 用法与两种运行方式的差别。
- 精简仓库：移除 `docs/`，学习路线与 Cordis 踩坑记录内联进 README，npm 包只带 `bin`/`lib`/`src`。
- 作者与仓库地址指向 `pengshengjie/mini-dsh`。
- 包名定为 `@chengdureact/mini-dsh`：不带 scope 的 `mini-dsh` 与已存在的 `minidsh` 触发 npm 相似名策略，无法发布；安装后的命令仍为 `mini-dsh`。

## [0.2.0] - 2026-12-06

精简：去掉非核心部件，源码从约 3900 行压到约 3650 行，功能链路不变。

### 移除

- `--mock` 与离线 mock 适配器。测试改为在 `tests/helpers.ts` 里注册脚本适配器，
  产品代码不再有任何"测试模式"分支。
- `core/agent-loop/context-guard.ts`：上下文裁剪不再实现，只保留 `agent/request` 挂载点。
- `cli/ansi.ts`：终端配色层，输出改为纯文本（重定向场景本来就不带色）。

### 变更

- 配置：去掉 `mock` 与 `maxContextTokens` 两个字段；`--temperature` 允许 0，计数类选项仍要求大于等于 1。
- CI 冒烟步骤改为 `--help`（`--mock` 已不存在）。
- 文档、示例与行数统计同步更新。

### 保留

`ls` 工具、分段 system prompt、渲染器与 REPL 分离、JSONL 持久化与 resume。

## [0.1.0] - 2026-12-06

首个可读版本：把 DeepSeek Harness 的核心链路压到约 3900 行。

### 新增

- 会话：追加式事件日志、从日志投影模型历史、JSONL 持久化、`--resume` / `--continue`。
- 循环：turn / step / tool-call 三层，步数上限，中途取消，未落定的工具调用自动补结果。
- 工具：`bash`、`read`、`write`、`edit`、`ls`，zod 生成 JSON Schema，参数校验，超时策略插件。
- 模型：DeepSeek（OpenAI 兼容）流式适配器，含工具调用增量拼装与错误体解析；离线 mock 适配器。
- 上下文：分段 system prompt；预算超限时丢弃最旧的大块工具输出。
- 前端：readline REPL（流式渲染、`/stats`、`/tools`、`/new`、Ctrl-C 打断）与一次性 `--print`。
- 文档：导读路线、架构对照、会话日志、循环、工具、Cordis 事件、扩展、差距清单、术语表。
- 示例：新增工具、新增模型提供方、危险命令拦截策略（均参与类型检查）。
- CI：Linux / macOS / Windows 三平台上跑类型检查与测试。

### 说明

- 这是学习性重写，不是 DeepSeek Harness 的一部分，与 DeepSeek AI 无隶属关系（见 [NOTICE](NOTICE)）。
- 刻意不包含：profile/bundle/loader、沙箱与审批、compaction 摘要、子 agent、MCP、GUI。
