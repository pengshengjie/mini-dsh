/**
 * Web 能力接缝的词汇表（`ctx.web`）。搜索与抓取共用一个接缝，
 * 于是 provider 选择、取消、错误与产品配置只有一个归属者，
 * 同时各自保留独立的请求与结果类型。
 *
 * @module mini-dsh/web/web/types
 */

import { HarnessError } from '@/packages/util/error/src/index.ts'

/** 一次搜索请求。 */
export interface WebSearchRequest {
  readonly query: string
  /** 返回来源的上限；接缝会按它截断。 */
  readonly maxResults?: number
}

/** 归一化的搜索结果。 */
export interface WebSearchResult {
  /** provider 生成的答案或摘要，可缺省。 */
  readonly content?: string
  /** 可引用的来源，已按 `maxResults` 截断。 */
  readonly sources: readonly WebSearchSource[]
  /** 接缝为了满足 `maxResults` 丢弃过来源时为真。 */
  readonly truncated: boolean
}

/** 一个可引用的来源。 */
export interface WebSearchSource {
  readonly url: string
  readonly title?: string
  /** 适合展示的短摘录。 */
  readonly snippet?: string
  /** 适合模型阅读的长摘录；消费方自行限制长度。 */
  readonly summary?: string
  /** provider 给出的发布时间，ISO-8601 字符串。 */
  readonly publishedAt?: string
}

/** 一次抓取请求。 */
export interface WebFetchRequest {
  readonly url: string
}

/** 归一化的抓取结果。非 2xx 的成功网络响应是结果而不是错误。 */
export interface WebFetchResult {
  /** 允许的重定向之后的最终 URL。 */
  readonly url: string
  /** 响应的 HTTP 状态码。 */
  readonly statusCode: number
  /** 解码后的正文，按内容种类分类。 */
  readonly body: WebFetchBody
  /** provider 截断过正文时为真。 */
  readonly truncated: boolean
}

/** 抓取到的正文，按种类分类的封闭联合。 */
export type WebFetchBody =
  | { readonly kind: 'html'; readonly content: string }
  | { readonly kind: 'text'; readonly content: string }

/** 一个可搜索的后端。 */
export interface WebSearchProvider {
  readonly id: string
  readonly title?: string
  /** 廉价的本地可用性检查；不得发起网络请求。 */
  available(): boolean
  /** 执行一次搜索；遵守 `signal` 取消。 */
  search(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult>
}

/** 一个可抓取的后端。 */
export interface WebFetchProvider {
  readonly id: string
  readonly title?: string
  /** 廉价的本地可用性检查；不得发起网络请求。 */
  available(): boolean
  /** 抓取一个 URL；遵守 `signal` 取消。 */
  fetch(request: WebFetchRequest, signal?: AbortSignal): Promise<WebFetchResult>
}

/** {@link WebProviderList} 里的一项。 */
export interface WebProviderInfo {
  readonly id: string
  readonly title?: string
}

/** 当前已登记的全部 provider，按登记顺序排列。 */
export interface WebProviderList {
  readonly search: readonly WebProviderInfo[]
  readonly fetch: readonly WebProviderInfo[]
}

/** 带可路由 `code` 的 Web 错误。 */
export class WebError extends HarnessError {}
