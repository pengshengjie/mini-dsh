/**
 * 审批：把"这次工具调用要不要放行"变成一个可等待的请求。
 *
 * 服务只负责排队与超时，不判断什么该审批——那是策略插件的事。
 * 前端通过 `approval/request` 事件收到请求，用 RPC 把决定送回来。
 *
 * @module mini-dsh/interaction/approval
 */

import { Service, type Context } from '@deepseek-ai/cordis'
import { randomUUID } from 'node:crypto'
import { HarnessError } from '@/packages/util/error/src/index.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 审批请求的等待与结算。 */
    approval: ApprovalService
  }

  interface Events {
    /**
     * 有一个工具调用在等人工确认。
     *
     * @param request - 待确认的请求。
     * @mode emit
     */
    'approval/request'(request: ApprovalRequest): void

    /**
     * 审批已结算。
     *
     * @param id - 请求 id。
     * @param decision - 最终决定。
     * @param reason - 决定的来源。
     * @mode emit
     */
    'approval/resolved'(id: string, decision: ApprovalDecision, reason: ApprovalReason): void
  }
}

import type { ApprovalDecision } from '@/packages/api/gateway/src/stream-protocol.ts'

/** 审批结论。 */
export type { ApprovalDecision }

/** 结论的来源。 */
export type ApprovalReason = 'user' | 'timeout' | 'cancelled'

/** 一条待确认的请求。 */
export interface ApprovalRequest {
  /** 请求 id，用于回传决定。 */
  id: string
  /** 所属会话。 */
  sessionId: string
  /** 工具名。 */
  tool: string
  /** 参数摘要，供人快速判断。 */
  arguments: string
}

/** 审批结果。 */
export interface ApprovalOutcome {
  /** 是否放行。 */
  decision: ApprovalDecision
  /** 决定来自谁。 */
  reason: ApprovalReason
}

/** 服务的配置。 */
export interface Config {
  /** 等待人工决定的上限；超时按拒绝处理。 */
  timeoutMs: number
}

/**
 * 审批请求的等待者。
 */
export class ApprovalService extends Service {
  private readonly _config: Config
  private readonly _pending = new Map<
    string,
    { request: ApprovalRequest; settle: (outcome: ApprovalOutcome) => void; timer: NodeJS.Timeout }
  >()

  /**
   * @param ctx - 所属上下文；服务把自己注册为 `approval`。
   * @param config - 超时配置。
   */
  constructor(ctx: Context, config: Config) {
    super(ctx, 'approval')
    this._config = config
  }

  /**
   * 请求一次确认并等待结果。
   *
   * @param input - 工具名、参数、所属会话，以及可选的取消信号。
   * @returns 审批结论；超时或取消按拒绝处理。
   */
  async request(input: Omit<ApprovalRequest, 'id'> & { signal?: AbortSignal }): Promise<ApprovalOutcome> {
    const { signal, ...rest } = input
    if (signal?.aborted === true) return { decision: 'deny', reason: 'cancelled' }

    const request: ApprovalRequest = { id: randomUUID(), ...rest }

    return await new Promise<ApprovalOutcome>((resolve) => {
      const finish = (outcome: ApprovalOutcome): void => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        this._pending.delete(request.id)
        this.ctx.emit('approval/resolved', request.id, outcome.decision, outcome.reason)
        resolve(outcome)
      }

      const timer = setTimeout(() => finish({ decision: 'deny', reason: 'timeout' }), this._config.timeoutMs)
      timer.unref()
      const onAbort = (): void => finish({ decision: 'deny', reason: 'cancelled' })
      signal?.addEventListener('abort', onAbort, { once: true })

      this._pending.set(request.id, { request, timer, settle: finish })
      this.ctx.emit('approval/request', request)
    })
  }

  /**
   * 回传一条决定。
   *
   * @param id - 请求 id。
   * @param decision - 放行或拒绝。
   * @returns 是否命中了一个仍在等待的请求。
   */
  respond(id: string, decision: ApprovalDecision): boolean {
    const entry = this._pending.get(id)
    if (!entry) return false
    entry.settle({ decision, reason: 'user' })
    return true
  }

  /**
   * 取消某会话仍在等待的请求，常用于轮次被中止。
   *
   * @param sessionId - 会话 id。
   * @returns 取消掉的请求数。
   */
  cancel(sessionId: string): number {
    let cancelled = 0
    for (const entry of [...this._pending.values()]) {
      if (entry.request.sessionId !== sessionId) continue
      entry.settle({ decision: 'deny', reason: 'cancelled' })
      cancelled += 1
    }
    return cancelled
  }

  /** @returns 当前所有待确认请求。 */
  pending(): ApprovalRequest[] {
    return [...this._pending.values()].map((entry) => entry.request)
  }
}

/**
 * 校验一个决定字符串。
 *
 * @param value - 外部传入的值。
 * @returns 合法的决定。
 * @throws {HarnessError} 取值不合法时抛 `BAD_DECISION`。
 */
export function parseDecision(value: unknown): ApprovalDecision {
  if (value === 'allow' || value === 'deny') return value
  throw new HarnessError('BAD_DECISION', 'decision must be "allow" or "deny"')
}

export default ApprovalService
