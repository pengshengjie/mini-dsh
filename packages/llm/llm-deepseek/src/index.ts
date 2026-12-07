/**
 * DeepSeek chat-completions 适配器。
 *
 * 只说 OpenAI 兼容的流式协议：每个增量一帧 SSE `data:`，工具调用增量按索引归并，
 * 最后可能有一帧 usage。厂商相关的字段映射都收在这里，其余部分只看到 {@link LlmChunk}。
 *
 * @module mini-dsh/llm/deepseek
 */

import type { Context } from '@deepseek-ai/cordis'
import { HarnessError, errorMessage } from '@/packages/util/error/src/index.ts'
import type { LlmAdapter, LlmChunk, LlmMessage, LlmRequest, Usage } from '@/packages/llm/llm/src/index.ts'

/** 适配器的凭据与端点。 */
export interface DeepSeekOptions {
  /** Bearer 凭据。 */
  apiKey: string
  /** API 根地址，结尾不带斜杠，例如 `https://api.deepseek.com`。 */
  baseUrl: string
  /** 合并进请求的额外请求头。 */
  headers?: Record<string, string>
}

/** 服务端流式返回的一段工具调用增量。 */
interface WireToolCallDelta {
  index?: number
  id?: string
  type?: string
  function?: { name?: string; arguments?: string }
}

/** 一个流式 choice。 */
interface WireChoice {
  index?: number
  delta?: { role?: string; content?: string | null; reasoning_content?: string | null; tool_calls?: WireToolCallDelta[] }
  finish_reason?: string | null
}

/** 一帧流式数据；非末帧带 `choices`。 */
interface WireFrame {
  choices?: WireChoice[]
  usage?: { prompt_tokens?: number; completion_tokens?: number }
}

/**
 * 把 provider 无关的消息映射成线上格式。
 *
 * @param message - 要编码的消息。
 * @returns 一条消息对应的 JSON 片段。
 */
function encodeMessage(message: LlmMessage): Record<string, unknown> {
  switch (message.role) {
    case 'system':
      return { role: 'system', content: message.content }
    case 'user':
      return { role: 'user', content: message.content }
    case 'assistant': {
      const encoded: Record<string, unknown> = { role: 'assistant', content: message.content }
      if (message.toolCalls.length > 0) {
        encoded['tool_calls'] = message.toolCalls.map((call) => ({
          id: call.id,
          type: 'function',
          function: { name: call.name, arguments: call.arguments },
        }))
      }
      return encoded
    }
    case 'tool':
      return { role: 'tool', tool_call_id: message.toolCallId, content: message.content }
    default:
      return { role: 'user', content: '' }
  }
}

/**
 * 从服务端错误体里取出可读信息。
 *
 * 服务端要么返回 `{"error":{"message":...}}`，要么直接返回一段文本；
 * 两种都应该变成一句用户能直接行动的话。
 *
 * @param body - 原始响应体。
 * @returns 服务端给出的消息，或原始响应体的短节选。
 */
function describeError(body: string): string {
  const parsed = tryParse(body)
  if (parsed?.error?.message) return parsed.error.message
  return body.slice(0, 500)
}

/**
 * 解析 JSON，失败不抛异常。
 *
 * @param text - 候选 JSON 文本。
 * @returns 解析结果；内容不是 JSON 时返回 `undefined`。
 */
function tryParse(text: string): { error?: { message?: string } } | undefined {
  try {
    return JSON.parse(text) as { error?: { message?: string } }
  } catch {
    // 不是 JSON：调用方会退回报告原始节选。
    return undefined
  }
}

/**
 * DeepSeek OpenAI 兼容端点的流式适配器。
 */
export class DeepSeekAdapter implements LlmAdapter {
  readonly provider = 'deepseek'
  readonly #options: DeepSeekOptions

  /**
   * @param options - 凭据与端点。
   */
  constructor(options: DeepSeekOptions) {
    this.#options = options
  }

