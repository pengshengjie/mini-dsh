/**
 * `@deepseek-ai/dsh-headless` — 一次性任务模式，直接跑在 dsh-base 之上。
 *
 * 不挂宿主、HTTP 服务或浏览器插件：回答一个任务、打印结果、进程退出。
 *
 * @module mini-dsh/bundle/headless
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@/packages/core/agent/src/index.ts'
import type { Session } from '@/packages/core/session/src/index.ts'
import { HarnessError } from '@/packages/util/error/src/index.ts'

/** 插件名。 */
export const name = 'headless-startup'

/** 需要会话、持久化、agent 与循环。 */
export const inject = ['sessions', 'sessionLog', 'agents', 'agentLoop', 'settings', 'launchOptions']

/**
 * 打开请求的会话，或新建一个。
 *
 * @param ctx - 已挂载的上下文。
 * @returns 开启的 agent。
 * @throws {HarnessError} `NO_SESSION` 当请求的 id 不在磁盘上。
 */
export async function openAgent(ctx: Context): Promise<Agent> {
  const options = ctx.launchOptions
  const requested = options.resume ?? (options.continue ? await ctx.sessionLog.latest() : undefined)
  let session: Session | undefined

  if (requested) {
    const stored = await ctx.sessionLog.load(requested)
    if (!stored) {
      throw new HarnessError('NO_SESSION', `session "${requested}" was not found in ${options.sessionDir}`)
    }
    session = ctx.sessions.restore(stored.meta, stored.events)
  }

  session ??= ctx.sessions.create({
    cwd: options.cwd,
    provider: ctx.settings.get().provider,
    model: ctx.settings.get().model,
  })

  return ctx.agents.create(session)
}

/**
 * 回答一个任务并打印结果。
 *
 * @param ctx - 所属上下文。
 */
export async function apply(ctx: Context): Promise<void> {
  await ctx.settings.load()
  const agent = await openAgent(ctx)
  const input = ctx.launchOptions.input
  if (input === undefined) {
    process.stderr.write('dsh: headless needs a task: dsh --profile headless "<task>"\n')
    ctx.provide('exitCode', 1)
    return
  }

  const result = await ctx.agentLoop.turn(agent, input)
  const answer = result.finalContent || result.content
  process.stdout.write(answer.endsWith('\n') ? answer : `${answer}\n`)
  if (result.error) process.stderr.write(`${result.reason}: ${result.error}\n`)
  ctx.provide('exitCode', result.reason === 'error' ? 1 : 0)
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 应用结束时交给启动器的退出码。 */
    exitCode?: number
  }
}
