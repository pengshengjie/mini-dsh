/**
 * 定时任务：到点把一条指令投递给当前会话的 agent。
 *
 * 任务持久化在 Harness 家目录下；调度是一个分钟级的定时器，
 * 到点时开一轮新的对话并把结果记进投递历史。
 *
 * @module mini-dsh/schedule/schedule
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { Service, type Context } from '@deepseek-ai/cordis'
import type { Agent } from '@/packages/core/agent/src/index.ts'
import { HarnessError, errorMessage } from '@/packages/util/error/src/index.ts'
import { nextOccurrence, parseRRule } from './rrule.ts'
import type { ScheduleCatalogEntry, ScheduleDelivery, ScheduleRecord, ScheduleRule } from './types.ts'

export * from './types.ts'
export { parseRRule, nextOccurrence, type ParsedRRule } from './rrule.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 定时任务。 */
    schedule: ScheduleService
  }

  interface Events {
    /**
     * 一条定时任务到点并投递了。
     *
     * @param record - 任务记录。
     * @param delivery - 这次投递的结果。
     * @mode emit
     */
    'schedule/delivered'(record: ScheduleRecord, delivery: ScheduleDelivery): void
  }
}

/** 配置。 */
export interface Config {
  /** 任务文件的路径。 */
  path: string
  /** 轮询间隔（毫秒）。 */
  tickMs: number
}

/** 落盘的文件形状。 */
interface Stored {
  schedules: ScheduleRecord[]
  deliveries: ScheduleDelivery[]
}

/** 新建任务的请求。 */
export interface ScheduleCreateRequest {
  title: string
  prompt: string
  rule: ScheduleRule
}

/**
 * 定时任务服务。
 */
export class ScheduleService extends Service {
  /** 投递需要 agent、循环与会话。 */
  static inject = ['agents', 'agentLoop', 'sessions']

  private readonly _config: Config
  private readonly _schedules = new Map<string, ScheduleRecord>()
  private readonly _deliveries = new Map<string, ScheduleDelivery[]>()
  private _timer: NodeJS.Timeout | undefined

  /**
   * @param ctx - 所属上下文；服务把自己注册为 `schedule`。
   * @param config - 任务文件路径与轮询间隔。
   */
  constructor(ctx: Context, config: Config) {
    super(ctx, 'schedule')
    this._config = config
  }

  /** 载入已保存的任务，并开始轮询。 */
  async [Service.init](): Promise<void> {
    const text = await readFile(this._config.path, 'utf8').catch(() => '')
    if (text !== '') {
      try {
        const stored = JSON.parse(text) as Stored
        for (const record of stored.schedules ?? []) this._schedules.set(record.id, record)
        for (const delivery of stored.deliveries ?? []) {
          this._deliveries.set(delivery.scheduleId, [...(this._deliveries.get(delivery.scheduleId) ?? []), delivery])
        }
      } catch {
        // 文件损坏：当作没有任务，下一次写入会覆盖它。
      }
    }
    this._timer = setInterval(() => { void this._tick() }, this._config.tickMs)
    this._timer.unref()
    this.ctx.effect(() => () => {
      if (this._timer) clearInterval(this._timer)
      this._timer = undefined
    }, 'schedule tick')
  }

  /**
   * 新建一条定时任务。
   *
   * @param request - 标题、指令与规则。
   * @returns 已创建的任务。
   * @throws {HarnessError} 规则不合法或一次性任务的时间已过去时抛出。
   */
  async create(request: ScheduleCreateRequest): Promise<ScheduleRecord> {
    const nextAt = this._nextAfter(request.rule, new Date())
    if (nextAt === undefined) throw new HarnessError('BAD_SCHEDULE', 'the rule has no future occurrence')
    const record: ScheduleRecord = {
      id: crypto.randomUUID(),
      title: request.title,
      prompt: request.prompt,
      rule: request.rule,
      nextAt: nextAt.toISOString(),
      createdAt: new Date().toISOString(),
    }
    this._schedules.set(record.id, record)
    await this._save()
    return record
  }

  /** @returns 全部任务，连同投递历史，按下次触发时间排序。 */
  catalog(): ScheduleCatalogEntry[] {
    return [...this._schedules.values()]
      .map(record => ({ ...record, deliveries: this._deliveries.get(record.id) ?? [] }))
      .sort((left, right) => (left.nextAt ?? '9999').localeCompare(right.nextAt ?? '9999'))
  }

