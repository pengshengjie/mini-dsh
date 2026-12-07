/**
 * 消息词汇、流式分片，以及模型适配器接缝。
 *
 * `ctx.llm` 不含任何厂商逻辑：它持有注册进来的 {@link LlmAdapter}，
 * 一次转发一条流，并把每个分片发到 `llm/chunk` 上，
 * 这样前端能渲染而不必拥有循环。
 *
 * @module mini-dsh/llm
 */

import { Service, type Context } from '@deepseek-ai/cordis'
import { HarnessError, errorMessage, isAbortError } from '@/packages/util/error/src/index.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 已注册的模型适配器，以及流式入口。 */
    llm: LlmService
  }

  interface Events {
    /**
     * 适配器产出一个分片时发出。
     *
     * @param chunk - 已归一化的增量。
     * @param request - 产生它的请求。
     * @mode emit
     */
    'llm/chunk'(chunk: LlmChunk, request: LlmRequest): void
  }
}

/** 模型请求的一次工具调用；`arguments` 是未解析的 JSON 文本。 */
export interface ToolCall {
  /** 服务端分配的调用 id，用来配对结果消息。 */
  id: string
  /** 已注册的工具名。 */
  name: string
  /** 原始 JSON 参数，未解析；由注册表负责校验。 */
  arguments: string
}

/** 随请求发出的工具声明。 */
export interface ToolSchema {
  /** 模型必须调用的工具名。 */
  name: string
  /** 展示给模型的描述。 */
  description: string
  /** 工具参数对应的 JSON Schema 对象。 */
  parameters: Record<string, unknown>
}

/** 服务端报告的 token 计数。 */
export interface Usage {
  /** 本次请求计费的提示词 token 数。 */
  promptTokens: number
  /** 产出的回复 token 数。 */
  completionTokens: number
}

/** 系统指令。 */
export interface SystemMessage {
  role: 'system'
  content: string
}

/** 一次用户输入。 */
export interface UserMessage {
  role: 'user'
  content: string
}

/** 模型的回复，可能同时要求调用工具。 */
export interface AssistantMessage {
  role: 'assistant'
  content: string
  toolCalls: ToolCall[]
}

/** 一次工具调用的结果，按 `toolCallId` 与调用配对。 */
export interface ToolMessage {
  role: 'tool'
  toolCallId: string
  content: string
  isError: boolean
}

/** 任何可以发给模型的内容。 */
export type LlmMessage = SystemMessage | UserMessage | AssistantMessage | ToolMessage

/** 一条归一化后的流式增量。 */
export type LlmChunk =
  | { type: 'content'; delta: string }
  | { type: 'reasoning'; delta: string }
  | { type: 'tool-call'; index: number; id?: string; name?: string; argumentsDelta?: string }
  | { type: 'done'; finishReason: string; usage?: Usage }

/** 一次完整的模型请求。 */
export interface LlmRequest {
  /** 发起这次请求的会话 id，用于事件路由与日志。 */
  sessionId: string
  /** 适配器键，例如 `deepseek`。 */
  provider: string
  /** 模型标识。 */
  model: string
  /** provider 无关形式的对话历史。 */
  messages: LlmMessage[]
  /** 本步骤允许模型调用的工具。 */
  tools: ToolSchema[]
  /** 采样温度。 */
  temperature: number
  /** 回复长度上限。 */
  maxTokens: number
  /** 整次请求的取消信号。 */
  signal: AbortSignal
}

/** 流式契约的服务端实现。 */
export interface LlmAdapter {
  /** 这个适配器应答的键，与 `LlmRequest.provider` 比对。 */
  readonly provider: string
  /**
   * 流式获取一次回复。
   *
   * @param request - 归一化后的请求。
   * @returns 归一化分片，最后一个是 `done`。
   */
  stream(request: LlmRequest): AsyncIterable<LlmChunk>
}

/** 累积出的回复，以及服务端返回的元数据。 */
export interface AssistantDraft {
  /** 拼接后的可见正文。 */
  content: string
  /** 拼接后的推理内容，服务端流式给出时才存在。 */
  reasoning: string
  /** 完整拼装好的工具调用，按首次出现的顺序。 */
  toolCalls: ToolCall[]
  /** 服务端给出的结束原因；缺省时为 `stop`。 */
  finishReason: string
  /** token 用量，服务端报告时才有。 */
  usage: Usage | undefined
}

