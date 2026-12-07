/**
 * 本机作业提供者：用子进程跑命令，输出留在内存并同步落盘。
 *
 * 输出按字符偏移读取，前端与工具都靠 `nextOffset` 增量拉取；
 * 内存里只保留尾部若干字节，避免长任务把进程撑爆。
 * 对应 DSH 的 `packages/jobs/jobs-local`。
 *
 * @module mini-dsh/jobs/jobs-local
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { JobRead, JobSpec, JobView, JobsProvider } from '@/packages/jobs/jobs/src/index.ts'

/** 用于诊断的插件名。 */
export const name = 'jobs-local'

/** 依赖：作业注册表。 */
export const inject = ['jobs']

/** 配置。 */
export interface Config {
  /** 内存里保留的输出上限。 */
  maxOutputBytes: number
  /** 输出落盘目录；为空表示不落盘。 */
  directory: string
}

/** 一个作业的内部记录。 */
interface JobRecord {
  view: JobView
  child: ChildProcess
  output: string
  truncated: boolean
}

/**
 * 选择本平台的 shell。
 *
 * @param command - 命令行。
 * @returns 可执行文件与参数。
 */
function shellCommand(command: string): [string, string[]] {
  if (process.platform === 'win32') return ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command]]
  return ['bash', ['-lc', command]]
}

/**
 * 本机子进程实现。
 */
export class LocalJobsProvider implements JobsProvider {
  readonly name = 'local'
  private readonly _config: Config
  private readonly _jobs = new Map<string, JobRecord>()

  /**
   * @param config - 输出上限与落盘目录。
   */
  constructor(config: Config) {
    this._config = config
  }

  /**
   * 启动一个作业。
   *
   * @param spec - 命令与工作目录。
   * @returns 作业视图。
   */
  start(spec: JobSpec): JobView {
    const id = `job_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
    const [file, args] = shellCommand(spec.command)
    const child = spawn(file, args, { cwd: spec.cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })

    const view: JobView = {
      id,
      command: spec.command,
      cwd: spec.cwd,
      status: 'running',
      pid: child.pid,
      startedAt: Date.now(),
      ...(spec.sessionId === undefined ? {} : { sessionId: spec.sessionId }),
    }
    const record: JobRecord = { view, child, output: '', truncated: false }
    this._jobs.set(id, record)

    const append = (chunk: Buffer): void => {
      record.output += chunk.toString('utf8')
      if (Buffer.byteLength(record.output) > this._config.maxOutputBytes) {
        record.output = record.output.slice(-this._config.maxOutputBytes)
        record.truncated = true
      }
    }
    child.stdout?.on('data', append)
    child.stderr?.on('data', append)

    child.on('error', () => {
      view.status = 'failed'
      view.endedAt = Date.now()
    })
    child.on('close', (code) => {
      view.exitCode = code ?? undefined
      view.endedAt = Date.now()
      view.status = view.status === 'killed' ? 'killed' : code === 0 ? 'exited' : 'failed'
      this._persist(record)
    })

    return { ...view }
  }

  /** @returns 全部作业，最近启动的在前。 */
  list(): JobView[] {
    return [...this._jobs.values()].map((record) => ({ ...record.view })).sort((a, b) => b.startedAt - a.startedAt)
  }

  /**
   * 按 id 取作业。
   *
   * @param id - 作业 id。
   * @returns 视图；不存在时为 `undefined`。
   */
  get(id: string): JobView | undefined {
    const record = this._jobs.get(id)
    return record ? { ...record.view } : undefined
  }

  /**
   * 从偏移读取输出。
   *
   * @param id - 作业 id。
   * @param from - 字符偏移。
   * @returns 读取结果；作业不存在时为 `undefined`。
   */
  read(id: string, from: number): JobRead | undefined {
    const record = this._jobs.get(id)
    if (!record) return undefined
    const start = Math.max(0, Math.min(from, record.output.length))
    return {
      job: { ...record.view },
      output: record.output.slice(start),
      nextOffset: record.output.length,
    }
  }

  /**
   * 终止一个作业。
   *
   * @param id - 作业 id。
   * @returns 是否真的发起了终止。
   */
  kill(id: string): boolean {
    const record = this._jobs.get(id)
    if (!record || record.view.status !== 'running') return false
    record.view.status = 'killed'
    record.view.endedAt = Date.now()
    if (process.platform === 'win32' && record.view.pid !== undefined) {
      spawn('taskkill', ['/pid', String(record.view.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on(
        'error',
        () => record.child.kill(),
      )
    } else {
      record.child.kill()
    }
    return true
  }

  /**
   * 把作业元信息与输出落盘，进程重启后仍能看到历史。
   *
   * @param record - 作业记录。
   */
  private _persist(record: JobRecord): void {
    if (!this._config.directory) return
    try {
      mkdirSync(this._config.directory, { recursive: true })
      writeFileSync(join(this._config.directory, `${record.view.id}.json`), JSON.stringify(record.view, null, 2), 'utf8')
      writeFileSync(join(this._config.directory, `${record.view.id}.log`), record.output, 'utf8')
    } catch {
      // 落盘失败不影响作业本身：调用方仍能从内存里读到输出。
    }
  }
}

/**
 * 挂载本机提供者。
 *
 * @param ctx - 上下文，提供 `ctx.jobs`。
 * @param config - 输出上限与落盘目录。
 */
export function apply(ctx: Context, config: Config): void {
  ctx.jobs.register(new LocalJobsProvider(config))
}
