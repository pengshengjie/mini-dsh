/**
 * `goal` 工具：让模型读写当前会话的目标。
 *
 * 对应 DSH 的 `packages/goal/tool-goal`。
 *
 * @module mini-dsh/goal/tool-goal
 */

import type { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import { defineTool } from '@/packages/core/tools/src/index.ts'
import { errorMessage } from '@/packages/util/error/src/index.ts'

/** 用于诊断的插件名。 */
export const name = 'tool-goal'

/** 依赖：注册表、目标与 agent 注册表。 */
export const inject = ['tools', 'goals', 'agents']

/**
 * 注册 `goal` 工具。
 *
 * @param ctx - 提供 `ctx.tools`、`ctx.goals` 与 `ctx.agents` 的上下文。
 */
export function apply(ctx: Context): void {
  ctx.tools.register(
    defineTool({
      name: 'goal',
      description: [
        'Read or change the goal of this session.',
        'A goal is a single sentence the harness keeps working toward across turns.',
        'Use "get" to inspect it, "set" to (re)define it, and "complete" once the work is done.',
      ].join(' '),
      parameters: z.object({
        action: z.enum(['get', 'set', 'pause', 'resume', 'complete', 'clear']).describe('What to do.'),
        objective: z.string().optional().describe('The goal text; required for "set".'),
      }),
      async execute(args, context) {
        const agent = ctx.agents.get(context.session.id) ?? ctx.agents.create(context.session)

        try {
          switch (args.action) {
            case 'get': {
              const goal = ctx.goals.get(agent)
              return { content: goal ? describe(goal) : 'no goal for this session' }
            }
            case 'set': {
              if (!args.objective) return { content: 'Error (BAD_GOAL): "objective" is required for set', isError: true }
              return { content: describe(ctx.goals.create(agent, { objective: args.objective })) }
            }
            case 'pause':
              return { content: describe(ctx.goals.pause(agent)) }
            case 'resume':
              return { content: describe(ctx.goals.resume(agent)) }
            case 'complete':
              return { content: describe(ctx.goals.complete(agent)) }
            case 'clear': {
              const cleared = ctx.goals.disarm(agent)
              return { content: cleared ? 'goal cleared' : 'no goal to clear' }
            }
            default:
              return { content: `Error (BAD_ACTION): unknown action`, isError: true }
          }
        } catch (error) {
          return { content: `Error (GOAL): ${errorMessage(error)}`, isError: true }
        }
      },
    }),
  )
}

/**
 * 把目标渲染成一行。
 *
 * @param goal - 目标视图。
 * @returns 描述文本。
 */
function describe(goal: { objective: string; status: string; rounds: number }): string {
  return `${goal.objective}\nstatus: ${goal.status}\nrounds: ${goal.rounds}`
}
