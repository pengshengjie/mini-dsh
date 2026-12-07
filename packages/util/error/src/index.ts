/**
 * 全项目共用的结构化失败。
 *
 * 工具实现把失败作为工具结果返回；其余地方抛出这个错误，
 * 让 CLI 能在消息旁边打印一个稳定的 `code`。
 *
 * @module mini-dsh/util/errors
 */

/** {@link HarnessError} 接受的选项。 */
export interface HarnessErrorOptions {
  /** 底层的失败原因，保留下来用于诊断与拆解。 */
  cause?: unknown
  /** 随错误一起报告的额外机器可读字段。 */
  info?: Record<string, unknown>
}

/**
 * 带稳定 `code`、可以跨模块边界抛出的失败。
 */
export class HarnessError extends Error {
  /** 稳定的全大写下划线错误码，例如 `LLM_FAILED`。 */
  readonly code: string
  /** 供日志使用的附加上下文；本身永不对模型可见。 */
  readonly info: Record<string, unknown>

  /**
   * @param code - 用于路由与展示的稳定全大写下划线错误码。
   * @param message - 人类可读的说明。
   * @param options - 可选的底层原因与诊断字段。
   */
  constructor(code: string, message: string, options: HarnessErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'HarnessError'
    this.code = code
    this.info = options.info ?? {}
  }
}

/**
 * 把任何被抛出的值渲染成单行消息。
 *
 * @param error - 捕获到的值。
 * @returns 可打印的消息；`unknown` 值会做防御性字符串化。
 */
export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  try {
    return JSON.stringify(error) ?? String(error)
  } catch {
    return String(error)
  }
}

/**
 * 返回一次失败及其原因链上的消息序列。
 *
 * @param error - 捕获到的值。
 * @returns 最外层消息在前，原因消息在后。
 */
export function errorChain(error: unknown): string[] {
  const chain: string[] = []
  let current: unknown = error
  while (current !== undefined && chain.length < 5) {
    chain.push(errorMessage(current))
    current = current instanceof Error ? current.cause : undefined
  }
  return chain
}

/**
 * 识别按 DOM 或 Node 约定报告的取消。
 *
 * @param error - 捕获到的值。
 * @returns 这次失败属于取消（而非缺陷）时返回 `true`。
 */
export function isAbortError(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  if (error.name === 'AbortError') return true
  return (error as { code?: unknown }).code === 'ABORT_ERR'
}
