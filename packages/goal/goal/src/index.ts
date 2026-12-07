/**
 * 目标：给会话挂一个"要继续推进的事"，并记录它推进了几轮。
 *
 * 目标作为会话事件持久化（`goal/updated`），因此重开会话后仍在；
 * 每次变更都写一条事件，折叠时取最后一条。对应 DSH 的 `packages/goal/goal`。
 *
 * @module mini-dsh/goal/goal
 */

import { Service, type Context } from '@deepseek-ai/cordis'
import { randomUUID } from 'node:crypto'
import type { Agent } from '@/packages/core/agent/src/index.ts'
import { HarnessError } from '@/packages/util/error/src/index.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 会话目标。 */
    goals: GoalsService
  }
}

/** 目标状态。 */
export type GoalStatus = 'active' | 'paused' | 'complete'

/** 目标视图。 */
export interface GoalView {
  /** 目标 id。 */
  id: string
  /** 要做的事，一句话。 */
  objective: string
  /** 当前状态。 */
  status: GoalStatus
  /** 已经自动续跑的轮数。 */
  rounds: number
  /** 创建时间。 */
  createdAt: number
  /** 最后更新时间。 */
  updatedAt: number
}

/** 创建目标的参数。 */
export interface CreateGoalRequest {
  /** 目标本身。 */
  objective: string
}

/** 修改目标的参数。 */
export interface EditGoalRequest {
  /** 新的目标描述。 */
  objective?: string
}

/** 目标引用；精简版只按会话取唯一目标，保留参数以对齐源码。 */
export type GoalRef = { id: string } | string | undefined

/**
 * 会话目标的持有者。
 */
export class GoalsService extends Service {
  /**
   * @param ctx - 所属上下文；服务把自己注册为 `goals`。
   */
  constructor(ctx: Context) {
    super(ctx, 'goals')
  }

  /**
   * 读取会话当前目标。
   *
   * @param agent - 目标所属 agent。
   * @returns 目标视图；没有目标时为 `undefined`。
   */
  get(agent: Agent): GoalView | undefined {
    let view: GoalView | undefined
    for (const event of agent.session.events) {
      if (event.type !== 'goal/updated') continue
      view = event.goal ?? undefined
    }
    return view
  }

  /**
   * 创建一个目标；已有目标时先解除。
   *
   * @param agent - 目标所属 agent。
   * @param request - 目标描述。
   * @returns 新建的目标视图。
   */
  create(agent: Agent, request: CreateGoalRequest): GoalView {
    if (request.objective.trim() === '') throw new HarnessError('BAD_GOAL', 'objective must not be empty')
    const now = Date.now()
    const view: GoalView = {
      id: randomUUID(),
      objective: request.objective.trim(),
      status: 'active',
      rounds: 0,
      createdAt: now,
      updatedAt: now,
    }
    this._write(agent, view)
    return view
  }

  /**
   * 修改目标描述。
   *
   * @param agent - 目标所属 agent。
   * @param ref - 目标引用（精简版忽略）。
   * @param request - 新描述。
   * @returns 更新后的目标。
   */
  edit(agent: Agent, ref: GoalRef, request: EditGoalRequest): GoalView {
    const current = this._require(agent)
    const next: GoalView = {
      ...current,
      objective: request.objective?.trim() || current.objective,
      updatedAt: Date.now(),
    }
    this._write(agent, next)
    return next
  }

  /**
   * 暂停自动续跑。
   *
   * @param agent - 目标所属 agent。
   * @param ref - 目标引用（精简版忽略）。
   * @returns 更新后的目标。
   */
  pause(agent: Agent, ref?: GoalRef): GoalView {
    return this._transition(agent, 'paused', ref)
  }

  /**
   * 恢复自动续跑。
   *
   * @param agent - 目标所属 agent。
   * @param ref - 目标引用（精简版忽略）。
   * @returns 更新后的目标。
   */
  resume(agent: Agent, ref?: GoalRef): GoalView {
    return this._transition(agent, 'active', ref)
  }

  /**
   * 标记完成。
   *
   * @param agent - 目标所属 agent。
   * @param ref - 目标引用（精简版忽略）。
   * @returns 更新后的目标。
   */
  complete(agent: Agent, ref?: GoalRef): GoalView {
    return this._transition(agent, 'complete', ref)
  }

  /**
   * 解除目标。
   *
   * @param agent - 目标所属 agent。
   * @returns 解除前的目标；本来就没有时为 `undefined`。
   */
  disarm(agent: Agent): GoalView | undefined {
    const current = this.get(agent)
    if (!current) return undefined
    agent.session.append({ type: 'goal/updated', goal: null })
    return current
  }

  /**
   * 记一次自动续跑，返回更新后的目标。
   *
   * @param agent - 目标所属 agent。
   * @returns 更新后的目标；没有活动目标时为 `undefined`。
   */
  advance(agent: Agent): GoalView | undefined {
    const current = this.get(agent)
    if (!current || current.status !== 'active') return undefined
    const next: GoalView = { ...current, rounds: current.rounds + 1, updatedAt: Date.now() }
    this._write(agent, next)
    return next
  }

  /**
   * 切换状态。
   *
   * @param agent - 目标所属 agent。
   * @param status - 目标状态。
   * @param ref - 目标引用（精简版忽略）。
   * @returns 更新后的目标。
   */
  private _transition(agent: Agent, status: GoalStatus, ref?: GoalRef): GoalView {
    void ref
    const current = this._require(agent)
    const next: GoalView = { ...current, status, updatedAt: Date.now() }
    this._write(agent, next)
    return next
  }

  /**
   * 取当前目标，缺失时报错。
   *
   * @param agent - 目标所属 agent。
   * @returns 当前目标。
   */
  private _require(agent: Agent): GoalView {
    const current = this.get(agent)
    if (!current) throw new HarnessError('NO_GOAL', 'this session has no goal')
    return current
  }

  /**
   * 写入一条 `goal/updated` 事件。
   *
   * @param agent - 目标所属 agent。
   * @param view - 目标视图；`null` 表示解除。
   */
  private _write(agent: Agent, view: GoalView | null): void {
    agent.session.append({ type: 'goal/updated', goal: view })
  }
}

export default GoalsService
