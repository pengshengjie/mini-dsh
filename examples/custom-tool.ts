/**
 * 示例：加一个工具。
 *
 * 工具是模型可见的契约：名字、描述、参数 schema、失败文案都要单独打磨，
 * 所以一个文件只放一个工具。挂载方式：在 `src/index.ts` 里
 * `import * as clockTool from './examples/custom-tool.ts'` 然后 `await ctx.plugin(clockTool)`。
 *
 * 你不需要写 JSON Schema、参数校验、超时、错误包装——这些由注册表与
 * `src/core/tools/timeout.ts` 提供。
 *
 * @module mini-dsh/examples/custom-tool
 */

import type { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import { defineTool } from '@/packages/core/tools/src/index.ts'

/** 用于诊断的插件名。 */
export const name = 'tool-clock'

/** 依赖：工具注册表。 */
export const inject = ['tools']

/**
 * 注册 `clock` 工具。
 *
 * @param ctx - 提供 `ctx.tools` 的上下文。
 */
export function apply(ctx: Context): void {
  ctx.tools.register(
    defineTool({
      name: 'clock',
      description: '返回当前本地时间，ISO 8601 格式。模型没有时钟，只能这样问出来。',
      parameters: z.object({}),
      async execute() {
        return { content: new Date().toISOString() }
      },
    }),
  )
}
