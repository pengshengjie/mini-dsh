/**
 * 协作式工具超时策略。
 *
 * 工具自己声明 `timeoutMs`；这个包装负责架起死线、中止工具的信号，
 * 并把迟到的结果换成模型能处理的 `TOOL_TIMEOUT` 失败。
 * 它是"把策略挂到既有接缝上、而不是改循环"的最小示例。
 *
 * @module mini-dsh/core/tools/timeout
 */

import type { Context } from '@deepseek-ai/cordis'
import { errorMessage } from '@/packages/util/error/src/index.ts'
import { toolError, type ToolOutput } from '@/packages/core/tools/src/index.ts'

/** 用于诊断的插件名。 */
export const name = 'tool-timeout'

/** 这个插件所包装的管线。 */
export const inject = ['tools']

/**
 * 为每次调用架起死线。
 *
 * @param ctx - 提供 `ctx.tools` 的上下文。
 */
export function apply(ctx: Context): void {
  ctx.on('tools/execute', async (exec, next) => {
    const budget = exec.definition?.timeoutMs
    if (budget === undefined) return next()

    const upstream = exec.signal
    if (upstream.aborted) {
      return toolError(`${exec.call.name} was cancelled before it started`, 'ABORTED')
    }

    const controller = new AbortController()
    const forward = () => controller.abort(upstream.reason)
    upstream.addEventListener('abort', forward, { once: true })
    exec.signal = controller.signal

    try {
      return await new Promise<ToolOutput>((resolve) => {
        let settled = false
        const timer = setTimeout(() => {
          if (settled) return
          settled = true
          controller.abort(new Error(`tool ${exec.call.name} timed out after ${budget}ms`))
          resolve(toolError(`tool call timed out after ${budget}ms`, 'TOOL_TIMEOUT'))
        }, budget)

        next()
          .then(
            (value) => {
              if (settled) return
              settled = true
              clearTimeout(timer)
              resolve(value)
            },
            (error: unknown) => {
              if (settled) return
              settled = true
              clearTimeout(timer)
              resolve(toolError(errorMessage(error), 'TOOL_FAILED'))
            },
          )
          .finally(() => clearTimeout(timer))
      })
    } finally {
      upstream.removeEventListener('abort', forward)
      exec.signal = upstream
    }
  })
}
