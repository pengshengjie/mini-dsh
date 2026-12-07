/**
 * 后台作业接缝：启动一次长任务，之后按 id 读输出或杀掉它。
 *
 * 这里只定义契约与转发；进程怎么起、输出往哪落，由 provider（`jobs-local`）决定。
 * 对应 DSH 的 `packages/jobs/jobs`。
 *
 * @module mini-dsh/jobs/jobs
 */

import { Service, type Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@/packages/util/error/src/index.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 后台作业注册表。 */
    jobs: JobsService
  }

  interface Events {
    /**
     * 一个作业状态发生变化。
     *
     * @param job - 变化后的视图。
     * @mode emit
     */
    'job/changed'(job: JobView): void
  }
}

/** 作业状态。 */
export type JobStatus = 'running' | 'exited' | 'killed' | 'failed'

/** 启动一个作业所需的参数。 */
export interface JobSpec {
  /** 命令行，由 provider 的 shell 解释。 */
  command: string
  /** 工作目录。 */
  cwd: string
  /** 发起它的会话；用于前端按会话过滤。 */
  sessionId?: string
}

/** 作业的对外视图。 */
export interface JobView {
  /** 作业 id。 */
  id: string
  /** 原始命令。 */
  command: string
  /** 工作目录。 */
  cwd: string
  /** 当前状态。 */
  status: JobStatus
  /** 进程 id，未启动时为空。 */
  pid?: number
  /** 启动时间。 */
  startedAt: number
  /** 结束时间；仍在跑时为空。 */
  endedAt?: number
  /** 退出码；被杀或未结束时为空。 */
  exitCode?: number
  /** 发起它的会话。 */
  sessionId?: string
}

/** 一次输出读取的结果。 */
export interface JobRead {
  /** 作业视图。 */
  job: JobView
  /** 从请求偏移开始的输出。 */
  output: string
  /** 下次读取应使用的偏移。 */
  nextOffset: number
}

/** 后台作业的提供者。 */
export interface JobsProvider {
  /** @returns 提供者名字，用于诊断。 */
  readonly name: string
  /**
   * 启动一个作业。
   *
   * @param spec - 命令与工作目录。
   * @returns 刚启动的作业视图。
   */
  start(spec: JobSpec): JobView
  /** @returns 全部作业，最近启动的在前。 */
  list(): JobView[]
  /**
   * 按 id 取作业。
   *
   * @param id - 作业 id。
   * @returns 视图；不存在时为 `undefined`。
   */
  get(id: string): JobView | undefined
  /**
   * 从指定偏移读取输出。
   *
   * @param id - 作业 id。
   * @param from - 字符偏移，通常来自上一次读取的 `nextOffset`。
   * @returns 读取结果；作业不存在时为 `undefined`。
   */
  read(id: string, from: number): JobRead | undefined
  /**
   * 杀掉一个仍在跑的作业。
   *
   * @param id - 作业 id。
   * @returns 是否真的发起了终止。
   */
  kill(id: string): boolean
}

/**
 * 后台作业的注册表与转发层。
 */
export class JobsService extends Service {
  private _provider: JobsProvider | undefined

  /**
   * @param ctx - 所属上下文；服务把自己注册为 `jobs`。
   */
  constructor(ctx: Context) {
    super(ctx, 'jobs')
  }

  /**
   * 注册提供者。
   *
   * @param provider - 实现。
   * @returns 注销函数。
   */
  register(provider: JobsProvider): () => void {
    return this.ctx.effect(() => {
      const previous = this._provider
      this._provider = provider
      return () => {
        if (this._provider === provider) this._provider = previous
      }
    }, `ctx.jobs.register(${provider.name})`)
  }

  /**
   * 解析当前提供者。
   *
   * @returns 提供者。
   * @throws {HarnessError} 未注册时抛 `NO_JOBS_PROVIDER`。
   */
  private _require(): JobsProvider {
    if (!this._provider) throw new HarnessError('NO_JOBS_PROVIDER', 'no jobs provider is registered')
    return this._provider
  }

  /**
   * 启动一个作业并广播变更。
   *
   * @param spec - 命令与工作目录。
   * @returns 刚启动的作业视图。
   */
  start(spec: JobSpec): JobView {
    const job = this._require().start(spec)
    this.ctx.emit('job/changed', job)
    return job
  }

  /** @returns 全部作业，最近启动的在前。 */
  list(): JobView[] {
    return this._provider?.list() ?? []
  }

  /**
   * 按 id 取作业。
   *
   * @param id - 作业 id。
   * @returns 视图；不存在时为 `undefined`。
   */
  get(id: string): JobView | undefined {
    return this._provider?.get(id)
  }

  /**
   * 从偏移读取输出。
   *
   * @param id - 作业 id。
   * @param from - 字符偏移。
   * @returns 读取结果；作业不存在时为 `undefined`。
   */
  read(id: string, from = 0): JobRead | undefined {
    return this._provider?.read(id, from)
  }

  /**
   * 终止一个作业。
   *
   * @param id - 作业 id。
   * @returns 是否真的发起了终止。
   */
  kill(id: string): boolean {
    const killed = this._provider?.kill(id) ?? false
    const job = this._provider?.get(id)
    if (killed && job) this.ctx.emit('job/changed', job)
    return killed
  }
}

export default JobsService
