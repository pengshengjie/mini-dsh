#!/usr/bin/env node
/**
 * 应用入口。
 *
 * 启动是显式的：解析配置、按依赖顺序组装插件树、开会话，然后把控制权交给前端。
 * 这里没有 loader，也没有 profile 层：组装*就是*这个函数，
 * 也正是它让小规模的 harness 成为可能。
 *
 * @module mini-dsh
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { AgentRegistry, type Agent } from './core/agent/index.ts'
import { AgentLoop } from './core/agent-loop/index.ts'
import { SessionStore, type Session } from './core/session/index.ts'
import { SessionLogService } from './core/session/persistence.ts'
import { SystemPromptService } from './core/system-prompt/index.ts'
import * as systemPromptBuiltin from './core/system-prompt/builtin.ts'
import { ToolRegistry } from './core/tools/index.ts'
import * as toolTimeout from './guard/timeout-policy/index.ts'
import { FsService } from './fs/fs/index.ts'
import { LlmService } from './llm/llm/index.ts'
import { DeepSeekAdapter } from './llm/llm-deepseek/index.ts'
import { ShellService } from './shell/shell/index.ts'
import * as shellLocal from './shell/bash-local/index.ts'
import { SettingsService } from './settings/settings/index.ts'
import { WorkingDirectoryService } from './session/working-directory/index.ts'
import { ApprovalService } from './interaction/user-approval/index.ts'
import { UserQuestionsService } from './interaction/user-questions/index.ts'
import * as approvalPolicy from './interaction/permission-presets/index.ts'
import { McpManagerService, loadMcpConfig } from './mcp/mcp-manager/index.ts'
import { PluginManagerService } from './boot/plugin-manager/index.ts'
import { GoalsService } from './goal/goal/index.ts'
import * as goalRoundDriver from './goal/goal-round-driver/index.ts'
import * as toolGoal from './goal/tool-goal/index.ts'
import * as repeatToolReminder from './guard/repeat-tool-reminder/index.ts'
import { SkillsService } from './skill/skill/index.ts'
import * as skillFilesystem from './skill/skill-filesystem/index.ts'
import * as toolSkill from './skill/tool-skill/index.ts'
import { JobsService } from './jobs/jobs/index.ts'
import * as jobsLocal from './jobs/jobs-local/index.ts'
import * as toolJobs from './jobs/tool-jobs/index.ts'
import { WebServer } from './host/webserver/index.ts'
import * as apiHandlers from './api/gateway/handlers.ts'
import * as bashTool from './shell/tool-bash/index.ts'
import * as fsTools from './fs/tool-fs/index.ts'
import * as askUserTool from './interaction/tool-ask-user/index.ts'
import { runRepl } from './cli/repl.ts'
import { USAGE, resolveConfig, type MiniConfig } from './util/config.ts'
import { homePath, loadDotEnv, parseArgs } from './util/env.ts'
import { HarnessError, errorChain } from './util/errors.ts'

/** 包版本，用于健康检查与页脚。 */
const VERSION = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string })
  .version

/** 启动之后前端需要的一切。 */
export interface Booted {
  /** 已挂载的上下文。 */
  ctx: Context
  /** 解析后的配置。 */
  config: MiniConfig
  /** 已开启会话的 agent。 */
  agent: Agent
  /** 启动了宿主服务时的访问地址。 */
  web: string | undefined
}

/**
 * 为一个进程组装插件树。
 *
 * 挂载顺序就是依赖顺序。每个服务都 await 到位，因此返回的上下文是完全激活的：
 * 前端永远不会看到只挂了一半的树。
 *
 * @param argv - 不含可执行文件与脚本路径的参数。
 * @param env - 环境对象；默认 `process.env`。
 * @returns 已挂载的上下文、配置，以及开启的 agent。
 * @throws {HarnessError} 配置解析或会话打开失败时抛出。
 */
