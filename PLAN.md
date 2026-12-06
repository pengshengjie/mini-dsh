# mini-dsh v2 计划：从教学骨架到最小可用的产品

> 目标：在保留"每个模块都能读懂"的前提下，把 mini-dsh 从 3.6k 行的教学骨架，扩展成 12k–18k 行的**功能完备但每项都最简可用**的 agent 产品，并保持与 `deepseek-harness` 的结构对应关系。
>
> 本文档只写计划，不含实现。评审通过后按 M0 → M7 顺序推进。

## 1. 目标与非目标

### 目标

1. **核心链路可用**：浏览器里能开对话、看到流式输出、能中断、能选模型、能切工作目录。
2. **可扩展**：能装自定义插件（宿主侧 + 客户端侧），能接 MCP server，能加载 skill。
3. **有长期任务能力**：后台作业（jobs）、会话目标（goal）、护栏（guard）、人工介入（approval / 提问）。
4. **每项都是垂直切片**：一项功能 = UI + API + service + 测试，四件齐了才算完成。
5. **结构对齐 DSH**：目录名、`ctx` 服务键、事件名尽量沿用，方便对照阅读。

### 非目标（明确不做）

- 兼容 DSH 的会话格式历史版本与迁移链（只保留当前格式）。
- 遥测、账号体系、桌面端（Electron）、IM 接入、团队协作、workflow 编排。
- 插件市场与远程分发（只支持本地目录插件与手工安装）。
- 多用户与权限模型（单用户、单机、单进程）。

## 2. 现状基线

| 模块 | 行数 | 说明 |
|---|---|---|
| `src/core/session` | 305 + 151 | 会话日志 + JSONL 持久化 |
| `src/core/agent` + `agent-loop` | 99 + 343 | agent 与 turn/step 循环 |
| `src/core/tools` | 298 + 73 | 工具注册表 + 超时策略 |
| `src/core/system-prompt` | 93 + 61 | 分段提示词 |
| `src/llm` | 283 + 252 | 适配器接缝 + DeepSeek |
| `src/shell` + `src/fs` | 234 + 246 | 能力接缝 |
| `src/tools/*` | 309 | bash / read / write / edit / ls |
| `src/cli` | 309 | REPL + 流式渲染 |
| `src/util` + `index.ts` | 448 + 205 | 配置、env、错误、文本；组装 |
| **合计** | **3651** | 测试 855 行 / 34 条 |

缺口：没有 HTTP 层、没有浏览器 UI、没有交互（审批/提问）、没有后台作业、没有 MCP、没有 skill、没有 goal/guard、没有插件加载、没有设置与凭据存储。

## 3. 目标架构

保持**单包 + 目录分组**（不引入 monorepo，避免 workspace 复杂度），新增目录与 `ctx` 服务键：

```text
src/
  core/            既有：session, agent, agent-loop, tools, system-prompt
  llm/             既有 + 多 provider 路由
  shell/ fs/       既有
  settings/        新增  ctx.settings        设置读写（JSON，含模型、默认目录）
  credentials/     新增  ctx.credentials     密钥（文件 0600 + 环境变量兜底）
  workspace/       新增  ctx.workspace       工作目录选择与最近列表
  interaction/     新增  ctx.approval        审批
                   新增  ctx.userQuestions   向用户提问
  jobs/            新增  ctx.jobs            后台作业（本地进程实现）
  skill/           新增  ctx.skills          技能注册与加载
  mcp/             新增  ctx.mcpManager      MCP server 管理 + 工具注入
  goal/            新增  ctx.goals           会话目标与自动续跑
  guard/           新增  ctx.guards          循环护栏（重复工具、步数、超时）
  extensions/      新增  ctx.plugins         本地插件加载与管理
  api/             新增  RPC 控制器（session / settings / jobs / plugins / mcp）
  host/            新增  ctx.webServer       HTTP + SSE + 静态资源
  client/          新增  浏览器端（无构建步骤之外的框架）
  cli/             既有，保留（终端仍是第一入口）
```

### 传输与协议

