/**
 * 后台作业：启动、读取、终止，以及 RPC 与工具入口。
 *
 * @module mini-dsh/tests/jobs
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import { createHarness, type TestHarness } from './helpers.ts'

/** 轮询直到条件成立。 */
async function waitFor(predicate: () => boolean, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('timed out waiting for condition')
}

/**
 * 调一次 RPC。
 *
 * @param harness - 已启动的 harness。
 * @param method - 方法名。
 * @param params - 参数。
 * @returns 响应体。
 */
async function call(harness: TestHarness, method: string, params?: unknown): Promise<any> {
  const url = harness.booted.ctx.webServer.url
  assert.ok(url, 'web server should be listening')
  const response = await fetch(`${url}/api/rpc`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'test', method, params }),
  })
  return response.json()
}

/** 一个会跑 5 秒的作业命令，跨平台。 */
const LONG_COMMAND =
  process.platform === 'win32'
    ? `& "${process.execPath}" -e "setTimeout(()=>{},5000)"`
    : `"${process.execPath}" -e "setTimeout(()=>{},5000)"`

test('启动的作业会跑完，输出可增量读取', async () => {
  const harness = await createHarness()
  try {
    const { ctx } = harness.booted
    const job = ctx.jobs.start({ command: 'echo hello-job', cwd: harness.dir })
    assert.equal(job.status, 'running')

    await waitFor(() => ctx.jobs.get(job.id)?.status !== 'running')
    const settled = ctx.jobs.get(job.id)
    assert.ok(settled)
    assert.ok(settled.status === 'exited' || settled.status === 'failed')

    const read = ctx.jobs.read(job.id, 0)
    assert.ok(read)
    assert.match(read.output, /hello-job/)
    assert.equal(read.nextOffset, read.output.length)

    const second = ctx.jobs.read(job.id, read.nextOffset)
    assert.ok(second)
    assert.equal(second.output, '')

    assert.ok(ctx.jobs.list().some((item) => item.id === job.id))
  } finally {
    await harness.dispose()
  }
})

test('终止长任务，并拒绝重复终止', async () => {
  const harness = await createHarness()
  try {
    const { ctx } = harness.booted
    const job = ctx.jobs.start({ command: LONG_COMMAND, cwd: harness.dir })

    await new Promise((resolve) => setTimeout(resolve, 300))
    assert.equal(ctx.jobs.kill(job.id), true)
    await waitFor(() => ctx.jobs.get(job.id)?.status === 'killed')
    assert.equal(ctx.jobs.kill(job.id), false)
  } finally {
    await harness.dispose()
  }
})

test('RPC 能列出、读取与终止作业', async () => {
  const harness = await createHarness()
  try {
    await harness.booted.ctx.webServer.listen(0)
    const job = harness.booted.ctx.jobs.start({ command: 'echo rpc-job', cwd: harness.dir })

    await waitFor(() => harness.booted.ctx.jobs.get(job.id)?.status !== 'running')

    const list = await call(harness, 'job.list')
    assert.ok(Array.isArray(list.result))
    assert.ok(list.result.some((item: { id: string }) => item.id === job.id))

    const output = await call(harness, 'job.output', { id: job.id })
    assert.ok('result' in output)
    assert.match(output.result.output, /rpc-job/)

    const missing = await call(harness, 'job.output', { id: 'nope' })
    assert.equal(missing.error.code, 'NOT_FOUND')

    const killed = await call(harness, 'job.kill', { id: job.id })
    assert.equal(killed.result.killed, false)
  } finally {
    await harness.booted.ctx.webServer.close()
    await harness.dispose()
  }
})

test('bash 的 background 参数返回作业 id', async () => {
  const harness = await createHarness()
  try {
    const { ctx, agent } = harness.booted
    const result = await ctx.tools.execute(
      { id: 'call-1', name: 'bash', arguments: JSON.stringify({ command: 'echo bg', background: true }) },
      { cwd: harness.dir, signal: new AbortController().signal, session: agent.session },
    )
    assert.equal(result.isError, false)
    assert.match(result.content, /started background job job_/)

    const id = result.content.match(/job_[a-z0-9_]+/)?.[0]
    assert.ok(id)
    await waitFor(() => ctx.jobs.get(id)?.status !== 'running')
    assert.match(ctx.jobs.read(id, 0)?.output ?? '', /bg/)
  } finally {
    await harness.dispose()
  }
})
