/**
 * 自定义插件：发现、启用、停用与 RPC 入口。
 *
 * @module mini-dsh/tests/plugins
 */

import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { createHarness } from '@/tests/helpers.ts'

/** 示例插件的清单。 */
const MANIFEST = {
  name: 'hello-plugin',
  version: '1.2.3',
  description: '示例插件',
  miniDsh: { host: './index.mjs' },
}

/** 示例插件本体：注册一个工具。 */
const ENTRY = `export const name = 'hello-plugin'
export const inject = ['tools']
export function apply(ctx) {
  ctx.tools.register({
    name: 'hello_echo',
    description: 'Echo from a plugin',
    schema: { type: 'object', properties: {} },
    parameters: { parse: (value) => value },
    timeoutMs: 5000,
    execute: async (raw) => ({ content: 'plugin says hi ' + JSON.stringify(raw) }),
  })
}
`

/**
 * 在临时 home 目录里铺一个插件。
 *
 * @param dir - 临时目录（即 MINI_DSH_HOME）。
 */
async function setupPlugin(dir: string): Promise<void> {
  const target = join(dir, 'plugins', 'hello')
  await mkdir(target, { recursive: true })
  await writeFile(join(target, 'package.json'), JSON.stringify(MANIFEST, null, 2), 'utf8')
  await writeFile(join(target, 'index.mjs'), ENTRY, 'utf8')
}

test('启动时能发现插件，默认未加载', async () => {
  const harness = await createHarness({ script: undefined, approval: 'allow', setup: setupPlugin })
  try {
    const plugins = harness.ctx.pluginManager.list()
    assert.equal(plugins.length, 1)
    assert.deepEqual(
      { name: plugins[0]?.name, version: plugins[0]?.version, enabled: plugins[0]?.enabled },
      { name: 'hello-plugin', version: '1.2.3', enabled: false },
    )
    assert.equal(harness.ctx.tools.get('hello_echo'), undefined)
  } finally {
    await harness.dispose()
  }
})

test('启用后注入工具，停用后撤销', async () => {
  const harness = await createHarness({ script: undefined, approval: 'allow', setup: setupPlugin })
  try {
    const { ctx, agent } = harness

    const enabled = await ctx.pluginManager.enable('hello-plugin')
    assert.equal(enabled.enabled, true)
    assert.ok(ctx.tools.get('hello_echo'))

    const result = await ctx.tools.execute(
      { id: 'p1', name: 'hello_echo', arguments: '{}' },
      { cwd: harness.dir, signal: new AbortController().signal, session: agent.session },
    )
    assert.equal(result.isError, false)
    assert.match(result.content, /plugin says hi/)

    const disabled = await ctx.pluginManager.disable('hello-plugin')
    assert.equal(disabled.enabled, false)
    assert.equal(ctx.tools.get('hello_echo'), undefined)
  } finally {
    await harness.dispose()
  }
})

test('未知插件报 NO_PLUGIN', async () => {
  const harness = await createHarness()
  try {
    await assert.rejects(() => harness.ctx.pluginManager.enable('nope'), /NO_PLUGIN|no plugin named/)
    await assert.rejects(() => harness.ctx.pluginManager.disable('nope'), /no plugin named/)
  } finally {
    await harness.dispose()
  }
})

test('RPC 能列出并启用插件', async () => {
  const harness = await createHarness({ script: undefined, approval: 'allow', setup: setupPlugin })
  try {
    const url = harness.web
    const call = async (method: string, params?: unknown) => {
      const response = await fetch(`${url}/api/rpc`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: '1', method, params }),
      })
      return response.json()
    }

    const list = (await call('plugin.list')) as { result: Array<{ name: string; enabled: boolean }> }
    assert.equal(list.result[0]?.name, 'hello-plugin')
    assert.equal(list.result[0]?.enabled, false)

    const enabled = (await call('plugin.enable', { name: 'hello-plugin' })) as { result: { enabled: boolean } }
    assert.equal(enabled.result.enabled, true)

    const disabled = (await call('plugin.disable', { name: 'hello-plugin' })) as { result: { enabled: boolean } }
    assert.equal(disabled.result.enabled, false)
  } finally {
    await harness.ctx.webServer.close()
    await harness.dispose()
  }
})
