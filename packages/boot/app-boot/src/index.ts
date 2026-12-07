/**
 * Profile 启动：Loader + Include 挂载插件树，以及宿主组装。
 *
 * 整棵树由 patch 层叠成：每个 bundle 的 `cordis.patch.yml`、profile 自己的
 * 用户层、家目录用户层、`--patch` 覆盖，按顺序叠在一份空的根配置上。
 *
 * @module mini-dsh/boot/app-boot
 */

import { writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include, { type PatchOptions } from '@deepseek-ai/cordis-plugin-include'
import { resolveDshHome } from '@/packages/util/home-paths/src/index.ts'
import { DSH_LAUNCH_ENVIRONMENT_KEY, type LaunchEnvironmentSnapshot } from '@/packages/util/launch-environment/src/index.ts'
import { provideCmdline } from '@/packages/boot/cmdline/src/index.ts'
import { errorMessage } from '@/packages/util/error/src/index.ts'
import { loadProfile, PROFILE_PATCH_FILENAME, type Profile } from './profile.ts'
import { readProfilePatches, type ProfileContext } from './profile-context.ts'

export { PROFILES_DIR, PROFILE_PATCH_FILENAME, initProfile, loadProfile, composeEntries, type Profile } from './profile.ts'
export { readProfilePatches, type ProfileContext } from './profile-context.ts'

/** 启动失败：某个必须挂载的条目没活下来。 */
export class StartupError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'StartupError'
  }
}

/**
 * 在 `absoluteConfigPath` 上启动 Loader，等整棵树落定。
 *
 * @param binName - 加载失败错误里的诊断前缀。
 * @param absoluteConfigPath - 要 include 的根配置，必须是绝对路径。
 * @param patches - 叠在根配置上的 patch 层。
 * @param prepare - Loader 装好之后、任何配置条目挂载之前的宿主准备。
 * @returns 整棵树落定后的根上下文。
 * @throws {StartupError} 树没能挂起来时抛出。
 */
export async function boot(
  binName: string,
  absoluteConfigPath: string,
  patches: readonly PatchOptions[] = [],
  prepare?: (ctx: Context) => Promise<void> | void,
): Promise<Context> {
  const ctx = new Context()
  try {
    ctx.baseUrl = pathToFileURL(dirname(absoluteConfigPath)).href + '/'
    await ctx.plugin(Loader)
    await prepare?.(ctx)
    ctx.loader.builtins.include = Include
    await ctx.loader.create({
      name: 'cordis:include',
      config: {
        path: pathToFileURL(absoluteConfigPath).href,
        ...patches.length > 0 ? { patches: structuredClone([...patches]) } : {},
      },
    } as Omit<Parameters<typeof ctx.loader.create>[0], 'id'>)
    await ctx.loader.await()
    // A plugin whose own startup threw leaves a failed fiber behind; the Loader
    // settles without rejecting, so surface it here or the app silently does nothing.
    // `FiberState` is a const enum (FAILED === 3) and cannot be imported across modules.
    const FAILED = 3
    const failed: string[] = []
    for (const entry of ctx.loader.entries()) {
      if (entry.fiber?.state !== FAILED) continue
      try {
        await entry.fiber.await()
      } catch (error) {
        failed.push(`${entry.options.id}: ${errorMessage(error)}`)
      }
    }
    if (failed.length > 0) {
      throw new Error(`${binName}: ${failed.length} plugin(s) failed to start:\n  ${failed.join('\n  ')}`)
    }
    return ctx
  } catch (cause) {
    await ctx.fiber.dispose()
    throw new StartupError(`${binName}: plugin tree failed to load: ${cause instanceof Error ? cause.message : String(cause)}`, { cause })
  }
}

/** {@link runProfile} 的选项。 */
export interface RunProfileOptions {
  /** 本次运行冻结的环境快照。 */
  environment: LaunchEnvironmentSnapshot
  /** 要启动的 profile 名。 */
  profile: string
  /** 启动前替换该 profile 的模板名。 */
  fromDefaultProfile?: string | undefined
  /** `--patch` 覆盖文件的路径，按 argv 顺序。 */
  patchFiles: readonly string[]
  /** 交给启动后应用自己的参数。 */
  args: readonly string[]
  /** 安装的 `package.json` 绝对路径。 */
  installAnchor: string
  /** profile 根配置的目录；缺省为 profile 目录。 */
  cwd: string
  /** Harness 家目录；缺省为 {@link resolveDshHome}。 */
  home?: string
}

/** 每个 profile 的根配置：一份空的条目列表，整棵树都由 patch 叠出来。 */
const PROFILE_ROOT_CONFIG = `# dsh profile root — an empty entry list. The tree is composed as patches.
[]
`

/** 根配置在 profile 目录里的文件名。 */
export const PROFILE_ROOT_FILENAME = 'cordis.yml'

/**
 * 加载 profile 并把它的根配置重写成空列表。
 *
 * @param name - profile 名。
 * @param installAnchor - 安装的 `package.json` 绝对路径。
 * @param home - Harness 家目录。
 * @returns 已加载的 profile。
 */
export function prepareProfile(name: string, installAnchor: string, home: string): Profile {
  const profile = loadProfile('dsh', name, installAnchor, home)
  writeFileSync(join(profile.dir, PROFILE_ROOT_FILENAME), PROFILE_ROOT_CONFIG)
  return profile
}

/**
 * 启动一次 profile 调用。
 *
 * @param options - 环境快照、profile 名、覆盖文件，以及应用自己的参数。
 * @returns 落定后的根上下文。
 */
export async function runProfile(options: RunProfileOptions): Promise<Context> {
  const home = options.home ?? resolveDshHome()
  const profile = prepareProfile(options.profile, options.installAnchor, home)
  const profileContext: ProfileContext = {
    name: options.profile,
    dir: profile.dir,
    patchPath: profile.patchPath,
    installAnchor: options.installAnchor,
    cwd: options.cwd,
    home,
    startedBundles: profile.layers.map(layer => layer.packageName),
    overlayPaths: options.patchFiles.map(file => resolve(file)),
  }
  return boot('dsh', join(profile.dir, PROFILE_ROOT_FILENAME), readProfilePatches(profileContext, profile), (ctx) => {
    ctx.provide('profileContext', profileContext)
    ctx.provide(DSH_LAUNCH_ENVIRONMENT_KEY, options.environment)
    provideCmdline(ctx, options.args, home)
  })
}
