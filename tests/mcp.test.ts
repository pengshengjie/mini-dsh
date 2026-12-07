/**
 * MCP：握手、工具注入、调用与断开。
 *
 * @module mini-dsh/tests/mcp
 */

import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { loadMcpConfig } from '@/packages/mcp/mcp-manager/src/index.ts'
import { createHarness, type TestHarness } from '@/tests/helpers.ts'

/** 假服务端脚本的绝对路径。 */
const FAKE_SERVER = fileURLToPath(new URL('./fixtures/fake-mcp-server.mjs', import.meta.url))

/**
 * 在临时 home 目录里写一份 MCP 配置。
 *
 * @param dir - 临时目录（即 MINI_DSH_HOME）。
 */
async function setupMcp(dir: string): Promise<void> {
  const config = {
    servers: [{ name: 'fake', command: process.execPath, args: [FAKE_SERVER], autoStart: false }],
  }
  await writeFile(join(dir, 'mcp.json'), JSON.stringify(config, null, 2), 'utf8')
}

/**
 * 调一次 RPC。
 *
 * @param harness - 已启动的 harness。
 * @param method - 方法名。
 * @returns 响应体。
 */
async function call(harness: TestHarness, method: string): Promise<any> {
  const url = harness.ctx.webServer.url
  assert.ok(url)
  const response = await fetch(`${url}/api/rpc`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: '1', method }),
  })
  return response.json()
}

test('连接后注入工具，调用返回内容，断开后撤销', async () => {
  const harness = await createHarness({ script: undefined, approval: 'allow', setup: setupMcp })
  try {
    const { ctx, agent } = harness

    assert.deepEqual(
      ctx.mcpManager.list().map((server) => server.name),
      ['fake'],
    )
    assert.equal(ctx.mcpManager.list()[0]?.status, 'idle')

    const injected = await ctx.mcpManager.connect('fake')
    assert.equal(injected, 1)
    assert.ok(ctx.tools.get('mcp__fake__echo'), '工具应以 mcp__<server>__<tool> 注入')
    assert.ok(ctx.tools.schemas().some((schema) => schema.name === 'mcp__fake__echo'))
    assert.equal(ctx.mcpManager.list()[0]?.status, 'connected')

    const result = await ctx.tools.execute(
      { id: 'c1', name: 'mcp__fake__echo', arguments: '{"text":"hi"}' },
      { cwd: harness.dir, signal: new AbortController().signal, session: agent.session },
    )
    assert.equal(result.isError, false)
    assert.equal(result.content, 'echo: hi')

    await ctx.mcpManager.disconnect('fake')
    assert.equal(ctx.tools.get('mcp__fake__echo'), undefined)
    assert.equal(ctx.mcpManager.list()[0]?.status, 'idle')
  } finally {
    await harness.dispose()
  }
})

test('未知服务端连接时报错', async () => {
  const harness = await createHarness()
  try {
    await assert.rejects(() => harness.ctx.mcpManager.connect('nope'), /NO_MCP_SERVER|no MCP server/)
  } finally {
    await harness.dispose()
  }
})

test('配置缺失或损坏时得到空列表', async () => {
  const harness = await createHarness()
  try {
    assert.deepEqual(await loadMcpConfig(join(harness.dir, 'missing.json')), [])

    const broken = join(harness.dir, 'broken.json')
    await writeFile(broken, '{ not json', 'utf8')
    assert.deepEqual(await loadMcpConfig(broken), [])

    const valid = join(harness.dir, 'valid.json')
    await writeFile(valid, JSON.stringify({ servers: [{ name: 'x', command: 'node' }, { bad: true }] }), 'utf8')
    assert.deepEqual(
      (await loadMcpConfig(valid)).map((server) => server.name),
      ['x'],
    )
  } finally {
    await harness.dispose()
  }
})

test('RPC 能列出 MCP 服务端状态', async () => {
  const harness = await createHarness({ script: undefined, approval: 'allow', setup: setupMcp })
  try {
    await Promise.resolve(harness.web)
    const payload = await call(harness, 'mcp.list')
    assert.ok(Array.isArray(payload.result))
    assert.equal(payload.result[0].name, 'fake')
    assert.equal(payload.result[0].status, 'idle')
  } finally {
    await harness.ctx.webServer.close()
    await harness.dispose()
  }
})
