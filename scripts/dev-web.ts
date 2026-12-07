/**
 * Web 开发循环：先构建一次，再通过 `dsh web` 提供服务，并保持浏览器产物随源码重建。
 *
 * 阶段依次是：`build:web`（`--skip-build` 跳过）、一个 `vite build --watch` 监听器，
 * 然后是 `dsh web`（`--no-serve` 跳过）。任何阶段自行退出都会以退出码 1 结束循环：
 * 缺一个监听器不会失败，只会让人以为改了没反应。
 *
 * 用法：`pnpm run dev:web [--skip-build] [--no-serve] [--poll[=ms]] [dsh web 参数]`。
 * `--skip-build` 需要之前的构建产物；`--no-serve` 只保留监听器，配合别处已启动的服务。
 * `--poll` 把源码监听切到轮询（默认 500ms），网络挂载不投递 inotify 事件时需要它。
 *
 * 退出：Ctrl+C 通过终端进程组到达每个阶段，本脚本只等待；SIGTERM 只发给本进程并转发一次。
 * SIGINT 之后退出码 130，SIGTERM 之后 0，有阶段自行退出时 1。
 *
 * @module mini-dsh/scripts/dev-web
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { resolve } from 'node:path'

/** 仓库根目录。 */
const repoRoot = fileURLToPath(new URL('..', import.meta.url))

/** 一个不带 `--poll` 间隔时使用的轮询间隔。 */
const DEFAULT_POLL_INTERVAL = 500

/** 每个升级步骤之间的宽限期。 */
const STOP_GRACE_MS = 6_000

/** 解析后的 `dev-web` 命令行：本脚本自己的标志，加上转发给 `dsh web` 的参数。 */
export interface DevWebArguments {
  /** 跳过监听器之前的 `build:web`。 */
  readonly skipBuild: boolean
  /** 启动 `dsh web`；false 时只保留重建监听器。 */
  readonly serve: boolean
  /** 源码监听的轮询间隔；undefined 表示用原生监听。 */
  readonly pollInterval: number | undefined
  /** 原样转发给 `dsh web` 的参数，按顺序。 */
  readonly appArgs: readonly string[]
}

/**
 * 解析本脚本的命令行。`--skip-build`、`--no-serve`、`--poll[=ms]` 属于本脚本；
 * 裸 `--` 丢弃；其它记号原样转发。
 *
 * @param argv - 脚本路径之后的参数。
 * @returns 解析后的标志与转发的参数。
 * @throws `--poll` 间隔不是正整数，或 `--no-serve` 却带了转发参数时抛出。
 */
export function parseDevWebArguments(argv: readonly string[]): DevWebArguments {
  let skipBuild = false
  let serve = true
  let pollInterval: number | undefined
  const appArgs: string[] = []

  for (const arg of argv) {
    // `pnpm run` 会原样转发 `--` 分隔符；它在这里没有含义。
    if (arg === '--') continue
    if (arg === '--skip-build') skipBuild = true
    else if (arg === '--no-serve') serve = false
    else if (arg === '--poll' || arg.startsWith('--poll=')) {
      pollInterval = arg === '--poll' ? DEFAULT_POLL_INTERVAL : Number(arg.slice('--poll='.length))
      if (!Number.isInteger(pollInterval) || pollInterval <= 0) throw new Error(`dev-web: invalid --poll interval "${arg}"`)
    } else appArgs.push(arg)
  }
  if (!serve && appArgs.length > 0) {
    throw new Error(`dev-web: --no-serve leaves no dsh web process for ${appArgs[0] ?? ''}`)
  }
  return { skipBuild, serve, pollInterval, appArgs }
}

/** 一个长期运行的阶段进程。 */
export interface StageHandle {
  /** 诊断里用的命令标签。 */
  readonly name: string
  /** 以退出码落定；被信号结束时为 null。 */
  readonly exited: Promise<number | null>
  /**
   * 发送一次信号；阶段已退出时是空操作。
   *
   * @param signal - 要发送的信号。
   */
  kill(signal: NodeJS.Signals): void
}

/** 一次请求停止如何到达各阶段。 */
export interface StageStop {
  /** 先发给每个存活阶段的信号；终端已经投递过 SIGINT 时省略。 */
  readonly signal?: NodeJS.Signals | undefined
  /** 升级到下一步之前等待退出的毫秒数。 */
  readonly graceMs: number
}

/**
 * 持有存活的阶段：报告未经请求就退出的阶段，并在收到停止请求时逐级升级直到全部退出。
 */
export class StageSupervisor {
  private readonly live = new Set<StageHandle>()
  private stopping = false

  /**
   * @param onStale - 未经请求就退出的阶段名与退出码。
   */
  onStale: (stage: string, code: number | null) => void

  /**
   * @param onStale - 未经请求就退出的阶段名与退出码。
   */
  constructor(onStale: (stage: string, code: number | null) => void) {
    this.onStale = onStale
  }

  /**
   * 跟踪一个已启动的阶段直到它退出。
   *
   * @param stage - 启动的阶段。
   */
  add(stage: StageHandle): void {
    this.live.add(stage)
    void stage.exited.then((code) => {
      this.live.delete(stage)
      if (!this.stopping) this.onStale(stage.name, code)
    })
  }

