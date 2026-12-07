/**
 * 服务端协议映射：SSE 帧进来，归一化分片出去。
 *
 * @module mini-dsh/tests/deepseek
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import { DeepSeekAdapter } from '@/packages/llm/llm-deepseek/src/index.ts'
import { AssistantAccumulator, type LlmRequest } from '@/packages/llm/llm/src/index.ts'

/**
 * 用一组 JSON 帧拼出一个 SSE 响应。
 *
 * @param frames - 每帧一个 JSON 对象。
 * @returns 以 `[DONE]` 结尾的流式响应。
 */
function sseResponse(frames: object[]): Response {
  const encoder = new TextEncoder()
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of frames) controller.enqueue(encoder.encode(`data: ${JSON.stringify(frame)}\n\n`))
      controller.enqueue(encoder.encode('data: [DONE]\n\n'))
      controller.close()
    },
  })
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

/**
 * 构造被测请求。
 *
 * @returns 带一条用户消息和一个工具的请求。
 */
function buildRequest(): LlmRequest {
  return {
    sessionId: 'test-session',
    provider: 'deepseek',
    model: 'deepseek-chat',
    messages: [
      { role: 'system', content: 'be brief' },
      { role: 'user', content: 'list files' },
    ],
    tools: [{ name: 'bash', description: 'run a command', parameters: { type: 'object' } }],
    temperature: 0.2,
    maxTokens: 100,
    signal: new AbortController().signal,
  }
}

test('the adapter maps streamed frames into one assistant reply', async () => {
  const original = globalThis.fetch
  let url = ''
  let body: Record<string, unknown> | undefined

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    url = String(input)
    body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
    return sseResponse([
      { choices: [{ delta: { reasoning_content: 'plan' } }] },
      { choices: [{ delta: { content: 'Hel' } }] },
      { choices: [{ delta: { content: 'lo' } }] },
      {
        choices: [
          {
            delta: {
              tool_calls: [{ index: 0, id: 'call_1', function: { name: 'bash', arguments: '{"comm' } }],
            },
          },
        ],
      },
      {
        choices: [
          {
            delta: { tool_calls: [{ index: 0, function: { arguments: 'and":"ls"}' } }] },
            finish_reason: 'tool_calls',
          },
        ],
      },
      { usage: { prompt_tokens: 10, completion_tokens: 5 } },
    ])
  }) as typeof fetch

  try {
    const adapter = new DeepSeekAdapter({ apiKey: 'secret', baseUrl: 'https://api.example.test' })
    const accumulator = new AssistantAccumulator()
    for await (const chunk of adapter.stream(buildRequest())) accumulator.push(chunk)
    const draft = accumulator.toDraft()

    assert.equal(draft.content, 'Hello')
    assert.equal(draft.reasoning, 'plan')
    assert.equal(draft.finishReason, 'tool_calls')
    assert.deepEqual(draft.toolCalls, [{ id: 'call_1', name: 'bash', arguments: '{"command":"ls"}' }])
    assert.deepEqual(draft.usage, { promptTokens: 10, completionTokens: 5 })

    assert.equal(url, 'https://api.example.test/chat/completions')
    assert.equal(body?.['stream'], true)
    assert.equal(body?.['model'], 'deepseek-chat')
    assert.deepEqual(body?.['messages'], [
      { role: 'system', content: 'be brief' },
      { role: 'user', content: 'list files' },
    ])
    const tools = body?.['tools'] as Array<{ function: { name: string } }> | undefined
    assert.equal(tools?.[0]?.function.name, 'bash')
  } finally {
    globalThis.fetch = original
  }
})

test('a non-2xx response becomes a structured failure', async () => {
  const original = globalThis.fetch
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ error: { message: 'model "nope" does not exist' } }), {
      status: 400,
      headers: { 'content-type': 'application/json' },
    })) as typeof fetch

  try {
    const adapter = new DeepSeekAdapter({ apiKey: 'secret', baseUrl: 'https://api.example.test' })
    const stream = adapter.stream(buildRequest())
    await assert.rejects(async () => {
      for await (const chunk of stream) void chunk
    }, /HTTP 400: model "nope" does not exist/)
  } finally {
    globalThis.fetch = original
  }
})

test('a non-JSON error body is reported verbatim', async () => {
  const original = globalThis.fetch
  globalThis.fetch = (async () => new Response('upstream connect error', { status: 503 })) as typeof fetch

  try {
    const adapter = new DeepSeekAdapter({ apiKey: 'secret', baseUrl: 'https://api.example.test' })
    const stream = adapter.stream(buildRequest())
    await assert.rejects(async () => {
      for await (const chunk of stream) void chunk
    }, /HTTP 503: upstream connect error/)
  } finally {
    globalThis.fetch = original
  }
})
