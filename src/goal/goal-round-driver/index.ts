/**
 * 目标续跑驱动：一轮结束后，如果目标还活着，就再发起一轮。
 *
 * 它只监听 `turn/end`，不碰循环本身；到达最大轮数时把目标暂停，
 * 这样不会出现无人看管的无限循环。对应 DSH 的 `packages/goal/goal-round-driver`。
 *
 * @module mini-dsh/goal/goal-round-driver
 */

import type { Context } from '@deepseek-ai/cordis'

/** 用于诊断的插件名。 */
export const name = 'goal-round-driver'

/** 依赖：循环与目标。 */
export const inject = ['agentLoop', 'goals']

/** 配置。 */
export interface Config {
  /** 单个目标最多自动续跑多少轮。 */
  maxRounds: number
}

/**
 * 挂载驱动。
 *
 * @param ctx - 上下文，提供 `ctx.agentLoop` 与 `ctx.goals`。
 * @param config - 轮数上限。
 */
export function apply(ctx: Context, config: Config): void {
  /** 已经安排过续跑的会话，避免同一轮结束后叠加多次。 */
  const scheduled = new Set<string>()

  ctx.on('turn/end', (agent, reason) => {
    const goal = ctx.goals.get(agent)
    if (!goal || goal.status !== 'active') return
    if (reason !== 'complete') return
    if (goal.rounds >= config.maxRounds) {
      ctx.goals.pause(agent)
      return
    }
    if (scheduled.has(agent.id)) return
    scheduled.add(agent.id)

    // 让当前 turn 的收尾（事件、状态）先跑完，再开下一轮。
    setTimeout(() => {
      scheduled.delete(agent.id)
      const current = ctx.goals.get(agent)
      if (!current || current.status !== 'active') return
      const advanced = ctx.goals.advance(agent)
      if (!advanced) return
      void ctx.agentLoop.turn(agent, `继续推进目标：${advanced.objective}`).catch(() => undefined)
    }, 0)
  })
}
