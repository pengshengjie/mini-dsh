/**
 * 定时任务的领域类型。
 *
 * @module mini-dsh/schedule/schedule/types
 */

/** 定时规则：一次性，或按 RFC 5545 RRULE 重复。 */
export type ScheduleRule =
  | { readonly kind: 'once'; readonly at: string }
  | { readonly kind: 'rrule'; readonly rrule: string; readonly dtstart: string }

/** 一条定时任务。 */
export interface ScheduleRecord {
  /** 稳定的任务 id。 */
  readonly id: string
  /** 任务标题。 */
  readonly title: string
  /** 到点时投递给 agent 的指令。 */
  readonly prompt: string
  /** 何时触发。 */
  readonly rule: ScheduleRule
  /** 下一次触发的时刻，ISO-8601；已结束的任务为 null。 */
  readonly nextAt: string | null
  /** 创建时间，ISO-8601。 */
  readonly createdAt: string
}

/** 一次投递的记录。 */
export interface ScheduleDelivery {
  readonly scheduleId: string
  /** 投递时刻，ISO-8601。 */
  readonly at: string
  /** 是否成功。 */
  readonly ok: boolean
  /** 失败原因。 */
  readonly error?: string
}

/** 列表里的一项，连同它的投递历史。 */
export type ScheduleCatalogEntry = ScheduleRecord & {
  readonly deliveries: readonly ScheduleDelivery[]
}
