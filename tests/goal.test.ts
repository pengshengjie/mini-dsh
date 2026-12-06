/**
 * 目标与护栏：目标生命周期、自动续跑、重复调用提醒。
 *
 * @module mini-dsh/tests/goal
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import { boot } from '../src/index.ts'
import { createHarness } from './helpers.ts'

/** 轮询直到条件成立。 */
async function waitFor(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('timed out waiting for condition')
}

test('目标可以被创建、暂停、恢复、完成', async () => {
  const harness = await createHarness()
  try {
    const { ctx, agent } = harness.booted

    const created = ctx.goals.create(agent, { objective: '修好测试' })
    assert.equal(created.status, 'active')
    assert.equal(created.rounds, 0)
    assert.equal(ctx.goals.get(agent)?.objective, '修好测试')

    assert.equal(ctx.goals.pause(agent).status, 'paused')
    assert.equal(ctx.goals.get(agent)?.status, 'paused')
    assert.equal(ctx.goals.resume(agent).status, 'active')
    assert.equal(ctx.goals.complete(agent).status, 'complete')

    const events = agent.session.events.filter((event) => event.type === 'goal/updated')
    assert.equal(events.length, 4)
    assert.equal(ctx.goals.disarm(agent)?.objective, '修好测试')
    assert.equal(ctx.goals.get(agent), undefined)
  } finally {
    await harness.dispose()
  }
})

test('目标随会话重开而保留', async () => {
  const harness = await createHarness()
  try {
    const { ctx, agent } = harness.booted
    ctx.goals.create(agent, { objective: '把文档补完' })
    const id = agent.session.id
    await ctx.sessionLog.flush()

    const reopened = await boot(['--cwd', harness.dir, '--resume', id], harness.env)
    const goal = reopened.ctx.goals.get(reopened.agent)
    assert.equal(goal?.objective, '把文档补完')
    assert.equal(goal?.status, 'active')
    await reopened.ctx.sessionLog.flush()
  } finally {
    await harness.dispose()
  }
})

test('goal 工具能读取与写入目标', async () => {
  const harness = await createHarness()
  try {
    const { ctx, agent } = harness.booted
    const context = { cwd: harness.dir, signal: new AbortController().signal, session: agent.session }

    const empty = await ctx.tools.execute({ id: 'g1', name: 'goal', arguments: '{"action":"get"}' }, context)
    assert.match(empty.content, /no goal/)

    const set = await ctx.tools.execute(
      { id: 'g2', name: 'goal', arguments: JSON.stringify({ action: 'set', objective: '写个示例' }) },
      context,
    )
    assert.equal(set.isError, false)
    assert.match(set.content, /写个示例/)
    assert.match(set.content, /status: active/)

    const done = await ctx.tools.execute({ id: 'g3', name: 'goal', arguments: '{"action":"complete"}' }, context)
    assert.match(done.content, /status: complete/)
  } finally {
    await harness.dispose()
  }
})

test('目标会自动续跑，到达上限后暂停', async () => {
  const previous = process.env['MINI_DSH_GOAL_MAX_ROUNDS']
  process.env['MINI_DSH_GOAL_MAX_ROUNDS'] = '1'
  const harness = await createHarness(undefined, () => ({ content: 'done' }))
  try {
    const { ctx, agent } = harness.booted
    ctx.goals.create(agent, { objective: '一直做下去' })

    await ctx.agentLoop.turn(agent, '开始')
    await waitFor(() => ctx.goals.get(agent)?.status === 'paused')

    const goal = ctx.goals.get(agent)
    assert.equal(goal?.rounds, 1)
    const turns = agent.session.events.filter((event) => event.type === 'turn/end')
    assert.equal(turns.length, 2, '手动一轮 + 自动一轮')
  } finally {
    if (previous === undefined) delete process.env['MINI_DSH_GOAL_MAX_ROUNDS']
    else process.env['MINI_DSH_GOAL_MAX_ROUNDS'] = previous
    await harness.dispose()
  }
})

test('连续相同调用会被加上提醒', async () => {
  const harness = await createHarness()
  try {
    const { ctx, agent } = harness.booted
    const context = { cwd: harness.dir, signal: new AbortController().signal, session: agent.session }
    const call = { id: 'r1', name: 'bash', arguments: JSON.stringify({ command: 'echo same' }) }

    const first = await ctx.tools.execute({ ...call, id: 'r1' }, context)
    assert.doesNotMatch(first.content, /\[reminder\]/)

    await ctx.tools.execute({ ...call, id: 'r2' }, context)
    const third = await ctx.tools.execute({ ...call, id: 'r3' }, context)
    assert.match(third.content, /\[reminder\]/)
    assert.match(third.content, /连续 3 次/)
  } finally {
    await harness.dispose()
  }
})
