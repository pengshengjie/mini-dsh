/**
 * RPC 层：会话、设置、模型、工作目录。
 *
 * @module mini-dsh/tests/rpc
 */

import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { RpcResponse } from '../src/api/gateway/protocol.ts'
import { createHarness, type TestHarness } from './helpers.ts'

/** 轮询直到条件成立。 */
async function waitFor(predicate: () => boolean | Promise<boolean>, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error('timed out waiting for condition')
}

/**
 * 调一次 RPC。
 *
 * @param harness - 已启动的 harness。
 * @param method - 方法名。
 * @param params - 参数。
 * @returns 响应。
 */
async function call(harness: TestHarness, method: string, params?: unknown): Promise<RpcResponse> {
  const url = harness.booted.ctx.webServer.url
  assert.ok(url, 'web server should be listening')
  const response = await fetch(`${url}/api/rpc`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'test', method, params }),
  })
  return (await response.json()) as RpcResponse
}

/**
 * 调一次 RPC 并断言成功。
 *
 * @param harness - 已启动的 harness。
 * @param method - 方法名。
 * @param params - 参数。
 * @returns 结果。
 */
async function ok<T = any>(harness: TestHarness, method: string, params?: unknown): Promise<T> {
  const response = await call(harness, method, params)
  assert.ok('result' in response, `expected success for ${method}, got ${JSON.stringify(response)}`)
  return response.result as T
}

test('创建会话后能在列表与历史里看到', async () => {
  const harness = await createHarness()
  try {
    await harness.booted.ctx.webServer.listen(0)

    const created = await ok<{ id: string; cwd: string }>(harness, 'session.create', {})
    assert.equal(typeof created.id, 'string')

    const list = await ok<Array<{ id: string }>>(harness, 'session.list')
    assert.equal(list.length, 2, '启动时已有一个会话，加新建的共两个')
    assert.ok(list.some((item) => item.id === created.id))

    const history = await ok<{ events: Array<{ type: string }> }>(harness, 'session.history', { id: created.id })
    assert.equal(history.events[0]?.type, 'session/start')

    const missing = await call(harness, 'session.history', { id: 'nope' })
    assert.ok('error' in missing)
    assert.equal(missing.error.code, 'NOT_FOUND')
  } finally {
    await harness.booted.ctx.webServer.close()
    await harness.dispose()
  }
})

test('send 之后轮次跑完，历史里有助手消息', async () => {
  const harness = await createHarness()
  try {
    await harness.booted.ctx.webServer.listen(0)
    const created = await ok<{ id: string }>(harness, 'session.create', {})

    await ok(harness, 'session.send', { id: created.id, input: 'go' })

    const session = harness.booted.ctx.sessions.get(created.id)!
    await waitFor(() => session.events.some((event) => event.type === 'turn/end'))

    const types = session.events.map((event) => event.type)
    assert.ok(types.includes('request/header'))
    assert.ok(session.messages().some((message) => message.role === 'assistant'))
  } finally {
    await harness.booted.ctx.webServer.close()
    await harness.dispose()
  }
})

test('重复发送被 BUSY 拒绝', async () => {
  const harness = await createHarness()
  try {
    await harness.booted.ctx.webServer.listen(0)
    const ctx = harness.booted.ctx
    ctx.llm.register({
      provider: 'slow',
      async *stream() {
        for (;;) {
          await new Promise((resolve) => setTimeout(resolve, 10))
          yield { type: 'content' as const, delta: 'x' }
        }
      },
    })

    const created = await ok<{ id: string }>(harness, 'session.create', { provider: 'slow', model: 'slow' })
    await ok(harness, 'session.send', { id: created.id, input: 'go' })

    const second = await call(harness, 'session.send', { id: created.id, input: 'again' })
    assert.ok('error' in second)
    assert.equal(second.error.code, 'BUSY')

    const cancelled = await ok<{ cancelled: boolean }>(harness, 'session.cancel', { id: created.id })
    assert.equal(cancelled.cancelled, true)
  } finally {
    await harness.booted.ctx.webServer.close()
    await harness.dispose()
  }
})

