/**
 * 子 agent 的领域类型。
 *
 * @module mini-dsh/subagent/subagent/types
 */

import type { Agent } from '@/packages/core/agent/src/index.ts'

/** 启动一个子 agent 的请求。 */
export interface SubagentStartRequest {
  /** 交给子 agent 的任务。 */
  readonly prompt: string
  /** 发起委托的父 agent。 */
  readonly parent: Agent
  /** 子 agent 的工作目录；省略时继承父 agent 的目录。 */
  readonly cwd?: string
  /** 可选的短显示名。 */
  readonly label?: string
  /** 发起方的取消信号。 */
  readonly signal: AbortSignal
}

/** 一次子 agent 运行的结果。 */
export interface SubagentResult {
  /** 子 agent 的会话 id。 */
  readonly sessionId: string
  /** 子 agent 的最终回答。 */
  readonly content: string
  /** 结束原因。 */
  readonly reason: 'complete' | 'aborted' | 'max-steps' | 'error'
  /** 失败信息。 */
  readonly error?: string
}

/** 一次正在进行的子 agent 运行。 */
export interface SubagentRun {
  /** 这次运行的 id。 */
  readonly id: string
  /** 显示名。 */
  readonly label: string
  /** 子 agent。 */
  readonly agent: Agent
  /** 落定后的结果。 */
  readonly result: Promise<SubagentResult>
  /** 取消这次运行。 */
  cancel(): void
}
