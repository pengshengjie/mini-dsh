/**
 * 本机 HTTP 抓取 provider。
 *
 * 只做安全取回：校验 URL、限制体积与超时、把 HTML 粗略地折成文本。
 * 不做渲染、不执行脚本、不跟随到非 http(s) 协议。
 *
 * @module mini-dsh/web/web-fetch-http
 */

import type { Context } from '@deepseek-ai/cordis'
import { WebError, type WebFetchProvider, type WebFetchRequest, type WebFetchResult } from '@/packages/web/web/src/index.ts'

/** provider id。 */
export const id = 'http'

/** 展示名。 */
export const title = 'Local HTTP fetch'

/** 允许的协议。 */
const PROTOCOLS = new Set(['http:', 'https:'])

/** 正文上限（字节）。 */
const MAX_BYTES = 2 * 1024 * 1024

/** 单次抓取超时。 */
const TIMEOUT_MS = 30_000

/**
 * 校验并归一化一个 URL。
 *
 * @param raw - 模型给的 URL。
 * @returns 解析后的 URL。
 * @throws {WebError} 不是合法 URL 或协议不被允许时抛出。
 */
export function parseUrl(raw: string): URL {
  let url: URL
  try {
    url = new URL(raw)
  } catch (error) {
    throw new WebError('WEB_URL_INVALID', `not a valid URL: ${raw}`, { cause: error })
  }
  if (!PROTOCOLS.has(url.protocol)) {
    throw new WebError('WEB_URL_BLOCKED', `only http and https URLs are fetched, received "${url.protocol}"`)
  }
  return url
}

/**
 * 把 HTML 折成可读文本：去掉脚本与样式，再去掉标签，解码常见实体。
 *
 * @param html - 原始 HTML。
 * @returns 纯文本。
 */
export function htmlToText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim()
}

/**
 * 本机 HTTP 抓取 provider。
 */
export class HttpFetchProvider implements WebFetchProvider {
  readonly id = id
  readonly title = title

  /** @returns 始终可用；它只需要网络。 */
  available(): boolean {
    return true
  }

  /**
   * 抓取一个 URL。
   *
   * @param request - 要抓取的 URL。
   * @param signal - 取消信号。
   * @returns 抓取结果；非 2xx 也是结果。
   * @throws {WebError} URL 不合法、超时或体积超限时抛出。
   */
  async fetch(request: WebFetchRequest, signal?: AbortSignal): Promise<WebFetchResult> {
    const url = parseUrl(request.url)
    const timeout = AbortSignal.timeout(TIMEOUT_MS)
    const combined = signal === undefined ? timeout : AbortSignal.any([signal, timeout])

    let response: Response
    try {
      response = await fetch(url, { signal: combined, redirect: 'follow' })
    } catch (error) {
      if (timeout.aborted) throw new WebError('WEB_TIMEOUT', `timed out fetching ${url.href}`, { cause: error })
      throw new WebError('WEB_FETCH_FAILED', `could not fetch ${url.href}: ${(error as Error).message}`, { cause: error })
    }

    const contentType = response.headers.get('content-type') ?? ''
    const buffer = Buffer.from(await response.arrayBuffer())
    const truncated = buffer.byteLength > MAX_BYTES
    const text = buffer.subarray(0, MAX_BYTES).toString('utf8')

    return {
      url: response.url || url.href,
      statusCode: response.status,
      body: contentType.includes('html') ? { kind: 'html', content: htmlToText(text) } : { kind: 'text', content: text },
      truncated,
    }
  }
}

/** 插件名。 */
export const name = 'web-fetch-http'

/** 需要 `ctx.web`。 */
export const inject = ['web']

/**
 * 把本机抓取 provider 登记到 `ctx.web` 上。
 *
 * @param ctx - 提供 `ctx.web` 的上下文。
 */
export function apply(ctx: Context): void {
  ctx.web.registerFetchProvider(new HttpFetchProvider())
}
