/**
 * 新增能力的测试：todo、计划模式、Web 抓取、压缩、定时任务与子 agent。
 *
 * @module mini-dsh/tests/capabilities
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import { parseRRule, nextOccurrence } from '@/packages/schedule/schedule/src/rrule.ts'
import { htmlToText, parseUrl } from '@/packages/web/web-fetch-http/src/index.ts'
import { readTodos } from '@/packages/todo/tool-todo/src/index.ts'
import { isPlanActive } from '@/packages/plan/plan-mode/src/index.ts'
import { createHarness } from '@/tests/helpers.ts'

/** 构造一次工具执行上下文。 */
function contextOf(harness: Awaited<ReturnType<typeof createHarness>>) {
  return { cwd: harness.dir, signal: new AbortController().signal, session: harness.agent.session }
}

test('todo_write 整表替换，读回的是最后一次快照', async () => {
  const harness = await createHarness()
  try {
    const context = contextOf(harness)
    await harness.ctx.tools.execute(
      { id: 't1', name: 'todo_write', arguments: JSON.stringify({ todos: [{ content: 'a', status: 'pending' }] }) },
      context,
    )
    assert.deepEqual(readTodos(harness.ctx, harness.agent.session.id), [{ content: 'a', status: 'pending' }])

    const second = await harness.ctx.tools.execute(
      {
        id: 't2',
        name: 'todo_write',
        arguments: JSON.stringify({ todos: [{ content: 'a', status: 'completed' }, { content: 'b', status: 'in_progress' }] }),
      },
      context,
    )
    assert.match(second.content, /1\/2 completed/)
    assert.deepEqual(readTodos(harness.ctx, harness.agent.session.id), [
      { content: 'a', status: 'completed' },
      { content: 'b', status: 'in_progress' },
    ])
  } finally {
    await harness.dispose()
  }
})

test('计划模式下写工具被拒绝，退出后恢复', async () => {
  const harness = await createHarness()
  try {
    const context = contextOf(harness)
    const enter = await harness.ctx.tools.execute(
      { id: 'p1', name: 'plan', arguments: JSON.stringify({ action: 'enter' }) },
      context,
    )
    assert.match(enter.content, /plan mode active/)
    assert.equal(isPlanActive(harness.ctx, harness.agent.session.id), true)

    const blocked = await harness.ctx.tools.execute(
      { id: 'p2', name: 'write', arguments: JSON.stringify({ path: 'x.txt', content: 'x' }) },
      context,
    )
    assert.equal(blocked.isError, true)
    assert.match(blocked.content, /PLAN_MODE/)

    const allowed = await harness.ctx.tools.execute(
      { id: 'p3', name: 'read', arguments: JSON.stringify({ path: 'x.txt' }) },
      context,
    )
    assert.match(allowed.content, /ENOENT|no such file/)

    await harness.ctx.tools.execute(
      { id: 'p4', name: 'plan', arguments: JSON.stringify({ action: 'exit', plan: 'do the thing' }) },
      context,
    )
    assert.equal(isPlanActive(harness.ctx, harness.agent.session.id), false)

    const afterExit = await harness.ctx.tools.execute(
      { id: 'p5', name: 'write', arguments: JSON.stringify({ path: 'x.txt', content: 'x' }) },
      context,
    )
    assert.equal(afterExit.isError, false)
  } finally {
    await harness.dispose()
  }
})

test('plan 工具退出时必须带上计划', async () => {
  const harness = await createHarness()
  try {
    const result = await harness.ctx.tools.execute(
      { id: 'p1', name: 'plan', arguments: JSON.stringify({ action: 'exit' }) },
      contextOf(harness),
    )
    assert.equal(result.isError, true)
    assert.match(result.content, /BAD_PLAN/)
  } finally {
    await harness.dispose()
  }
})

test('web_fetch 拒绝非 http 协议', async () => {
  const harness = await createHarness()
  try {
    const result = await harness.ctx.tools.execute(
      { id: 'w1', name: 'web_fetch', arguments: JSON.stringify({ url: 'file:///etc/passwd' }) },
      contextOf(harness),
    )
    assert.equal(result.isError, true)
    assert.match(result.content, /only http and https/)
  } finally {
    await harness.dispose()
  }
})

test('URL 与 HTML 折文本的纯函数行为', () => {
  assert.equal(parseUrl('https://example.com/a').href, 'https://example.com/a')
  assert.throws(() => parseUrl('not a url'), (error: unknown) => {
    assert.equal((error as { code?: string }).code, 'WEB_URL_INVALID')
    return true
  })
  assert.equal(htmlToText('<p>hello <b>world</b></p><script>x</script>'), 'hello world')
})

