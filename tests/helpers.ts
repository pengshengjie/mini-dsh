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
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import { runProfile } from '@/packages/boot/app-boot/src/index.ts'
import { createLaunchEnvironmentSnapshot } from '@/packages/util/launch-environment/src/index.ts'
import type { LlmAdapter, LlmChunk, LlmRequest } from '@/packages/llm/llm/src/index.ts'
import type { Agent } from '@/packages/core/agent/src/index.ts'

/** 本安装的 `package.json` 绝对路径。 */
const INSTALL_ANCHOR = fileURLToPath(new URL('../package.json', import.meta.url))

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
  /** 已挂载的上下文。 */
  ctx: Context
  /** 临时工作目录，同时是本次运行的 Harness 家目录。 */
  dir: string
  /** 开启的 agent。 */
  agent: Agent
  /** 宿主服务的访问地址。 */
  web: string | undefined
  /** 刷盘并删除目录。 */
  dispose(): Promise<void>
}

/** {@link createHarness} 的选项。 */
export interface HarnessOptions {
  /** 追加在默认参数之后的额外应用参数。 */
  args?: string[]
  /** 替换默认脚本。 */
  script?: Script
  /** 审批响应方式：默认自动放行，`manual` 交给测试自己回答。 */
  approval?: 'allow' | 'deny' | 'manual'
  /** 启动前在临时目录里铺文件的钩子。 */
  setup?: (dir: string) => Promise<void>
  /** 复用已有的家目录；缺省时新建一个临时目录。 */
  home?: string
  /** 追加到启动环境快照里的变量。 */
  env?: Record<string, string>
}

/**
 * 在一个全新的临时目录里启动 Web profile，并装上脚本适配器。
 *
 * @param options - 启动选项。
 * @returns harness 句柄。
 */
export async function createHarness(options: HarnessOptions = {}): Promise<TestHarness> {
  const { args = [], script, approval = 'allow', setup, home, env = {} } = options
  const dir = home ?? await mkdtemp(join(tmpdir(), 'mini-dsh-'))
  const environment = createLaunchEnvironmentSnapshot([{
    source: 'process',
    values: {
      DSH_HOME: dir,
      MINI_DSH_SESSION_DIR: join(dir, 'sessions'),
      DEEPSEEK_API_KEY: 'test-key',
      ...env,
    },
  }])

  await setup?.(dir)
  const ctx = await runProfile({
    environment,
    profile: 'web',
    patchFiles: [],
    args: ['--cwd', dir, '--port', '0', ...args],
    installAnchor: INSTALL_ANCHOR,
    cwd: dir,
    home: dir,
  })
  ctx.llm.register(script ? new ScriptedAdapter(script) : defaultScript())

  if (approval !== 'manual') {
    ctx.on('approval/request', (request) => {
      ctx.approval.respond(request.id, approval)
    })
  }

  const agent = ctx.get('bootAgent')
  if (!agent) throw new Error('web profile did not publish a boot agent')
  return {
    ctx,
    dir,
    agent,
    get web() { return ctx.webServer.url },
    async dispose() {
      await ctx.webServer.close().catch(() => undefined)
      for (const job of ctx.jobs.list()) {
        if (job.status === 'running') ctx.jobs.kill(job.id)
      }
      for (let attempt = 0; attempt < 50; attempt += 1) {
        if (ctx.jobs.list().every((job) => job.status !== 'running')) break
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      await ctx.sessionLog.flush()
      await ctx.fiber.dispose()
      await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    },
  }
}
