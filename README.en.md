# mini-dsh

**English** | [中文](README.md)

**Read DeepSeek Harness in 2000 lines.**

[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH) is an everything-is-a-plugin agent harness: the session log, the tool registry, the model adapters and the agent loop are all replaceable plugins. Its core packages total roughly 16k lines, which makes a first read hard.

This repository rebuilds that spine alone: same layering, same naming, with every "configurable" and "recoverable" layer stripped away. Only the model → tool → model path remains.

## Install

```bash
npx @chengdureact/mini-dsh --print "look around"   # one turn, no install
npx @chengdureact/mini-dsh                          # interactive REPL
```

Global install:

```bash
npm i -g @chengdureact/mini-dsh
mini-dsh --print "look around"   # the command is mini-dsh
```

Browser UI:

```bash
pnpm run build:web                        # build the browser bundle into dist/client
node src/index.ts --serve --port 62620   # host only, open http://127.0.0.1:62620
```

From a checkout:

```bash
pnpm install

DEEPSEEK_API_KEY=sk-... pnpm start       # live model, interactive REPL
node src/index.ts --print "look around"  # one-shot
node src/index.ts --continue             # resume the last session
```

Node >= 24 required. Inside the repository TypeScript runs natively with no build step; the npm package ships compiled `lib/` output (Node refuses to strip types under `node_modules`), produced by `prepack`.

## What is inside

- **Session log** — append-only JSONL of events; model history is *projected* from it, never stored twice.
- **Agent loop** — only two entry points, `turn()` and `step()`; step budget, cancellation, and pending tool calls closed on abort.
- **Tools** — `bash`, `read`, `write`, `edit`, `ls`; JSON Schema generated from zod, arguments validated, timeouts enforced by a policy plugin.
- **Model seam** — a DeepSeek streaming adapter, replaceable by registering another one.
- **Web UI** — React 19 + Vite single page: streaming chat, tool cards, approval and question dialogs, stop, model picker, working-directory switch.
- **CLI** — a readline REPL with streaming output, `/stats`, `/tools`, `/new`, and Ctrl-C interruption.
- **Host** — `--serve` (or `--port`) starts the HTTP server: `/api/health`, `/api/events` (SSE), `/api/rpc`.
- **Session management** — a session list (memory plus disk) with switching, Markdown/JSONL export, and shortcuts (`Esc` interrupts, `Ctrl/Cmd+K` clears).
- **Plugins** — local packages whose `package.json` declares `miniDsh.host`; the web panel enables and disables them (disable unloads the plugin).
- **Goals** — a session can carry a one-sentence goal (`ctx.goals` plus the `goal` tool); the round driver continues after each turn and pauses at a limit.
- **Guards** — tool timeouts, and a reminder after three identical calls in a row.
- **MCP** — servers registered in `~/.mini-dsh/mcp.json`; after a stdio JSON-RPC handshake their tools appear as `mcp__<server>__<tool>`.
- **Skills** — `SKILL.md` files under `~/.mini-dsh/skills` and `<cwd>/.mini-dsh/skills`; the catalog goes into the prompt, bodies load on demand through the `skill` tool.
- **Background jobs** — `bash` with `background` starts one; `job_list` / `job_output` / `job_kill` read and stop it; output is persisted and shown in the web panel.
- **Human in the loop** — writes and shell calls need confirmation (settings: `always` / `writes` / `never`); the model can ask questions with `ask_user`.

Not implemented: profiles/bundles/loader, sandboxing and approvals, compaction, subagents, MCP, GUI, telemetry.

## Size compared to DSH

| mini-dsh | lines | DSH counterpart | DSH lines |
|---|---|---|---|
| `core/session` | 305 | `packages/core/session` | ~3547 |
| `core/tools` | 298 | `packages/core/tools` | ~4138 |
| `core/agent-loop` | 343 | `packages/core/agent-loop` | ~1993 |
| `llm` | 535 | `packages/llm/llm` + `llm-deepseek` | ~7600 |
| `index.ts` | 205 | `packages/boot/app-boot` + loader | ~5300 |

What is missing is configurability and recoverability, not the main path.

## Development

```bash
pnpm run typecheck    # tsc --noEmit, examples included
pnpm test             # node --test, 34 tests
pnpm run check        # both
pnpm run build        # compile lib/ for publishing
pnpm run pack:check   # list what the npm tarball would contain
```

Tests replace the live model with a scripted adapter registered in `tests/helpers.ts`, so CI needs no credentials. CI runs typecheck, tests, a shipped-entry smoke and the package check on Linux, macOS and Windows.
