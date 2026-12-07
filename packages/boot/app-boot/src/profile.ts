/**
 * Profile 目录的解析、初始化与加载。
 *
 * 一个 profile 是 `$DSH_HOME/profiles/<name>/` 下的一个目录：`package.json` 的
 * `dsh.profile.bundles` 列出 bundle 层，顺序即应用顺序；`cordis.patch.yml` 是
 * 用户自己的那一层。bundle 层与用户层都是 loader patch 列表，叠在一份空的根配置上。
 *
 * @module mini-dsh/boot/app-boot/profile
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { applyEntryPatches, parseEntryYaml, type PatchOptions } from '@deepseek-ai/cordis-plugin-include'
import type { EntryOptions } from '@deepseek-ai/cordis-plugin-loader'
import { PROFILE_TEMPLATES } from '@/packages/util/official-bundles/src/index.ts'
import { resolveDshHome } from '@/packages/util/home-paths/src/index.ts'

/** profile 目录在 Harness 家目录下的名字。 */
export const PROFILES_DIR = 'profiles'

/** profile 自己的 patch 层文件名。 */
export const PROFILE_PATCH_FILENAME = 'cordis.patch.yml'

/** profile 清单里被读取的字段。 */
export interface ProfileManifest {
  dsh?: { profile?: { bundles?: string[] } }
}

/** profile 的一层已解析 bundle。 */
export interface ProfileLayer {
  /** bundle 包名，即 `dsh.profile.bundles` 里的写法。 */
  packageName: string
  /** 该 bundle 的 patch 列表。 */
  patches: PatchOptions[]
}

/** 一个已加载的 profile。 */
export interface Profile {
  /** profile 名，即目录名。 */
  name: string
  /** profile 目录的绝对路径。 */
  dir: string
  /** 按 `dsh.profile.bundles` 顺序排列的 bundle 层。 */
  layers: ProfileLayer[]
  /** profile 自己的 patch 文件的绝对路径。 */
  patchPath: string
  /** profile 自己的 patch；文件不存在时为空。 */
  patches: PatchOptions[]
}

/** 用户 patch 层的初始内容。 */
const PROFILE_PATCH_TEMPLATE = `# 这个 dsh profile 的用户层，在每个 bundle 层之后应用：
# 一个顶层的 YAML 数组，元素是 loader patch 条目。
[]
`

/**
 * 解析 profile 目录。
 *
 * @param name - profile 名（`dsh --profile <name>`）。
 * @param home - Harness 家目录；默认 {@link resolveDshHome}。
 * @returns profile 目录的绝对路径（可能还不存在）。
 * @throws 名字为空、含路径分隔符或保留名时抛出。
 */
export function resolveProfileDir(name: string, home: string = resolveDshHome()): string {
  if (name === '' || name.includes('/') || name.includes('\\') || name === '.' || name === '..' || name === 'node_modules') {
    throw new Error(`dsh: invalid profile name ${JSON.stringify(name)}`)
  }
  return join(home, PROFILES_DIR, name)
}

/**
 * 初始化一个 profile 目录：清单与空的用户 patch 层。已存在的文件不会被改动。
 *
 * @param dir - 来自 {@link resolveProfileDir} 的目录。
 * @param bundles - 初始的 bundle 层列表。
 */
export function initProfile(dir: string, bundles: readonly string[]): void {
  mkdirSync(dir, { recursive: true })
  const manifestPath = join(dir, 'package.json')
  if (!existsSync(manifestPath)) {
    const manifest = {
      name: `dsh-profile-${basename(dir)}`,
      private: true,
      dependencies: {},
      dsh: { profile: { bundles: [...bundles] } },
    }
    writeFileSync(manifestPath, `${JSON.stringify(manifest, undefined, 2)}\n`)
  }
  const patchPath = join(dir, PROFILE_PATCH_FILENAME)
  if (!existsSync(patchPath)) writeFileSync(patchPath, PROFILE_PATCH_TEMPLATE)
}

/**
 * 读取一个 patch 文件。
 *
 * @param file - patch 文件的绝对路径。
 * @returns 解析出的 patch 列表；文件不存在时返回 `undefined`。
 * @throws 文件内容不是 patch 列表时抛出。
 */
export function loadOptionalPatches(file: string): PatchOptions[] | undefined {
  if (!existsSync(file)) return undefined
  const parsed = parseEntryYaml(readFileSync(file, 'utf8'))
  if (parsed === undefined) return []
  if (!Array.isArray(parsed)) throw new Error(`dsh: ${file} is not a patch list`)
  return parsed as PatchOptions[]
}

