/**
 * `web_search` 与 `web_fetch` 工具：把 `ctx.web` 暴露给模型。
 *
 * @module mini-dsh/web/tool-web
 */

import type { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import { defineTool, toolError } from '@/packages/core/tools/src/index.ts'
import { errorMessage } from '@/packages/util/error/src/index.ts'
import type { WebSearchSource } from '@/packages/web/web/src/index.ts'

/** 插件名。 */
export const name = 'tool-web'

/** 需要工具注册表与 Web 能力。 */
export const inject = ['tools', 'sessions', 'web']

/** 一次搜索默认返回的来源数上限。 */
const DEFAULT_MAX_RESULTS = 5

/**
 * 把一个来源渲染成一行引用。
 *
 * @param source - 来源。
 * @returns 渲染后的文本。
 */
function renderSource(source: WebSearchSource): string {
  const title = source.title ?? new URL(source.url).hostname
  const snippet = source.snippet ?? source.summary
  return `- ${title} — ${source.url}${snippet === undefined ? '' : `\n  ${snippet}`}`
}

/**
 * 注册 `web_search` 与 `web_fetch`。
 *
 * @param ctx - 提供 `ctx.web` 的上下文。
 */
export function apply(ctx: Context): void {
  ctx.tools.register(
    defineTool({
      name: 'web_search',
      description: [
        'Search the web and return citeable sources.',
        'Use it for facts that may have changed, or that you are unsure about; cite the URLs it returns.',
      ].join(' '),
      parameters: z.object({
        query: z.string().describe('What to search for.'),
        maxResults: z.number().int().min(1).max(20).optional().describe('Upper bound on returned sources.'),
      }),
      async execute(args, context) {
        try {
          const result = await ctx.web.search(
            { query: args.query, maxResults: args.maxResults ?? DEFAULT_MAX_RESULTS },
            context.signal,
          )
          const head = result.content === undefined ? `${result.sources.length} source(s):` : `${result.content}\n\nSources:`
          return { content: [head, ...result.sources.map(renderSource)].join('\n') }
        } catch (error) {
          return toolError(errorMessage(error), 'WEB_SEARCH_FAILED')
        }
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'web_fetch',
      description: [
        'Fetch one URL and return its text.',
        'Use it to read a page the user named, or a source a search returned.',
      ].join(' '),
      parameters: z.object({
        url: z.string().describe('The http(s) URL to fetch.'),
      }),
      timeoutMs: 60_000,
      async execute(args, context) {
        try {
          const result = await ctx.web.fetch({ url: args.url }, context.signal)
          const head = `${result.url} → ${result.statusCode}${result.truncated ? ' (truncated)' : ''}`
          return { content: `${head}\n\n${result.body.content}`, isError: result.statusCode >= 400 }
        } catch (error) {
          return toolError(errorMessage(error), 'WEB_FETCH_FAILED')
        }
      },
    }),
  )
}
