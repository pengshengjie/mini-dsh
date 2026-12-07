/**
 * 配置解析行为：参数、环境变量与默认值的优先级。
 *
 * @module mini-dsh/tests/config
 */

import assert from 'node:assert/strict'
import { isAbsolute } from 'node:path'
import test from 'node:test'
import { resolveConfig } from '@/packages/util/config/src/index.ts'

/** 一个带凭据的环境，避免触发 MISSING_API_KEY。 */
const baseEnv: NodeJS.ProcessEnv = { DEEPSEEK_API_KEY: 'test-key' }

test('默认配置指向 deepseek + deepseek-flash', () => {
  const { config } = resolveConfig([], baseEnv)
  assert.equal(config.provider, 'deepseek')
  assert.equal(config.model, 'deepseek-flash')
  assert.equal(config.baseUrl, 'https://api.deepseek.com')
  assert.equal(config.maxSteps, 32)
  assert.equal(config.persist, true)
  assert.equal(config.input, undefined)
})

test('环境变量作为默认值，显式参数压过它', () => {
  const env: NodeJS.ProcessEnv = {
    ...baseEnv,
    MINI_DSH_MODEL: 'deepseek-v4-pro',
    MINI_DSH_PROVIDER: 'deepseek',
    DEEPSEEK_BASE_URL: 'https://example.test/',
  }
  const fromEnv = resolveConfig([], env).config
  assert.equal(fromEnv.model, 'deepseek-v4-pro')
  assert.equal(fromEnv.baseUrl, 'https://example.test')

  const explicit = resolveConfig(['--model', 'deepseek-flash', '--max-steps', '5'], env).config
  assert.equal(explicit.model, 'deepseek-flash')
  assert.equal(explicit.maxSteps, 5)
})

test('没有凭据时拒绝启动', () => {
  assert.throws(() => resolveConfig([], {}), /MISSING_API_KEY|no API key found/)
  assert.throws(() => resolveConfig(['--api-key', ''], {}), /no API key found/)
})

test('--cwd 会被解析成绝对路径，--no-persist 关掉写盘', () => {
  const { config } = resolveConfig(['--cwd', '.', '--no-persist'], baseEnv)
  assert.equal(isAbsolute(config.cwd), true)
  assert.equal(config.persist, false)
})

test('数值选项拒绝非法输入，温度允许 0', () => {
  assert.throws(() => resolveConfig(['--max-steps', 'abc'], baseEnv), /BAD_OPTION|expects a number/)
  assert.throws(() => resolveConfig(['--max-steps', '0'], baseEnv), /expects a number/)
  assert.equal(resolveConfig(['--temperature', '0'], baseEnv).config.temperature, 0)
})

test('会话目录可以用环境变量覆盖', () => {
  const { config } = resolveConfig([], { ...baseEnv, MINI_DSH_SESSION_DIR: '~/mini-dsh-test' })
  assert.equal(isAbsolute(config.sessionDir), true)
})
