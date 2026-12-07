# mini-dsh

**English** | [中文](README.md)

**Read DeepSeek Harness in a miniature of itself.**

[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH) is an everything-is-a-plugin agent harness: the session log, the tool registry, the model adapters and the agent loop are all replaceable plugins. Its core packages total roughly 16k lines, which makes a first read hard.

This repository keeps DSH's directory shape — `packages/<group>/<name>/src`, `apps/`, `vendor/` — with directory names, file names and function names identical to the source, but each file keeps only the core logic: no edge cases, compatibility layers or recovery shells.

## Getting started

```bash
pnpm install

DEEPSEEK_API_KEY=sk-... pnpm start              # terminal REPL (tui profile)
pnpm dsh --profile headless "look around"       # one-shot: answer, print, exit
pnpm start:web                                   # browser UI: dsh web
pnpm run dev:web                                 # dev loop: rebuild watcher + dsh web
```

`pnpm run dev:web` behaves as in the source: build once, keep `apps/web/dist` rebuilt on source edits, and serve through `dsh web`.
`--skip-build` skips the first build, `--no-serve` keeps only the watchers, `--poll[=ms]` switches watching to polling.

Node >= 24 required. Inside the repository TypeScript runs natively (type stripping) with no build step.

## Profiles

Booting means picking a profile and mounting a tree:

```bash
pnpm dsh web                 # same as pnpm dsh --profile web
pnpm dsh --profile tui       # terminal REPL (default)
pnpm dsh --profile headless "task"
pnpm dsh --profile web --patch ./extra.yml
pnpm dsh --profile web --dump-config   # print the composed tree without booting
```

A profile lives in `$DSH_HOME/profiles/<name>/`: `package.json`'s `dsh.profile.bundles` lists the bundle layers,
and `cordis.patch.yml` is your own layer. The whole tree is patches over an empty root config:

```text
bundle layers (base → web-app) → the profile's cordis.patch.yml → $DSH_HOME/cordis.patch.yml → --patch overlays
```

Each row is addressed by `id`; the last write wins:

```yaml
# $DSH_HOME/profiles/web/cordis.patch.yml
- id: tool-bash
  disabled: true          # turn a tool off

- id: agent-loop
  config:
    maxSteps: 8           # override config
```

## What is inside

- **Session log** — append-only JSONL of events; model history is *projected* from it, never stored twice.
- **Agent loop** — only two entry points, `turn()` and `step()`; step budget, cancellation, pending tool calls closed on abort.
- **Tools** — `bash`, `read`, `write`, `edit`, `ls`; JSON Schema generated from zod, arguments validated, timeouts enforced by a policy plugin.
- **Model seam** — a DeepSeek streaming adapter, replaceable by registering another one.
- **Web UI** — React 19 + Vite single page: streaming chat, tool cards, approval and question dialogs, todo panel, plan-mode badge.
- **Host** — `dsh web` serves `/api/health`, `/api/events` (SSE), `/api/rpc` and the built browser bundle.
- **Background jobs** — `bash` with `background`; `job_list` / `job_output` / `job_kill`.
- **Skills** — `SKILL.md` files under `$DSH_HOME/skills` and `<cwd>/.mini-dsh/skills`; catalogue in the prompt, body loaded on demand by the `skill` tool.
- **MCP** — servers from `$DSH_HOME/mcp.json`; stdio JSON-RPC handshake, tools injected as `mcp__<server>__<tool>`.
- **Goals** — a session carries a one-sentence goal (`ctx.goals` + the `goal` tool); rounds continue toward it.
- **Todos** — `todo_write` replaces the whole list; state lives in the session log, the UI shows a panel.
- **Plan mode** — the `plan` tool enters and leaves; while active, write tools are refused and read-only tools run.
- **Compaction** — `ctx.compaction` folds old history into a summary checkpoint; `/compact` triggers it.
- **Schedule** — `ctx.schedule` + the `schedule` tool; an RRULE subset (DAILY/WEEKLY/MONTHLY/YEARLY) delivering prompts to the agent.
- **Subagents** — `ctx.subagents` + the `subagent` tool; a clean child session runs one turn and returns its answer.
- **Web** — the `ctx.web` seam plus `web_search` / `web_fetch`; a local HTTP fetch provider.
- **Guards** — tool timeouts; a reminder after three identical consecutive calls.
- **Plugins** — `$DSH_HOME/plugins/<name>/package.json`'s `miniDsh.host` points at an ESM entry; the web plugin page enables and disables them.
- **Human in the loop** — writes and shell need confirmation (`always` / `never` in settings); the model can ask through `ask_user`.

