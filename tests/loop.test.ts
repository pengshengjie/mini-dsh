/**
 * 循环行为：轮次结构、工具派发，以及取消。
 *
 * @module mini-dsh/tests/loop
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import { createHarness } from './helpers.ts'

/** 等待一小段时间。 */
function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

test('one turn records an ordered step sequence and dispatches its tool call', async () => {
  const harness = await createHarness()
  try {
    const result = await harness.booted.ctx.agentLoop.turn(harness.booted.agent, 'check things')

    assert.equal(result.reason, 'complete')
    assert.equal(result.steps, 2)
    assert.match(result.content, /scripted run complete/)
    assert.match(result.finalContent, /scripted run complete/)
    assert.ok(result.finalContent.length < result.content.length, 'only the last step is the answer')

    const events = harness.booted.agent.session.events
    assert.deepEqual(
      events.map((event) => event.type),
      [
        'session/start',
        'turn/start',
        'user/message',
        'step/start',
        'request/header',
        'assistant/message',
        'tool/result',
        'step/end',
        'step/start',
        'request/header',
        'assistant/message',
        'step/end',
        'turn/end',
      ],
    )

    const toolResult = events.find((event) => event.type === 'tool/result')
    assert.ok(toolResult && toolResult.type === 'tool/result')
    assert.match(toolResult.content, /hello-from-mini-dsh/)
    assert.equal(toolResult.isError, false)
    assert.equal(harness.booted.agent.status, 'idle')
  } finally {
    await harness.dispose()
  }
})

test('the second step sees the recorded tool result in its request', async () => {
  const harness = await createHarness()
  try {
    const sent: string[][] = []
    harness.booted.ctx.on('agent/request', (request, next) => {
      sent.push(request.messages.map((message) => message.role))
      return next()
    })

    await harness.booted.ctx.agentLoop.turn(harness.booted.agent, 'check things')

    assert.equal(sent.length, 2)
    assert.deepEqual(sent[0], ['system', 'user'])
    assert.deepEqual(sent[1], ['system', 'user', 'assistant', 'tool'])
  } finally {
    await harness.dispose()
  }
})

test('an already-aborted signal closes the turn before the first step', async () => {
  const harness = await createHarness()
  try {
    const controller = new AbortController()
    controller.abort()

    const result = await harness.booted.ctx.agentLoop.turn(harness.booted.agent, 'do not run', {
      signal: controller.signal,
    })

    assert.equal(result.reason, 'aborted')
    assert.equal(result.steps, 0)
    assert.deepEqual(
      harness.booted.agent.session.events.map((event) => event.type),
      ['session/start', 'turn/start', 'user/message', 'turn/end'],
    )
  } finally {
    await harness.dispose()
  }
})

test('aborting mid-stream stops the step and keeps the partial reply', async () => {
  const harness = await createHarness()
  try {
    const ctx = harness.booted.ctx
    ctx.llm.register({
      provider: 'slow',
      async *stream() {
        for (;;) {
          await delay(5)
          yield { type: 'content', delta: 'x' }
        }
      },
    })

    const session = ctx.sessions.create({ cwd: harness.dir, provider: 'slow', model: 'slow' })
    const agent = ctx.agents.create(session)
    const controller = new AbortController()
    setTimeout(() => controller.abort(), 40)

    const result = await ctx.agentLoop.turn(agent, 'go', { signal: controller.signal })

    assert.equal(result.reason, 'aborted')
    assert.ok(result.content.length > 0, 'partial content is preserved')
    assert.equal(session.events.at(-1)?.type, 'turn/end')
  } finally {
    await harness.dispose()
  }
})

test('the step budget stops a model that never stops calling tools', async () => {
  const harness = await createHarness(['--max-steps', '2'])
  try {
    const ctx = harness.booted.ctx
    ctx.llm.register({
      provider: 'loop',
      async *stream() {
        yield { type: 'tool-call', index: 0, id: 'c', name: 'bash', argumentsDelta: '{"command":"echo x"}' }
        yield { type: 'done', finishReason: 'tool_calls' }
      },
    })

    const session = ctx.sessions.create({ cwd: harness.dir, provider: 'loop', model: 'loop' })
    const agent = ctx.agents.create(session)

    const result = await ctx.agentLoop.turn(agent, 'go')
    assert.equal(result.reason, 'max-steps')
    assert.equal(result.steps, 2)
  } finally {
    await harness.dispose()
  }
})
