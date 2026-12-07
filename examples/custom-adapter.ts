/**
 * 示例：加一个模型提供方。
 *
 * 适配器只需要一个字段和一个方法：`provider` 是请求里用来选择实现的键，
 * `stream()` 把上游响应翻译成 `LlmChunk` 序列。循环、会话、工具、前端
 * 都不知道你换了 provider。
 *
 * 真实适配器（见 `src/llm/deepseek.ts`）的额外工作都在映射上：
 * 工具调用增量按 index 归并、usage 帧、finish reason、非 2xx 的错误体解析。
 *
 * @module mini-dsh/examples/custom-adapter
 */

import type { Context } from '@deepseek-ai/cordis'
import type { LlmAdapter, LlmChunk, LlmRequest } from '@/packages/llm/llm/src/index.ts'

/**
 * 把用户最后一句话原样吐回来的适配器。
 */
export class EchoAdapter implements LlmAdapter {
  /** 请求里 `--provider echo` 会匹配到这个键。 */
  readonly provider = 'echo'

  /**
   * 回放一条固定回复。
   *
   * @param request - 归一化后的请求。
   * @returns 一个正文分片和一个结束分片。
   */
  async *stream(request: LlmRequest): AsyncIterable<LlmChunk> {
    const last = [...request.messages].reverse().find((message) => message.role === 'user')
    yield { type: 'content', delta: `echo: ${last?.content ?? ''}` }
    yield { type: 'done', finishReason: 'stop' }
  }
}

/** 用于诊断的插件名。 */
export const name = 'llm-echo'

/** 依赖：模型适配器注册表。 */
export const inject = ['llm']

/**
 * 注册 echo 适配器。
 *
 * @param ctx - 提供 `ctx.llm` 的上下文。
 */
export function apply(ctx: Context): void {
  ctx.llm.register(new EchoAdapter())
}
