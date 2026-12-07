/**
 * 子 agent：在同一个进程里为一个任务开一个新的会话，跑完一轮后把结果交回父 agent。
 *
 * 子 agent 不继承父会话的历史：它只看到交给它的任务，因此上下文是干净的。
 * 委托深度有上限，防止无限递归。
 *
 * @module mini-dsh/subagent/subagent
 */

import { Service, type Context } from '@deepseek-ai/cordis'
import type { Agent } from '@/packages/core/agent/src/index.ts'
import { HarnessError, errorMessage } from '@/packages/util/error/src/index.ts'
import type { SubagentResult, SubagentRun, SubagentStartRequest } from './types.ts'

export * from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 子 agent 管理。 */
    subagents: SubagentService
  }
}

/** 配置。 */
export interface Config {
  /** 委托深度上限：子 agent 还能再委托多少层。 */
  maxDepth: number
  /** 单个子 agent 允许的最大模型步数。 */
  maxSteps: number
}

/** 一次运行的内部记录。 */
interface RunRecord {
  run: SubagentRun
  controller: AbortController
}

/**
 * 子 agent 管理服务。
 */
export class SubagentService extends Service {
  /** 需要会话、agent 与循环。 */
  static inject = ['sessions', 'agents', 'agentLoop']

  private readonly _config: Config
  private readonly _runs = new Map<string, RunRecord>()
  private readonly _depth = new Map<string, number>()

  /**
   * @param ctx - 所属上下文；服务把自己注册为 `subagents`。
   * @param config - 深度与步数上限。
   */
  constructor(ctx: Context, config: Config) {
    super(ctx, 'subagents')
    this._config = config
  }

  /**
   * 启动一个子 agent。
   *
   * @param request - 任务、父 agent 与取消信号。
   * @returns 这次运行；它的 `result` 在子 agent 落定时落定。
   * @throws {HarnessError} 委托深度超限时抛出。
   */
  start(request: SubagentStartRequest): SubagentRun {
    const parentDepth = this._depth.get(request.parent.id) ?? 0
    if (parentDepth >= this._config.maxDepth) {
      throw new HarnessError('SUBAGENT_DEPTH', `delegation depth ${parentDepth + 1} exceeds the limit of ${this._config.maxDepth}`)
    }

    const session = this.ctx.sessions.create({
      cwd: request.cwd ?? request.parent.session.meta.cwd,
      provider: request.parent.provider,
      model: request.parent.model,
    })
    const agent = this.ctx.agents.create(session)
    this._depth.set(session.id, parentDepth + 1)

    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, request.signal])
    const id = crypto.randomUUID()

    const result = this.ctx.agentLoop
      .turn(agent, request.prompt, { signal, maxSteps: this._config.maxSteps })
      .then((outcome): SubagentResult => ({
        sessionId: session.id,
        content: outcome.finalContent || outcome.content,
        reason: outcome.reason,
        ...(outcome.error === undefined ? {} : { error: outcome.error }),
      }))
      .catch((error: unknown): SubagentResult => ({
        sessionId: session.id,
        content: '',
        reason: 'error',
        error: errorMessage(error),
      }))
      .finally(() => {
        this._runs.delete(id)
        this._depth.delete(session.id)
      })

    const run: SubagentRun = {
      id,
      label: request.label ?? id.slice(0, 8),
      agent,
      result,
      cancel: () => { controller.abort(new Error('subagent cancelled')) },
    }
    this._runs.set(id, { run, controller })
    return run
  }

  /** @returns 当前进行中的子 agent 运行。 */
  list(): SubagentRun[] {
    return [...this._runs.values()].map(record => record.run)
  }

  /**
   * 启动一个子 agent 并等它跑完。
   *
   * @param request - 任务、父 agent 与取消信号。
   * @returns 子 agent 的结果。
   */
  async run(request: SubagentStartRequest): Promise<SubagentResult> {
    return this.start(request).result
  }
}

export default SubagentService