  /**
   * 流式获取一次回复。
   *
   * @param request - 归一化后的请求。
   * @returns 归一化后的分片；取消会原样抛出 `AbortError`。
   * @throws {HarnessError} 响应非 2xx 时抛 `LLM_HTTP`。
   */
  async *stream(request: LlmRequest): AsyncIterable<LlmChunk> {
    const body = {
      model: request.model,
      messages: request.messages.map(encodeMessage),
      temperature: request.temperature,
      max_tokens: request.maxTokens,
      stream: true,
      stream_options: { include_usage: true },
      ...(request.tools.length > 0
        ? {
            tools: request.tools.map((tool) => ({
              type: 'function',
              function: { name: tool.name, description: tool.description, parameters: tool.parameters },
            })),
          }
        : {}),
    }

    const response = await fetch(`${this.#options.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${this.#options.apiKey}`,
        ...this.#options.headers,
      },
      body: JSON.stringify(body),
      signal: request.signal,
    })

    if (!response.ok) {
      const detail = await response.text().catch(() => '')
      throw new HarnessError('LLM_HTTP', `provider returned HTTP ${response.status}: ${describeError(detail)}`, {
        info: { status: response.status, model: request.model },
      })
    }
    if (!response.body) {
      throw new HarnessError('LLM_HTTP', 'provider returned an empty body')
    }

    const decoder = new TextDecoder()
    const reader = response.body.getReader()
    let buffer = ''
    let finished = false
    let usage: Usage | undefined
    let finishReason: string | undefined

    try {
      while (!finished) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })

        let boundary = buffer.indexOf('\n\n')
        while (boundary >= 0) {
          const frame = buffer.slice(0, boundary)
          buffer = buffer.slice(boundary + 2)
          boundary = buffer.indexOf('\n\n')

          const payload = frame
            .split('\n')
            .filter((line) => line.startsWith('data:'))
            .map((line) => line.slice(5).trim())
            .join('')

          if (!payload) continue
          if (payload === '[DONE]') {
            finished = true
            break
          }

          const frameInfo = yield* decodeFrame(payload)
          if (frameInfo.usage) usage = frameInfo.usage
          if (frameInfo.finishReason) finishReason = frameInfo.finishReason
        }
      }
    } finally {
      await reader.cancel().catch(() => undefined)
    }

    yield { type: 'done', finishReason: finishReason ?? 'stop', ...(usage ? { usage } : {}) }
  }
}

/**
 * 把一帧 SSE 载荷解码成分片。
 *
 * @param payload - 某一帧 `data:` 的 JSON 文本。
 * @returns 这一帧报告的 usage 与 finish reason（如有）。
 */
function* decodeFrame(payload: string): Generator<LlmChunk, { usage?: Usage; finishReason?: string }> {
  let frame: WireFrame
  try {
    frame = JSON.parse(payload) as WireFrame
  } catch (error) {
    throw new HarnessError('LLM_PROTOCOL', `malformed stream frame: ${errorMessage(error)}`, { cause: error })
  }

  const choice = frame.choices?.[0]
  const delta = choice?.delta

  if (delta?.reasoning_content) {
    yield { type: 'reasoning', delta: delta.reasoning_content }
  }
  if (delta?.content) {
    yield { type: 'content', delta: delta.content }
  }
  for (const call of delta?.tool_calls ?? []) {
    yield {
      type: 'tool-call',
      index: call.index ?? 0,
      ...(call.id === undefined ? {} : { id: call.id }),
      ...(call.function?.name === undefined ? {} : { name: call.function.name }),
      ...(call.function?.arguments === undefined ? {} : { argumentsDelta: call.function.arguments }),
    }
  }

  return {
    ...(frame.usage
      ? {
          usage: {
            promptTokens: frame.usage.prompt_tokens ?? 0,
            completionTokens: frame.usage.completion_tokens ?? 0,
          },
        }
      : {}),
    ...(choice?.finish_reason ? { finishReason: choice.finish_reason } : {}),
  }
}

/** ���á� */
export interface Config {
  /** Bearer ƾ�ݡ� */
  apiKey: string
  /** API ����ַ�� */
  baseUrl: string
}

/** ������� */
export const name = 'llm-deepseek'

/** ��Ҫ `ctx.llm`�� */
export const inject = ['llm']

/**
 * ��������ע�ᵽ `ctx.llm` �ϡ�
 *
 * @param ctx - ���������ġ�
 * @param config - ƾ����˵㡣
 */
export function apply(ctx: Context, config: Config): void {
  ctx.llm.register(new DeepSeekAdapter(config))
}