  /**
   * 立即执行一条任务。
   *
   * @param id - 任务 id。
   * @param signal - 取消信号。
   * @returns 投递记录。
   * @throws {HarnessError} 任务不存在时抛出。
   */
  async run(id: string, signal?: AbortSignal): Promise<ScheduleDelivery> {
    const record = this._schedules.get(id)
    if (!record) throw new HarnessError('NO_SCHEDULE', `no schedule with id "${id}"`)
    return this._deliver(record, signal)
  }

  /**
   * 删除一条任务。
   *
   * @param id - 任务 id。
   * @returns 是否删除了任务。
   */
  async delete(id: string): Promise<boolean> {
    const removed = this._schedules.delete(id)
    this._deliveries.delete(id)
    if (removed) await this._save()
    return removed
  }

  /** 检查到点的任务并投递。 */
  private async _tick(): Promise<void> {
    const now = new Date()
    for (const record of this._schedules.values()) {
      if (record.nextAt === null || new Date(record.nextAt) > now) continue
      await this._deliver(record)
      const next = this._nextAfter(record.rule, now)
      const updated: ScheduleRecord = { ...record, nextAt: next?.toISOString() ?? null }
      if (next === undefined) this._schedules.delete(record.id)
      else this._schedules.set(record.id, updated)
      await this._save()
    }
  }

  /**
   * 把任务的指令作为新的一轮投递给一个 agent。
   *
   * @param record - 任务记录。
   * @param signal - 取消信号。
   * @returns 投递记录。
   */
  private async _deliver(record: ScheduleRecord, signal?: AbortSignal): Promise<ScheduleDelivery> {
    const at = new Date().toISOString()
    let delivery: ScheduleDelivery
    try {
      const agent = this._agent()
      const result = await this.ctx.agentLoop.turn(agent, record.prompt, signal === undefined ? {} : { signal })
      delivery = { scheduleId: record.id, at, ok: result.reason !== 'error', ...(result.error === undefined ? {} : { error: result.error }) }
    } catch (error) {
      delivery = { scheduleId: record.id, at, ok: false, error: errorMessage(error) }
    }
    this._deliveries.set(record.id, [...(this._deliveries.get(record.id) ?? []), delivery])
    this.ctx.emit('schedule/delivered', record, delivery)
    return delivery
  }

  /**
   * 取一个用于投递的 agent：复用已有的，否则为最新会话新建一个。
   *
   * @returns 可用的 agent。
   */
  private _agent(): Agent {
    const [existing] = this.ctx.agents.list()
    if (existing) return existing
    const [session] = this.ctx.sessions.list()
    if (!session) throw new HarnessError('NO_SESSION', 'no session to deliver a schedule to')
    return this.ctx.agents.create(session)
  }

  /**
   * 算出规则在某个时刻之后的下一次触发。
   *
   * @param rule - 定时规则。
   * @param from - 从这个时刻之后找。
   * @returns 下一次触发的时刻；没有则返回 `undefined`。
   */
  private _nextAfter(rule: ScheduleRule, from: Date): Date | undefined {
    if (rule.kind === 'once') {
      const at = new Date(rule.at)
      if (Number.isNaN(at.getTime())) throw new HarnessError('BAD_SCHEDULE', `"${rule.at}" is not a valid time`)
      return at > from ? at : undefined
    }
    const dtstart = new Date(rule.dtstart)
    if (Number.isNaN(dtstart.getTime())) throw new HarnessError('BAD_SCHEDULE', `"${rule.dtstart}" is not a valid DTSTART`)
    return nextOccurrence(parseRRule(rule.rrule), dtstart, from)
  }

  /** 把任务与投递历史写回磁盘。 */
  private async _save(): Promise<void> {
    const stored: Stored = {
      schedules: [...this._schedules.values()],
      deliveries: [...this._deliveries.values()].flat(),
    }
    await mkdir(dirname(this._config.path), { recursive: true })
    await writeFile(this._config.path, `${JSON.stringify(stored, null, 2)}\n`, 'utf8')
  }
}

export default ScheduleService
