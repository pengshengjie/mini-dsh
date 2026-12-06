/**
 * 工具注册表行为：参数校验、失败报告，以及超时策略。
 *
 * @module mini-dsh/tests/tools
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import { z } from 'zod'
import { defineTool, toJsonSchema } from '../src/core/tools/index.ts'
import type { ToolExecutionContext } from '../src/core/tools/index.ts'
import { createHarness } from './helpers.ts'

/**
 * 构造一次工具调用所需的环境上下文。
 *
 * @param harness - 已启动的 harness。
 * @returns 执行上下文。
 */
function contextOf(harness: Awaited<ReturnType<typeof createHarness>>): ToolExecutionContext {
  return {
    cwd: harness.dir,
    signal: new AbortController().signal,
    session: harness.booted.agent.session,
  }
}

test('tool schema conversion drops the dialect marker', () => {
  const schema = toJsonSchema(z.object({ command: z.string().describe('shell command') }))
  assert.equal(schema['$schema'], undefined)
  assert.equal(schema['type'], 'object')
  assert.deepEqual(Object.keys(schema['properties'] as object), ['command'])
})

test('unknown tools fail with an actionable result', async () => {
  const harness = await createHarness()
  try {
    const result = await harness.booted.ctx.tools.execute(
      { id: 'c1', name: 'teleport', arguments: '{}' },
      contextOf(harness),
    )
    assert.equal(result.isError, true)
    assert.match(result.content, /unknown tool "teleport"/)
    assert.match(result.content, /bash/)
  } finally {
    await harness.dispose()
  }
})

test('malformed arguments and schema violations are reported, not thrown', async () => {
  const harness = await createHarness()
  try {
    const badJson = await harness.booted.ctx.tools.execute(
      { id: 'c2', name: 'bash', arguments: '{not json' },
      contextOf(harness),
    )
    assert.equal(badJson.isError, true)
    assert.match(badJson.content, /BAD_ARGUMENTS|not valid JSON/)

    const badShape = await harness.booted.ctx.tools.execute(
      { id: 'c3', name: 'bash', arguments: '{"command":42}' },
      contextOf(harness),
    )
    assert.equal(badShape.isError, true)
    assert.match(badShape.content, /invalid arguments/)
  } finally {
    await harness.dispose()
  }
})

test('a hung tool is replaced by a timeout result', async () => {
  const harness = await createHarness()
  try {
    harness.booted.ctx.tools.register(
      defineTool({
        name: 'hang',
        description: 'never returns',
        parameters: z.object({}),
        timeoutMs: 30,
        execute: () => new Promise(() => undefined),
      }),
    )
    const result = await harness.booted.ctx.tools.execute(
      { id: 'c4', name: 'hang', arguments: '{}' },
      contextOf(harness),
    )
    assert.equal(result.isError, true)
    assert.match(result.content, /TOOL_TIMEOUT|timed out/)
  } finally {
    await harness.dispose()
  }
})

test('registering the same tool name twice fails loudly', async () => {
  const harness = await createHarness()
  try {
    const duplicate = defineTool({
      name: 'bash',
      description: 'duplicate',
      parameters: z.object({}),
      execute: async () => ({ content: 'nope' }),
    })
    assert.throws(() => harness.booted.ctx.tools.register(duplicate), /already registered/)
  } finally {
    await harness.dispose()
  }
})

test('the bash tool reports exit codes and output', async () => {
  const harness = await createHarness()
  try {
    const ok = await harness.booted.ctx.tools.execute(
      { id: 'c5', name: 'bash', arguments: JSON.stringify({ command: 'echo hi' }) },
      contextOf(harness),
    )
    assert.equal(ok.isError, false)
    assert.match(ok.content, /exit_code: 0/)
    assert.match(ok.content, /hi/)

    const failing = await harness.booted.ctx.tools.execute(
      { id: 'c6', name: 'bash', arguments: JSON.stringify({ command: 'exit 3' }) },
      contextOf(harness),
    )
    assert.equal(failing.isError, true)
    assert.match(failing.content, /exit_code: 3/)
  } finally {
    await harness.dispose()
  }
})