export async function boot(argv: string[], env: NodeJS.ProcessEnv = process.env): Promise<Booted> {
  const pre = parseArgs(argv)
  const cwd = pre.values.get('cwd') ?? env['MINI_DSH_CWD'] ?? process.cwd()
  loadDotEnv(join(cwd, '.env'), env)

  const { config } = resolveConfig(argv, env)
  const ctx = new Context()

  await ctx.plugin(LlmService)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionLogService, { directory: config.sessionDir, enabled: config.persist })
  await ctx.plugin(WorkingDirectoryService, { defaultDirectory: config.cwd })
  await ctx.plugin(SettingsService, {
    path: join(homePath(env), 'settings.json'),
    defaults: {
      provider: config.provider,
      model: config.model,
      workingDirectory: config.cwd,
      maxSteps: config.maxSteps,
      temperature: config.temperature,
      maxTokens: config.maxTokens,
    },
  })
  await ctx.plugin(SystemPromptService)
  await ctx.plugin(ToolRegistry)
  await ctx.plugin(ShellService)
  await ctx.plugin(FsService)
  await ctx.plugin(ApprovalService, { timeoutMs: 120_000 })
  await ctx.plugin(UserQuestionsService, { timeoutMs: 600_000 })
  await ctx.plugin(GoalsService)
  await ctx.plugin(goalRoundDriver, { maxRounds: config.goalMaxRounds })
  await ctx.plugin(JobsService)
  await ctx.plugin(jobsLocal, { maxOutputBytes: 256 * 1024, directory: join(homePath(env), 'jobs') })
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, {
    maxSteps: config.maxSteps,
    fallbackPrompt: 'You are mini-dsh, a terminal coding agent.',
    temperature: config.temperature,
    maxTokens: config.maxTokens,
  })

  await ctx.plugin({
    name: 'llm-deepseek',
    inject: ['llm'],
    apply(inner: Context) {
      inner.llm.register(new DeepSeekAdapter({ apiKey: config.apiKey, baseUrl: config.baseUrl }))
    },
  })

  await ctx.plugin(shellLocal)
  await ctx.plugin(toolTimeout)
  await ctx.plugin(bashTool)
  await ctx.plugin(fsTools)
  await ctx.plugin(askUserTool)
  await ctx.plugin(toolJobs)
  await ctx.plugin(toolSkill)
  await ctx.plugin(toolGoal)
  await ctx.plugin(repeatToolReminder, { limit: 3 })
  await ctx.plugin(approvalPolicy)
  await ctx.plugin(SkillsService)
  await ctx.plugin(skillFilesystem, {
    roots: [join(config.cwd, '.mini-dsh', 'skills'), join(homePath(env), 'skills')],
  })
  await ctx.plugin(systemPromptBuiltin)
  await ctx.plugin(PluginManagerService, { directory: join(homePath(env), 'plugins') })
  await ctx.pluginManager.discover()
  await ctx.plugin(McpManagerService)
  for (const server of await loadMcpConfig(join(homePath(env), 'mcp.json'))) {
    ctx.mcpManager.register(server)
  }
  await ctx.plugin(WebServer, { host: '127.0.0.1', port: config.port ?? 0, version: VERSION })
  await ctx.plugin(apiHandlers)
  await ctx.settings.load()

  const agent = await openAgent(ctx, config)
  const web = config.port === undefined ? undefined : await ctx.webServer.listen()
  return { ctx, config, agent, web }
}

/**
 * 打开请求的会话，并把 agent 挂上去。
 *
 * @param ctx - 已挂载的上下文。
 * @param config - 解析后的配置。
 * @returns 打开或新建会话的活体 agent。
 * @throws {HarnessError} 请求的 id 不在磁盘上时抛 `NO_SESSION`。
 */
export async function openAgent(ctx: Context, config: MiniConfig): Promise<Agent> {
  const requested = config.resume ?? (config.continue ? await ctx.sessionLog.latest() : undefined)
  let session: Session | undefined

  if (requested) {
    const stored = await ctx.sessionLog.load(requested)
    if (!stored) {
      throw new HarnessError('NO_SESSION', `session "${requested}" was not found in ${config.sessionDir}`)
    }
    session = ctx.sessions.restore(stored.meta, stored.events)
  }

  session ??= ctx.sessions.create({
    cwd: config.cwd,
    provider: config.provider,
    model: config.model,
  })

  return ctx.agents.create(session)
}

/**
 * 打印启动失败，连同它的原因链。
 *
 * @param error - 捕获到的值。
 */
function reportBootFailure(error: unknown): void {
  const chain = errorChain(error)
  const code = error instanceof HarnessError ? `${error.code}: ` : ''
  process.stderr.write(`mini-dsh failed - ${code}${chain[0] ?? 'unknown error'}\n`)
  for (const cause of chain.slice(1)) process.stderr.write(`  caused by: ${cause}\n`)
}

/**
 * 运行 CLI。
 *
 * @param argv - 不含可执行文件与脚本路径的参数。
 * @returns 进程退出码。
 */
export async function main(argv: string[]): Promise<number> {
  const pre = parseArgs(argv)
  if (pre.flags.has('help') || pre.flags.has('h')) {
    process.stdout.write(USAGE)
    return 0
  }

  let booted: Booted
  try {
    booted = await boot(argv)
  } catch (error) {
    reportBootFailure(error)
    return 1
  }

  const { ctx, config, agent, web } = booted

  try {
    if (web !== undefined) process.stdout.write(`web    ${web}\n`)

    if (config.serve) {
      if (web === undefined) throw new HarnessError('NO_HOST', '--serve requires a listening host')
      await new Promise<void>((resolve) => {
        process.once('SIGINT', () => resolve())
        process.once('SIGTERM', () => resolve())
      })
      return 0
    }

    if (config.input !== undefined) {
      const result = await ctx.agentLoop.turn(agent, config.input)
      const answer = result.finalContent || result.content
      process.stdout.write(answer.endsWith('\n') ? answer : `${answer}\n`)
      if (result.error) process.stderr.write(`${result.reason}: ${result.error}\n`)
      return result.reason === 'error' ? 1 : 0
    }

    process.stdout.write(
      [
        '',
        `mini-dsh ${config.provider}/${config.model}`,
        `  cwd      ${agent.session.meta.cwd}`,
        `  session  ${agent.session.id}`,
        `  tools    ${ctx.tools.list().map((tool) => tool.name).join(', ')}`,
        ...(web === undefined ? [] : [`  web      ${web}`]),
        '  /help for commands, Ctrl-C to interrupt',
        '',
      ].join('\n'),
    )

    await runRepl(ctx, agent, {
      onExit: async () => {
        await ctx.sessionLog.flush()
      },
    })
    return 0
  } catch (error) {
    reportBootFailure(error)
    return 1
  } finally {
    await ctx.webServer.close().catch(() => undefined)
    await ctx.sessionLog.flush().catch(() => undefined)
  }
}

const entry = process.argv[1]
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  process.exitCode = await main(process.argv.slice(2))
}
