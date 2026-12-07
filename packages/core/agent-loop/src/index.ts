/**
 * agent 循环：按轮（turn）与步（step）组织。
 *
 * 一轮是零个或多个步骤；一个步骤是一次模型请求，加上这次请求产生的工具调用。
 * 对外只有两个入口：`turn()` 开一轮并逐步推进，`step()` 执行其中一步。
 * 循环只负责顺序：从会话日志组装请求、流式接收回复、记录回复、派发工具。
 *
 * @module mini-dsh/core/agent-loop
 */

import { Service, type Context } from '@deepseek-ai/cordis'
import type { Agent } from '@/packages/core/agent/src/index.ts'
import type { LlmMessage, LlmRequest, ToolCall } from '@/packages/llm/llm/src/index.ts'
import { AssistantAccumulator } from '@/packages/llm/llm/src/index.ts'
import type { Session, TurnEndReason } from '@/packages/core/session/src/index.ts'
import { errorMessage, isAbortError } from '@/packages/util/error/src/index.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 默认的轮次驱动器。 */
    agentLoop: AgentLoop
  }

  interface Events {
    /**
     * 一轮开始，发生在第一个步骤之前。
     *
     * @param agent - 将要执行这一轮的 agent。
     * @param input - 开启这一轮的用户输入。
     * @mode emit
     */
    'turn/start'(agent: Agent, input: string): void

    /**
     * 一轮结束。
     *
     * @param agent - 执行这一轮的 agent。
     * @param reason - 结束原因。
     * @mode emit
     */
    'turn/end'(agent: Agent, reason: TurnEndReason): void

    /**
     * 一个步骤开始。
     *
     * @param agent - 正在执行该步骤的 agent。
     * @param step - 本轮内的步骤序号，从 1 开始。
     * @mode emit
     */
    'step/start'(agent: Agent, step: number): void

    /**
     * 一个步骤结束，此时助手消息、工具结果与收尾都已写入会话。
     *
     * @param agent - 执行该步骤的 agent。
     * @param step - 本轮内的步骤序号，从 1 开始。
     * @mode emit
     */
    'step/end'(agent: Agent, step: number): void

    /**
     * 改写即将发出的请求。调用 `next()` 表示交给后续监听器；
     * 不调用而直接返回，等于整体替换这次请求。
     *
     * @param request - 已组装好的请求。
     * @param next - 执行剩余监听器，并最终返回请求。
     * @mode waterfall
     */
    'agent/request'(request: LlmRequest, next: () => LlmRequest): LlmRequest
  }
}

/** 循环配置。 */
export interface Config {
  /** 单轮的最大模型步数。 */
  maxSteps: number
  /** 没有任何 `systemPrompt` 段落时使用的系统提示词。 */
  fallbackPrompt: string
  /** 每次请求都带上的采样温度。 */
  temperature: number
  /** 每次请求都带上的回复长度上限。 */
  maxTokens: number
}

/** 单次 turn 的选项。 */
export interface TurnOptions {
  /** 覆盖整轮的取消信号。 */
  signal?: AbortSignal
  /** 覆盖配置里的步骤预算。 */
  maxSteps?: number
}

/** 一轮的结果。 */
export interface TurnResult {
  /** 结束原因。 */
  reason: TurnEndReason
  /** 实际执行的步骤数。 */
  steps: number
  /** 所有步骤的助手文本拼接结果。 */
  content: string
  /** 最后一步的助手文本，也就是这一轮的答案。 */
  finalContent: string
  /** `reason` 为 `error` 时的失败信息。 */
  error?: string
}

/** 一步的结果。 */
export interface StepOutcome {
  /** 这一步的助手文本。 */
  content: string
  /** 这一步请求的工具调用。 */
  toolCalls: ToolCall[]
  /** 是否因取消而提前结束。 */
  aborted: boolean
}

/**
 * 基于会话日志的默认轮次驱动器。
 */
export class AgentLoop extends Service {
  /** 循环读取的服务：组装请求需要这三个都在。 */
  static inject = ['llm', 'tools', 'systemPrompt']

  private readonly _config: Config

  /**
   * @param ctx - 所属上下文；服务把自己注册为 `agentLoop`。
   * @param config - 步骤预算、兜底提示词与采样参数。
   */
  constructor(ctx: Context, config: Config) {
    super(ctx, 'agentLoop')
    this._config = config
  }

  /**
   * 开一轮：记录输入，逐步推进，直到模型不再调工具、被取消或超出步数。
   *
   * @param agent - 要驱动的 agent。
   * @param input - 本轮的用户输入。
   * @param options - 取消信号与步骤预算。
   * @returns 结束原因，以及这一轮产出的内容。
   */
  async turn(agent: Agent, input: string, options: TurnOptions = {}): Promise<TurnResult> {
    const session = agent.session
    const own = agent.beginTurn()
    const signal = options.signal ? AbortSignal.any([own, options.signal]) : own
    const maxSteps = options.maxSteps ?? this._config.maxSteps
    const turn = session.nextTurn()

    let content = ''
    let finalContent = ''
    let step = 0
    let reason: TurnEndReason = 'complete'
    let error: string | undefined

    this.ctx.emit('turn/start', agent, input)
    session.append({ type: 'turn/start', turn, input })
    session.append({ type: 'user/message', turn, content: input })

    try {
      const system = await this._systemText(session)

      for (;;) {
        if (signal.aborted) {
          reason = 'aborted'
          break
        }
        if (step >= maxSteps) {
          reason = 'max-steps'
          break
        }

        step += 1
        const outcome = await this.step(agent, turn, step, system, signal)
        content += outcome.content
        finalContent = outcome.content

        if (outcome.aborted) {
          reason = 'aborted'
          break
        }
        if (outcome.toolCalls.length === 0) {
          reason = 'complete'
          break
        }
      }
    } catch (caught) {
      if (isAbortError(caught) || signal.aborted) {
        reason = 'aborted'
      } else {
        reason = 'error'
        error = errorMessage(caught)
      }
    } finally {
      session.append({ type: 'turn/end', turn, reason, ...(error === undefined ? {} : { error }) })
      this.ctx.emit('turn/end', agent, reason)
      agent.endTurn()
    }

    return { reason, steps: step, content, finalContent, ...(error === undefined ? {} : { error }) }
  }

