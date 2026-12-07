/**
 * RPC 方法实现：会话、设置、模型、工作目录。
 *
 * 每个方法都很薄——参数校验 + 调用已有服务 + 返回可序列化的视图。
 * 业务规则留在各自的 service 里，这里只做协议适配。
 *
 * @module mini-dsh/api/handlers
 */

import { resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { optionalString, requiredString, RpcError } from './index.ts'
import { parseDecision } from '@/packages/interaction/user-approval/src/index.ts'
import { readTodos } from '@/packages/todo/tool-todo/src/index.ts'
import { isPlanActive } from '@/packages/plan/plan-mode/src/index.ts'
import type { Settings } from '@/packages/settings/settings/src/index.ts'
import type { SessionEvent } from '@/packages/core/session/src/index.ts'

/**
 * 把会话事件渲染成一份可读的 Markdown。
 *
 * @param events - 会话事件。
 * @returns Markdown 文本。
 */
function toMarkdown(events: SessionEvent[]): string {
  const lines: string[] = ['# mini-dsh session', '']
  for (const event of events) {
    if (event.type === 'user/message') lines.push('## User', '', event.content, '')
    if (event.type === 'assistant/message' && event.content) lines.push('## Assistant', '', event.content, '')
    if (event.type === 'tool/result') {
      lines.push(`### Tool: ${event.name} (${event.isError ? 'error' : 'ok'})`, '', '```', event.content, '```', '')
    }
  }
  return lines.join('\n')
}

/** 用于诊断的插件名。 */
export const name = 'api-handlers'

/** 这些服务都要在，方法表才有意义。 */
export const inject = [
  'webServer',
  'sessions',
  'sessionLog',
  'agents',
  'agentLoop',
  'settings',
  'approval',
  'userQuestions',
  'workingDirectory',
  'jobs',
  'skills',
  'mcpManager',
  'pluginManager',
  'schedule',
  'commands',
  'subagents',
]

/** 当前可选的模型（M3 会改成从适配器与设置动态生成）。 */
const MODELS = [
  { provider: 'deepseek', model: 'deepseek-flash', label: 'DeepSeek V4.1 Flash' },
  { provider: 'deepseek', model: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro' },
]

/**
 * 按 id 取会话，缺失时报错。
 *
 * @param ctx - 上下文。
 * @param id - 会话 id。
 * @returns 会话。
 */
function sessionOf(ctx: Context, id: string) {
  const session = ctx.sessions.get(id)
  if (!session) throw new RpcError('NOT_FOUND', `session "${id}" is not open`)
  return session
}

/**
 * 注册全部方法。
 *
 * @param ctx - 已在插件上下文中的 Cordis 上下文。
 */
export function apply(ctx: Context): void {
  const router = ctx.webServer.router

  router.register('session.create', async (params) => {
    const settings = ctx.settings.get()
    const cwd = resolve(optionalString(params, 'cwd') ?? settings.workingDirectory ?? process.cwd())
    const session = ctx.sessions.create({
      cwd,
      provider: optionalString(params, 'provider') ?? settings.provider,
      model: optionalString(params, 'model') ?? settings.model,
    })
    ctx.agents.create(session)
    return { id: session.id, cwd: session.meta.cwd, model: session.meta.model, provider: session.meta.provider }
  })

  router.register('session.list', async () => {
    const live = ctx.sessions.list().map((session) => ({
      id: session.id,
      createdAt: session.meta.createdAt,
      cwd: session.meta.cwd,
      model: session.meta.model,
      running: ctx.agents.get(session.id)?.status === 'running',
      live: true,
    }))
    const known = new Set(live.map((session) => session.id))
    const stored = (await ctx.sessionLog.list())
      .filter((session) => !known.has(session.id))
      .map((session) => ({
        id: session.id,
        createdAt: session.updatedAt,
        cwd: session.cwd,
        model: '',
        running: false,
        live: false,
      }))
    return [...live, ...stored]
  })

  router.register('session.open', async (params) => {
    const id = requiredString(params, 'id')
    let session = ctx.sessions.get(id)
    if (!session) {
      const stored = await ctx.sessionLog.load(id)
      if (!stored) throw new RpcError('NOT_FOUND', `session "${id}" is unknown`)
      session = ctx.sessions.restore(stored.meta, stored.events)
    }
    ctx.agents.create(session)
    return { id: session.id, cwd: session.meta.cwd, model: session.meta.model, provider: session.meta.provider }
  })

  router.register('session.export', async (params) => {
    const id = requiredString(params, 'id')
    const format = optionalString(params, 'format') ?? 'jsonl'
    const live = ctx.sessions.get(id)
    const events = live ? live.events : (await ctx.sessionLog.load(id))?.events
    if (!events) throw new RpcError('NOT_FOUND', `session "${id}" is unknown`)

    if (format === 'markdown') return { format, content: toMarkdown(events) }
    return { format: 'jsonl', content: events.map((event) => JSON.stringify(event)).join('\n') }
  })

  router.register('session.history', (params) => {
    const session = sessionOf(ctx, requiredString(params, 'id'))
    return { id: session.id, cwd: session.meta.cwd, model: session.meta.model, events: session.events }
  })

  router.register('session.send', (params) => {
    const session = sessionOf(ctx, requiredString(params, 'id'))
    const input = requiredString(params, 'input')
    const agent = ctx.agents.get(session.id) ?? ctx.agents.create(session)
    if (agent.status === 'running') throw new RpcError('BUSY', 'a turn is already running for this session')

    // 不等待结果：前端通过 SSE 跟进度，轮次结束后再拉 history。
    void ctx.agentLoop.turn(agent, input).catch(() => undefined)
    return { accepted: true }
  })

  router.register('session.cancel', (params) => {
    const session = sessionOf(ctx, requiredString(params, 'id'))
    const agent = ctx.agents.get(session.id)
    return { cancelled: agent?.cancel() ?? false }
  })

  router.register('settings.get', () => ctx.settings.get())

  router.register('settings.update', async (params) => {
    const patch = (params as { patch?: Partial<Settings> } | undefined)?.patch
    if (patch === undefined || typeof patch !== 'object') throw new RpcError('BAD_REQUEST', '"patch" must be an object')
    return ctx.settings.update(patch)
  })

  router.register('models.list', () => ({ current: ctx.settings.get().model, models: MODELS }))

  router.register('approval.respond', (params) => ({
    resolved: ctx.approval.respond(requiredString(params, 'id'), parseDecision((params as { decision?: unknown })?.decision)),
  }))

  router.register('question.respond', (params) => ({
    resolved: ctx.userQuestions.respond(requiredString(params, 'id'), requiredString(params, 'answer')),
  }))

  router.register('skill.list', async () => ({ skills: await ctx.skills.list() }))

  router.register('mcp.list', () => ctx.mcpManager.list())

  router.register('plugin.list', () => ctx.pluginManager.list())
  router.register('plugin.enable', (params) => ctx.pluginManager.enable(requiredString(params, 'name')))
  router.register('plugin.disable', (params) => ctx.pluginManager.disable(requiredString(params, 'name')))

  router.register('job.list', () => ctx.jobs.list())

  router.register('job.output', (params) => {
    const id = requiredString(params, 'id')
    const from = (params as { from?: unknown })?.from
    const read = ctx.jobs.read(id, typeof from === 'number' ? from : 0)
    if (!read) throw new RpcError('NOT_FOUND', `job "${id}" is unknown`)
    return read
  })

  router.register('job.kill', (params) => ({ killed: ctx.jobs.kill(requiredString(params, 'id')) }))

  router.register('workspace.set', async (params) => {
    const session = sessionOf(ctx, requiredString(params, 'id'))
    const cwd = await ctx.workingDirectory.set(session, requiredString(params, 'path'))
    return { id: session.id, cwd }
  })

  router.register('todo.list', (params) => ({
    todos: readTodos(ctx, requiredString(params, 'id')),
  }))

  router.register('plan.get', (params) => ({
    active: isPlanActive(ctx, requiredString(params, 'id')),
  }))

  router.register('schedule.list', () => ctx.schedule.catalog())
  router.register('schedule.run', (params) => ctx.schedule.run(requiredString(params, 'id')))
  router.register('schedule.delete', async (params) => ({ deleted: await ctx.schedule.delete(requiredString(params, 'id')) }))

  router.register('command.list', () => ctx.commands.list())
  router.register('command.run', (params) => {
    const session = sessionOf(ctx, requiredString(params, 'id'))
    const agent = ctx.agents.get(session.id) ?? ctx.agents.create(session)
    return ctx.commands.execute(agent, requiredString(params, 'name'), optionalString(params, 'input') ?? '', new AbortController().signal)
  })

  router.register('subagent.list', () => ctx.subagents.list().map((run) => ({ id: run.id, label: run.label })))
}