test('cancel 让轮次以 aborted 结束，并补齐工具结果', async () => {
  const harness = await createHarness()
  try {
    await harness.booted.ctx.webServer.listen(0)
    const ctx = harness.booted.ctx
    ctx.llm.register({
      provider: 'slow',
      async *stream() {
        for (;;) {
          await new Promise((resolve) => setTimeout(resolve, 10))
          yield { type: 'content' as const, delta: 'x' }
        }
      },
    })

    const created = await ok<{ id: string }>(harness, 'session.create', { provider: 'slow', model: 'slow' })
    await ok(harness, 'session.send', { id: created.id, input: 'go' })
    await new Promise((resolve) => setTimeout(resolve, 40))
    await ok(harness, 'session.cancel', { id: created.id })

    const session = ctx.sessions.get(created.id)!
    await waitFor(() => session.events.some((event) => event.type === 'turn/end'))
    const end = session.events.find((event) => event.type === 'turn/end')
    assert.ok(end && end.type === 'turn/end')
    assert.equal(end.reason, 'aborted')
    assert.equal(ctx.agents.get(created.id)?.status, 'idle')

    const idle = await ok<{ cancelled: boolean }>(harness, 'session.cancel', { id: created.id })
    assert.equal(idle.cancelled, false)
  } finally {
    await harness.booted.ctx.webServer.close()
    await harness.dispose()
  }
})

test('设置读写与模型列表', async () => {
  const harness = await createHarness()
  try {
    await harness.booted.ctx.webServer.listen(0)

    const models = await ok<{ current: string; models: Array<{ model: string }> }>(harness, 'models.list')
    assert.ok(models.models.length >= 2)
    assert.equal(models.current, 'deepseek-flash')

    const updated = await ok<{ model: string }>(harness, 'settings.update', { patch: { model: 'deepseek-v4-pro' } })
    assert.equal(updated.model, 'deepseek-v4-pro')

    const after = await ok<{ model: string }>(harness, 'settings.get')
    assert.equal(after.model, 'deepseek-v4-pro')

    const bad = await call(harness, 'settings.update', { patch: { maxSteps: -3 } })
    assert.ok('error' in bad)
    assert.equal(bad.error.code, 'BAD_SETTINGS')
  } finally {
    await harness.booted.ctx.webServer.close()
    await harness.dispose()
  }
})

test('workspace.set 校验目录并记下变更', async () => {
  const harness = await createHarness()
  const target = await mkdtemp(join(tmpdir(), 'mini-dsh-cwd-'))
  try {
    await harness.booted.ctx.webServer.listen(0)
    const created = await ok<{ id: string }>(harness, 'session.create', {})

    const moved = await ok<{ cwd: string }>(harness, 'workspace.set', { id: created.id, path: target })
    assert.equal(moved.cwd, target)

    const session = harness.booted.ctx.sessions.get(created.id)!
    assert.equal(session.meta.cwd, target)
    assert.ok(session.events.some((event) => event.type === 'workspace/changed'))

    const bad = await call(harness, 'workspace.set', { id: created.id, path: join(target, 'missing') })
    assert.ok('error' in bad)
    assert.equal(bad.error.code, 'NOT_A_DIRECTORY')
  } finally {
    await harness.booted.ctx.webServer.close()
    await harness.dispose()
    await rm(target, { recursive: true, force: true })
  }
})

test('未知方法返回 UNKNOWN_METHOD', async () => {
  const harness = await createHarness()
  try {
    await harness.booted.ctx.webServer.listen(0)
    const response = await call(harness, 'nope.nope')
    assert.ok('error' in response)
    assert.equal(response.error.code, 'UNKNOWN_METHOD')
  } finally {
    await harness.booted.ctx.webServer.close()
    await harness.dispose()
  }
})

const clientBuilt = existsSync(new URL('../dist/client/index.html', import.meta.url))

test('静态页面与前端资源可访问', { skip: clientBuilt ? false : '先运行 pnpm run build:web' }, async () => {
  const harness = await createHarness()
  try {
    const url = await harness.booted.ctx.webServer.listen(0)

    const page = await fetch(url)
    assert.equal(page.status, 200)
    assert.match(page.headers.get('content-type') ?? '', /text\/html/)

    const html = await page.text()
    assert.match(html, /<div id="root">/)

    const asset = html.match(/src="(\/assets\/[^"]+\.js)"/)?.[1]
    assert.ok(asset, '页面应当引用打包后的脚本')
    const script = await fetch(`${url}${asset}`)
    assert.equal(script.status, 200)
    assert.match(script.headers.get('content-type') ?? '', /javascript/)
  } finally {
    await harness.booted.ctx.webServer.close()
    await harness.dispose()
  }
})
