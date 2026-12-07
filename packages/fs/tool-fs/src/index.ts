/**
 * 文件系统工具：`read` / `write` / `edit` / `ls`。
 *
 * 四个工具共用一个插件，因为它们的失败语义、截断预算与路径解析完全一致；
 * 对应的 DSH 包是 `packages/fs/tool-fs`。
 *
 * @module mini-dsh/fs/tool-fs
 */

import type { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import { defineTool } from '@/packages/core/tools/src/index.ts'
import { truncateBytes } from '@/packages/util/text/src/index.ts'

/** 用于诊断的插件名。 */
export const name = 'tool-fs'

/** 依赖：注册表与文件系统接缝。 */
export const inject = ['tools', 'fs']

/** `read` 的模型可见输出上限。 */
const READ_MAX_BYTES = 48 * 1024

/** `read` 在调用方没有给 limit 时返回的行数。 */
const READ_DEFAULT_LIMIT = 2000

/**
 * 把字节数渲染成紧凑形式。
 *
 * @param bytes - 字节数。
 * @returns 简短的人类可读大小。
 */
function size(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}K`
  return `${(bytes / (1024 * 1024)).toFixed(1)}M`
}

/**
 * 注册四个文件系统工具。
 *
 * @param ctx - 提供 `ctx.tools` 与 `ctx.fs` 的上下文。
 */
export function apply(ctx: Context): void {
  ctx.tools.register(
    defineTool({
      name: 'read',
      description: [
        'Read a text file and return numbered lines.',
        'Always read a file before editing it.',
        'Use offset and limit to inspect a large file in pieces rather than reading all of it.',
      ].join(' '),
      parameters: z.object({
        path: z.string().describe('File path, absolute or relative to the working directory.'),
        offset: z.number().int().min(1).optional().describe('First line to return, 1-based.'),
        limit: z.number().int().min(1).max(5000).optional().describe('Maximum lines to return.'),
      }),
      async execute(args, context) {
        const text = await ctx.fs.readText(args.path, context.cwd)
        if (text === '') return { content: `${args.path} is empty` }

        const lines = text.split('\n')
        if (lines.at(-1) === '') lines.pop()

        const offset = args.offset ?? 1
        const limit = args.limit ?? READ_DEFAULT_LIMIT
        const start = Math.min(offset - 1, lines.length)
        const slice = lines.slice(start, start + limit)

        const width = String(start + slice.length).length
        const numbered = slice.map((line, index) => `${String(start + index + 1).padStart(width)}\t${line}`).join('\n')
        const remaining = lines.length - (start + slice.length)
        const footer = remaining > 0 ? `\n… ${remaining} more lines (use offset ${start + slice.length + 1})` : ''

        return { content: truncateBytes(numbered + footer, READ_MAX_BYTES, 'file') }
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'write',
      description: [
        'Write a complete file, creating parent directories as needed.',
        'This replaces the entire file, so read it first when it already exists.',
        'Use edit for a targeted change to an existing file.',
      ].join(' '),
      parameters: z.object({
        path: z.string().describe('File path, absolute or relative to the working directory.'),
        content: z.string().describe('Complete new contents of the file.'),
      }),
      async execute(args, context) {
        const result = await ctx.fs.writeText(args.path, args.content, context.cwd)
        const action = result.created ? 'Created' : 'Replaced'
        return { content: `${action} ${ctx.fs.display(result.path, context.cwd)} (${result.bytes} bytes)` }
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'edit',
      description: [
        'Replace an exact block of text in a file.',
        'The search text must appear exactly once, including indentation and line endings.',
        'Read the file first and copy the block verbatim; set replaceAll only when every occurrence must change.',
      ].join(' '),
      parameters: z.object({
        path: z.string().describe('File path, absolute or relative to the working directory.'),
        search: z.string().min(1).describe('Exact text to replace, copied from the current file.'),
        replace: z.string().describe('Replacement text.'),
        replaceAll: z.boolean().optional().describe('Replace every occurrence instead of requiring exactly one.'),
      }),
      async execute(args, context) {
        const result = await ctx.fs.editText(args.path, args.search, args.replace, args.replaceAll ?? false, context.cwd)
        return {
          content: `Edited ${ctx.fs.display(result.path, context.cwd)} (${result.replacements} replacement${
            result.replacements === 1 ? '' : 's'
          })`,
        }
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'ls',
      description: 'List a directory. Directories are listed first, then files with their sizes.',
      parameters: z.object({
        path: z.string().optional().describe('Directory path; defaults to the working directory.'),
      }),
      async execute(args, context) {
        const target = args.path ?? '.'
        const entries = await ctx.fs.list(target, context.cwd)
        if (entries.length === 0) return { content: `${target} is empty` }

        const rendered = entries.map((entry) => {
          if (entry.kind === 'dir') return `d  ${entry.name}${entry.name.includes('/') ? '' : '/'}`
          if (entry.kind === 'other') return `?  ${entry.name}`
          return `f  ${entry.name}  ${size(entry.size)}`
        })
        return {
          content: `${ctx.fs.display(ctx.fs.resolve(target, context.cwd), context.cwd)}:\n${rendered.join('\n')}`,
        }
      },
    }),
  )
}
