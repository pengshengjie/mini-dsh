/**
 * 测试共用的 harness：在临时目录里启动真实的插件树，并把模型换成本地脚本。
 *
 * 脚本适配器注册在 `deepseek` 这个键上，直接顶掉真实的网络适配器——
 * 于是一条完整链路（循环 → 工具 → 会话 → 持久化）可以在离线状态下跑通，
 * 而被测代码里没有任何"测试模式"分支。
 *
 * @module mini-dsh/tests/helpers
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { boot, type Booted } from '../src/index.ts'
import type { LlmAdapter, LlmChunk, LlmRequest } from '../src/llm/llm/index.ts'

/** 一步脚本化回复。 */
export interface ScriptStep {
  /** 作为正文流式输出。 */
  content?: string
  /** 作为推理内容流式输出。 */
  reasoning?: string
  /** 请求一次工具调用。 */
  toolCall?: { name: string; arguments: Record<string, unknown> }
}

/** 根据请求推导这一步要回什么。 */
export type Script = (request: LlmRequest, step: number) => ScriptStep | undefined

/**
 * 按脚本回放的适配器。
 *
 * 步骤序号取"对话里已有多少条助手消息"，所以工具循环会自然推进脚本。
 */
export class ScriptedAdapter implements LlmAdapter {
  readonly provider = 'deepseek'
  readonly #script: Script

  /**
   * @param script - 每一步的回复来源。
   */
  constructor(script: Script) {
    this.#script = script
  }

  /**
   * 流式输出这一步的脚本回复。
   *
   * @param request - 归一化后的请求。
   * @returns 该步的分片序列。
   */
  async *stream(request: LlmRequest): AsyncIterable<LlmChunk> {
    const step = request.messages.filter((message) => message.role === 'assistant').length
    const reply = this.#script(request, step) ?? { content: 'scripted: no further step' }

    for (const char of reply.reasoning ?? '') yield { type: 'reasoning', delta: char }
    for (const char of reply.content ?? '') yield { type: 'content', delta: char }
    if (reply.toolCall) {
      yield {
        type: 'tool-call',
        index: 0,
        id: `scripted_call_${step}`,
        name: reply.toolCall.name,
        argumentsDelta: JSON.stringify(reply.toolCall.arguments),
      }
    }
    yield { type: 'done', finishReason: reply.toolCall ? 'tool_calls' : 'stop' }
  }
}

/**
 * 默认脚本：第一步调用一次 `bash`，第二步把结果报告出来。
 *
 * @returns 可直接注册的适配器。
 */
export function defaultScript(): ScriptedAdapter {
  return new ScriptedAdapter((request, step) => {
    if (step === 0) {
      return {
        reasoning: '先看一眼环境。',
        content: '先跑一条命令。\n',
        toolCall: { name: 'bash', arguments: { command: 'echo hello-from-mini-dsh' } },
      }
    }

    const last = [...request.messages].reverse().find((message) => message.role === 'tool')
    const observed = last?.content.split('\n')[0] ?? '(no output)'
    return { content: `工具报告：${observed}\nscripted run complete.\n` }
  })
}

/** 一个已启动的 harness，连同它的临时目录。 */
export interface TestHarness {
  /** 已挂载的上下文与开启的 agent。 */
  booted: Booted
  /** 临时工作目录。 */
  dir: string
  /** 本次启动使用的环境，可复用于第二次启动。 */
  env: NodeJS.ProcessEnv
  /** 刷盘并删除目录。 */
  dispose(): Promise<void>
}

/**
 * 在一个全新的临时目录里启动 harness，并装上脚本适配器。
 *
 * @param args - 追加在默认参数之后的额外 CLI 参数。
 * @param script - 替换默认脚本。
 * @param approval - 审批响应方式：默认自动放行，`manual` 交给测试自己回答。
 * @param setup - 启动前在临时目录里铺文件的钩子。
 * @returns harness 句柄。
 */
export async function createHarness(
  args: string[] = [],
  script?: Script,
  approval: 'allow' | 'deny' | 'manual' = 'allow',
  setup?: (dir: string) => Promise<void>,
): Promise<TestHarness> {
  const dir = await mkdtemp(join(tmpdir(), 'mini-dsh-'))
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    MINI_DSH_HOME: dir,
    MINI_DSH_SESSION_DIR: join(dir, 'sessions'),
    DEEPSEEK_API_KEY: 'test-key',
  }

  await setup?.(dir)
  const booted = await boot(['--cwd', dir, ...args], env)
  booted.ctx.llm.register(script ? new ScriptedAdapter(script) : defaultScript())

  if (approval !== 'manual') {
    booted.ctx.on('approval/request', (request) => {
      booted.ctx.approval.respond(request.id, approval)
    })
  }

  return {
    booted,
    dir,
    env,
    async dispose() {
      await booted.ctx.webServer.close().catch(() => undefined)
      for (const job of booted.ctx.jobs.list()) {
        if (job.status === 'running') booted.ctx.jobs.kill(job.id)
      }
      for (let attempt = 0; attempt < 50; attempt += 1) {
        if (booted.ctx.jobs.list().every((job) => job.status !== 'running')) break
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      await booted.ctx.sessionLog.flush()
      await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    },
  }
}