- **HTTP**：`GET /api/events`（SSE 事件流）、`POST /api/rpc`（JSON-RPC 2.0 单次请求）。
- **事件**：复用现有 `ctx.emit` 族事件（`llm/chunk`、`tool/start|end`、`turn/*`、`step/*`），SSE 侧做 `sessionId` 过滤与背压丢弃。
- **RPC 方法**（最小集）：
  `session.create / session.list / session.send / session.cancel / session.history /
   settings.get / settings.set / models.list / workspace.set / jobs.* / plugins.* / mcp.* / approval.respond`

### 存储

| 数据 | 位置 | 格式 |
|---|---|---|
| 会话 | `~/.mini-dsh/sessions/<id>.jsonl` | 现有事件日志 |
| 设置 | `~/.mini-dsh/settings.json` | 明文 JSON |
| 凭据 | `~/.mini-dsh/credentials.json` | JSON，文件权限 0600 |
| 作业 | `~/.mini-dsh/jobs/<id>/` | meta.json + stdout.log |
| 技能 | `<cwd>/.mini-dsh/skills/`、`~/.mini-dsh/skills/` | `SKILL.md` + 附带文件 |
| 插件 | `~/.mini-dsh/plugins/<name>/` | 包目录，`package.json` 带 `miniDsh` 字段 |

## 4. 功能规格（逐项）

每一项给出：DSH 对应实现 → mini 目标行数 → 接口 → 验收标准 → 刻意裁剪。

### 4.1 核心 UI 对话页面

- DSH：`client/ui-conversation` 14.5k + `client/ui-chat` 12.3k + `client/web` 846 + `client/connection` 2.1k。
- mini 目标：**3,000 行**（`src/client`）。
- 接口：订阅 SSE；`session.send` / `session.cancel`；消息渲染（markdown 子集：标题/列表/代码块/表格）、工具卡片、流式光标。
- 验收：浏览器打开 → 输入 → 看到流式正文与工具卡片 → 点"停止"立刻中断 → 刷新后历史仍在。
- 裁剪：不做虚拟滚动、不做富文本编辑、不做附件上传、不做多会话侧栏的拖拽。

### 4.2 工作目录

- DSH：`session/working-directory` 292 + `context/*`（时间、文件引用、agent 指令）。
- mini 目标：**350 行**（`src/workspace` + `api` 一个方法 + UI 一行按钮）。
- 接口：`ctx.workspace.set(agent, path)`、`ctx.workspace.get(session)`；UI 顶部显示并可切换；切换写入会话事件（可审计）。
- 验收：切换目录后 `bash` / `read` 的相对路径基准随之变化；刷新后保持。
- 裁剪：不做目录选择器的原生对话框、不做多根工作区。

### 4.3 模型选择

- DSH：`llm/*` 多 provider + `client/ui-model-selection` 922 + `core/agent-default-model` 86。
- mini 目标：**700 行**（`src/llm/router.ts` + settings + UI 下拉）。
- 接口：`ctx.llm.register(adapter)` 已有；新增 `ctx.llm.available()` 与 `settings.models`；会话请求按 `session.meta.model` 路由。
- 验收：UI 切换模型后，下一次请求走新模型（可在会话日志 `request/header` 看到）；重启后仍是该模型。
- 裁剪：不做按 agent preset 的模型矩阵、不做成本估算。

### 4.4 终止（含 Web 端停止按钮）

- DSH：`Agent.cancel()` + `api/session-controller` 的取消通道。
- mini 目标：**200 行**。
- 接口：`ctx.agentLoop.turn(agent, input, { signal })` 已有；新增 `Agent.cancel(cause)`，把 controller 挂在 agent 上，`session.cancel` RPC 触发。
- 验收：Web 与终端都能在 1 秒内停止流式输出；会话记录 `turn/end reason=aborted`，未落定工具调用补齐。
- 裁剪：不做取消原因分类学、不做排队输入的取消。

### 4.5 自定义插件

- DSH：`extensions/cordis-host-runner` 16.7k + `cordis-client-runner` 11.3k + `boot/plugin-manager` 4.1k。
- mini 目标：**2,000 行**（`src/extensions` + `boot` 挂载 + 管理 UI）。
- 接口：插件目录含 `package.json`（`miniDsh.host` 指向 ESM 入口），宿主侧 `await import()` 后 `ctx.plugin()`；客户端插件同理（`miniDsh.client`，由页面动态 `import()`）。管理 RPC：`plugins.list / plugins.enable / plugins.disable`。
- 验收：写一个 `hello` 插件（注册一个工具 + 一个 UI 面板），放进插件目录，重启后工具出现、面板可见；禁用后消失。
- 裁剪：不做远程安装、不做版本约束解析、不做 HMR。