  /**
   * 执行一步：一次模型请求，加上它要求的工具调用。
   *
   * 无论成功、取消还是抛错，都在 `finally` 里给未落定的工具调用补结果并写下
   * `step/end` —— 服务端不接受"有 tool call 却没有 tool result"的历史。
   *
   * @param agent - 正在执行的 agent。
   * @param turn - 当前轮次号。
   * @param step - 当前步骤号。
   * @param system - 本轮已组装好的系统提示词。
   * @param signal - 取消信号。
   * @returns 这一步的正文、工具调用，以及是否被取消。
   */
  async step(agent: Agent, turn: number, step: number, system: string, signal: AbortSignal): Promise<StepOutcome> {
    const session = agent.session
    const pending: ToolCall[] = []
    const completed = new Set<string>()
    let content = ''
    let calls: ToolCall[] = []

    session.append({ type: 'step/start', turn, step })
    this.ctx.emit('step/start', agent, step)

    try {
      const request = this._buildRequest(agent, signal, system)
      session.append({
        type: 'request/header',
        turn,
        step,
        provider: request.provider,
        model: request.model,
        messages: request.messages.length,
        tools: request.tools.map((tool) => tool.name),
      })
      const accumulator = new AssistantAccumulator()
      for await (const chunk of this.ctx.llm.stream(request)) {
        if (signal.aborted) break
        accumulator.push(chunk)
      }

      const draft = accumulator.toDraft()
      content = draft.content
      calls = draft.toolCalls
      session.append({
        type: 'assistant/message',
        turn,
        step,
        content: draft.content,
        reasoning: draft.reasoning,
        toolCalls: draft.toolCalls,
        finishReason: draft.finishReason,
      })
      pending.push(...draft.toolCalls)

      if (signal.aborted) return { content, toolCalls: calls, aborted: true }

      for (const call of calls) {
        if (signal.aborted) break
        const result = await this.ctx.tools.execute(call, { cwd: session.meta.cwd, signal, session })
        completed.add(call.id)
        session.append({
          type: 'tool/result',
          turn,
          step,
          callId: result.callId,
          name: result.name,
          content: result.content,
          isError: result.isError,
          durationMs: result.durationMs,
        })
      }

      return { content, toolCalls: calls, aborted: signal.aborted }
    } finally {
      this._closePendingTools(session, turn, step, pending, completed)
      session.append({ type: 'step/end', turn, step })
      this.ctx.emit('step/end', agent, step)
    }
  }

  /**
   * 给没有落定的工具调用补一条结果。
   *
   * @param session - 负责记录的会话。
   * @param turn - 当前轮次号。
   * @param step - 当前步骤号。
   * @param pending - 本步请求过的调用。
   * @param completed - 已经产生结果的调用 id。
   */
  private _closePendingTools(
    session: Session,
    turn: number,
    step: number,
    pending: ToolCall[],
    completed: Set<string>,
  ): void {
    for (const call of pending) {
      if (completed.has(call.id)) continue
      session.append({
        type: 'tool/result',
        turn,
        step,
        callId: call.id,
        name: call.name,
        content: 'Error (ABORTED): the tool call was cancelled before it returned',
        isError: true,
        durationMs: 0,
      })
    }
  }

  /**
   * 组装一步的请求。
   *
   * @param agent - 由它的会话提供历史。
   * @param signal - 这次请求的取消信号。
   * @param system - 本轮已组装好的系统提示词。
   * @returns `agent/request` 监听器执行完之后的请求。
   */
  private _buildRequest(agent: Agent, signal: AbortSignal, system: string): LlmRequest {
    const messages: LlmMessage[] = [{ role: 'system', content: system }, ...agent.session.messages()]
    const request: LlmRequest = {
      sessionId: agent.session.id,
      provider: agent.provider,
      model: agent.model,
      messages,
      tools: this.ctx.tools.schemas(),
      temperature: this._config.temperature,
      maxTokens: this._config.maxTokens,
      signal,
    }
    return this.ctx.waterfall('agent/request', request, () => request)
  }

  /**
   * 渲染系统提示词，为空时退回配置里的兜底文本。
   *
   * @param session - 正在驱动的会话。
   * @returns 本轮的提示词。
   */
  private async _systemText(session: Session): Promise<string> {
    const context = {
      cwd: session.meta.cwd,
      platform: process.platform,
      model: session.meta.model,
      date: new Date().toISOString().slice(0, 10),
    }
    const assembled = await this.ctx.systemPrompt.assemble(context).catch(() => '')
    return assembled || this._config.fallbackPrompt
  }
}

export default AgentLoop
