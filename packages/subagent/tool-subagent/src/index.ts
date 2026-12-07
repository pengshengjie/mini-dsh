/**
 * `subagent` 工具：把一个自成一体的任务委托给一个干净的子 agent。
 *
 * @module mini-dsh/subagent/tool-subagent
 */

import type { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import { defineTool, toolError } from '@/packages/core/tools/src/index.ts'
import { errorMessage } from '@/packages/util/error/src/index.ts'

/** 插件名。 */
export const name = 'tool-subagent'

/** 需要工具注册表、子 agent 与 agent 注册表。 */
export const inject = ['tools', 'sessions', 'subagents', 'agents']

/** 子 agent 名字允许的形状。 */
const SUBNAME = /^[a-z][a-z0-9-]{0,31}$/

/**
 * 注册 `subagent` 工具。
 *
 * @param ctx - 提供 `ctx.tools`、`ctx.subagents` 与 `ctx.agents` 的上下文。
 */
export function apply(ctx: Context): void {
  ctx.tools.register(
    defineTool({
      name: 'subagent',
      description: [
        'Delegate a self-contained task to a subagent with its own clean context.',
        'Use it for focused work whose intermediate steps would only clutter this conversation:',
        'the subagent sees only the prompt you give it, and returns its final answer.',
      ].join(' '),
      parameters: z.object({
        description: z.string().describe('A short (3-5 word) description of the delegated task, for display.'),
        prompt: z.string().describe('The complete, self-contained task for the subagent.'),
        name: z.string().optional().describe('Optional short name: lower-case letters, digits, and hyphens.'),
      }),
      timeoutMs: 600_000,
      async execute(args, context) {
        if (args.name !== undefined && !SUBNAME.test(args.name)) {
          return toolError('"name" must be lower-case letters, digits, and hyphens, starting with a letter', 'BAD_SUBAGENT')
        }
        const parent = ctx.agents.get(context.session.id) ?? ctx.agents.create(context.session)
        try {
          const result = await ctx.subagents.run({
            prompt: args.prompt,
            parent,
            label: args.name ?? args.description,
            signal: context.signal,
          })
          if (result.reason === 'error') return toolError(result.error ?? 'the subagent failed', 'SUBAGENT_FAILED')
          return { content: result.content || '(the subagent produced no output)' }
        } catch (error) {
          return toolError(errorMessage(error), 'SUBAGENT_FAILED')
        }
      },
    }),
  )
}
