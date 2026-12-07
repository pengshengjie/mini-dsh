/**
 * 作业工具：让模型能列出后台作业、读取输出、终止它们。
 *
 * 对应 DSH 的 `packages/jobs/tool-jobs`（同样提供 job_list / job_output / job_kill；
 * 启动则交给 `bash` 的 `background` 参数）。
 *
 * @module mini-dsh/jobs/tool-jobs
 */

import type { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import { defineTool } from '@/packages/core/tools/src/index.ts'
import { formatDuration, truncateBytes } from '@/packages/util/text/src/index.ts'

/** 用于诊断的插件名。 */
export const name = 'tool-jobs'

/** 依赖：注册表与作业服务。 */
export const inject = ['tools', 'jobs']

/** 单次读取返回给模型的输出上限。 */
const MAX_READ_BYTES = 16 * 1024

/**
 * 注册三个作业工具。
 *
 * @param ctx - 提供 `ctx.tools` 与 `ctx.jobs` 的上下文。
 */
export function apply(ctx: Context): void {
  ctx.tools.register(
    defineTool({
      name: 'job_list',
      description: 'List background jobs started from this session, newest first.',
      parameters: z.object({}),
      async execute() {
        const jobs = ctx.jobs.list()
        if (jobs.length === 0) return { content: 'no background jobs' }
        const lines = jobs.map((job) => {
          const duration = formatDuration((job.endedAt ?? Date.now()) - job.startedAt)
          const exit = job.exitCode === undefined ? '' : ` exit=${job.exitCode}`
          return `${job.id}  ${job.status}${exit}  ${duration}  ${job.command}`
        })
        return { content: lines.join('\n') }
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'job_output',
      description: 'Read new output from a background job. Pass the previous next offset to read only the delta.',
      parameters: z.object({
        id: z.string().describe('Job id from job_list or the bash tool.'),
        from: z.number().int().min(0).optional().describe('Character offset to read from; defaults to 0.'),
      }),
      async execute(args) {
        const read = ctx.jobs.read(args.id, args.from ?? 0)
        if (!read) return { content: `Error (NO_JOB): no job "${args.id}"`, isError: true }
        const body = truncateBytes(read.output, MAX_READ_BYTES, 'output')
        return {
          content: `status: ${read.job.status}\nnext_offset: ${read.nextOffset}\n${body || '(no new output)'}`,
        }
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'job_kill',
      description: 'Terminate a background job.',
      parameters: z.object({ id: z.string().describe('Job id to terminate.') }),
      async execute(args) {
        const killed = ctx.jobs.kill(args.id)
        return killed
          ? { content: `killed ${args.id}` }
          : { content: `Error (NOT_RUNNING): job "${args.id}" is not running`, isError: true }
      },
    }),
  )
}