/**
 * 读取 profile 清单。
 *
 * @param dir - profile 目录。
 * @returns 清单内容。
 */
export function readProfileManifest(dir: string): ProfileManifest {
  return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as ProfileManifest
}

/**
 * 加载一个已存在的 profile 目录。
 *
 * @param dir - profile 目录。
 * @param installAnchor - 安装的 `package.json` 绝对路径；bundle 从这里解析。
 * @param options - `userLayer: false` 跳过读取 `cordis.patch.yml`。
 * @returns 已加载的 profile。
 */
export function loadProfileDirectory(
  dir: string,
  installAnchor: string,
  options: { userLayer?: boolean } = {},
): Profile {
  const manifest = readProfileManifest(dir)
  const bundles = manifest.dsh?.profile?.bundles ?? []
  const layers = bundles.map((packageName): ProfileLayer => ({
    packageName,
    patches: readBundlePatches(join(dirname(installAnchor), 'packages', 'bundle', bundleDirOf(packageName))),
  }))
  const patchPath = join(dir, PROFILE_PATCH_FILENAME)
  return {
    name: basename(dir),
    dir,
    layers,
    patchPath,
    patches: options.userLayer === false ? [] : loadOptionalPatches(patchPath) ?? [],
  }
}

/**
 * 读取一个 bundle 目录的 patch 层，并把其中相对的插件名解析成绝对文件 URL。
 *
 * Loader 从 profile 目录解析裸包名与相对路径，而本仓库只有一个根
 * `package.json`；把名字换成绝对文件 URL，条目就能直接 `import()`。
 *
 * @param bundleDir - bundle 目录的绝对路径。
 * @returns 解析后的 patch 列表。
 */
function readBundlePatches(bundleDir: string): PatchOptions[] {
  const patches = loadOptionalPatches(join(bundleDir, PROFILE_PATCH_FILENAME)) ?? []
  return structuredClone(patches).map((patch) => {
    for (const entry of [patch, ...(patch.insert ?? [])]) {
      if (typeof entry.name !== 'string' || !entry.name.startsWith('.')) continue
      entry.name = pathToFileURL(resolve(bundleDir, entry.name)).href
    }
    return patch
  })
}

/**
 * 把 bundle 包名映射到 `packages/bundle/` 下的目录名。
 *
 * @param packageName - bundle 包名。
 * @returns 目录名。
 */
function bundleDirOf(packageName: string): string {
  return packageName.replace(/^@deepseek-ai\/dsh-/, '')
}

/**
 * 加载一个 profile；目录不存在时用同名模板初始化它。
 *
 * @param binName - 抛出错误时的诊断前缀。
 * @param name - profile 名。
 * @param installAnchor - 安装的 `package.json` 绝对路径。
 * @param home - Harness 家目录；默认 {@link resolveDshHome}。
 * @param options - `userLayer: false` 跳过读取用户层。
 * @returns 已加载的 profile。
 * @throws 名字没有模板且目录不存在时抛出。
 */
export function loadProfile(
  binName: string,
  name: string,
  installAnchor: string,
  home: string = resolveDshHome(),
  options: { userLayer?: boolean } = {},
): Profile {
  const dir = resolveProfileDir(name, home)
  if (!existsSync(join(dir, 'package.json'))) {
    const template = PROFILE_TEMPLATES[name]
    if (template === undefined) {
      throw new Error(
        `${binName}: profile ${JSON.stringify(name)} does not exist; create it with 'dsh plugin --profile ${name} add <package>'`,
      )
    }
    initProfile(dir, template.bundles)
  }
  return loadProfileDirectory(dir, installAnchor, options)
}

/**
 * 把若干 patch 层叠成最终的条目列表。
 *
 * @param layers - 按应用顺序排列的 patch 列表。
 * @param warn - 接收被跳过的 patch 诊断；默认静默。
 * @returns 组合后的条目列表。
 */
export function composeEntries(
  layers: readonly PatchOptions[][],
  warn: (message: string) => void = () => {},
): EntryOptions[] {
  return applyEntryPatches([], structuredClone(layers.flat()), (message: string, ...args: unknown[]) => {
    let index = 0
    warn(message.replace(/%C/g, () => JSON.stringify(args[index++])))
  }).data
}
