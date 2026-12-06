/**
 * 示例：加一条策略。
 *
 * 策略挂在事件上，不挂在循环里。`tools/execute` 是瀑布事件：
 * 调用 `next()` 表示交给后面的监听器（最终执行工具）；
 * 不调用直接返回，等于接管这个决定。
 *
 * 产品级做法是把"拒绝"换成"向用户提问"，那需要一个交互服务——DSH 有
 * `packages/interaction/*`，本项目没有，所以这里只能硬拒绝。
 *
 * @module mini-dsh/examples/approval-policy
 */

import type { Context } from '@deepseek-ai/cordis'

/** 用于诊断的插件名。 */
export const name = 'approval-policy'

/** 依赖：工具注册表（这里只是为了让管线存在）。 */
export const inject = ['tools']

/** 明显会造成不可逆损失的命令片段。 */
const DANGEROUS = /\brm\s+-rf\b|\bformat\b|Remove-Item\s+-Recurse/i

/**
 * 挂载策略。
 *
 * @param ctx - 上下文，其 `tools/execute` 事件被包装。
 */
export function apply(ctx: Context): void {
  ctx.on('tools/execute', async (exec, next) => {
    if (exec.call.name !== 'bash') return next()

    let command = ''
    try {
      const parsed = JSON.parse(exec.call.arguments || '{}') as { command?: unknown }
      if (typeof parsed.command === 'string') command = parsed.command
    } catch {
      // 参数不是合法 JSON：交给工具层报 BAD_ARGUMENTS，这里不重复判断。
    }

    if (command !== '' && DANGEROUS.test(command)) {
      return {
        content: `Error (DENIED): 这条命令包含危险操作，已被策略拦截，未执行。\n${command}`,
        isError: true,
      }
    }

    return next()
  })
}
