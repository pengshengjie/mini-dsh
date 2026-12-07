/**
 * 计划模式：进入之后只允许只读工具，直到模型提交计划并退出。
 *
 * 状态记在会话日志的 `plan/mode` 事件里，重开会话时能读回；
 * 写工具在计划模式下被拒绝，并提示模型先退出计划模式。
 *
 * @module mini-dsh/plan/plan-mode
 */

import type { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import { defineTool, toolError, type ToolDefinition } from '@/packages/core/tools/src/index.ts'

export type { PlanProjection } from './types.ts'

/** 用于诊断的插件名。 */
export const name = 'plan-mode'

/** 依赖：工具注册表、会话与 agent 注册表。 */
export const inject = ['tools', 'sessions', 'agents']

/** 计划模式下仍然允许的工具名。 */
const READ_ONLY = new Set(['read', 'ls', 'grep', 'glob', 'job_list', 'job_output', 'ask_user', 'todo_write', 'plan', 'skill'])

/**
 * 判断一个工具在计划模式下是否允许。
 *
 * @param definition - 工具定义。
 * @returns 只读工具返回 `true`。
 */
export function isReadOnly(definition: ToolDefinition): boolean {
  return READ_ONLY.has(definition.name)
}

/**
 * 读出某个会话当前是否处于计划模式。
 *
 * @param ctx - 上下文。
 * @param sessionId - 会话 id。
 * @returns 是否处于计划模式。
 */
export function isPlanActive(ctx: Context, sessionId: string): boolean {
  const session = ctx.sessions.get(sessionId)
  if (!session) return false
  for (let index = session.events.length - 1; index >= 0; index -= 1) {
    const event = session.events[index]
    if (event?.type === 'plan/mode') return event.active
  }
  return false
}

/**
 * 挂载计划模式：注册 `plan` 工具，并让写工具在计划模式下被拒绝。
 *
 * @param ctx - 提供 `ctx.tools` 的上下文。
 */
export function apply(ctx: Context): void {
  ctx.tools.register(
    defineTool({
      name: 'plan',
      description: [
        'Enter or leave plan mode.',
        'While plan mode is active only read-only tools run: investigate, then call this tool with',
        'action "exit" and the plan you produced. Leave plan mode before changing anything.',
      ].join(' '),
      parameters: z.object({
        action: z.enum(['enter', 'exit']).describe('Whether to enter or leave plan mode.'),
        plan: z.string().optional().describe('The plan produced; required for "exit".'),
      }),
      async execute(args, context) {
        if (args.action === 'exit' && !args.plan) {
          return toolError('"plan" is required for exit', 'BAD_PLAN')
        }
        context.session.append({ type: 'plan/mode', active: args.action === 'enter' })
        return {
          content: args.action === 'enter'
            ? 'plan mode active: only read-only tools run until you exit with a plan'
            : `plan recorded:\n${args.plan}`,
        }
      },
    }),
  )

  ctx.on('tools/execute', async (exec, next) => {
    if (!exec.definition || exec.definition.name === 'plan') return next()
    if (!isPlanActive(ctx, exec.context.session.id) || isReadOnly(exec.definition)) return next()
    return toolError(
      `plan mode is active: "${exec.definition.name}" would change something. `
      + 'Finish investigating and call the plan tool with action "exit" first.',
      'PLAN_MODE',
    )
  })
}
