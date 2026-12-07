/**
 * `skill` 工具：按名字加载一条技能的正文。
 *
 * 目录里只有名字与描述，正文只在真正需要时才进上下文。
 * 对应 DSH 的 `packages/skill/tool-skill`。
 *
 * @module mini-dsh/skill/tool-skill
 */

import type { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import { defineTool } from '@/packages/core/tools/src/index.ts'

/** 用于诊断的插件名。 */
export const name = 'tool-skill'

/** 依赖：注册表与技能目录。 */
export const inject = ['tools', 'skills']

/**
 * 注册 `skill` 工具。
 *
 * @param ctx - 提供 `ctx.tools` 与 `ctx.skills` 的上下文。
 */
export function apply(ctx: Context): void {
  ctx.tools.register(
    defineTool({
      name: 'skill',
      description: [
        'Load the full instructions for a skill.',
        'Call it before acting on a task that names or clearly matches a skill in the session skill catalog.',
      ].join(' '),
      parameters: z.object({
        name: z.string().describe('The exact skill name from the available skills list.'),
      }),
      async execute(args) {
        const skill = await ctx.skills.get(args.name)
        if (!skill) {
          const available = (await ctx.skills.list()).map((item) => item.name).join(', ')
          return {
            content: `Error (NO_SKILL): no skill named "${args.name}". Available: ${available || 'none'}`,
            isError: true,
          }
        }
        return { content: `# ${skill.name}\n\n${skill.body}` }
      },
    }),
  )
}
