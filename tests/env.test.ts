/**
 * dotenv 加载行为：文件解析、优先级，以及文件缺失。
 *
 * @module mini-dsh/tests/env
 */

import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadDotEnv, parseArgs, expandHome } from '@/packages/util/env/src/index.ts'

test('dotenv values fill the environment without overriding it', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mini-dsh-env-'))
  try {
    await writeFile(
      join(dir, '.env'),
      ['# a comment', 'FIRST=one', 'SECOND="two words"', 'THIRD=', 'FIRST=ignored', ''].join('\r\n'),
      'utf8',
    )

    const env: NodeJS.ProcessEnv = { FIRST: 'already-set' }
    const applied = loadDotEnv(join(dir, '.env'), env)

    assert.equal(env['FIRST'], 'already-set')
    assert.equal(env['SECOND'], 'two words')
    assert.equal(env['THIRD'], '')
    assert.deepEqual(applied.sort(), ['SECOND', 'THIRD'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a missing dotenv file is not a failure', async () => {
  const env: NodeJS.ProcessEnv = {}
  assert.deepEqual(loadDotEnv(join(tmpdir(), 'mini-dsh-does-not-exist.env'), env), [])
  assert.deepEqual(Object.keys(env), [])
})

test('argv parsing separates flags, values, and positionals', () => {
  const parsed = parseArgs(['--model', 'deepseek-flash', '--no-persist', '--cwd=.', 'hello'])
  assert.equal(parsed.values.get('model'), 'deepseek-flash')
  assert.equal(parsed.values.get('cwd'), '.')
  assert.equal(parsed.flags.has('no-persist'), true)
  assert.deepEqual(parsed.positionals, ['hello'])
})

test('home expansion only touches a leading tilde', () => {
  assert.ok(expandHome('~').length > 1)
  assert.match(expandHome('~/sessions'), /sessions$/)
  assert.equal(expandHome('/tmp/a~b'), '/tmp/a~b')
})
