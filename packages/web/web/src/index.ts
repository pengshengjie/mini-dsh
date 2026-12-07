/**
 * Web 能力接缝：搜索与抓取 provider 的注册表，以及按配置选择 provider 的规则。
 *
 * @module mini-dsh/web/web
 */

import { Service, type Context } from '@deepseek-ai/cordis'
import {
  WebError,
  type WebFetchProvider,
  type WebFetchRequest,
  type WebFetchResult,
  type WebProviderList,
  type WebSearchProvider,
  type WebSearchRequest,
  type WebSearchResult,
} from './types.ts'

export * from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Web 搜索与抓取能力。 */
    web: WebRuntime
  }
}

/** 接缝的配置。 */
export interface WebRuntimeConfig {
  /** 强制使用的搜索 provider id。 */
  searchProvider?: string
  /** 强制使用的抓取 provider id。 */
  fetchProvider?: string
}

/**
 * 把结果截到 `maxResults` 之内。
 *
 * @param result - provider 返回的结果。
 * @param maxResults - 上限；省略表示不限制。
 * @returns 截断后的结果。
 */
function capSources(result: WebSearchResult, maxResults: number | undefined): WebSearchResult {
  if (maxResults === undefined || result.sources.length <= maxResults) return result
  return { ...result, sources: result.sources.slice(0, maxResults), truncated: true }
}

/**
 * 选出要用的 provider：显式配置的优先，否则取第一个可用的；只有一个已登记时直接用它。
 *
 * @param providers - 已登记的 provider，按登记顺序。
 * @param kind - 能力种类，用于错误信息。
 * @param configuredId - 显式配置的 id。
 * @returns 选中的 provider。
 * @throws {WebError} 没有登记、配置的 id 不存在，或有多个却无法判定时抛出。
 */
function resolveProvider<T extends { id: string; available(): boolean }>(
  providers: readonly T[],
  kind: string,
  configuredId: string | undefined,
): T {
  if (providers.length === 0) throw new WebError('WEB_UNAVAILABLE', `no ${kind} provider is registered`)
  if (configuredId !== undefined) {
    const configured = providers.find(provider => provider.id === configuredId)
    if (!configured) throw new WebError('WEB_PROVIDER_MISSING', `no ${kind} provider named "${configuredId}"`)
    return configured
  }
  const available = providers.filter(provider => provider.available())
  if (available.length === 0) throw new WebError('WEB_PROVIDER_UNUSABLE', `every registered ${kind} provider is unavailable`)
  const [first] = available
  if (available.length === 1 && first) return first
  // 多个可用时取登记顺序里的第一个：登记顺序就是宿主的优先级。
  return first!
}

/**
 * Web 能力运行时。
 */
export class WebRuntime extends Service {
  private readonly _search = new Map<string, WebSearchProvider>()
  private readonly _fetch = new Map<string, WebFetchProvider>()
  private readonly _config: WebRuntimeConfig

  /**
   * @param ctx - 所属上下文；服务把自己注册为 `web`。
   * @param config - 强制使用的 provider id。
   */
  constructor(ctx: Context, config: WebRuntimeConfig = {}) {
    super(ctx, 'web')
    this._config = config
  }

  /**
   * 登记一个搜索 provider。
   *
   * @param provider - 要登记的 provider。
   * @returns 撤销登记的函数。
   * @throws {WebError} id 重复时抛出。
   */
  registerSearchProvider(provider: WebSearchProvider): () => void {
    if (this._search.has(provider.id)) throw new WebError('WEB_PROVIDER_DUPLICATE', `search provider "${provider.id}" is already registered`)
    return this.ctx.effect(() => {
      this._search.set(provider.id, provider)
      return () => { this._search.delete(provider.id) }
    }, `ctx.web.registerSearchProvider(${provider.id})`)
  }

  /**
   * 登记一个抓取 provider。
   *
   * @param provider - 要登记的 provider。
   * @returns 撤销登记的函数。
   * @throws {WebError} id 重复时抛出。
   */
  registerFetchProvider(provider: WebFetchProvider): () => void {
    if (this._fetch.has(provider.id)) throw new WebError('WEB_PROVIDER_DUPLICATE', `fetch provider "${provider.id}" is already registered`)
    return this.ctx.effect(() => {
      this._fetch.set(provider.id, provider)
      return () => { this._fetch.delete(provider.id) }
    }, `ctx.web.registerFetchProvider(${provider.id})`)
  }

  /** @returns 当前已登记的全部 provider，按登记顺序。 */
  listProviders(): WebProviderList {
    const info = (provider: { id: string; title?: string }) => ({
      id: provider.id,
      ...provider.title === undefined ? {} : { title: provider.title },
    })
    return {
      search: [...this._search.values()].map(info),
      fetch: [...this._fetch.values()].map(info),
    }
  }

  /**
   * 通过选中的 provider 执行一次搜索，并按 `maxResults` 截断结果。
   *
   * @param request - 查询与可选的结果上限。
   * @param signal - 转发给 provider 的取消信号。
   * @returns 截断后的搜索结果。
   * @throws {WebError} 能力无法运行时抛出。
   */
  async search(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult> {
    const provider = resolveProvider([...this._search.values()], 'search', this._config.searchProvider)
    return capSources(await provider.search(request, signal), request.maxResults)
  }

  /**
   * 通过选中的 provider 抓取一个 URL。非 2xx 响应是结果而不是抛出。
   *
   * @param request - 要抓取的 URL。
   * @param signal - 转发给 provider 的取消信号。
   * @returns 抓取结果。
   * @throws {WebError} 能力无法运行时抛出。
   */
  async fetch(request: WebFetchRequest, signal?: AbortSignal): Promise<WebFetchResult> {
    const provider = resolveProvider([...this._fetch.values()], 'fetch', this._config.fetchProvider)
    return provider.fetch(request, signal)
  }

  /** @returns 搜索能力当前是否可用。 */
  searchReady(): boolean {
    return [...this._search.values()].some(provider => provider.available())
  }

  /** @returns 抓取能力当前是否可用。 */
  fetchReady(): boolean {
    return [...this._fetch.values()].some(provider => provider.available())
  }
}

export default WebRuntime
