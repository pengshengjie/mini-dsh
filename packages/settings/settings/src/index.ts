/**
 * 设置服务：读取、校验、写入用户偏好。
 *
 * 设置只影响新会话与后续请求，不改变已经记录的历史。
 * 写入采用"临时文件 + 重命名"，避免进程中途退出留下半个 JSON。
 *
 * @module mini-dsh/settings
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { Service, type Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@/packages/util/error/src/index.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 用户偏好设置。 */
    settings: SettingsService
  }
}

/** 审批策略：何时需要人工确认。 */
export type ApprovalMode = 'always' | 'writes' | 'never'

/** 全部用户偏好。 */
export interface Settings {
  /** 默认 provider 键。 */
  provider: string
  /** 默认模型标识。 */
  model: string
  /** 新会话的默认工作目录；空串表示用进程当前目录。 */
  workingDirectory: string
  /** 单轮最大步数。 */
  maxSteps: number
  /** 采样温度。 */
  temperature: number
  /** 单次回复长度上限。 */
  maxTokens: number
  /** 哪些工具调用需要人工确认。 */
  approval: ApprovalMode
}

/** 出厂默认值。 */
export const DEFAULT_SETTINGS: Settings = {
  provider: 'deepseek',
  model: 'deepseek-flash',
  workingDirectory: '',
  maxSteps: 32,
  temperature: 0.2,
  maxTokens: 8192,
  approval: 'writes',
}

/** 设置服务的配置。 */
export interface Config {
  /** 设置文件路径。 */
  path: string
  /** 覆盖出厂默认值，通常来自启动参数与环境变量。 */
  defaults?: Partial<Settings>
}

/**
 * 校验一份设置，必要时抛出可读的失败。
 *
 * @param value - 待校验的对象。
 * @returns 校验通过的原对象。
 * @throws {HarnessError} `BAD_SETTINGS` 当字段类型或取值不合法。
 */
function validate(value: Settings): Settings {
  const fail = (reason: string): never => {
    throw new HarnessError('BAD_SETTINGS', `invalid settings: ${reason}`)
  }

  if (typeof value.provider !== 'string' || value.provider === '') fail('provider must be a non-empty string')
  if (typeof value.model !== 'string' || value.model === '') fail('model must be a non-empty string')
  if (typeof value.workingDirectory !== 'string') fail('workingDirectory must be a string')
  if (!Number.isInteger(value.maxSteps) || value.maxSteps < 1) fail('maxSteps must be an integer >= 1')
  if (!Number.isFinite(value.temperature) || value.temperature < 0) fail('temperature must be >= 0')
  if (!Number.isInteger(value.maxTokens) || value.maxTokens < 1) fail('maxTokens must be an integer >= 1')
  if (!['always', 'writes', 'never'].includes(value.approval)) fail('approval must be always | writes | never')

  return value
}

/**
 * 用户偏好设置的持有者与持久化层。
 */
export class SettingsService extends Service {
  private readonly _path: string
  private readonly _defaults: Settings
  private _current: Settings

  /**
   * @param ctx - 所属上下文；服务把自己注册为 `settings`。
   * @param config - 设置文件路径与默认值。
   */
  constructor(ctx: Context, config: Config) {
    super(ctx, 'settings')
    this._path = config.path
    this._defaults = { ...DEFAULT_SETTINGS, ...config.defaults }
    this._current = { ...this._defaults }
  }

  /** @returns 设置文件路径。 */
  get path(): string {
    return this._path
  }

  /**
   * 从磁盘载入设置，缺失或损坏时退回默认值。
   *
   * @returns 载入后的设置。
   */
  async load(): Promise<Settings> {
    let raw: string
    try {
      raw = await readFile(this._path, 'utf8')
    } catch (error) {
      if ((error as { code?: string }).code === 'ENOENT') {
        this._current = { ...this._defaults }
        return this._current
      }
      throw error
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      // 文件损坏：保留默认值，下一次 update 会覆盖它。
      this._current = { ...this._defaults }
      return this._current
    }

    this._current = validate({ ...this._defaults, ...(parsed as Partial<Settings>) })
    return this._current
  }

  /** @returns 当前设置（只读副本）。 */
  get(): Settings {
    return { ...this._current }
  }

  /**
   * 合并并持久化一份局部改动。
   *
   * @param patch - 要改的字段。
   * @returns 更新后的完整设置。
   * @throws {HarnessError} 校验失败时抛 `BAD_SETTINGS`，文件不会改动。
   */
  async update(patch: Partial<Settings>): Promise<Settings> {
    const next = validate({ ...this._current, ...patch })
    await mkdir(dirname(this._path), { recursive: true })
    const temporary = `${this._path}.${process.pid}.tmp`
    await writeFile(temporary, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
    await rename(temporary, this._path)
    this._current = next
    return this.get()
  }
}

export default SettingsService
