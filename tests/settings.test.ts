/**
 * 设置服务的行为：默认值、持久化、校验。
 *
 * @module mini-dsh/tests/settings
 */

import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { createHarness } from './helpers.ts'

test('设置默认来自启动配置', async () => {
  const harness = await createHarness()
  try {
    const settings = harness.booted.ctx.settings.get()
    assert.equal(settings.provider, 'deepseek')
    assert.equal(settings.model, 'deepseek-flash')
    assert.equal(settings.maxSteps, 32)
    assert.equal(settings.approval, 'writes')
  } finally {
    await harness.dispose()
  }
})

test('更新会落盘，并能被重新读回', async () => {
  const harness = await createHarness()
  try {
    const { ctx } = harness.booted
    await ctx.settings.update({ model: 'deepseek-v4-pro', maxSteps: 8 })
    assert.equal(ctx.settings.get().model, 'deepseek-v4-pro')

    const raw = JSON.parse(await readFile(join(harness.dir, 'settings.json'), 'utf8')) as { model: string }
    assert.equal(raw.model, 'deepseek-v4-pro')

    const second = await createHarness()
    try {
      assert.equal(second.booted.ctx.settings.get().maxSteps, 32, '另一个实例读的是它自己的目录')
    } finally {
      await second.dispose()
    }
  } finally {
    await harness.dispose()
  }
})

test('非法值被拒绝，且不会改动当前设置', async () => {
  const harness = await createHarness()
  try {
    const { ctx } = harness.booted
    await assert.rejects(() => ctx.settings.update({ maxSteps: 0 }), /BAD_SETTINGS|invalid settings/)
    await assert.rejects(() => ctx.settings.update({ approval: 'sometimes' as never }), /invalid settings/)
    assert.equal(ctx.settings.get().maxSteps, 32)
    assert.equal(ctx.settings.get().approval, 'writes')
  } finally {
    await harness.dispose()
  }
})

test('损坏的设置文件退回默认值而不是崩掉', async () => {
  const harness = await createHarness()
  try {
    const { writeFile } = await import('node:fs/promises')
    await writeFile(join(harness.dir, 'settings.json'), '{ not json', 'utf8')
    const loaded = await harness.booted.ctx.settings.load()
    assert.equal(loaded.model, 'deepseek-flash')
  } finally {
    await harness.dispose()
  }
})
