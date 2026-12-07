/**
 * 向用户提问：模型可以停下来问一句，等前端回答后再继续。
 *
 * 与审批同构：事件把问题推给前端，RPC 把答案送回来，超时即失败。
 *
 * @module mini-dsh/interaction/questions
 */

import { Service, type Context } from '@deepseek-ai/cordis'
import { randomUUID } from 'node:crypto'
import { HarnessError } from '@/packages/util/error/src/index.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 提问的等待与结算。 */
    userQuestions: UserQuestionsService
  }

  interface Events {
    /**
     * 模型提出了一个问题。
     *
     * @param request - 待回答的问题。
     * @mode emit
     */
    'question/request'(request: QuestionRequest): void

    /**
     * 问题已结算。
     *
     * @param id - 问题 id。
     * @param answer - 用户的回答；超时为空串。
     * @mode emit
     */
    'question/resolved'(id: string, answer: string): void
  }
}

/** 一条待回答的问题。 */
export interface QuestionRequest {
  /** 问题 id，用于回传答案。 */
  id: string
  /** 所属会话。 */
  sessionId: string
  /** 问题正文。 */
  question: string
  /** 可选项；为空表示自由输入。 */
  options: string[]
}

/** 服务的配置。 */
export interface Config {
  /** 等待回答的上限。 */
  timeoutMs: number
}

/**
 * 提问的等待者。
 */
export class UserQuestionsService extends Service {
  private readonly _config: Config
  private readonly _pending = new Map<string, { settle: (answer: string) => void; timer: NodeJS.Timeout }>()

  /**
   * @param ctx - 所属上下文；服务把自己注册为 `userQuestions`。
   * @param config - 超时配置。
   */
  constructor(ctx: Context, config: Config) {
    super(ctx, 'userQuestions')
    this._config = config
  }

  /**
   * 提一个问题并等待回答。
   *
   * @param input - 问题、选项与所属会话。
   * @returns 用户的回答。
   * @throws {HarnessError} `QUESTION_TIMEOUT` 当无人回答。
   */
  async ask(input: Omit<QuestionRequest, 'id'>): Promise<string> {
    const request: QuestionRequest = { ...input, id: randomUUID() }

    return await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        this._pending.delete(request.id)
        this.ctx.emit('question/resolved', request.id, '')
        reject(new HarnessError('QUESTION_TIMEOUT', 'no answer arrived in time'))
      }, this._config.timeoutMs)
      timer.unref()

      this._pending.set(request.id, {
        timer,
        settle: (answer) => {
          clearTimeout(timer)
          this._pending.delete(request.id)
          this.ctx.emit('question/resolved', request.id, answer)
          resolve(answer)
        },
      })

      this.ctx.emit('question/request', request)
    })
  }

  /**
   * 回传一个答案。
   *
   * @param id - 问题 id。
   * @param answer - 用户输入。
   * @returns 是否命中了一个仍在等待的问题。
   */
  respond(id: string, answer: string): boolean {
    const entry = this._pending.get(id)
    if (!entry) return false
    entry.settle(answer)
    return true
  }

  /** @returns 当前所有待回答的问题。 */
  pending(): QuestionRequest[] {
    return [...this._pending.keys()].map((id) => ({ id } as QuestionRequest))
  }
}

export default UserQuestionsService
