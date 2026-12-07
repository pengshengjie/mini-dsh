/**
 * 追加式会话日志与它的内存存储。
 *
 * 日志就是唯一真相：模型历史是从已记录事件*投影*出来的，绝不另行累积数组。
 * 正是这条不变量，让会话的重开、重放与检查不需要第二套代码路径；
 * 它也是从 DeepSeek Harness 继承来的最重要的结构决策。
 *
 * @module mini-dsh/core/session
 */

import { Service, type Context } from '@deepseek-ai/cordis'
import type { LlmMessage, ToolCall } from '@/packages/llm/llm/src/index.ts'
import type { GoalView } from '@/packages/goal/goal/src/index.ts'
import type { TodoItem } from '@/packages/todo/tool-todo/src/types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 按 id 索引的活体会话。 */
    sessions: SessionStore
  }

  interface Events {
    /**
     * 有一条持久事件被追加到会话。
     *
     * @param session - 所属会话。
     * @param event - 已编好序号的追加事件。
     * @mode emit
     */
    'session/event'(session: Session, event: SessionEvent): void

    /**
     * 一个会话进入内存，无论是新建还是从磁盘重开。
     *
     * @param session - 刚注册的会话。
     * @param restored - `true` 表示从持久化日志重放而来。
     * @mode emit
     */
    'session/created'(session: Session, restored: boolean): void
  }
}

/** 会话创建时的身份与环境。 */
export interface SessionMeta {
  /** 稳定的会话 id，同时也是持久化文件名。 */
  id: string
  /** 创建时间，epoch 毫秒。 */
  createdAt: number
  /** agent 操作所在的工作目录。 */
  cwd: string
  /** 该会话绑定的适配器键。 */
  provider: string
  /** 该会话绑定的模型标识。 */
  model: string
}

/** 一轮结束的原因。 */
export type TurnEndReason = 'complete' | 'aborted' | 'max-steps' | 'error'

/** 会话中的一条持久事实。 */
export type SessionEvent =
  | { type: 'session/start'; seq: number; time: number; meta: SessionMeta }
  | { type: 'turn/start'; seq: number; time: number; turn: number; input: string }
  | { type: 'step/start'; seq: number; time: number; turn: number; step: number }
  | { type: 'user/message'; seq: number; time: number; turn: number; content: string }
  | {
      type: 'assistant/message'
      seq: number
      time: number
      turn: number
      step: number
      content: string
      reasoning: string
      toolCalls: ToolCall[]
      finishReason: string
    }
  | {
      type: 'tool/result'
      seq: number
      time: number
      turn: number
      step: number
      callId: string
      name: string
      content: string
      isError: boolean
      durationMs: number
    }
  | { type: 'step/end'; seq: number; time: number; turn: number; step: number }
  | { type: 'workspace/changed'; seq: number; time: number; cwd: string }
  | { type: 'goal/updated'; seq: number; time: number; goal: GoalView | null }
  | { type: 'todo/write'; seq: number; time: number; todos: TodoItem[] }
  | { type: 'plan/mode'; seq: number; time: number; active: boolean }
  | { type: 'compaction/checkpoint'; seq: number; time: number; summary: string; beforeSeq: number }
  | { type: 'turn/end'; seq: number; time: number; turn: number; reason: TurnEndReason; error?: string }
  | {
      /** 一次模型请求的头部快照：谁、用什么模型、带了多少消息与哪些工具。 */
      type: 'request/header'
      seq: number
      time: number
      turn: number
      step: number
      provider: string
      model: string
      messages: number
      tools: string[]
    }

/** 尚未分配 `seq` 与 `time` 的事件。 */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never

/** 调用方提交的事件形态。 */
export type SessionEventInput = DistributiveOmit<SessionEvent, 'seq' | 'time'>

/** `session.snapshot()` 报告的计数器。 */
export interface SessionStats {
  /** 已结束与进行中的轮次。 */
  turns: number
  /** 已记录的模型步骤数。 */
  steps: number
  /** 已记录的工具调用数。 */
  toolCalls: number
  /** 已记录的失败工具调用数。 */
  toolErrors: number
  /** 派生历史估算出的 token 数。 */
  estimatedTokens: number
}

/**
 * 一段对话：追加式事件日志，加上从它派生的视图。
 *
 * 实例不持有上下文，也不做任何 I/O。记录就是一次纯追加，
 * 因此后续的持久化或界面消费者看到的，永远是提交顺序本身。
 */
export class Session {
  /** 这个会话的身份与环境。 */
  readonly meta: SessionMeta
  /** 所有已记录事件，按提交顺序排列。 */
  readonly events: SessionEvent[] = []
  /** 每次追加之后调用；由所属存储设置。 */
  onEvent: ((session: Session, event: SessionEvent) => void) | undefined
  #seq = 0

  /**
   * @param meta - 新会话的身份与环境。
   */
  constructor(meta: SessionMeta) {
    this.meta = meta
  }

  /** @returns 会话 id。 */
  get id(): string {
    return this.meta.id
  }

