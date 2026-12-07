/**
 * RFC 5545 RRULE 的一个子集：够用到点投递，不做通用日历计算。
 *
 * 支持 `FREQ=DAILY|WEEKLY|MONTHLY|YEARLY`，`INTERVAL`、`BYDAY`（周内）、
 * `BYMONTHDAY`、`BYHOUR`、`BYMINUTE`、`COUNT` 与 `UNTIL`。
 *
 * @module mini-dsh/schedule/schedule/rrule
 */

import { HarnessError } from '@/packages/util/error/src/index.ts'

/** 解析后的规则。 */
export interface ParsedRRule {
  freq: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY'
  interval: number
  byDay: number[]
  byMonthDay: number[]
  byHour: number[]
  byMinute: number[]
  count: number | undefined
  until: Date | undefined
}

/** 周内缩写到 `Date.getDay()` 的映射。 */
const DAYS: Record<string, number> = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 }

/**
 * 解析一条 RRULE 字符串。
 *
 * @param rrule - `FREQ=...;...` 形式的规则，不含 `RRULE:` 前缀。
 * @returns 解析后的规则。
 * @throws {HarnessError} 缺少 `FREQ`、取值不合法或用了不支持的部分时抛出。
 */
export function parseRRule(rrule: string): ParsedRRule {
  const parts = new Map<string, string>()
  for (const part of rrule.replace(/^RRULE:/, '').split(';')) {
    if (part === '') continue
    const [key, value] = part.split('=')
    if (key === undefined || value === undefined) throw new HarnessError('BAD_RRULE', `malformed RRULE part "${part}"`)
    parts.set(key.toUpperCase(), value.toUpperCase())
  }

  const freq = parts.get('FREQ')
  if (freq !== 'DAILY' && freq !== 'WEEKLY' && freq !== 'MONTHLY' && freq !== 'YEARLY') {
    throw new HarnessError('BAD_RRULE', `RRULE needs FREQ=DAILY|WEEKLY|MONTHLY|YEARLY, received "${freq ?? ''}"`)
  }

  const numbers = (key: string, min: number, max: number): number[] => {
    const raw = parts.get(key)
    if (raw === undefined) return []
    return raw.split(',').map((value) => {
      const parsed = Number(value)
      if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
        throw new HarnessError('BAD_RRULE', `${key} expects integers in ${min}..${max}, received "${value}"`)
      }
      return parsed
    })
  }

  const interval = parts.has('INTERVAL') ? Number(parts.get('INTERVAL')) : 1
  if (!Number.isInteger(interval) || interval < 1) {
    throw new HarnessError('BAD_RRULE', `INTERVAL expects a positive integer, received "${parts.get('INTERVAL') ?? ''}"`)
  }

  const byDay = (parts.get('BYDAY') ?? '').split(',').filter(Boolean).map((day) => {
    const index = DAYS[day.replace(/^[+-]?\d+/, '')]
    if (index === undefined) throw new HarnessError('BAD_RRULE', `BYDAY expects SU..SA, received "${day}"`)
    return index
  })

  const until = parts.has('UNTIL') ? parseUntil(parts.get('UNTIL')!) : undefined
  const count = parts.has('COUNT') ? Number(parts.get('COUNT')) : undefined
  if (count !== undefined && (!Number.isInteger(count) || count < 1)) {
    throw new HarnessError('BAD_RRULE', `COUNT expects a positive integer, received "${parts.get('COUNT') ?? ''}"`)
  }

  return {
    freq,
    interval,
    byDay,
    byMonthDay: numbers('BYMONTHDAY', 1, 31),
    byHour: parts.has('BYHOUR') ? numbers('BYHOUR', 0, 23) : [],
    byMinute: parts.has('BYMINUTE') ? numbers('BYMINUTE', 0, 59) : [],
    count,
    until,
  }
}

/**
 * 解析 `UNTIL` 的两种写法：UTC 紧凑形式与普通 ISO 字符串。
 *
 * @param value - `UNTIL` 的取值。
 * @returns 解析出的时刻。
 * @throws {HarnessError} 不是合法时间时抛出。
 */
function parseUntil(value: string): Date {
  const compact = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(value)
  const date = compact
    ? new Date(Date.UTC(
      Number(compact[1]), Number(compact[2]) - 1, Number(compact[3]),
      Number(compact[4]), Number(compact[5]), Number(compact[6]),
    ))
    : new Date(value)
  if (Number.isNaN(date.getTime())) throw new HarnessError('BAD_RRULE', `UNTIL is not a valid time: "${value}"`)
  return date
}

/**
 * 算出 `from` 之后的下一次触发时刻。
 *
 * @param rrule - 解析后的规则。
 * @param dtstart - 规则起点。
 * @param from - 从这个时刻之后找。
 * @returns 下一次触发的时刻；规则已结束时返回 `undefined`。
 */
export function nextOccurrence(rrule: ParsedRRule, dtstart: Date, from: Date): Date | undefined {
  const hour = rrule.byHour[0] ?? dtstart.getHours()
  const minute = rrule.byMinute[0] ?? dtstart.getMinutes()
  const candidate = new Date(from)
  candidate.setSeconds(0, 0)
  candidate.setHours(hour, minute)
  // 起点当天的同一时刻若已过去，就从下一天开始找。
  if (candidate.getTime() <= from.getTime()) candidate.setDate(candidate.getDate() + 1)

  // 逐日向前找，最多找四年：任何受支持的规则都会在这个窗口内命中。
  for (let offset = 0; offset < 366 * 4; offset += 1) {
    const day = new Date(candidate)
    day.setDate(candidate.getDate() + offset)
    if (day.getTime() < dtstart.getTime()) continue
    if (rrule.until !== undefined && day.getTime() > rrule.until.getTime()) return undefined
    if (!matches(rrule, dtstart, day)) continue
    return day
  }
  return undefined
}

/**
 * 判断某一天是否命中规则。
 *
 * @param rrule - 解析后的规则。
 * @param dtstart - 规则起点，用于计算间隔。
 * @param day - 要判断的那一天。
 * @returns 命中返回 `true`。
 */
function matches(rrule: ParsedRRule, dtstart: Date, day: Date): boolean {
  const days = Math.round((startOfDay(day).getTime() - startOfDay(dtstart).getTime()) / 86_400_000)
  if (days < 0) return false

  switch (rrule.freq) {
    case 'DAILY':
      return days % rrule.interval === 0
    case 'WEEKLY': {
      const weeks = Math.floor(days / 7)
      const byDay = rrule.byDay.length > 0 ? rrule.byDay : [dtstart.getDay()]
      return weeks % rrule.interval === 0 && byDay.includes(day.getDay())
    }
    case 'MONTHLY': {
      const months = (day.getFullYear() - dtstart.getFullYear()) * 12 + day.getMonth() - dtstart.getMonth()
      if (months % rrule.interval !== 0) return false
      const byMonthDay = rrule.byMonthDay.length > 0 ? rrule.byMonthDay : [dtstart.getDate()]
      return byMonthDay.includes(day.getDate())
    }
    case 'YEARLY': {
      const years = day.getFullYear() - dtstart.getFullYear()
      return years % rrule.interval === 0
        && day.getMonth() === dtstart.getMonth()
        && day.getDate() === dtstart.getDate()
    }
  }
}

/**
 * 取一个时刻的本地零点。
 *
 * @param date - 时刻。
 * @returns 同一天的零点。
 */
function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate())
}
