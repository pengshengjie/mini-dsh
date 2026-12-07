/**
 * 活体 agent 与它的注册表。
 *
 * agent 是会话的运行时对应物：会话持有持久事实，agent 持有"活儿正在进行"这件事。
 * 把两者分开，才可能让多个 agent 共用一个进程而不共享状态。
 *
 * @module mini-dsh/core/agent
 */

import { Service, type Context } from '@deepseek-ai/cordis'
import type { Session } from '@/packages/core/session/src/index.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 按会话 id 索引的活体 agent。 */
    agents: AgentRegistry
  }
}

/** 这个 agent 当前是否有轮次正在执行。 */
export type AgentStatus = 'idle' | 'running'

/**
 * 绑定到单个会话的活体 agent。
 */
export class Agent {
  /** 这个 agent 记录到哪个会话。 */
  readonly session: Session
  /** 当前执行状态。 */
  status: AgentStatus = 'idle'
  /** 当前这一轮的取消控制器；没有轮次在跑时为空。 */
  private _controller: AbortController | undefined

  /**
   * @param session - 要驱动的会话。
   */
  constructor(session: Session) {
    this.session = session
  }

  /**
   * 开始一轮，返回这一轮的取消信号。
   *
   * @returns 本轮专属的取消信号。
   */
  beginTurn(): AbortSignal {
    this._controller = new AbortController()
    this.status = 'running'
    return this._controller.signal
  }

  /** 结束一轮，释放取消控制器。 */
  endTurn(): void {
    this._controller = undefined
    this.status = 'idle'
  }

  /**
   * 取消正在进行的轮次。
   *
   * @param cause - 传给取消信号的原因，默认 `cancelled`。
   * @returns 是否确实取消了一轮。
   */
  cancel(cause?: unknown): boolean {
    if (!this._controller) return false
    this._controller.abort(cause ?? new Error('cancelled'))
    return true
  }

  /** @returns agent id，与会话 id 相同。 */
  get id(): string {
    return this.session.id
  }

  /** @returns 这个 agent 的会话所绑定的 provider 键。 */
  get provider(): string {
    return this.session.meta.provider
  }

  /** @returns 这个 agent 的会话所绑定的模型标识。 */
  get model(): string {
    return this.session.meta.model
  }
}

/**
 * 活体 agent 的注册表。
 */
export class AgentRegistry extends Service {
  readonly _agents = new Map<string, Agent>()

  /**
   * @param ctx - 所属上下文；服务把自己注册为 `agents`。
   */
  constructor(ctx: Context) {
    super(ctx, 'agents')
  }

  /**
   * 为一个会话创建 agent，已存在则直接返回。
   *
   * @param session - 要驱动的会话。
   * @returns 该会话的活体 agent。
   */
  create(session: Session): Agent {
    const existing = this._agents.get(session.id)
    if (existing) return existing
    const agent = new Agent(session)
    this._agents.set(agent.id, agent)
    this.ctx.effect(() => () => {
      this._agents.delete(agent.id)
    }, `agent(${agent.id})`)
    return agent
  }

  /**
   * 查找一个活体 agent。
   *
   * @param id - agent id，也可以是会话 id。
   * @returns 该 agent；没有被任何轮次基础设施持有时返回 `undefined`。
   */
  get(id: string): Agent | undefined {
    return this._agents.get(id)
  }

  /** @returns 按创建顺序排列的活体 agent。 */
  list(): Agent[] {
    return [...this._agents.values()]
  }
}

export default AgentRegistry