### 4.6 Goal（会话目标）

- DSH：`goal/goal` 1207 + `goal-round-driver` 475 + `tool-goal` 445。
- mini 目标：**800 行**。
- 接口：`ctx.goals.create/edit/pause/resume/complete/get(agent)`；目标作为会话事件记录；`goal-round-driver` 在 `turn/end` 后判断"是否还需要一轮"并自动续跑（带最大轮数与停止条件）。
- 验收：设一个"修好测试"的目标，模型多轮推进；点"暂停"后不再自动续跑；完成后状态变为 complete 并停止。
- 裁剪：不做目标树、不做跨会话目标。

### 4.7 Guard（循环护栏）

- DSH：`guard/timeout-policy` 74 + `guard/repeat-tool-reminder` 224。
- mini 目标：**500 行**。
- 接口：三个插件挂事件 —— 工具超时（已有）、重复工具提醒（同一工具同参数连续 N 次 → 注入提醒）、步数/预算耗尽（`turn()` 里已有，补一个可配置阈值与提示）。
- 验收：连续三次相同 `bash` 调用被拦下并给出提醒；超时与步数上限在 UI 上有可读提示。
- 裁剪：不做沙箱策略、不做 token 预算精算。

### 4.8 Jobs（后台作业）

- DSH：`jobs/jobs` 667 + `jobs-local` 985 + `tool-jobs` 658 + `api/job-controller` 924。
- mini 目标：**1,200 行**。
- 接口：`ctx.jobs.start({ command, cwd }) → { id }`、`jobs.list/get/output/kill`；状态机 `running → exited|killed|failed`；输出落盘并增量读取；模型侧 `job_start / job_output / job_kill` 三个工具。
- 验收：启动 `npm run dev` 类长任务，UI 面板能看到输出增长、能杀掉；会话重启后作业列表仍在（进程不跨重启存活，状态标为 `lost`）。
- 裁剪：不做跨重启保活、不做资源限额。

### 4.9 MCP

- DSH：`mcp/mcp-client` 3389 + `mcp-manager` 795 + `mcp-resources` 203。
- mini 目标：**1,500 行**。
- 接口：JSON-RPC over stdio；`ctx.mcpManager.register(name, {command,args,env})`、`connect`、`list`；把远端 `tools/list` 映射为 `ctx.tools` 条目（命名 `mcp__<server>__<tool>`）；resources 只做列出与读取。
- 验收：接一个公开的 MCP server（如 filesystem），工具出现在 `/tools` 与 UI，调用能返回；断开后工具消失。
- 裁剪：不做 OAuth、不做 prompts、不做采样、不做 SSE 传输。

### 4.10 Skill（技能）

- DSH：`skill/skill` 825 + `skill-filesystem` 984 + `tool-skill` 428。
- mini 目标：**900 行**。
- 接口：扫描 `~/.mini-dsh/skills` 与 `<cwd>/.mini-dsh/skills` 下的 `SKILL.md`（YAML frontmatter + 正文）；`ctx.skills.list/get`；`tool-skill` 暴露 `skill(name)` 工具，返回正文注入上下文；system prompt 里只放名字与一句话描述。
- 验收：放一个 `hello/SKILL.md`，模型能通过工具读到正文并按内容行事。
- 裁剪：不做脚本执行、不做远程技能源。

### 4.11 人工介入（审批 + 提问）

- DSH：`interaction/user-approval` 394 + `user-questions` 916 + `tool-ask-user` 315 + `permission-presets` 590。
- mini 目标：**1,000 行**。
- 接口：`ctx.approval.request({ tool, args, reason })` 返回 `allow/deny`，默认策略为"写操作与 shell 需确认"；`ctx.userQuestions.ask({ question, options })` 阻塞等待 UI 回答；两者都通过 SSE 推事件、RPC 回结果，并带超时。
- 验收：模型请求 `bash rm -rf` → UI 弹确认 → 拒绝后工具返回 `DENIED`；模型提问 → UI 输入 → 答案回到工具结果。
- 裁剪：不做策略继承与租户级权限。