  /**
   * 追加一条事件，并分配序号与时间戳。
   *
   * @param input - 不含日志分配字段的事件。
   * @returns 已记录的事件。
   */
  append(input: SessionEventInput): SessionEvent {
    const event = { ...input, seq: this.#seq, time: Date.now() } as SessionEvent
    this.#seq += 1
    this.events.push(event)
    this.onEvent?.(this, event)
    return event
  }

  /**
   * 追加一条已经带序号的事件，用于重放持久化日志。
   *
   * @param event - 从存储里读出的事件。
   */
  adopt(event: SessionEvent): void {
    this.#seq = Math.max(this.#seq, event.seq + 1)
    this.events.push(event)
    this.onEvent?.(this, event)
  }

  /** @returns 下一轮将获得的轮次号。 */
  nextTurn(): number {
    return this.events.reduce((count, event) => (event.type === 'turn/start' ? count + 1 : count), 0) + 1
  }

  /**
   * 从日志投影出模型历史。
   *
   * 压缩点（`compaction/checkpoint`）之前的历史被它的摘要取代：
   * 日志仍然完整，模型看到的只是摘要加上之后的消息。
   *
   * @returns 这个会话下模型会看到的消息，按顺序排列。
   */
  messages(): LlmMessage[] {
    const messages: LlmMessage[] = []
    // 最新的压缩点：它的摘要取代之前的一切。
    let start = 0
    let summary: string | undefined
    for (let index = this.events.length - 1; index >= 0; index -= 1) {
      const event = this.events[index]
      if (event?.type === 'compaction/checkpoint') {
        start = this.events.indexOf(event) + 1
        summary = event.summary
        break
      }
    }
    if (summary !== undefined) messages.push({ role: 'user', content: `Summary of the earlier conversation:\n${summary}` })

    for (const event of this.events.slice(start)) {
      switch (event.type) {
        case 'user/message':
          messages.push({ role: 'user', content: event.content })
          break
        case 'assistant/message':
          messages.push({ role: 'assistant', content: event.content, toolCalls: event.toolCalls })
          break
        case 'tool/result':
          messages.push({
            role: 'tool',
            toolCallId: event.callId,
            content: event.content,
            isError: event.isError,
          })
          break
        default:
          break
      }
    }
    return messages
  }

  /**
   * 为 `/stats` 汇总会话状态。
   *
   * @param estimate - 施加到派生历史上面的 token 估算函数。
   * @returns 会话计数器。
   */
  snapshot(estimate: (text: string) => number): SessionStats {
    let turns = 0
    let steps = 0
    let toolCalls = 0
    let toolErrors = 0
    for (const event of this.events) {
      if (event.type === 'turn/start') turns += 1
      if (event.type === 'step/start') steps += 1
      if (event.type === 'tool/result') {
        toolCalls += 1
        if (event.isError) toolErrors += 1
      }
    }
    const estimatedTokens = this.messages().reduce((total, message) => {
      const text =
        message.role === 'assistant'
          ? message.content + message.toolCalls.map((call) => call.arguments).join('')
          : message.content
      return total + estimate(text)
    }, 0)
    return { turns, steps, toolCalls, toolErrors, estimatedTokens }
  }
}

/** {@link SessionStore.create} 接受的选项。 */
export interface CreateSessionOptions {
  /** 会话的工作目录。 */
  cwd: string
  /** 绑定的 provider 键。 */
  provider: string
  /** 绑定的模型标识。 */
  model: string
}

/**
 * 活体会话的内存注册表。
 *
 * 存储负责会话身份与 `session/event` 广播，不做任何 I/O，
 * 因此持久化仍然是一个彼此独立的插件。
 */
export class SessionStore extends Service {
  readonly _sessions = new Map<string, Session>()

  /**
   * @param ctx - 所属上下文；服务把自己注册为 `sessions`。
   */
  constructor(ctx: Context) {
    super(ctx, 'sessions')
  }

  /**
   * 创建并注册一个会话，同时记录它的 `session/start` 事件。
   *
   * @param options - 环境与模型绑定。
   * @returns 已注册的会话。
   */
  create(options: CreateSessionOptions): Session {
    const meta: SessionMeta = {
      id: crypto.randomUUID(),
      createdAt: Date.now(),
      cwd: options.cwd,
      provider: options.provider,
      model: options.model,
    }
    const session = this._attach(new Session(meta))
    session.append({ type: 'session/start', meta })
    this.ctx.emit('session/created', session, false)
    return session
  }

  /**
   * 注册一个从存储重建的会话，并重放它的事件。
   *
   * @param meta - 从持久化日志读出的身份。
   * @param events - 按提交顺序排列的持久化事件。
   * @returns 已注册的会话。
   */
  restore(meta: SessionMeta, events: SessionEvent[]): Session {
    const session = this._attach(new Session(meta))
    for (const event of events) session.adopt(event)
    for (const event of events) if (event.type === 'workspace/changed') session.meta.cwd = event.cwd
    this.ctx.emit('session/created', session, true)
    return session
  }

  /**
   * 查找一个活体会话。
   *
   * @param id - 会话 id。
   * @returns 该会话；不在内存中时返回 `undefined`。
   */
  get(id: string): Session | undefined {
    return this._sessions.get(id)
  }

  /** @returns 活体会话，最近创建的排在最前。 */
  list(): Session[] {
    return [...this._sessions.values()].sort((left, right) => right.meta.createdAt - left.meta.createdAt)
  }

  /**
   * 把新会话接入存储与事件广播。
   *
   * @param session - 要注册的会话。
   * @returns 同一个会话。
   */
  _attach(session: Session): Session {
    this._sessions.set(session.id, session)
    session.onEvent = (owner, event) => this.ctx.emit('session/event', owner, event)
    this.ctx.effect(() => () => {
      this._sessions.delete(session.id)
    }, `session(${session.id})`)
    return session
  }
}

export default SessionStore
