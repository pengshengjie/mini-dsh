/**
 * 上下文压缩：把一段旧历史折成一条摘要，让长会话继续跑。
 *
 * 压缩点写进会话日志，模型历史从它之后开始投影；
 * 日志本身仍然完整，所以压缩随时可以重做或审计。
 *
 * @module mini-dsh/compaction/compaction
 */

import { Service, type Context } from '@deepseek-ai/cordis'
import type { Session } from '@/packages/core/session/src/index.ts'
import { errorMessage } from '@/packages/util/error/src/index.ts'
import { estimateTokens } from '@/packages/util/text/src/index.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 上下文压缩。 */
    compaction: Compaction
  }
}

/** 配置。 */
export interface Config {
  /** 估算历史超过这个 token 数时建议压缩。 */
  threshold: number
  /** 压缩时保留最近多少条消息不参与摘要。 */
  keepRecent: number
}

/** 一次压缩的结果。 */
export interface CompactionResult {
  /** 写入日志的摘要。 */
  summary: string
  /** 被摘要覆盖的最后一条事件的序号。 */
  beforeSeq: number
  /** 压缩前后的估算 token 数。 */
  before: number
  after: number
}

/**
 * 上下文压缩服务。
 */
export class Compaction extends Service {
  /** 摘要要走模型。 */
  static inject = ['llm']

  private readonly _config: Config

  /**
   * @param ctx - 所属上下文；服务把自己注册为 `compaction`。
   * @param config - 阈值与保留条数。
   */
  constructor(ctx: Context, config: Config) {
    super(ctx, 'compaction')
    this._config = config
  }

  /** @returns 估算历史是否已经超过阈值。 */
  shouldCompact(session: Session): boolean {
    return this.estimate(session) > this._config.threshold
  }

  /**
   * 估算一个会话当前历史的 token 数。
   *
   * @param session - 会话。
   * @returns 估算值。
   */
  estimate(session: Session): number {
    return session.messages().reduce((total, message) => total + estimateTokens(message.content), 0)
  }

  /**
   * 压缩一个会话：把旧历史交给模型摘要，并写入压缩点。
   *
   * @param session - 要压缩的会话。
   * @param signal - 取消信号。
   * @returns 压缩结果。
   * @throws 没有可压缩的历史时抛出。
   */
  async compact(session: Session, signal?: AbortSignal): Promise<CompactionResult> {
    const before = this.estimate(session)
    const boundary = this._boundary(session)
    if (boundary === undefined) throw new Error('nothing to compact: the history is already at its latest checkpoint')

    const transcript = session.events
      .slice(0, boundary.index)
      .filter(event => event.type === 'user/message' || event.type === 'assistant/message')
      .map(event => `${event.type === 'user/message' ? 'User' : 'Assistant'}: ${event.content}`)
      .join('\n\n')

    const summary = await this._summarize(transcript, session, signal)
    session.append({ type: 'compaction/checkpoint', summary, beforeSeq: boundary.beforeSeq })
    return { summary, beforeSeq: boundary.beforeSeq, before, after: this.estimate(session) }
  }

  /**
   * 找出压缩边界：保留最近 `keepRecent` 条消息，其余归入摘要。
   *
   * @param session - 会话。
   * @returns 边界事件的序号与下标；没有可压缩内容时为 `undefined`。
   */
  private _boundary(session: Session): { index: number; beforeSeq: number } | undefined {
    const conversational = session.events
      .map((event, index) => ({ event, index }))
      .filter(({ event }) => event.type === 'user/message' || event.type === 'assistant/message')
    const cutoff = conversational.length - this._config.keepRecent
    if (cutoff <= 0) return undefined
    const target = conversational[cutoff - 1]
    if (!target) return undefined
    return { index: target.index + 1, beforeSeq: target.event.seq }
  }

  /**
   * 让模型把一段对话摘要成一段文字。
   *
   * @param transcript - 要摘要的对话。
   * @param session - 摘要所用的模型绑定来自这个会话。
   * @param signal - 取消信号。
   * @returns 摘要文本。
   */
  private async _summarize(transcript: string, session: Session, signal?: AbortSignal): Promise<string> {
    const request = {
      sessionId: session.id,
      provider: session.meta.provider,
      model: session.meta.model,
      messages: [
        {
          role: 'system' as const,
          content: [
            'Summarize the conversation below for a coding agent that will continue it.',
            'Keep goals, decisions, files touched, and anything still pending; drop pleasantries.',
            'Answer with the summary only.',
          ].join(' '),
        },
        { role: 'user' as const, content: transcript },
      ],
      tools: [],
      temperature: 0,
      maxTokens: 2048,
      signal: signal ?? new AbortController().signal,
    }

    const parts: string[] = []
    try {
      for await (const chunk of this.ctx.llm.stream(request)) {
        if (chunk.type === 'content') parts.push(chunk.delta)
      }
    } catch (error) {
      throw new Error(`compaction failed: ${errorMessage(error)}`, { cause: error })
    }
    const summary = parts.join('').trim()
    if (summary === '') throw new Error('compaction failed: the model returned an empty summary')
    return summary
  }
}

export default Compaction
