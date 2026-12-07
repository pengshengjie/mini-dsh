/**
 * 审批策略：哪些工具调用需要人工确认。
 *
 * 挂在 `tools/execute` 瀑布事件上：拿到工具名与参数，向 `ctx.approval` 要一个决定，
 * 拒绝就短路返回，放行就 `next()`。工具与循环都不知道这件事存在。
 *
 * @module mini-dsh/interaction/policy
 */

import type { Context } from '@deepseek-ai/cordis'
import { toolError } from '@/packages/core/tools/src/index.ts'

/** 用于诊断的插件名。 */
export const name = 'approval-policy'

/** 依赖：执行管线、审批服务与设置。 */
export const inject = ['tools', 'approval', 'settings']

/** 会改动磁盘或执行任意命令的工具；`writes` 策略下需要确认。 */
const WRITE_TOOLS = new Set(['bash', 'write', 'edit'])

/**
 * 判断一次调用是否需要确认。
 *
 * @param mode - 设置里的审批策略。
 * @param tool - 工具名。
 * @returns 是否需要人工确认。
 */
function needsApproval(mode: string, tool: string): boolean {
  if (mode === 'never') return false
  if (mode === 'always') return true
  return WRITE_TOOLS.has(tool)
}

/**
 * 挂载策略。
 *
 * @param ctx - 上下文，其 `tools/execute` 事件被包装。
 */
export function apply(ctx: Context): void {
  ctx.on('tools/execute', async (exec, next) => {
    if (!exec.definition) return next()
    if (!needsApproval(ctx.settings.get().approval, exec.definition.name)) return next()

    const outcome = await ctx.approval.request({
      sessionId: exec.context.session.id,
      tool: exec.definition.name,
      arguments: exec.call.arguments,
      signal: exec.signal,
    })

    if (outcome.decision === 'allow') return next()

    const suffix = outcome.reason === 'timeout' ? 'timed out waiting for approval' : 'denied by the user'
    return toolError(`${exec.definition.name}: ${suffix}`, 'DENIED')
  })
}
