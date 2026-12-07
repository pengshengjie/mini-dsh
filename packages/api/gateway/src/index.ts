/**
 * RPC 路由：把方法名映射到处理函数，并统一包装响应。
 *
 * @module mini-dsh/api/rpc
 */

import type { RpcRequest, RpcResponse } from './stream-protocol.ts'
import { HarnessError } from '@/packages/util/error/src/index.ts'

/** 处理函数签名。 */
export type RpcHandler = (params: unknown) => Promise<unknown> | unknown

/**
 * 带错误码的 RPC 失败，处理函数抛出它即可让前端拿到结构化错误。
 */
export class RpcError extends Error {
  /** 稳定的错误码，例如 `NOT_FOUND`。 */
  readonly code: string

  /**
   * @param code - 错误码。
   * @param message - 面向人的说明。
   */
  constructor(code: string, message: string) {
    super(message)
    this.name = 'RpcError'
    this.code = code
  }
}

/**
 * 方法注册表与分发器。
 */
export class RpcRouter {
  private readonly _handlers = new Map<string, RpcHandler>()

  /**
   * 注册一个方法。
   *
   * @param method - 方法名。
   * @param handler - 处理函数。
   */
  register(method: string, handler: RpcHandler): void {
    if (this._handlers.has(method)) throw new RpcError('DUPLICATE_METHOD', `rpc method "${method}" is already registered`)
    this._handlers.set(method, handler)
  }

  /** @returns 已注册的方法名。 */
  methods(): string[] {
    return [...this._handlers.keys()]
  }

  /**
   * 分发一次请求。
   *
   * @param request - 客户端请求。
   * @returns 成功或失败的响应；任何异常都被折成错误响应。
   */
  async handle(request: RpcRequest): Promise<RpcResponse> {
    if (typeof request?.id !== 'string' || typeof request?.method !== 'string') {
      return { id: String(request?.id ?? ''), error: { code: 'BAD_REQUEST', message: 'id and method are required' } }
    }

    const handler = this._handlers.get(request.method)
    if (!handler) {
      return { id: request.id, error: { code: 'UNKNOWN_METHOD', message: `unknown method "${request.method}"` } }
    }

    try {
      return { id: request.id, result: await handler(request.params) }
    } catch (error) {
      const code =
        error instanceof RpcError ? error.code : error instanceof HarnessError ? error.code : 'INTERNAL'
      const message = error instanceof Error ? error.message : String(error)
      return { id: request.id, error: { code, message } }
    }
  }
}

/**
 * 从参数里取出必填字符串。
 *
 * @param params - 原始参数。
 * @param key - 字段名。
 * @returns 该字段的字符串值。
 * @throws {RpcError} 缺失或类型不对时抛 `BAD_REQUEST`。
 */
export function requiredString(params: unknown, key: string): string {
  const value = (params as Record<string, unknown> | undefined)?.[key]
  if (typeof value !== 'string' || value === '') {
    throw new RpcError('BAD_REQUEST', `"${key}" must be a non-empty string`)
  }
  return value
}

/**
 * 从参数里取出可选字符串。
 *
 * @param params - 原始参数。
 * @param key - 字段名。
 * @returns 字符串值；缺失时返回 `undefined`。
 * @throws {RpcError} 存在但类型不对时抛 `BAD_REQUEST`。
 */
export function optionalString(params: unknown, key: string): string | undefined {
  const value = (params as Record<string, unknown> | undefined)?.[key]
  if (value === undefined) return undefined
  if (typeof value !== 'string') throw new RpcError('BAD_REQUEST', `"${key}" must be a string`)
  return value
}
