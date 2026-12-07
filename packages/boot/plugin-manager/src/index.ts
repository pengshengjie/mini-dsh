/**
 * 插件管理：发现本地插件、按需加载到当前上下文、随时卸载。
 *
 * 插件是宿主侧（Node）的 ESM 模块，目录里用 `package.json` 的
 * `miniDsh.host` 指向入口；加载就是 `import()` 之后 `ctx.plugin()`，
 * 卸载靠 dispose 该插件对应的 fiber。对应 DSH 的 `packages/boot/plugin-manager`。
 *
 * @module mini-dsh/boot/plugin-manager
 */

import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Service, type Context } from '@deepseek-ai/cordis'
import type { Fiber } from '@deepseek-ai/cordis'
import { HarnessError, errorMessage } from '@/packages/util/error/src/index.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 本地插件管理。 */
    pluginManager: PluginManagerService
  }
}

/** 插件 `package.json` 里被读取的字段。 */
export interface PluginManifest {
  /** 包名，作为插件 id。 */
  name: string
  /** 版本。 */
  version?: string
  /** 描述。 */
  description?: string
  /** mini-dsh 的扩展声明。 */
  miniDsh?: {
    /** 宿主侧入口，相对包目录。 */
    host?: string
  }
}

/** 插件视图。 */
export interface PluginView {
  /** 插件 id。 */
  name: string
  /** 版本。 */
  version: string
  /** 描述。 */
  description: string
  /** 是否已加载。 */
  enabled: boolean
  /** 最近一次加载失败的原因。 */
  error?: string
}

/** 配置。 */
export interface Config {
  /** 插件目录，每个子目录一个插件。 */
  directory: string
}

/**
 * 本地插件管理服务。
 */
export class PluginManagerService extends Service {
  private readonly _config: Config
  private readonly _manifests = new Map<string, { manifest: PluginManifest; directory: string }>()
  private readonly _fibers = new Map<string, Fiber>()
  private readonly _errors = new Map<string, string>()

  /**
   * @param ctx - 所属上下文；服务把自己注册为 `pluginManager`。
   * @param config - 插件目录。
   */
  constructor(ctx: Context, config: Config) {
    super(ctx, 'pluginManager')
    this._config = config
  }

  /** 服务就绪后扫描一次插件目录。 */
  async [Service.init](): Promise<void> {
    await this.discover()
  }

  /**
   * 扫描插件目录，刷新清单缓存。
   *
   * @returns 当前全部插件视图。
   */
  async discover(): Promise<PluginView[]> {
    const entries = await readdir(this._config.directory).catch(() => [] as string[])
    this._manifests.clear()

    for (const entry of entries) {
      const directory = join(this._config.directory, entry)
      const text = await readFile(join(directory, 'package.json'), 'utf8').catch(() => '')
      if (!text) continue
      try {
        const manifest = JSON.parse(text) as PluginManifest
        if (typeof manifest.name !== 'string' || !manifest.name) continue
        this._manifests.set(manifest.name, { manifest, directory })
      } catch {
        // 清单坏了就当没有这个插件：管理页不需要为它报错。
      }
    }

    return this.list()
  }

  /** @returns 当前全部插件视图。 */
  list(): PluginView[] {
    return [...this._manifests.values()].map(({ manifest }) => ({
      name: manifest.name,
      version: manifest.version ?? '0.0.0',
      description: manifest.description ?? '',
      enabled: this._fibers.has(manifest.name),
      ...(this._errors.get(manifest.name) === undefined ? {} : { error: this._errors.get(manifest.name)! }),
    }))
  }

  /**
   * 加载一个插件。
   *
   * @param name - 插件 id。
   * @returns 加载后的视图。
   * @throws {HarnessError} `NO_PLUGIN` 当 id 不存在，`PLUGIN_LOAD_FAILED` 当入口加载失败。
   */
  async enable(name: string): Promise<PluginView> {
    const entry = this._manifests.get(name)
    if (!entry) throw new HarnessError('NO_PLUGIN', `no plugin named "${name}"`)
    if (this._fibers.has(name)) return this._view(name)

    const host = entry.manifest.miniDsh?.host
    if (!host) throw new HarnessError('PLUGIN_LOAD_FAILED', `plugin "${name}" has no miniDsh.host entry`)

    try {
      const url = pathToFileURL(join(entry.directory, host)).href
      const module = (await import(url)) as { default?: unknown }
      const plugin = (module.default ?? module) as Parameters<Context['plugin']>[0]
      const fiber = this.ctx.plugin(plugin)
      await fiber
      this._fibers.set(name, fiber)
      this._errors.delete(name)
      return this._view(name)
    } catch (error) {
      this._errors.set(name, errorMessage(error))
      throw new HarnessError('PLUGIN_LOAD_FAILED', `cannot load plugin "${name}": ${errorMessage(error)}`, {
        cause: error,
      })
    }
  }

  /**
   * 卸载一个插件。
   *
   * @param name - 插件 id。
   * @returns 卸载后的视图。
   * @throws {HarnessError} `NO_PLUGIN` 当 id 不存在。
   */
  async disable(name: string): Promise<PluginView> {
    if (!this._manifests.has(name)) throw new HarnessError('NO_PLUGIN', `no plugin named "${name}"`)
    const fiber = this._fibers.get(name)
    if (fiber) {
      await fiber.dispose()
      this._fibers.delete(name)
    }
    return this._view(name)
  }

  /**
   * 取单个插件视图。
   *
   * @param name - 插件 id。
   * @returns 视图。
   */
  private _view(name: string): PluginView {
    const view = this.list().find((plugin) => plugin.name === name)
    if (!view) throw new HarnessError('NO_PLUGIN', `no plugin named "${name}"`)
    return view
  }
}

export default PluginManagerService
