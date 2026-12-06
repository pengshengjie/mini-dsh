# mini-dsh

[English](README.en.md) | **中文**

**2000 行代码读懂 DeepSeek Harness。**

[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）是一个全插件化的 agent harness：会话日志、工具注册表、模型适配器、agent 循环本身，全都是可替换的插件。核心包加起来约 1.6 万行，第一次读很容易迷路。

这个仓库把那条主链路单独重写了一遍：同样的分层、同样的命名，去掉一切"可配置"与"可恢复"的工程外壳，只留下「模型 → 工具 → 模型」怎么跑起来。

## 上手

```bash
npx @chengdureact/mini-dsh --print "看看当前目录"   # 免安装，跑一轮
npx @chengdureact/mini-dsh                          # 交互式 REPL
```

全局安装：

```bash
npm i -g @chengdureact/mini-dsh
mini-dsh --print "看看当前目录"   # 装完命令是 mini-dsh
```

浏览器界面：

```bash
pnpm run build:web                        # 首次：构建浏览器端（产物 dist/client）
node src/index.ts --serve --port 62620   # 只跑宿主，打开 http://127.0.0.1:62620
node src/index.ts --port 62620           # 同一进程里同时开终端 REPL 与 web
pnpm run dev:web                          # 开发模式：增量重建 dist（改完刷新浏览器）
pnpm run dev:web:hmr                      # 需要 HMR 时用（要求 esbuild 能写 node_modules）
```

本地开发：

```bash
pnpm install

DEEPSEEK_API_KEY=sk-... pnpm start       # 接真实模型，进入 REPL
node src/index.ts --print "看看当前目录"  # 一次性执行
node src/index.ts --continue             # 继续上次会话
```

需要 Node >= 24。仓库内直接以 TypeScript 运行，没有构建步骤；npm 包使用编译产物 `lib/`（Node 不允许在 `node_modules` 里擦除类型），由 `prepack` 自动生成。

## 它有什么

| 能力 | 实现 |
|---|---|
| 模型调用 | DeepSeek（OpenAI 兼容）流式 SSE 适配器，默认 `deepseek-flash` |
| 会话 | 追加式事件日志、从日志投影模型历史、JSONL 落盘、`--resume` / `--continue` |
| 循环 | 对外只有 `turn()` 与 `step()` 两个入口；步数上限、中途取消、未落定的工具调用自动补结果 |
| 工具 | `bash` / `read` / `write` / `edit` / `ls`，JSON Schema 自动生成，参数校验，超时保护 |
| 上下文 | 分段 system prompt 组装，段落由插件投稿 |
| 前端 | 浏览器单页（React 19 + Vite：流式对话、工具卡片、审批/提问弹层、停止、模型与目录切换）+ readline REPL + `--print` |
| 宿主 | `--serve` / `--port` 启动 HTTP 服务：`/api/health`、`/api/events`（SSE）、`/api/rpc` |
| 后台作业 | `bash` 带 `background` 启动；`job_list` / `job_output` / `job_kill` 读取与终止；输出落盘，Web 端有作业面板 |
| 技能 | 扫描 `~/.mini-dsh/skills` 与 `<cwd>/.mini-dsh/skills` 下的 `SKILL.md`；目录进提示词，正文用 `skill` 工具按需加载 |
| MCP | `~/.mini-dsh/mcp.json` 里登记服务端；stdio JSON-RPC 握手后把工具注入为 `mcp__<server>__<tool>` |
| 目标 | 会话可以挂一句话的目标（`ctx.goals` + `goal` 工具）；一轮结束后按目标自动续跑，到上限自动暂停 |
| 护栏 | 工具超时；同一调用连续 3 次触发提醒 |
| 插件 | `~/.mini-dsh/plugins/<name>/package.json` 的 `miniDsh.host` 指向 ESM 入口；Web 端插件页可启停，停用即卸载 |
| 会话管理 | Web 端会话列表（内存 + 磁盘，可切换）、Markdown/JSONL 导出；快捷键 `Esc` 中断、`Ctrl/Cmd+K` 清屏 |
| 人工介入 | 写操作与 shell 需人工确认（可在设置里改为 `always` / `never`）；模型可用 `ask_user` 提问 |

没有实现的部分：profile/bundle/loader、沙箱与审批、compaction、子 agent、MCP、GUI、遥测。

## 目录结构

```text
src/
  index.ts                     应用入口：解析配置 → 挂载插件 → 开会话 → 交给前端
  core/session/                会话日志与内存存储（ctx.sessions）
  core/session/persistence.ts  JSONL 持久化（ctx.sessionLog）
  core/agent/                  活体 agent 与注册表（ctx.agents）
  core/agent-loop/             默认 turn 驱动器（ctx.agentLoop）
  core/tools/                  工具注册表与执行管线（ctx.tools）
  core/system-prompt/          分段提示词（ctx.systemPrompt）
  llm/llm/                     消息词汇、流式分片、适配器接缝（ctx.llm）
  llm/llm-deepseek/            DeepSeek 适配器
  shell/shell/                 shell 能力接缝（ctx.shell）
  shell/bash-local/            本机 PowerShell / bash 提供者
  shell/tool-bash/             bash 工具
  fs/fs/                       文件系统服务（ctx.fs）
  fs/tool-fs/                  read / write / edit / ls
  session/working-directory/   工作目录（ctx.workingDirectory）
  settings/settings/           用户偏好（ctx.settings）
  interaction/user-approval/   审批（ctx.approval）
  interaction/user-questions/  提问（ctx.userQuestions）
  interaction/permission-presets/ 审批策略插件
  interaction/tool-ask-user/   ask_user 工具
  goal/goal/                   会话目标（ctx.goals：create / pause / resume / complete / get）
  goal/goal-round-driver/      目标续跑驱动（监听 turn/end）
  goal/tool-goal/              goal 工具
  guard/timeout-policy/        工具超时策略
  guard/repeat-tool-reminder/  重复调用提醒
  mcp/mcp-client/              stdio JSON-RPC 客户端（initialize / tools/list / tools/call）
  mcp/mcp-manager/             服务端登记、连接、工具注入（ctx.mcpManager）
  skill/skill/                 技能接缝（ctx.skills：list / get / snapshot）
  skill/skill-filesystem/      扫描 SKILL.md（frontmatter + 正文），并往提示词里加目录
  skill/tool-skill/            skill 工具
  jobs/jobs/                   作业接缝（ctx.jobs：start / list / read / kill）
  jobs/jobs-local/             本机子进程提供者（输出内存 + 落盘）
  jobs/tool-jobs/              job_list / job_output / job_kill
  boot/plugin-manager/         本地插件发现与启停（ctx.pluginManager）
  host/webserver/              宿主 HTTP：健康检查 + SSE + RPC + 静态资源（ctx.webServer）
  api/gateway/                 RPC 协议、路由与方法实现
  client/web/                  浏览器引导内核（main.tsx、transport.ts、interfaces.css）
  client/ui-chat/              对话界面（React 组件）
  client/ui-jobs/              作业面板（React 组件）
  client/ui-plugin-manager/    插件面板（React 组件）
  client/ui-session-list/      会话列表（React 组件）
  cli/{repl,renderer}.ts       终端前端
  util/{config,env,errors,text}.ts 配置、.env、结构化错误、截断
dist/client/                   vite 构建产物，由 host/webserver 托管
examples/                      三个可编译的扩展示例
```

## 和 DSH 的规模对照

| mini-dsh | 行数 | DSH 对应 | DSH 行数 |
|---|---|---|---|
| `core/session` | 305 | `packages/core/session` | ~3547 |
| `core/tools` | 298 | `packages/core/tools` | ~4138 |
| `core/agent-loop` | 343 | `packages/core/agent-loop` | ~1993 |
| `llm` | 535 | `packages/llm/llm` + `llm-deepseek` | ~7600 |
| `index.ts` | 205 | `packages/boot/app-boot` + loader | ~5300 |

差的是可配置性与可恢复性，不是主链路。

## 开发

```bash
pnpm run typecheck    # tsc --noEmit（含 examples/）
pnpm test             # node --test，34 条测试
pnpm run check        # 两者串行
pnpm run build        # 生成发布产物 lib/
pnpm run pack:check   # 打印 npm 包会包含哪些文件
```

测试用 `tests/helpers.ts` 里注册的脚本适配器代替真实模型，CI 不需要凭据；CI 在 Linux / macOS / Windows 三平台跑类型检查、测试、发布入口冒烟与打包检查。
