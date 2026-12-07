# mini-dsh

[English](README.en.md) | **中文**

**用精简的代码读懂 DeepSeek Harness。**

[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）是一个全插件化的 agent harness：会话日志、工具注册表、模型适配器、agent 循环本身，全都是可替换的插件。核心包加起来约 1.6 万行，第一次读很容易迷路。

这个仓库保持 DSH 的目录形状——`packages/<组>/<包名>/src`、`apps/`、`vendor/`——目录名、文件名、函数名都与源码一致，但每个文件只留核心逻辑：去掉边界情况、兼容层与可恢复性外壳。

## 上手

```bash
pnpm install

DEEPSEEK_API_KEY=sk-... pnpm start                 # 终端 REPL（tui profile）
pnpm dsh --profile headless "看看当前目录"          # 一次性执行，打印结果后退出
pnpm start:web                                      # 浏览器界面：dsh web
pnpm run dev:web                                    # 开发循环：监听重建 + dsh web
```

`pnpm run dev:web` 与源码一样：先构建一次，保持 `apps/web/dist` 随源码重建，并通过 `dsh web` 提供服务。
`--skip-build` 跳过首次构建，`--no-serve` 只保留监听器，`--poll[=ms]` 把监听切到轮询。

需要 Node >= 24。仓库内直接以 TypeScript 运行（原生类型擦除），没有构建步骤。

## Profile

启动就是选一个 profile 挂一棵树：

```bash
pnpm dsh web                 # 等价于 pnpm dsh --profile web
pnpm dsh --profile tui       # 终端 REPL（默认）
pnpm dsh --profile headless "任务"
pnpm dsh --profile web --patch ./extra.yml
pnpm dsh --profile web --dump-config   # 只打印组合后的树，不启动
```

profile 目录在 `$DSH_HOME/profiles/<name>/`：`package.json` 的 `dsh.profile.bundles` 列出 bundle 层，
`cordis.patch.yml` 是你自己的那一层。整棵树由 patch 叠在一份空的根配置上：

```text
bundle 层（base → web-app） → profile 的 cordis.patch.yml → $DSH_HOME/cordis.patch.yml → --patch 覆盖
```

bundle 层里的每一行按 `id` 寻址，后写胜出：

```yaml
# $DSH_HOME/profiles/web/cordis.patch.yml
- id: tool-bash
  disabled: true          # 关掉某个工具

- id: agent-loop
  config:
    maxSteps: 8           # 覆盖配置
```

## 它有什么

| 能力 | 实现 |
|---|---|
| 模型调用 | DeepSeek（OpenAI 兼容）流式 SSE 适配器，默认 `deepseek-flash` |
| 会话 | 追加式事件日志、从日志投影模型历史、JSONL 落盘、`--resume` / `--continue` |
| 循环 | 对外只有 `turn()` 与 `step()` 两个入口；步数上限、中途取消、未落定的工具调用自动补结果 |
| 工具 | `bash` / `read` / `write` / `edit` / `ls`，JSON Schema 自动生成，参数校验，超时保护 |
| 上下文 | 分段 system prompt 组装，段落由插件投稿 |
| 前端 | 浏览器单页（React 19 + Vite：流式对话、工具卡片、审批/提问弹层、待办面板、计划模式标记）+ readline REPL |
| 宿主 | `dsh web` 启动 HTTP 服务：`/api/health`、`/api/events`（SSE）、`/api/rpc` |
| 后台作业 | `bash` 带 `background` 启动；`job_list` / `job_output` / `job_kill` 读取与终止 |
| 技能 | 扫描 `$DSH_HOME/skills` 与 `<cwd>/.mini-dsh/skills` 下的 `SKILL.md`；目录进提示词，正文用 `skill` 工具按需加载 |
| MCP | `$DSH_HOME/mcp.json` 里登记服务端；stdio JSON-RPC 握手后把工具注入为 `mcp__<server>__<tool>` |
| 目标 | 会话可以挂一句话的目标（`ctx.goals` + `goal` 工具）；一轮结束后按目标自动续跑 |
| 待办 | `todo_write` 整表替换；状态记在会话日志里，前端有待办面板 |
| 计划模式 | `plan` 工具进入/退出；计划模式下写工具被拒绝，只读工具照常 |
| 压缩 | `ctx.compaction` 把旧历史折成摘要写入压缩点；`/compact` 命令触发 |
| 定时任务 | `ctx.schedule` + `schedule` 工具；RRULE 子集（DAILY/WEEKLY/MONTHLY/YEARLY），到点投递给 agent |
| 子 agent | `ctx.subagents` + `subagent` 工具；在干净的子会话里跑一轮，交回最终答案 |
| Web | `ctx.web` 接缝 + `web_search` / `web_fetch` 工具；本机 HTTP 抓取 provider |
| 护栏 | 工具超时；同一调用连续 3 次触发提醒 |
| 插件 | `$DSH_HOME/plugins/<name>/package.json` 的 `miniDsh.host` 指向 ESM 入口；Web 端插件页可启停 |
| 人工介入 | 写操作与 shell 需人工确认（可在设置里改为 `always` / `never`）；模型可用 `ask_user` 提问 |

没有实现的部分：沙箱、遥测、GUI、HMR、插件市场、扩展的 LLM provider。

## 目录结构

```text
apps/
  cli/src/bin.ts              dsh 命令行入口（runCli）
  cli/src/args.ts             parseDshArgs：启动器标志与内层参数
  cli/src/profile-boot.ts     bootProfile：解析 profile 并启动
  cli/src/dump-config.ts      runDumpConfig
  cli/src/{repl,renderer}.ts  终端前端
  web/                        浏览器编译壳（index.html、main.tsx、vite.config.mjs）
packages/
  boot/app-boot/              boot、runProfile、profile.ts、profile-context.ts
  boot/cmdline/               provideCmdline、resolveLaunchOptions
  boot/plugin-manager/        本地插件发现与启停（ctx.pluginManager）
  bundle/base/                共享核心的 cordis.patch.yml
  bundle/{web-app,tui,headless}/  三种界面的 patch 与启动
  core/session/               会话日志与内存存储（ctx.sessions）
  session/session-persistence/ JSONL 持久化（ctx.sessionLog）
  core/agent/                 活体 agent 与注册表（ctx.agents）
  core/agent-loop/            默认 turn 驱动器（ctx.agentLoop）
  core/tools/                 工具注册表与执行管线（ctx.tools）
  core/system-prompt/         分段提示词（ctx.systemPrompt）
  llm/llm/                    消息词汇、流式分片、适配器接缝（ctx.llm）
  llm/llm-deepseek/           DeepSeek 适配器
  shell/{shell,bash-local,tool-bash}/
  fs/{fs,tool-fs}/            read / write / edit / ls
  session/working-directory/  工作目录（ctx.workingDirectory）
  settings/settings/          用户偏好（ctx.settings）
  interaction/{user-approval,user-questions,permission-presets,tool-ask-user,commands}/
  goal/{goal,goal-round-driver,tool-goal}/
  todo/tool-todo/             todo_write 工具
  plan/plan-mode/             计划模式
  compaction/{compaction,command-compact}/
  schedule/{schedule,tool-schedule}/
  subagent/{subagent,tool-subagent}/
  web/{web,web-fetch-http,tool-web}/
  guard/{timeout-policy,repeat-tool-reminder}/
  mcp/{mcp-client,mcp-manager}/
  skill/{skill,skill-filesystem,tool-skill}/
  jobs/{jobs,jobs-local,tool-jobs}/
  host/webserver/             宿主 HTTP：健康检查 + SSE + RPC + 静态资源（ctx.webServer）
  api/gateway/                RPC 协议、路由与方法实现
  client/{connection,web,ui-chat,ui-jobs,ui-plugin-manager,ui-session-panel}/
  util/{config,env,error,text,home-paths,launch-environment,official-bundles}/
vendor/                       cordis、cosmokit、schemastery、loader、include（源码同款）
scripts/dev-web.ts            Web 开发循环
```

跨包引用一律用 `@/` 别名指向仓库根：`@/packages/core/tools/src/index.ts`。
Node 端由 `scripts/alias-hooks.mjs`（`module.registerHooks`）解析，浏览器端由 vite alias 解析。

## 和 DSH 的规模对照

| mini-dsh | 行数 | DSH 对应 | DSH 行数 |
|---|---|---|---|
| `core/session` | ~370 | `packages/core/session` | ~3547 |
| `core/tools` | ~300 | `packages/core/tools` | ~4138 |
| `core/agent-loop` | ~355 | `packages/core/agent-loop` | ~1993 |
| `llm` | ~540 | `packages/llm/llm` + `llm-deepseek` | ~7600 |
| `boot/app-boot` | ~230 | `packages/boot/app-boot` + loader | ~5300 |

差的是可配置性与可恢复性，不是主链路。

## 开发

```bash
pnpm run typecheck    # tsc --noEmit（宿主 + 浏览器端）
pnpm test             # node --test
pnpm run build:web    # 构建 apps/web/dist
```

测试用 `tests/helpers.ts` 里注册的脚本适配器代替真实模型，不需要凭据。
