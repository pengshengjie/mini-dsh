/**
 * 会话的打开与导出：磁盘会话能被重新打开，导出支持 jsonl 与 markdown。
 *
 * @module mini-dsh/tests/session-open
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import { createHarness, type TestHarness } from '@/tests/helpers.ts'

/**
 * 调一次 RPC。
 *
 * @param harness - 已启动的实例。
 * @param method - 方法名。
 * @param params - 参数。
 * @returns 响应体。
 */
async function call(harness: TestHarness, method: string, params?: unknown): Promise<any> {
  const url = harness.web
  assert.ok(url, 'web server should be listening')
  const response = await fetch(`${url}/api/rpc`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: '1', method, params }),
  })
  return response.json()
}

test('磁盘上的会话可以被重新打开，并能导出', async () => {
  const first = await createHarness()
  const session = first.ctx.sessions.create({ cwd: first.dir, provider: 'deepseek', model: 'deepseek-flash' })
  session.append({ type: 'user/message', turn: 1, content: '写入磁盘的问候' })
  session.append({ type: 'assistant/message', turn: 1, step: 1, content: '收到', reasoning: '', toolCalls: [], finishReason: 'stop' })
  await first.ctx.sessionLog.flush()
  const id = session.id
  await first.ctx.webServer.close()

  const second = await createHarness({ home: first.dir, args: ['--resume', id] })
  try {
    const opened = await call(second, 'session.open', { id })
    assert.ok('result' in opened, JSON.stringify(opened))
    assert.equal(opened.result.id, id)

    const history = await call(second, 'session.history', { id })
    assert.ok('result' in history)
    assert.ok(history.result.events.length >= 3)

    const jsonl = await call(second, 'session.export', { id })
    assert.equal(jsonl.result.format, 'jsonl')
    assert.match(jsonl.result.content, /写入磁盘的问候/)

    const markdown = await call(second, 'session.export', { id, format: 'markdown' })
    assert.equal(markdown.result.format, 'markdown')
    assert.match(markdown.result.content, /## User/)
    assert.match(markdown.result.content, /## Assistant/)

    const missing = await call(second, 'session.open', { id: 'nope' })
    assert.equal(missing.error.code, 'NOT_FOUND')
  } finally {
    await second.ctx.webServer.close()
    await second.ctx.sessionLog.flush()
    await first.dispose()
  }
})

test('session.list 合并内存与磁盘会话', async () => {
  const first = await createHarness()
  const stored = first.ctx.sessions.create({ cwd: first.dir, provider: 'deepseek', model: 'deepseek-flash' })
  stored.append({ type: 'user/message', turn: 1, content: '只写盘' })
  await first.ctx.sessionLog.flush()
  await first.ctx.webServer.close()

  const second = await createHarness({ home: first.dir })
  try {
    const fresh = second.ctx.sessions.create({ cwd: second.dir, provider: 'deepseek', model: 'deepseek-flash' })
    const list = await call(second, 'session.list')
    assert.ok('result' in list)
    // 前端按数组读这个结果（`open.find(row => row.live)`）；形状变了这里会先失败。
    assert.ok(Array.isArray(list.result), 'session.list 返回一个数组')
    assert.ok(list.result.every((row: { id: unknown }) => typeof row.id === 'string'))

    const ids = new Set(list.result.map((row: { id: string }) => row.id))
    assert.ok(ids.has(fresh.id), '内存中的会话应在列表里')
    assert.ok(ids.has(stored.id), '磁盘上的会话也应在列表里')
    assert.equal(list.result.find((row: { id: string }) => row.id === fresh.id).live, true)
    assert.equal(list.result.find((row: { id: string }) => row.id === stored.id).live, false)
  } finally {
    await second.ctx.webServer.close()
    await second.ctx.sessionLog.flush()
    await first.dispose()
  }
})