## 5. 里程碑

每个里程碑都可独立交付、独立验收；M1 结束即可作为"最小可用产品"对外。

| # | 里程碑 | 内容 | 预估行数 | 累计 |
|---|---|---|---|---|
| M0 | 基座重构 | agent/session 边界、事件补全（`session/created`、`request/header`）、settings 骨架、RPC 类型定义 | 800 | 4.4k |
| M1 | **Web 垂直切片** | `host/webserver` + SSE + RPC + 最小 chat UI + 中止 + 工作目录 + 模型选择 | 3,000 | 7.4k |
| M2 | 人工介入 | approval + userQuestions + 权限预设 + UI 弹窗 | 1,000 | 8.4k |
| M3 | Jobs | 作业服务 + 三个工具 + UI 面板 | 1,200 | 9.6k |
| M4 | Skill | 扫描/加载 + `skill` 工具 + 目录 UI | 900 | 10.5k |
| M5 | MCP | stdio 客户端 + 工具注入 + 管理 UI | 1,500 | 12.0k |
| M6 | Goal + Guard | 目标状态机 + 自动续跑 + 重复调用护栏 | 1,300 | 13.3k |
| M7 | 自定义插件 | 宿主/客户端插件加载 + 管理页 + 示例插件 | 2,000 | 15.3k |
| M8 | 打磨 | 会话列表与搜索、导出、快捷键、i18n 骨架 | 1,200 | 16.5k |

测试与文档约占总量的 25%（不计入上表），最终仓库规模约 **20k 行**（含测试）。

## 6. 关键技术决策

| 决策 | 选择 | 理由 | 备选 |
|---|---|---|---|
| 前端框架 | **Preact + htm**（无构建）或纯 TS DOM 助手 | 4 KB、无 JSX 编译、能在浏览器直接跑 ESM | React（依赖重）、Vue（模板编译） |
| 传输 | **SSE + POST JSON-RPC** | 调试简单、`curl` 可测、无需握手库 | WebSocket（全双工但更多状态） |
| 会话存储 | 沿用 JSONL 事件日志 | 已有投影与 resume，无需第二套 | SQLite（更复杂，M3 后再评估） |
| 插件隔离 | 同进程 `import()`，显式目录 | 与 Cordis 模型一致；失败可见 | 子进程（更安全，代价大） |
| 凭据 | 文件 0600 + 环境变量兜底 | 简单且不依赖 keychain | 系统钥匙串（各平台实现差异大） |
| 单包 vs monorepo | **单包** | 目录分组已足够；避免 workspace 复杂度 | workspaces（DSH 的选择，规模不匹配） |

## 7. 质量门槛

每个里程碑合并前必须满足：

1. `tsc --noEmit` 0 错误；`node --test` 全绿；
2. 新增 controller 至少一条 e2e：`boot → RPC → 断言会话事件`；
3. UI 变更附一张截图（或用 headless 脚本断言关键 DOM 存在）；
4. 单个文件 ≤ 350 行；新增依赖需在 PR 说明"删掉了什么代码"；
5. 每个新 `ctx` 服务在 README 的模块表里有一行说明。

## 8. 风险与对策

| 风险 | 对策 |
|---|---|
| 范围蔓延（16k → 30k） | 里程碑锁定"最小可用"；新想法先记 `BACKLOG.md`，不进当前里程碑 |
| UI 工程量被低估 | M1 用无框架单页；复杂交互（拖拽、富文本）明确不做 |
| MCP / 插件带来安全面 | 默认关闭，配置里显式启用；插件目录打印绝对路径到日志 |
| 事件协议反复 | M0 先把 RPC 与事件类型定稿，之后只加不改 |
| 与 DSH 逐渐脱节 | 每个模块在 README 标注"对应 DSH 的哪个包"，PR 模板要求填写 |

## 9. 交付节奏

建议每个里程碑 1.5–2 周（按业余时间）。M1 完成时发布 `0.4.0`，M5 完成时发布 `0.5.0`，M7 完成时 `1.0.0`。