/**
 * 把流式分片折成一条助手回复。
 *
 * 工具调用增量是按 `index` 归并的，所以流内拼装与到达顺序无关，
 * 也不依赖服务端重复携带先前的字段。
 */
export class AssistantAccumulator {
  #content = ''
  #reasoning = ''
  #finishReason = ''
  #usage: Usage | undefined
  readonly #calls = new Map<number, { id: string; name: string; arguments: string }>()

  /**
   * 折入一个分片。
   *
   * @param chunk - 要折入的增量。
   */
  push(chunk: LlmChunk): void {
    switch (chunk.type) {
      case 'content':
        this.#content += chunk.delta
        return
      case 'reasoning':
        this.#reasoning += chunk.delta
        return
      case 'tool-call': {
        const entry = this.#calls.get(chunk.index) ?? { id: '', name: '', arguments: '' }
        if (chunk.id) entry.id = chunk.id
        if (chunk.name) entry.name = chunk.name
        if (chunk.argumentsDelta) entry.arguments += chunk.argumentsDelta
        this.#calls.set(chunk.index, entry)
        return
      }
      case 'done':
        this.#finishReason = chunk.finishReason
        this.#usage = chunk.usage
        return
      default:
        return
    }
  }

  /**
   * 取一次回复快照。
   *
   * @returns 正文、推理、工具调用、结束原因与用量。
   */
  toDraft(): AssistantDraft {
    const toolCalls = [...this.#calls.entries()]
      .sort(([left], [right]) => left - right)
      .map(([index, entry]) => ({
        id: entry.id || `call_${index}`,
        name: entry.name,
        arguments: entry.arguments || '{}',
      }))
      .filter((call) => call.name !== '')

    return {
      content: this.#content,
      reasoning: this.#reasoning,
      toolCalls,
      finishReason: this.#finishReason || 'stop',
      usage: this.#usage,
    }
  }
}

/**
 * 模型适配器注册表，以及唯一的流式入口。
 *
 * 注册是一个 effect：卸载注册它的 fiber 就会摘掉适配器。
 * 请求点名了未注册的 provider 时会以 `NO_ADAPTER` 失败，而不是悄悄退化。
 */
export class LlmService extends Service {
  readonly _adapters = new Map<string, LlmAdapter>()

  /**
   * @param ctx - 所属上下文；服务把自己注册为 `llm`。
   */
  constructor(ctx: Context) {
    super(ctx, 'llm')
  }

  /**
   * 按适配器自己的 `provider` 键注册它。
   *
   * @param adapter - 要注册的实现。
   * @returns 把它摘下来的 disposer。
   */
  register(adapter: LlmAdapter): () => void {
    return this.ctx.effect(() => {
      this._adapters.set(adapter.provider, adapter)
      return () => {
        this._adapters.delete(adapter.provider)
      }
    }, `ctx.llm.register(${adapter.provider})`)
  }

  /** @returns 已注册的 provider 键，按注册顺序排列。 */
  providers(): string[] {
    return [...this._adapters.keys()]
  }

  /**
   * 按键解析出一个适配器。
   *
   * @param provider - 请求的 provider 键。
   * @returns 已注册的适配器。
   * @throws {HarnessError} 键未知时抛 `NO_ADAPTER`。
   */
  adapter(provider: string): LlmAdapter {
    const adapter = this._adapters.get(provider)
    if (!adapter) {
      throw new HarnessError('NO_ADAPTER', `no model adapter for "${provider}" (registered: ${this.providers().join(', ') || 'none'})`)
    }
    return adapter
  }

  /**
   * 流式获取一次回复，并把每个分片发到 `llm/chunk`。
   *
   * @param request - 归一化后的请求。
   * @returns 解析出的适配器给出的归一化分片。
   * @throws {HarnessError} 适配器失败时抛 `LLM_FAILED`；
   * 取消信号原样传播，便于调用方区分。
   */
  async *stream(request: LlmRequest): AsyncIterable<LlmChunk> {
    const adapter = this.adapter(request.provider)
    try {
      for await (const chunk of adapter.stream(request)) {
        this.ctx.emit('llm/chunk', chunk, request)
        yield chunk
      }
    } catch (error) {
      if (isAbortError(error) || request.signal.aborted) throw error
      throw new HarnessError('LLM_FAILED', `${request.provider} request failed: ${errorMessage(error)}`, {
        cause: error,
      })
    }
  }
}

export default LlmService
