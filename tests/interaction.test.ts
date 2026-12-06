/**
 * 人工介入：审批与提问。
 *
 * @module mini-dsh/tests/interaction
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { ApprovalService, type ApprovalRequest } from '../src/interaction/user-approval/index.ts'
import type { QuestionRequest } from '../src/interaction/user-questions/index.ts'
import { createHarness, type Script } from './helpers.ts'

/** 轮询直到条件成立。 */
async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error('timed out waiting for condition')
}

/** 第一步调用一个工具，第二步收尾。 */
function toolScript(name: string, args: Record<string, unknown>): Script {
  return (_request, step) =>
    step === 0 ? { content: '', toolCall: { name, arguments: args } } : { content: 'done' }
}

test('审批超时按拒绝处理', async () => {
  const ctx = new Context()
  await ctx.plugin(ApprovalService, { timeoutMs: 20 })
  try {
    const outcome = await ctx.approval.request({ sessionId: 's', tool: 'bash', arguments: '{}' })
    assert.equal(outcome.decision, 'deny')
    assert.equal(outcome.reason, 'timeout')
  } finally {
    await ctx.plugin({ name: 'noop', apply() {} })
  }
})

test('取消信号让等待立即结束', async () => {
  const ctx = new Context()
  await ctx.plugin(ApprovalService, { timeoutMs: 60_000 })
  const controller = new AbortController()

  const pending = ctx.approval.request({ sessionId: 's', tool: 'bash', arguments: '{}', signal: controller.signal })
  controller.abort()

  const outcome = await pending
  assert.equal(outcome.decision, 'deny')
  assert.equal(outcome.reason, 'cancelled')
})

test('拒绝 bash 后工具返回 DENIED，轮次继续跑完', async () => {
  const harness = await createHarness([], toolScript('bash', { command: 'echo hi' }), 'manual')
  try {
    const { ctx, agent } = harness.booted
    let requested: ApprovalRequest | undefined
    ctx.on('approval/request', (request) => {
      requested = request
    })

    const running = ctx.agentLoop.turn(agent, 'go')
    await waitFor(() => requested !== undefined)
    assert.equal(requested?.tool, 'bash')
    assert.match(requested?.arguments ?? '', /echo hi/)
    ctx.approval.respond(requested!.id, 'deny')

    const result = await running
    assert.equal(result.reason, 'complete')

    const toolResult = agent.session.events.find((event) => event.type === 'tool/result')
    assert.ok(toolResult && toolResult.type === 'tool/result')
    assert.equal(toolResult.isError, true)
    assert.match(toolResult.content, /DENIED/)
  } finally {
    await harness.dispose()
  }
})

test('放行后工具正常执行', async () => {
  const harness = await createHarness([], toolScript('bash', { command: 'echo approved' }), 'manual')
  try {
    const { ctx, agent } = harness.booted
    let requested: ApprovalRequest | undefined
    ctx.on('approval/request', (request) => {
      requested = request
    })

    const running = ctx.agentLoop.turn(agent, 'go')
    await waitFor(() => requested !== undefined)
    ctx.approval.respond(requested!.id, 'allow')
    await running

    const toolResult = agent.session.events.find((event) => event.type === 'tool/result')
    assert.ok(toolResult && toolResult.type === 'tool/result')
    assert.equal(toolResult.isError, false)
    assert.match(toolResult.content, /approved/)
  } finally {
    await harness.dispose()
  }
})

test('approval=never 时不再请求确认', async () => {
  const harness = await createHarness([], toolScript('bash', { command: 'echo silent' }), 'manual')
  try {
    const { ctx, agent } = harness.booted
    await ctx.settings.update({ approval: 'never' })

    let requested = false
    ctx.on('approval/request', () => {
      requested = true
    })

    const result = await ctx.agentLoop.turn(agent, 'go')
    assert.equal(result.reason, 'complete')
    assert.equal(requested, false)
  } finally {
    await harness.dispose()
  }
})

test('ask_user 把回答回填成工具结果', async () => {
  const harness = await createHarness([], toolScript('ask_user', { question: 'which one?' }), 'manual')
  try {
    const { ctx, agent } = harness.booted
    let asked: QuestionRequest | undefined
    ctx.on('question/request', (request) => {
      asked = request
    })

    const running = ctx.agentLoop.turn(agent, 'go')
    await waitFor(() => asked !== undefined)
    assert.equal(asked?.question, 'which one?')
    ctx.userQuestions.respond(asked!.id, 'blue')
    await running

    const toolResult = agent.session.events.find((event) => event.type === 'tool/result')
    assert.ok(toolResult && toolResult.type === 'tool/result')
    assert.equal(toolResult.content, 'blue')
    assert.equal(toolResult.isError, false)
  } finally {
    await harness.dispose()
  }
})
