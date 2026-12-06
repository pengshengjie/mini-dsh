/**
 * 宿主 HTTP 服务：健康检查与 SSE 事件流。
 *
 * @module mini-dsh/tests/host
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import type { HealthResponse, ServerEvent } from '../src/api/gateway/protocol.ts'
import { createHarness } from './helpers.ts'

/**
 * 从流里读到出现指定文本为止。
 *
 * @param reader - 响应体读取器。
 * @param needle - 等待出现的片段。
 * @param timeoutMs - 超时时间。
 * @returns 读到的完整文本。
 */
async function readUntil(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  needle: string,
  timeoutMs = 3000,
): Promise<string> {
  const decoder = new TextDecoder()
  let buffer = ''
  const deadline = Date.now() + timeoutMs

  while (!buffer.includes(needle)) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${needle}; got: ${buffer.slice(0, 200)}`)
    const { value, done } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
  }

  return buffer
}

test('健康检查返回会话数与当前模型', async () => {
  const harness = await createHarness()
  try {
    const url = await harness.booted.ctx.webServer.listen(0)
    const response = await fetch(`${url}/api/health`)
    assert.equal(response.status, 200)

    const body = (await response.json()) as HealthResponse
    assert.equal(body.ok, true)
    assert.equal(body.model, 'deepseek-flash')
    assert.equal(body.sessions, 1)
    assert.match(body.version, /^\d+\.\d+\.\d+/)
  } finally {
    await harness.booted.ctx.webServer.close()
    await harness.dispose()
  }
})

test('未知路径返回 404', async () => {
  const harness = await createHarness()
  try {
    const url = await harness.booted.ctx.webServer.listen(0)
    const response = await fetch(`${url}/api/nope`)
    assert.equal(response.status, 404)
  } finally {
    await harness.booted.ctx.webServer.close()
    await harness.dispose()
  }
})

test('事件流先发 retry，再转发 turn/start', async () => {
  const harness = await createHarness()
  const controller = new AbortController()
  try {
    const url = await harness.booted.ctx.webServer.listen(0)
    const response = await fetch(`${url}/api/events`, { signal: controller.signal })
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/)

    const reader = response.body!.getReader()
    const opening = await readUntil(reader, 'retry:')
    assert.match(opening, /retry: 3000/)

    harness.booted.ctx.emit('turn/start', harness.booted.agent, 'hello')
    const forwarded = await readUntil(reader, 'turn/start')
    const payload = forwarded
      .split('\n')
      .filter((line) => line.startsWith('data: '))
      .map((line) => JSON.parse(line.slice(6)) as ServerEvent)
      .find((event) => event.type === 'turn/start')

    assert.ok(payload, '应当收到 turn/start 事件')
    assert.equal(payload.sessionId, harness.booted.agent.session.id)
    assert.deepEqual(payload.data, { input: 'hello' })
  } finally {
    controller.abort()
    await harness.booted.ctx.webServer.close()
    await harness.dispose()
  }
})

test('关闭服务后端口不再接受连接', async () => {
  const harness = await createHarness()
  try {
    const url = await harness.booted.ctx.webServer.listen(0)
    await harness.booted.ctx.webServer.close()
    await assert.rejects(() => fetch(`${url}/api/health`))
    assert.equal(harness.booted.ctx.webServer.url, undefined)
  } finally {
    await harness.dispose()
  }
})
