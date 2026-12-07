/**
 * 文件系统行为：路径解析、整文件写入，以及精确编辑。
 *
 * @module mini-dsh/tests/fs
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import { createHarness } from '@/tests/helpers.ts'

test('write then read round-trips through relative paths', async () => {
  const harness = await createHarness()
  try {
    const fs = harness.ctx.fs
    const written = await fs.writeText('notes/todo.txt', 'one\ntwo\n', harness.dir)

    assert.equal(written.created, true)
    assert.equal(await fs.readText('notes/todo.txt', harness.dir), 'one\ntwo\n')

    const again = await fs.writeText('notes/todo.txt', 'three\n', harness.dir)
    assert.equal(again.created, false)
  } finally {
    await harness.dispose()
  }
})

test('edit refuses a missing or ambiguous match', async () => {
  const harness = await createHarness()
  try {
    const fs = harness.ctx.fs
    await fs.writeText('a.txt', 'alpha\nbeta\n', harness.dir)

    await assert.rejects(() => fs.editText('a.txt', 'gamma', 'x', false, harness.dir), /does not appear/)
    await fs.writeText('b.txt', 'dup dup', harness.dir)
    await assert.rejects(() => fs.editText('b.txt', 'dup', 'x', false, harness.dir), /appears 2 times/)

    const single = await fs.editText('a.txt', 'beta', 'gamma', false, harness.dir)
    assert.equal(single.replacements, 1)
    assert.equal(await fs.readText('a.txt', harness.dir), 'alpha\ngamma\n')

    const all = await fs.editText('b.txt', 'dup', 'x', true, harness.dir)
    assert.equal(all.replacements, 2)
    assert.equal(await fs.readText('b.txt', harness.dir), 'x x')
  } finally {
    await harness.dispose()
  }
})

test('list sorts directories before files', async () => {
  const harness = await createHarness()
  try {
    const fs = harness.ctx.fs
    await fs.writeText('z.txt', 'z', harness.dir)
    await fs.writeText('dir/a.txt', 'a', harness.dir)

    const entries = await fs.list('.', harness.dir)
    const names = entries.map((entry) => `${entry.kind}:${entry.name}`)
    assert.ok(names.includes('dir:dir'), names.join(', '))
    assert.ok(names.includes('file:z.txt'), names.join(', '))
    assert.ok(names.indexOf('dir:dir') < names.indexOf('file:z.txt'), '目录排在文件之前')
  } finally {
    await harness.dispose()
  }
})

test('reading a directory as a file fails with a clear code', async () => {
  const harness = await createHarness()
  try {
    await assert.rejects(() => harness.ctx.fs.readText('.', harness.dir), /is a directory/)
  } finally {
    await harness.dispose()
  }
})
