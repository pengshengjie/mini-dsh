/**
 * 宿主与前端之间的协议定义。
 *
 * 这里是唯一真相：RPC 方法名、请求/响应包装、SSE 事件负载都从这里导出，
 * 宿主侧与客户端侧只引用类型，不各自抄一份字符串。
 *
 * @module mini-dsh/api/protocol
 */

/** 一次 RPC 请求。 */
export interface RpcRequest {
  /** 客户端生成的请求 id，用于配对响应。 */
  id: string
  /** 方法名，取自 {@link RPC_METHODS}。 */
  method: RpcMethod
  /** 方法参数；具体形状由方法决定。 */
  params?: unknown
}

/** 成功响应。 */
export interface RpcOk {
  id: string
  result: unknown
}

/** 失败响应。 */
export interface RpcFail {
  id: string
  error: {
    /** 稳定的错误码，例如 `BAD_REQUEST`。 */
    code: string
    /** 面向人的说明。 */
    message: string
  }
}

/** RPC 响应。 */
export type RpcResponse = RpcOk | RpcFail

/** 已实现或已排期的方法名。 */
export const RPC_METHODS = [
  'session.create',
  'session.list',
  'session.history',
  'session.send',
  'session.cancel',
  'session.open',
  'session.export',
  'settings.get',
  'settings.update',
  'models.list',
  'workspace.set',
  'approval.respond',
  'question.respond',
  'skill.list',
  'job.list',
  'job.output',
  'job.kill',
  'plugin.list',
  'plugin.enable',
  'plugin.disable',
  'mcp.list',
  'todo.list',
  'plan.get',
  'schedule.list',
  'schedule.run',
  'schedule.delete',
  'command.list',
  'command.run',
  'subagent.list',
] as const

/** 方法名的联合类型。 */
export type RpcMethod = (typeof RPC_METHODS)[number]

/** 推给前端的服务端事件。 */
export interface ServerEvent {
  /** 事件名，与 Cordis 事件同名，例如 `turn/start`。 */
  type: string
  /** 相关会话 id；全局事件为空。 */
  sessionId?: string
  /** 事件负载，形状随 `type` 变化。 */
  data: unknown
  /** 服务端时间戳，毫秒。 */
  at: number
}

/** 审批结论：放行或拒绝。 */
export type ApprovalDecision = 'allow' | 'deny'

/** 健康检查响应。 */
export interface HealthResponse {
  ok: true
  version: string
  sessions: number
  /** 当前设置里的模型，便于前端首屏直接显示。 */
  model: string
}
