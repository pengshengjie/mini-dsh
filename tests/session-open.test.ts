/**
 * 会话的打开与导出：磁盘会话能被重新打开，导出支持 jsonl 与 markdown。
 *
 * @module mini-dsh/tests/session-open
 */

import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { boot, type Booted } from '../src/index.ts'

/**
 * 启动一个指向指定目录的实例。
 *
 * @param dir - 临时目录。
 * @param args - 额外参数。
 * @returns 已启动的实例。
 */
async function bootInto(dir: string, args: string[] = []): Promise<Booted> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    MINI_DSH_HOME: dir,
    MINI_DSH_SESSION_DIR: join(dir, 'sessions'),
    DEEPSEEK_API_KEY: 'test-key',
  }
  return boot(['--cwd', dir, ...args], env)
}

/**
 * 调一次 RPC。
 *
 * @param booted - 已启动的实例。
 * @param method - 方法名。
 * @param params - 参数。
 * @returns 响应体。
 */
async function call(booted: Booted, method: string, params?: unknown): Promise<any> {
  const url = booted.web
  assert.ok(url, 'web server should be listening')
  const response = await fetch(`${url}/api/rpc`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: '1', method, params }),
  })
  return response.json()
}

test('磁盘上的会话可以被重新打开，并能导出', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mini-dsh-open-'))
  try {
    const first = await bootInto(dir)
    const session = first.ctx.sessions.create({ cwd: dir, provider: 'deepseek', model: 'deepseek-flash' })
    session.append({ type: 'user/message', turn: 1, content: '写入磁盘的问候' })
    session.append({ type: 'assistant/message', turn: 1, step: 1, content: '收到', reasoning: '', toolCalls: [], finishReason: 'stop' })
    await first.ctx.sessionLog.flush()
    const id = session.id

    const second = await bootInto(dir, ['--port', '0'])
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
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('session.list 合并内存与磁盘会话', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mini-dsh-list-'))
  try {
    const first = await bootInto(dir)
    const stored = first.ctx.sessions.create({ cwd: dir, provider: 'deepseek', model: 'deepseek-flash' })
    stored.append({ type: 'user/message', turn: 1, content: '只写盘' })
    await first.ctx.sessionLog.flush()

    const second = await bootInto(dir, ['--port', '0'])
    try {
      const fresh = second.ctx.sessions.create({ cwd: dir, provider: 'deepseek', model: 'deepseek-flash' })
      const list = await call(second, 'session.list')
      assert.ok('result' in list)

      const ids = new Set(list.result.map((row: { id: string }) => row.id))
      assert.ok(ids.has(fresh.id), '内存中的会话应在列表里')
      assert.ok(ids.has(stored.id), '磁盘上的会话也应在列表里')
      assert.equal(list.result.find((row: { id: string }) => row.id === fresh.id).live, true)
      assert.equal(list.result.find((row: { id: string }) => row.id === stored.id).live, false)
    } finally {
      await second.ctx.webServer.close()
      await second.ctx.sessionLog.flush()
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
