/**
 * 会话日志行为：追加式记录、派生历史，以及重新加载。
 *
 * @module mini-dsh/tests/session
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import { boot } from '@/packages/boot/app-boot/src/index.ts'
import { Session, type SessionMeta } from '@/packages/core/session/src/index.ts'
import { estimateTokens } from '@/packages/util/text/src/index.ts'
import { createHarness } from '@/tests/helpers.ts'

/** 独立会话用的最简元数据。 */
const meta: SessionMeta = { id: 'test-session', createdAt: 0, cwd: '/tmp', provider: 'deepseek', model: 'deepseek-flash' }

test('session derives model history from recorded events', () => {
  const session = new Session(meta)
  session.append({ type: 'user/message', turn: 1, content: 'list the files' })
  session.append({
    type: 'assistant/message',
    turn: 1,
    step: 1,
    content: '',
    reasoning: 'need a shell',
    toolCalls: [{ id: 'call_1', name: 'bash', arguments: '{"command":"ls"}' }],
    finishReason: 'tool_calls',
  })
  session.append({
    type: 'tool/result',
    turn: 1,
    step: 1,
    callId: 'call_1',
    name: 'bash',
    content: 'a.txt',
    isError: false,
    durationMs: 3,
  })
  session.append({ type: 'turn/end', turn: 1, reason: 'complete' })

  const messages = session.messages()
  assert.equal(messages.length, 3)
  assert.deepEqual(messages[0], { role: 'user', content: 'list the files' })
  assert.deepEqual(messages[1], {
    role: 'assistant',
    content: '',
    toolCalls: [{ id: 'call_1', name: 'bash', arguments: '{"command":"ls"}' }],
  })
  assert.deepEqual(messages[2], { role: 'tool', toolCallId: 'call_1', content: 'a.txt', isError: false })
})

test('session assigns increasing sequence numbers and timestamps', () => {
  const session = new Session(meta)
  const first = session.append({ type: 'turn/start', turn: 1, input: 'hi' })
  const second = session.append({ type: 'user/message', turn: 1, content: 'hi' })
  assert.equal(first.seq, 0)
  assert.equal(second.seq, 1)
  assert.ok(typeof first.time === 'number' && first.time > 0)
})

test('adopt continues the sequence after a replayed log', () => {
  const session = new Session(meta)
  session.adopt({ type: 'turn/start', seq: 7, time: 1, turn: 1, input: 'x' })
  const next = session.append({ type: 'user/message', turn: 1, content: 'x' })
  assert.equal(next.seq, 8)
})

test('snapshot counts turns, steps, and failed tools', () => {
  const session = new Session(meta)
  session.append({ type: 'turn/start', turn: 1, input: 'hi' })
  session.append({ type: 'step/start', turn: 1, step: 1 })
  session.append({
    type: 'tool/result',
    turn: 1,
    step: 1,
    callId: 'a',
    name: 'bash',
    content: 'boom',
    isError: true,
    durationMs: 1,
  })
  const stats = session.snapshot(estimateTokens)
  assert.equal(stats.turns, 1)
  assert.equal(stats.steps, 1)
  assert.equal(stats.toolCalls, 1)
  assert.equal(stats.toolErrors, 1)
})

test('a persisted session reloads with identical model history', async () => {
  const harness = await createHarness()
  try {
    await harness.ctx.agentLoop.turn(harness.agent, 'run the demo')
    const before = harness.agent.session.messages()
    const id = harness.agent.session.id
    await harness.ctx.sessionLog.flush()

    const stored = await harness.ctx.sessionLog.load(id)
    assert.ok(stored, 'the session file must exist')
    assert.equal(stored.meta.id, id)

    const reopened = await createHarness({ home: harness.dir, args: ['--resume', id] })
    const after = reopened.agent.session.messages()
    assert.deepEqual(after, before)
    assert.equal(reopened.agent.session.events.at(0)?.type, 'session/start')
    await reopened.ctx.sessionLog.flush()
    await reopened.ctx.webServer.close()
  } finally {
    await harness.dispose()
  }
})

test('resuming an unknown session fails loudly', async () => {
  const harness = await createHarness()
  try {
    await assert.rejects(
      () => createHarness({ home: harness.dir, args: ['--resume', 'does-not-exist'] }),
      /was not found/,
    )
  } finally {
    await harness.dispose()
  }
})
