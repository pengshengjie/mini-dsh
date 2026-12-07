/**
 * 技能：发现、读取、提示词目录与 `skill` 工具。
 *
 * @module mini-dsh/tests/skill
 */

import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { parseSkillFile } from '@/packages/skill/skill-filesystem/src/index.ts'
import { createHarness } from '@/tests/helpers.ts'

/** 一份最小技能文件。 */
const SKILL = `---
name: hello
description: 示例技能
---

# 步骤

1. 打个招呼
`

/**
 * 在临时目录里铺一份技能。
 *
 * @param dir - 临时工作目录。
 */
async function writeSkill(dir: string): Promise<void> {
  const target = join(dir, '.mini-dsh', 'skills', 'hello')
  await mkdir(target, { recursive: true })
  await writeFile(join(target, 'SKILL.md'), SKILL, 'utf8')
}

test('解析 frontmatter，缺 name 时视为无效', () => {
  const parsed = parseSkillFile(SKILL)
  assert.equal(parsed?.name, 'hello')
  assert.equal(parsed?.description, '示例技能')
  assert.match(parsed?.body ?? '', /打个招呼/)

  assert.equal(parseSkillFile('# 没有 frontmatter'), undefined)
  assert.equal(parseSkillFile('---\ndescription: x\n---\nbody'), undefined)
  assert.equal(parseSkillFile(SKILL.replace(/\n/g, '\r\n'))?.name, 'hello')
})

test('目录扫描能发现技能并读取正文', async () => {
  const harness = await createHarness({ script: undefined, approval: 'allow', setup: writeSkill })
  try {
    const { ctx } = harness
    const list = await ctx.skills.list()
    assert.equal(list.length, 1)
    assert.deepEqual(list[0] && { name: list[0].name, description: list[0].description }, {
      name: 'hello',
      description: '示例技能',
    })

    const skill = await ctx.skills.get('hello')
    assert.ok(skill)
    assert.match(skill.body, /打个招呼/)
    assert.equal(await ctx.skills.get('missing'), undefined)
  } finally {
    await harness.dispose()
  }
})

test('skill 工具返回正文，未知名字给出可用列表', async () => {
  const harness = await createHarness({ script: undefined, approval: 'allow', setup: writeSkill })
  try {
    const { ctx, agent } = harness
    const context = { cwd: harness.dir, signal: new AbortController().signal, session: agent.session }

    const found = await ctx.tools.execute({ id: 'c1', name: 'skill', arguments: '{"name":"hello"}' }, context)
    assert.equal(found.isError, false)
    assert.match(found.content, /# hello/)
    assert.match(found.content, /打个招呼/)

    const missing = await ctx.tools.execute({ id: 'c2', name: 'skill', arguments: '{"name":"nope"}' }, context)
    assert.equal(missing.isError, true)
    assert.match(missing.content, /NO_SKILL/)
    assert.match(missing.content, /hello/)
  } finally {
    await harness.dispose()
  }
})

test('技能目录进入系统提示词', async () => {
  const harness = await createHarness({ script: undefined, approval: 'allow', setup: writeSkill })
  try {
    const prompt = await harness.ctx.systemPrompt.assemble({
      cwd: harness.dir,
      platform: 'test',
      model: 'test',
      date: '2026-01-01',
    })
    assert.match(prompt, /可用技能/)
    assert.match(prompt, /- hello: 示例技能/)
  } finally {
    await harness.dispose()
  }
})

test('RPC 能列出技能', async () => {
  const harness = await createHarness({ script: undefined, approval: 'allow', setup: writeSkill })
  try {
    const url = harness.web
    const response = await fetch(`${url}/api/rpc`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: '1', method: 'skill.list' }),
    })
    const payload = (await response.json()) as { result?: { skills: Array<{ name: string }> } }
    assert.ok(payload.result)
    assert.deepEqual(
      payload.result.skills.map((skill) => skill.name),
      ['hello'],
    )
  } finally {
    await harness.ctx.webServer.close()
    await harness.dispose()
  }
})
