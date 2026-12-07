/**
 * 面向人的 `/compact` 命令，建立在压缩接缝之上。
 *
 * @module mini-dsh/compaction/command-compact
 */

import type { Context } from '@deepseek-ai/cordis'
import { errorMessage } from '@/packages/util/error/src/index.ts'

/** 插件名。 */
export const name = 'command-compact'

/** 需要命令注册表与压缩接缝。 */
export const inject = ['commands', 'compaction']

/** 误用时打印的用法。 */
const USAGE = 'Usage: /compact (no arguments)'

/**
 * 为每个交互前端登记 `/compact`。
 *
 * @param ctx - 提供 `ctx.commands` 与 `ctx.compaction` 的上下文。
 */
export function apply(ctx: Context): void {
  ctx.commands.register({
    name: 'compact',
    description: 'Compact older conversation history',
    async handler(invocation) {
      if (invocation.rawInput.trim().length > 0) return { kind: 'error', text: USAGE }
      try {
        const result = await ctx.compaction.compact(invocation.agent.session, invocation.signal)
        return {
          kind: 'success',
          text: `Compacted ~${result.before} tokens down to ~${result.after}.`,
        }
      } catch (error) {
        if (invocation.signal.aborted) return { kind: 'error', text: 'Compaction cancelled.' }
        return { kind: 'error', text: errorMessage(error) }
      }
    },
  })
}
