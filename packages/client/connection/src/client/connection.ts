/**
 * 浏览器侧的传输层：RPC 请求与 SSE 订阅。
 *
 * 只依赖 `fetch` 与 `EventSource`，与宿主侧 `api/gateway` 的协议保持一致。
 * 对应 DSH 的 `packages/client/connection`。
 *
 * @module mini-dsh/client/web/transport
 */

import type { HealthResponse, RpcRequest, RpcResponse, ServerEvent } from '@/packages/api/gateway/src/stream-protocol.ts'

/**
 * 调用一次 RPC，失败时抛出带错误码的异常。
 *
 * @param method - 方法名。
 * @param params - 参数。
 * @returns 结果。
 */
export async function rpc<T = unknown>(method: RpcRequest['method'], params?: unknown): Promise<T> {
  const response = await fetch('/api/rpc', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: crypto.randomUUID(), method, params } satisfies RpcRequest),
  })
  const payload = (await response.json()) as RpcResponse
  if ('error' in payload) throw new Error(`${payload.error.code}: ${payload.error.message}`)
  return payload.result as T
}

/**
 * 读取健康检查。
 *
 * @returns 版本、会话数与当前模型。
 */
export async function health(): Promise<HealthResponse> {
  const response = await fetch('/api/health')
  return (await response.json()) as HealthResponse
}

/**
 * 订阅服务端事件。
 *
 * @param handlers - 事件名到处理函数的映射。
 * @returns 断开订阅的函数。
 */
export function subscribe(handlers: Record<string, (event: ServerEvent) => void>): () => void {
  const source = new EventSource('/api/events')
  for (const [type, handler] of Object.entries(handlers)) {
    source.addEventListener(type, (message) => handler(JSON.parse((message as MessageEvent<string>).data) as ServerEvent))
  }
  return () => source.close()
}
