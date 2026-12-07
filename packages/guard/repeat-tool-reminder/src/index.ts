/**
 * 重复调用提醒：同一个工具用同样参数连续调用太多次时，在结果里加一句提醒。
 *
 * 它只包装 `tools/execute`，不阻止调用——模型看到提醒后自己决定换不换思路。
 * 对应 DSH 的 `packages/guard/repeat-tool-reminder`。
 *
 * @module mini-dsh/guard/repeat-tool-reminder
 */

import type { Context } from '@deepseek-ai/cordis'

/** 用于诊断的插件名。 */
export const name = 'repeat-tool-reminder'

/** 依赖：执行管线。 */
export const inject = ['tools']

/** 配置。 */
export interface Config {
  /** 连续多少次相同调用后开始提醒。 */
  limit: number
}

/**
 * 挂载提醒。
 *
 * @param ctx - 上下文，其 `tools/execute` 被包装。
 * @param config - 阈值。
 */
export function apply(ctx: Context, config: Config): void {
  /** 每个会话最近的调用签名与连续次数。 */
  const recent = new Map<string, { signature: string; count: number }>()

  ctx.on('tools/execute', async (exec, next) => {
    const signature = `${exec.call.name}\u0000${exec.call.arguments}`
    const key = exec.context.session.id
    const previous = recent.get(key)
    const count = previous?.signature === signature ? previous.count + 1 : 1
    recent.set(key, { signature, count })

    const result = await next()
    if (count < config.limit) return result

    return {
      ...result,
      content: `${result.content}\n\n[reminder] 你已经连续 ${count} 次用相同参数调用 ${exec.call.name}。先看看上一次的结果，或换一种做法。`,
    }
  })
}