## 10. 进度

| 里程碑 | 状态 | 已完成 |
|---|---|---|
| R1 结构对齐 | ✅ 完成 | 目录与文件按 DSH 的 `packages/<组>/<包>` 重排：`llm/llm`、`llm/llm-deepseek`、`shell/{shell,bash-local,tool-bash}`、`fs/{fs,tool-fs}`、`session/working-directory`、`settings/settings`、`interaction/*`、`guard/timeout-policy`、`host/webserver`、`api/gateway`；四个文件工具合成 `fs/tool-fs`；新增 `ctx.workingDirectory` |
| M0 基座重构 | ✅ 完成 | `Agent.beginTurn/endTurn/cancel`；`session/created` 事件；`request/header` 会话事件；`ctx.settings`（校验 + 原子写）；`api/protocol.ts` 类型定稿；`ctx.webServer`（`/api/health`、SSE `/api/events`）；8 条新测试 |
| M1 Web 垂直切片 | ✅ 完成 | `POST /api/rpc` 九组方法；SSE 流式（含 `llm/chunk`）；无框架前端（对话、工具卡片、停止、模型下拉、目录切换）；`--serve` 只跑宿主 |
| M2 人工介入 | ✅ 完成 | `ctx.approval`（超时/取消即拒绝）、`ctx.userQuestions`、策略插件（bash/write/edit 需确认）、`ask_user` 工具、前端弹窗、RPC 回传 |
| R2 Web 技术栈 | ✅ 完成 | 前端换成 React 19 + Vite：`client/web`（main.tsx / transport.ts / interfaces.css）+ `client/ui-chat`（App.tsx）；`vite.config.ts` 构建到 `dist/client`；宿主托管该目录，未构建时返回 503 提示；Node 与浏览器两个编译器面（`tsconfig.json` / `tsconfig.client.json`） |
| M3 Jobs | ✅ 完成 | `jobs/jobs`（接缝）+ `jobs/jobs-local`（子进程、输出内存 + 落盘、Windows 杀进程树）+ `jobs/tool-jobs`（job_list / job_output / job_kill）；`bash` 增加 `background`；RPC `job.list/output/kill`；`client/ui-jobs` 面板 |
| M4 Skill | ✅ 完成 | `skill/skill`（ctx.skills：register / list / get / snapshot）+ `skill/skill-filesystem`（SKILL.md frontmatter 解析、项目/用户两级目录、提示词目录）+ `skill/tool-skill`（`skill` 工具）；RPC `skill.list` |
| M5 MCP | ✅ 完成 | `mcp/mcp-client`（stdio 换行分隔 JSON-RPC：initialize / tools/list / tools/call，带超时与退出处理）+ `mcp/mcp-manager`（register / list / connect / disconnect，工具以 `mcp__<server>__<tool>` 注入，断开即撤销，配置读 `~/.mini-dsh/mcp.json`）；RPC `mcp.list` |
| M6 Goal + Guard | ✅ 完成 | `goal/goal`（ctx.goals：create / edit / pause / resume / complete / disarm / advance，状态写成 `goal/updated` 会话事件）+ `goal/goal-round-driver`（监听 `turn/end`，到 `MINI_DSH_GOAL_MAX_ROUNDS` 自动暂停）+ `goal/tool-goal`（`goal` 工具）+ `guard/repeat-tool-reminder`（同参数连续 3 次加提醒） |
| M7 自定义插件 | ✅ 完成 | `boot/plugin-manager`（`ctx.pluginManager`：discover / list / enable / disable，入口按 `miniDsh.host` 动态 `import()`，停用即 dispose fiber）+ `client/ui-plugin-manager` 面板 + RPC `plugin.list/enable/disable` |
| M8 打磨 | ✅ 完成 | 会话列表（`session.list` 合并内存与磁盘、`session.open` 重开、`client/ui-session-list`）+ 导出（`session.export`：jsonl / markdown + 前端下载）+ 快捷键（`Esc` 中断、`Ctrl/Cmd+K` 清屏） |

**M0–M8 全部完成。** 当前仓库：源码 7738 行 / 51 文件（含浏览器端），测试 2200 行 / 18 文件（80 条），全部通过。

