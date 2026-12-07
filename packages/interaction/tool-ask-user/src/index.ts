/**
 * `ask_user` 工具：模型需要澄清时，停下来问用户一句。
 *
 * 问题通过 `question/request` 事件推给前端，答案经 RPC 回填；
 * 超时或无人回答时返回失败结果，模型据此自行决定下一步。
 *
 * @module mini-dsh/tools/ask-user
 */

import type { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import { defineTool } from '@/packages/core/tools/src/index.ts'
import { errorMessage } from '@/packages/util/error/src/index.ts'

/** 用于诊断的插件名。 */
export const name = 'tool-ask-user'

/** 依赖：注册表与提问服务。 */
export const inject = ['tools', 'userQuestions']

/**
 * 注册 `ask_user` 工具。
 *
 * @param ctx - 提供 `ctx.tools` 与 `ctx.userQuestions` 的上下文。
 */
export function apply(ctx: Context): void {
  ctx.tools.register(
    defineTool({
      name: 'ask_user',
      description: [
        'Ask the user a question and wait for the answer.',
        'Use it when a decision cannot be made from the repository alone, or when the user should pick between options.',
        'Do not use it for information you can find with other tools.',
      ].join(' '),
      parameters: z.object({
        question: z.string().min(1).describe('Question to show the user.'),
        options: z.array(z.string()).optional().describe('Suggested answers; omit for free-form input.'),
      }),
      timeoutMs: 600_000,
      async execute(args, context) {
        try {
          const answer = await ctx.userQuestions.ask({
            sessionId: context.session.id,
            question: args.question,
            options: args.options ?? [],
          })
          return { content: answer === '' ? '(the user did not answer)' : answer }
        } catch (error) {
          return { content: `Error (NO_ANSWER): ${errorMessage(error)}`, isError: true }
        }
      },
    }),
  )
}
