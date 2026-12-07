/**
 * `@deepseek-ai/dsh-web-app` — Web 界面作为 profile bundle。
 *
 * 包的实质是 `cordis.patch.yml`；本模块只负责启动时打开会话并监听宿主端口。
 *
 * @module mini-dsh/bundle/web-app
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@/packages/core/agent/src/index.ts'
import type { Session } from '@/packages/core/session/src/index.ts'
import { HarnessError } from '@/packages/util/error/src/index.ts'

/** 插件名。 */
export const name = 'web-startup'

/** 需要会话、持久化、agent 与宿主服务。 */
export const inject = ['sessions', 'sessionLog', 'agents', 'webServer', 'settings', 'launchOptions']

/** 启动之后前端需要的一切。 */
export interface Booted {
  /** 已开启会话的 agent。 */
  agent: Agent
  /** 宿主服务的访问地址。 */
  web: string
}

/**
 * 打开请求的会话（或新建一个），并启动宿主监听。
 *
 * @param ctx - 已挂载的上下文。
 * @returns 开启的 agent 与宿主地址。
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
 * 启动 Web 应用：载入设置、打开会话、开始监听。
 *
 * @param ctx - 所属上下文。
 */
export async function apply(ctx: Context): Promise<void> {
  await ctx.settings.load()
  const agent = await openAgent(ctx)
  ctx.provide('bootAgent', agent)
  const web = await ctx.webServer.listen()
  process.stdout.write(`web    ${web}\nsession ${agent.session.id}\n`)
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Web 应用启动时开启的 agent。 */
    bootAgent?: Agent
  }
}