  /**
   * 停止每个存活阶段，全部退出后落定。
   *
   * @param stop - 初始信号与每一步升级之间的宽限期。
   */
  async stop(stop: StageStop): Promise<void> {
    this.stopping = true
    const escalation: (NodeJS.Signals | undefined)[] = [stop.signal]
    if (stop.signal !== 'SIGTERM') escalation.push('SIGTERM')
    for (const signal of escalation) {
      if (this.live.size === 0) return
      if (signal !== undefined) for (const stage of this.live) stage.kill(signal)
      await this.settled(stop.graceMs)
    }
    for (const stage of this.live) stage.kill('SIGKILL')
    await Promise.all([...this.live].map(stage => stage.exited))
  }

  private async settled(graceMs: number): Promise<void> {
    let timer: NodeJS.Timeout | undefined
    await Promise.race([
      Promise.all([...this.live].map(stage => stage.exited)),
      new Promise<void>((resolve) => { timer = setTimeout(resolve, graceMs) }),
    ])
    clearTimeout(timer)
  }
}

/**
 * 启动一个长期运行的阶段，交给 supervisor。
 *
 * @param supervisor - 报告意外退出并在关闭时停止阶段的持有者。
 * @param name - 诊断用的命令标签。
 * @param command - 可执行文件。
 * @param args - 命令参数。
 * @param environment - 追加到该阶段的环境变量。
 */
function spawnStage(
  supervisor: StageSupervisor,
  name: string,
  command: string,
  args: readonly string[],
  environment: Record<string, string> = {},
): void {
  const child: ChildProcess = spawn(command, [...args], {
    cwd: repoRoot,
    stdio: 'inherit',
    env: { ...process.env, ...environment },
  })
  supervisor.add({
    name,
    exited: new Promise<number | null>((resolve) => {
      child.on('exit', (code) => resolve(code))
      child.on('error', () => resolve(1))
    }),
    kill(signal) {
      if (child.exitCode === null && child.signalCode === null) child.kill(signal)
    },
  })
}

/**
 * 跑一次构建。
 *
 * @returns 构建的退出码；被信号结束时为 null。
 */
async function runBuild(): Promise<number | null> {
  return new Promise<number | null>((resolve) => {
    const child = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'build', '--config', 'apps/web/vite.config.mjs'], {
      cwd: repoRoot,
      stdio: 'inherit',
    })
    child.on('exit', (code) => resolve(code))
    child.on('error', () => resolve(1))
  })
}

const invokedPath = process.argv[1]
if (invokedPath !== undefined && import.meta.url === pathToFileURL(resolve(invokedPath)).href) {
  let options: DevWebArguments
  try {
    options = parseDevWebArguments(process.argv.slice(2))
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    console.error('dev-web: usage: pnpm run dev:web [--skip-build] [--no-serve] [--poll[=ms]] [dsh web arguments]')
    process.exit(1)
  }

  // 关闭只请求一次：来自终端信号，或某个阶段自行退出。SIGINT 时 `signal` 留空，
  // 因为终端进程组已经把它投递给了每个阶段。
  let settle: (code: number) => void = () => {}
  const shutdown = new Promise<number>((resolve) => { settle = resolve })
  const requested: { code?: number; signal?: NodeJS.Signals } = {}
  const shutdownRequested = (): boolean => requested.code !== undefined
  const requestShutdown = (code: number, signal: NodeJS.Signals | undefined): void => {
    if (shutdownRequested()) return
    requested.code = code
    if (signal !== undefined) requested.signal = signal
    settle(code)
  }
  const supervisor = new StageSupervisor((stage, code) => {
    console.error(`dev-web: ${stage} exited (code ${String(code)}); stopping the other stages`)
    requestShutdown(1, 'SIGTERM')
  })
  process.on('SIGINT', () => { requestShutdown(130, undefined) })
  process.on('SIGTERM', () => { requestShutdown(0, 'SIGTERM') })

  const buildExit = options.skipBuild ? 0 : await runBuild()
  if (shutdownRequested()) process.exit(await shutdown)
  if (buildExit !== 0) {
    console.error(`dev-web: build:web exited (code ${String(buildExit)})`)
    process.exit(1)
  }

  const watchEnvironment: Record<string, string> = options.pollInterval === undefined
    ? {}
    : { DSH_WEB_POLL: 'true', DSH_WEB_POLL_INTERVAL: String(options.pollInterval) }
  spawnStage(supervisor, 'vite build --watch', process.execPath, [
    'node_modules/vite/bin/vite.js', 'build', '--config', 'apps/web/vite.config.mjs', '--watch',
  ], watchEnvironment)

  // 与根 `start:web` 同一个启动向量，宿主从源码运行。
  if (options.serve) {
    spawnStage(supervisor, 'dsh web', process.execPath, [
      '--import', './scripts/alias-hooks.mjs', 'apps/cli/src/bin.ts', 'web', ...options.appArgs,
    ])
  }
  console.log(
    `dev-web: watching the ${'apps/web'} dist build`
    + (options.pollInterval !== undefined ? ` (polling ${String(options.pollInterval)}ms)` : '')
    + (options.serve ? ', serving through dsh web' : ''),
  )

  const exitCode = await shutdown
  await supervisor.stop({ signal: requested.signal, graceMs: STOP_GRACE_MS })
  process.exit(exitCode)
}
