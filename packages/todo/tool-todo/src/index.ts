/**
 * `todo_write` 工具：让模型整表替换当前会话的待办列表。
 *
 * 列表每次都整体替换（后写胜出），所以条目不需要稳定 id；
 * 状态记在会话日志里，重开会话时能读回。
 *
 * @module mini-dsh/todo/tool-todo
 */

import type { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import { defineTool } from '@/packages/core/tools/src/index.ts'
import type { TodoItem } from './types.ts'

export type { TodoItem } from './types.ts'

/** 用于诊断的插件名。 */
export const name = 'tool-todo'

/** 依赖：工具注册表与会话。 */
export const inject = ['tools', 'sessions']

/**
 * 从会话日志读出当前待办列表：最后一次 `todo/write` 的快照。
 *
 * @param ctx - 上下文。
 * @param sessionId - 会话 id。
 * @returns 待办列表；从未写过时为空数组。
 */
export function readTodos(ctx: Context, sessionId: string): TodoItem[] {
  const session = ctx.sessions.get(sessionId)
  if (!session) return []
  for (let index = session.events.length - 1; index >= 0; index -= 1) {
    const event = session.events[index]
    if (event?.type === 'todo/write') return event.todos
  }
  return []
}

/**
 * 注册 `todo_write` 工具。
 *
 * @param ctx - 提供 `ctx.tools` 的上下文。
 */
export function apply(ctx: Context): void {
  ctx.tools.register(
    defineTool({
      name: 'todo_write',
      description: [
        'Replace this session\'s whole todo list.',
        'Use it to plan multi-step work and to track progress: write the complete list every time,',
        'marking finished items "completed" and the ones being worked now "in_progress".',
      ].join(' '),
      parameters: z.object({
        todos: z.array(z.object({
          content: z.string().describe('What this task is, as a short imperative line.'),
          status: z.enum(['pending', 'in_progress', 'completed']).describe('Lifecycle state.'),
        })).describe('The complete replacement list.'),
      }),
      async execute(args, context) {
        context.session.append({ type: 'todo/write', todos: args.todos })
        const done = args.todos.filter((todo) => todo.status === 'completed').length
        return { content: `todo list updated: ${done}/${args.todos.length} completed` }
      },
    }),
  )
}
