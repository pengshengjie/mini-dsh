/**
 * `bash` 工具。
 *
 * 通过 `ctx.shell` 执行一条命令，报告退出码与两个输出流，并对模型可见的输出做截断。
 * 工具从不解释命令，解释权在 provider 所用的 shell。
 *
 * @module mini-dsh/tools/bash
 */

import type { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import { defineTool } from '@/packages/core/tools/src/index.ts'
import type { ShellResult } from '@/packages/shell/shell/src/index.ts'
import { formatDuration, truncateBytes } from '@/packages/util/text/src/index.ts'

/** 用于诊断的插件名。 */
export const name = 'tool-bash'

/** 依赖：注册表与 shell 接缝。 */
export const inject = ['tools', 'shell', 'jobs']

/** 模型可见输出的上限。 */
const MAX_OUTPUT_BYTES = 24 * 1024

/** 单次调用的默认命令预算。 */
const DEFAULT_TIMEOUT_MS = 120_000

/**
 * 把 shell 结果渲染成面向模型的文本。
 *
 * @param result - 落定后的 shell 结果。
 * @returns 带标签的汇报，输出流已截断。
 */
function render(result: ShellResult): string {
  const lines = [
    `exit_code: ${result.exitCode === null ? 'null (killed)' : result.exitCode}`,
    `duration: ${formatDuration(result.durationMs)}${result.timedOut ? ' (timed out)' : ''}`,
  ]
  if (result.stdout) lines.push(`stdout:\n${truncateBytes(result.stdout.trimEnd(), MAX_OUTPUT_BYTES, 'stdout')}`)
  if (result.stderr) lines.push(`stderr:\n${truncateBytes(result.stderr.trimEnd(), MAX_OUTPUT_BYTES, 'stderr')}`)
  if (!result.stdout && !result.stderr) lines.push('(no output)')
  return lines.join('\n')
}

/**
 * 注册 `bash` 工具。
 *
 * @param ctx - 提供 `ctx.tools` 与 `ctx.shell` 的上下文。
 */
export function apply(ctx: Context): void {
  ctx.tools.register(
    defineTool({
      name: 'bash',
      description: [
        'Run a shell command in the working directory and return its output.',
        'The shell keeps no state between calls: every call starts a fresh interpreter.',
        'Prefer one narrow command over a long chain, and quote paths that contain spaces.',
        'On Windows the shell is PowerShell; elsewhere it is bash.',
        'Set background to start a long-running command as a job; then use job_output / job_kill with the returned id.',
      ].join(' '),
      parameters: z.object({
        command: z.string().describe('Command line to execute.'),
        timeoutMs: z
          .number()
          .int()
          .positive()
          .max(600_000)
          .optional()
          .describe('Wall-clock budget in milliseconds; the process tree is killed when exceeded.'),
        background: z.boolean().optional().describe('Start the command as a background job instead of waiting for it.'),
      }),
      timeoutMs: DEFAULT_TIMEOUT_MS + 30_000,
      async execute(args, context) {
        if (args.background === true) {
          const job = ctx.jobs.start({ command: args.command, cwd: context.cwd, sessionId: context.session.id })
          return { content: `started background job ${job.id} (pid ${job.pid ?? '?'}); read it with job_output` }
        }

        const result = await ctx.shell.exec({
          command: args.command,
          cwd: context.cwd,
          timeoutMs: args.timeoutMs ?? DEFAULT_TIMEOUT_MS,
          signal: context.signal,
        })
        return {
          content: render(result),
          isError: result.timedOut || (result.exitCode !== null && result.exitCode !== 0),
        }
      },
    }),
  )
}