Not implemented: sandboxing, telemetry, GUI, HMR, plugin market, extra LLM providers.

## Layout

```text
apps/
  cli/src/bin.ts              dsh command-line entry (runCli)
  cli/src/args.ts             parseDshArgs: launcher flags and inner arguments
  cli/src/profile-boot.ts     bootProfile: resolve a profile and boot it
  cli/src/dump-config.ts      runDumpConfig
  cli/src/{repl,renderer}.ts  terminal front end
  web/                        browser compile shell (index.html, main.tsx, vite.config.mjs)
packages/
  boot/app-boot/              boot, runProfile, profile.ts, profile-context.ts
  boot/cmdline/               provideCmdline, resolveLaunchOptions
  boot/plugin-manager/        local plugin discovery and enable/disable (ctx.pluginManager)
  bundle/base/                cordis.patch.yml of the shared core
  bundle/{web-app,tui,headless}/  the three surfaces' patches and startup
  core/session/               session log and in-memory store (ctx.sessions)
  session/session-persistence/ JSONL persistence (ctx.sessionLog)
  core/agent/                 live agents and their registry (ctx.agents)
  core/agent-loop/            the default turn driver (ctx.agentLoop)
  core/tools/                 tool registry and execution pipeline (ctx.tools)
  core/system-prompt/         sectioned system prompt (ctx.systemPrompt)
  llm/llm/                    message vocabulary, stream chunks, adapter seam (ctx.llm)
  llm/llm-deepseek/           DeepSeek adapter
  shell/{shell,bash-local,tool-bash}/
  fs/{fs,tool-fs}/            read / write / edit / ls
  session/working-directory/  working directory (ctx.workingDirectory)
  settings/settings/          user preferences (ctx.settings)
  interaction/{user-approval,user-questions,permission-presets,tool-ask-user,commands}/
  goal/{goal,goal-round-driver,tool-goal}/
  todo/tool-todo/             the todo_write tool
  plan/plan-mode/             plan mode
  compaction/{compaction,command-compact}/
  schedule/{schedule,tool-schedule}/
  subagent/{subagent,tool-subagent}/
  web/{web,web-fetch-http,tool-web}/
  guard/{timeout-policy,repeat-tool-reminder}/
  mcp/{mcp-client,mcp-manager}/
  skill/{skill,skill-filesystem,tool-skill}/
  jobs/{jobs,jobs-local,tool-jobs}/
  host/webserver/             host HTTP: health + SSE + RPC + static assets (ctx.webServer)
  api/gateway/                RPC protocol, router and method implementations
  client/{connection,web,ui-chat,ui-jobs,ui-plugin-manager,ui-session-panel}/
  util/{config,env,error,text,home-paths,launch-environment,official-bundles}/
vendor/                       cordis, cosmokit, schemastery, loader, include (as in the source)
scripts/dev-web.ts            the Web development loop
```

Cross-package imports use the `@/` alias against the repository root: `@/packages/core/tools/src/index.ts`.
Node resolves it through `scripts/alias-hooks.mjs` (`module.registerHooks`); the browser through a vite alias.

## Size against DSH

| mini-dsh | lines | DSH counterpart | DSH lines |
|---|---|---|---|
| `core/session` | ~370 | `packages/core/session` | ~3547 |
| `core/tools` | ~300 | `packages/core/tools` | ~4138 |
| `core/agent-loop` | ~355 | `packages/core/agent-loop` | ~1993 |
| `llm` | ~540 | `packages/llm/llm` + `llm-deepseek` | ~7600 |
| `boot/app-boot` | ~230 | `packages/boot/app-boot` + loader | ~5300 |

What is missing is configurability and recoverability, not the main path.

## Development

```bash
pnpm run typecheck    # tsc --noEmit (host + browser)
pnpm test             # node --test
pnpm run build:web    # build apps/web/dist
```

Tests register a scripted adapter in `tests/helpers.ts` instead of a live model, so no credentials are needed.
