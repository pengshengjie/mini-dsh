/**
 * 基于 readline 的交互前端。
 *
 * REPL 只是 `ctx.agentLoop.turn()` 的一个普通消费者：它负责提示符、取消与斜杠命令，
 * 别的什么都不管。它能做的事，一次性 `--print`、或将来的 HTTP 前端，用同一批服务也能做。
 *
 * @module mini-dsh/cli/repl
 */

import { createInterface } from 'node:readline/promises'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@/packages/core/agent/src/index.ts'
import { errorMessage } from '@/packages/util/error/src/index.ts'
import { estimateTokens } from '@/packages/util/text/src/index.ts'
import { StreamRenderer } from './renderer.ts'

/** {@link runRepl} 的选项。 */
export interface ReplOptions {
  /** 提示符字符串；默认 `> `。 */
  prompt?: string
  /** 用户要求退出时调用。 */
  onExit?: () => Promise<void> | void
}

/** REPL 自己实现的斜杠命令。 */
const BUILTIN = ['/new', '/stats', '/tools', '/help', '/exit', '/quit']

/** 提示符标记；输入不是终端时退化为 ASCII。 */
const PROMPT_MARK = process.stdin.isTTY === true ? '\u203A' : '>'

/**
 * 打印交互帮助：内建命令加上 `ctx.commands` 里登记的命令。
 *
 * @param ctx - 提供 `ctx.commands` 的上下文。
 */
function printHelp(ctx: Context): void {
  const registered = ctx.commands?.list() ?? []
  process.stdout.write(
    [
      'Commands:',
      '  /new     start a fresh session',
      '  /stats   session counters',
      '  /tools   registered tools',
      '  /help    this text',
      '  /exit    leave',
      ...registered.map((command) => `  /${command.name.padEnd(7)} ${command.description}`),
      '',
      'Ctrl-C interrupts the running turn; press it again at the prompt to leave.',
      '',
    ].join('\n'),
  )
}

/**
 * 打印会话计数器。
 *
 * @param agent - 要汇总其会话的 agent。
 */
function printStats(agent: Agent): void {
  const stats = agent.session.snapshot(estimateTokens)
  process.stdout.write(
    [
      `session   ${agent.session.id}`,
      `model     ${agent.provider}/${agent.model}`,
      `turns     ${stats.turns}`,
      `steps     ${stats.steps}`,
      `tools     ${stats.toolCalls} calls, ${stats.toolErrors} failed`,
      `tokens    ~${stats.estimatedTokens} (estimate)`,
      '',
    ].join('\n'),
  )
}

/**
 * 打印已注册的工具列表。
 *
 * @param ctx - 提供 `ctx.tools` 的上下文。
 */
function printTools(ctx: Context): void {
  const tools = ctx.tools.list()
  if (tools.length === 0) {
    process.stdout.write('no tools registered\n\n')
    return
  }
  const width = Math.max(...tools.map((tool) => tool.name.length))
  const lines = tools.map((tool) => `  ${tool.name.padEnd(width)}  ${tool.description.split('.')[0] ?? ''}`)
  process.stdout.write(`${lines.join('\n')}\n\n`)
}

/**
 * 运行交互循环，直到用户退出。
 *
 * @param ctx - 已挂载的上下文。
 * @param initial - 起始 agent。
 * @param options - 提示符定制与退出钩子。
 */
export async function runRepl(ctx: Context, initial: Agent, options: ReplOptions = {}): Promise<void> {
  let agent = initial
  const prompt = options.prompt ?? `${PROMPT_MARK} `
  const terminal = process.stdin.isTTY === true
  const ui = createInterface({ input: process.stdin, output: process.stdout, terminal })
  const renderer = new StreamRenderer(ctx)

  // 行是从队列里取的，而不是用 `question()` 读的：管道输入会在第一轮结束之前
  // 就把所有行送进来，不入队的读取方式会把它们丢掉。
  const queue: string[] = []
  let waiting: ((line: string | null) => void) | undefined
  let ended = false

  ui.on('line', (line) => {
    if (waiting) {
      const resolve = waiting
      waiting = undefined
      resolve(line)
      return
    }
    queue.push(line)
  })
  ui.on('close', () => {
    ended = true
    if (waiting) {
      const resolve = waiting
      waiting = undefined
      resolve(null)
    }
  })

  const readLine = (): Promise<string | null> => {
    const queued = queue.shift()
    if (queued !== undefined) return Promise.resolve(queued)
    if (ended) return Promise.resolve(null)
    return new Promise((resolve) => {
      waiting = resolve
    })
  }

  let busy = false
  let controller: AbortController | undefined

  ui.on('SIGINT', () => {
    if (busy) {
      controller?.abort(new Error('interrupted by user'))
      process.stdout.write(`\n(interrupted)\n`)
      return
    }
    ui.close()
  })

  try {
    for (;;) {
      process.stdout.write(prompt)
      const line = await readLine()
      if (line === null) break

      const input = line.trim()
      if (!input) continue

      if (input.startsWith('/')) {
        const command = input.split(/\s+/)[0] ?? ''
        const name = command.slice(1)
        const rest = input.slice(command.length)
        if (BUILTIN.includes(command)) {
          if (command === '/exit' || command === '/quit') break
          if (command === '/help') {
            printHelp(ctx)
            continue
          }
          if (command === '/stats') {
            printStats(agent)
            continue
          }
          if (command === '/tools') {
            printTools(ctx)
            continue
          }
          if (command === '/new') {
            const previous = agent.session.meta
            const session = ctx.sessions.create({
              cwd: previous.cwd,
              provider: previous.provider,
              model: previous.model,
            })
            agent = ctx.agents.create(session)
            process.stdout.write(`new session ${agent.session.id}\n\n`)
            continue
          }
        } else if (ctx.commands?.list().some((entry) => entry.name === name)) {
          const result = await ctx.commands.execute(agent, name, rest, new AbortController().signal)
          process.stdout.write(`${result.text}\n\n`)
          continue
        } else {
          process.stdout.write(`unknown command: ${command}; try /help\n\n`)
          continue
        }
      }

      controller = new AbortController()
      busy = true
      try {
        const result = await ctx.agentLoop.turn(agent, input, { signal: controller.signal })
        renderer.finish()
        if (result.reason !== 'complete') {
          const label = result.error ? `${result.reason}: ${result.error}` : result.reason
          process.stdout.write(`turn ended: ${label}\n`)
        }
        process.stdout.write('\n')
      } catch (error) {
        renderer.finish()
        process.stdout.write(`error: ${errorMessage(error)}\n\n`)
      } finally {
        busy = false
        controller = undefined
      }
    }
  } finally {
    renderer.dispose()
    ui.close()
    await options.onExit?.()
  }
}