test('压缩把旧历史折成摘要，模型历史从压缩点开始', async () => {
  const harness = await createHarness({ script: () => ({ content: 'a summary of the talk' }) })
  try {
    const session = harness.agent.session
    for (let index = 0; index < 8; index += 1) {
      session.append({ type: 'user/message', turn: index + 1, content: `question ${index}` })
      session.append({ type: 'assistant/message', turn: index + 1, step: 1, content: `answer ${index}`, reasoning: '', toolCalls: [], finishReason: 'stop' })
    }
    const before = session.messages().length

    const result = await harness.ctx.compaction.compact(session)
    assert.equal(result.summary, 'a summary of the talk')
    const after = session.messages()
    assert.ok(after.length < before, '压缩之后历史更短')
    assert.match(after[0]?.content ?? '', /Summary of the earlier conversation/)
  } finally {
    await harness.dispose()
  }
})

test('没有可压缩的历史时压缩会失败', async () => {
  const harness = await createHarness()
  try {
    await assert.rejects(() => harness.ctx.compaction.compact(harness.agent.session), /nothing to compact/)
  } finally {
    await harness.dispose()
  }
})

test('/compact 命令走同一条压缩路径', async () => {
  const harness = await createHarness({ script: () => ({ content: 'summary' }) })
  try {
    const session = harness.agent.session
    for (let index = 0; index < 8; index += 1) {
      session.append({ type: 'user/message', turn: index + 1, content: `q${index}` })
      session.append({ type: 'assistant/message', turn: index + 1, step: 1, content: `a${index}`, reasoning: '', toolCalls: [], finishReason: 'stop' })
    }
    const result = await harness.ctx.commands.execute(harness.agent, 'compact', '', new AbortController().signal)
    assert.equal(result.kind, 'success')
    assert.match(result.text, /Compacted/)
  } finally {
    await harness.dispose()
  }
})

test('RRULE 解析与下一次触发', () => {
  const daily = parseRRule('FREQ=DAILY;BYHOUR=9;BYMINUTE=0')
  const start = new Date(2026, 0, 1, 9, 0)
  assert.equal(nextOccurrence(daily, start, new Date(2026, 0, 1, 10, 0))?.getDate(), 2)

  const weekly = parseRRule('FREQ=WEEKLY;BYDAY=MO')
  assert.equal(nextOccurrence(weekly, new Date(2026, 0, 5, 9, 0), new Date(2026, 0, 5, 10, 0))?.getDay(), 1)

  assert.throws(() => parseRRule('FREQ=HOURLY'), (error: unknown) => {
    assert.equal((error as { code?: string }).code, 'BAD_RRULE')
    return true
  })
  assert.throws(() => parseRRule('BYHOUR=9'), (error: unknown) => {
    assert.equal((error as { code?: string }).code, 'BAD_RRULE')
    return true
  })
})

test('定时任务能创建、列出、立即执行与删除', async () => {
  const harness = await createHarness({ script: () => ({ content: 'scheduled answer' }) })
  try {
    const context = contextOf(harness)
    const created = await harness.ctx.tools.execute(
      {
        id: 's1',
        name: 'schedule',
        arguments: JSON.stringify({
          action: 'create',
          title: 'morning',
          prompt: 'say hi',
          rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
          dtstart: new Date().toISOString(),
        }),
      },
      context,
    )
    assert.match(created.content, /scheduled:/)
    const [entry] = harness.ctx.schedule.catalog()
    assert.ok(entry)
    assert.equal(entry.title, 'morning')

    const ran = await harness.ctx.tools.execute(
      { id: 's2', name: 'schedule', arguments: JSON.stringify({ action: 'run', id: entry.id }) },
      context,
    )
    assert.match(ran.content, /ok/)

    const listed = await harness.ctx.tools.execute(
      { id: 's3', name: 'schedule', arguments: JSON.stringify({ action: 'list' }) },
      context,
    )
    assert.match(listed.content, /morning/)

    const deleted = await harness.ctx.tools.execute(
      { id: 's4', name: 'schedule', arguments: JSON.stringify({ action: 'delete', id: entry.id }) },
      context,
    )
    assert.match(deleted.content, /deleted/)
    assert.equal(harness.ctx.schedule.catalog().length, 0)
  } finally {
    await harness.dispose()
  }
})

test('子 agent 在干净的会话里跑完一轮并交回答案', async () => {
  const harness = await createHarness({ script: () => ({ content: 'child answer' }) })
  try {
    const result = await harness.ctx.tools.execute(
      { id: 'a1', name: 'subagent', arguments: JSON.stringify({ description: 'demo', prompt: 'do the thing' }) },
      contextOf(harness),
    )
    assert.equal(result.isError, false)
    assert.equal(result.content, 'child answer')
    // 子会话与父会话不同：它没有继承父会话的历史。
    const parentId = harness.agent.session.id
    assert.ok(harness.ctx.sessions.list().some(session => session.id !== parentId))
  } finally {
    await harness.dispose()
  }
})
