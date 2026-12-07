/**
 * `schedule` 工具：让模型创建、查看、立即执行与删除定时任务。
 *
 * @module mini-dsh/schedule/tool-schedule
 */

import type { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import { defineTool, toolError } from '@/packages/core/tools/src/index.ts'
import { errorMessage } from '@/packages/util/error/src/index.ts'
import type { ScheduleCatalogEntry } from '@/packages/schedule/schedule/src/index.ts'

/** 插件名。 */
export const name = 'tool-schedule'

/** 需要工具注册表与定时任务服务。 */
export const inject = ['tools', 'sessions', 'schedule']

/**
 * 把一条任务渲染成一行。
 *
 * @param entry - 任务及其投递历史。
 * @returns 渲染后的文本。
 */
function describe(entry: ScheduleCatalogEntry): string {
  const rule = entry.rule.kind === 'once' ? `once at ${entry.rule.at}` : entry.rule.rrule
  return `${entry.title} (${rule})\n  id: ${entry.id}\n  next: ${entry.nextAt ?? 'ended'}\n  prompt: ${entry.prompt}`
}

/**
 * 注册 `schedule` 工具。
 *
 * @param ctx - 提供 `ctx.schedule` 的上下文。
 */
export function apply(ctx: Context): void {
  ctx.tools.register(
    defineTool({
      name: 'schedule',
      description: [
        'Create, list, run, or delete scheduled tasks that deliver a prompt to this session later.',
        'Use "create" with an RFC 5545 RRULE (FREQ=DAILY|WEEKLY|MONTHLY|YEARLY) plus a DTSTART,',
        'or a one-shot ISO time. "run" delivers immediately; "delete" removes a task by id.',
      ].join(' '),
      parameters: z.object({
        action: z.enum(['create', 'list', 'run', 'delete']).describe('What to do.'),
        title: z.string().optional().describe('Task title; required for "create".'),
        prompt: z.string().optional().describe('The instruction delivered at each occurrence; required for "create".'),
        rrule: z.string().optional().describe('RFC 5545 RRULE for a recurring task, e.g. "FREQ=DAILY;BYHOUR=9;BYMINUTE=0".'),
        dtstart: z.string().optional().describe('ISO start time for a recurring task.'),
        at: z.string().optional().describe('ISO time for a one-shot task.'),
        id: z.string().optional().describe('Task id; required for "run" and "delete".'),
      }),
      async execute(args, context) {
        try {
          switch (args.action) {
            case 'create': {
              if (!args.title || !args.prompt) return toolError('"title" and "prompt" are required for create', 'BAD_SCHEDULE')
              const rule = args.at !== undefined
                ? { kind: 'once' as const, at: args.at }
                : args.rrule !== undefined && args.dtstart !== undefined
                  ? { kind: 'rrule' as const, rrule: args.rrule, dtstart: args.dtstart }
                  : undefined
              if (!rule) return toolError('provide either "at", or both "rrule" and "dtstart"', 'BAD_SCHEDULE')
              const record = await ctx.schedule.create({ title: args.title, prompt: args.prompt, rule })
              return { content: `scheduled:\n${describe({ ...record, deliveries: [] })}` }
            }
            case 'list': {
              const entries = ctx.schedule.catalog()
              return { content: entries.length === 0 ? 'no scheduled tasks' : entries.map(describe).join('\n\n') }
            }
            case 'run': {
              if (!args.id) return toolError('"id" is required for run', 'BAD_SCHEDULE')
              const delivery = await ctx.schedule.run(args.id, context.signal)
              return { content: `delivered at ${delivery.at}: ${delivery.ok ? 'ok' : `failed — ${delivery.error ?? 'unknown'}`}` }
            }
            case 'delete': {
              if (!args.id) return toolError('"id" is required for delete', 'BAD_SCHEDULE')
              return { content: (await ctx.schedule.delete(args.id)) ? 'schedule deleted' : `no schedule with id "${args.id}"` }
            }
            default:
              return toolError('unknown action', 'BAD_ACTION')
          }
        } catch (error) {
          return toolError(errorMessage(error), 'SCHEDULE_FAILED')
        }
      },
    }),
  )
}
