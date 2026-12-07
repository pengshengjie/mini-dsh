/**
 * shell 执行接缝。
 *
 * `ctx.shell` 持有注册进来的 {@link ShellProvider}，并暴露唯一的 `exec` 入口。
 * provider 负责进程机制，服务负责解析与失败契约。
 *
 * @module mini-dsh/shell
 */

import { Service, type Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@/packages/util/error/src/index.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 已注册的 shell provider，以及执行入口。 */
    shell: ShellService
  }
}

/** 一次命令执行请求。 */
export interface ShellRequest {
  /** 命令行，由 provider 所用的 shell 解释。 */
  command: string
  /** 工作目录。 */
  cwd: string
  /** 墙钟预算；超时后 provider 会杀掉整个进程树。 */
  timeoutMs: number
  /** 取消信号；被取消时 provider 会杀掉整个进程树。 */
  signal?: AbortSignal | undefined
  /** 每个输出流的字节上限。 */
  maxOutputBytes?: number
}

/** 一条命令落定后的结果。 */
export interface ShellResult {
  /** 标准输出，可能已被截断。 */
  stdout: string
  /** 标准错误，可能已被截断。 */
  stderr: string
  /** 进程退出码；被信号或超时杀掉时为 `null`。 */
  exitCode: number | null
  /** provider 是否因为超出 `timeoutMs` 而杀掉进程。 */
  timedOut: boolean
  /** 墙钟耗时。 */
  durationMs: number
}

/** 进程执行的实现方。 */
export interface ShellProvider {
  /** 这个 provider 应答的键。 */
  readonly name: string
  /**
   * 执行一条命令。
   *
   * @param request - 命令及其预算。
   * @returns 落定后的结果；非零退出码是结果，不是失败。
   */
  exec(request: ShellRequest): Promise<ShellResult>
}

/**
 * 只维护一个活动 shell provider 的注册表。
 */
export class ShellService extends Service {
  _provider: ShellProvider | undefined

  /**
   * @param ctx - 所属上下文；服务把自己注册为 `shell`。
   */
  constructor(ctx: Context) {
    super(ctx, 'shell')
  }

  /**
   * 注册一个 provider。
   *
   * @param provider - 要使用的实现。
   * @returns 恢复上一个 provider 的 disposer。
   */
  register(provider: ShellProvider): () => void {
    return this.ctx.effect(() => {
      const previous = this._provider
      this._provider = provider
      return () => {
        if (this._provider === provider) this._provider = previous
      }
    }, `ctx.shell.register(${provider.name})`)
  }

  /** @returns 当前生效的 provider；一个都没挂载时为 `undefined`。 */
  provider(): ShellProvider | undefined {
    return this._provider
  }

  /**
   * 通过当前 provider 执行一条命令。
   *
   * @param request - 命令及其预算。
   * @returns 落定后的结果。
   * @throws {HarnessError} 没有挂载任何 provider 时抛 `NO_SHELL`。
   */
  async exec(request: ShellRequest): Promise<ShellResult> {
    if (!this._provider) {
      throw new HarnessError('NO_SHELL', 'no shell provider is mounted')
    }
    return this._provider.exec(request)
  }
}

export default ShellService
