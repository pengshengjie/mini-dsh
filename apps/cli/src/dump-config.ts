/**
 * 打印组合后的 profile 树，不启动它。
 *
 * @module mini-dsh/cli/dump-config
 */

import { join, resolve } from 'node:path'
import { stringify } from 'yaml'
import { composeEntries, loadProfile, loadOptionalPatches, PROFILE_PATCH_FILENAME } from '@/packages/boot/app-boot/src/profile.ts'
import { resolveDshHome } from '@/packages/util/home-paths/src/index.ts'
import { INSTALL_ANCHOR } from './profile-boot.ts'

/**
 * 打印一个 profile 组合后的条目列表。
 *
 * @param profile - profile 名。
 * @param defaultOnly - 只打印 bundle 层，省略用户层与 `--patch` 覆盖。
 * @param patchFiles - `--patch` 覆盖文件的路径，按 argv 顺序。
 * @returns 进程退出码。
 */
export function runDumpConfig(profile: string, defaultOnly: boolean, patchFiles: readonly string[]): number {
  const home = resolveDshHome()
  try {
    const loaded = loadProfile('dsh', profile, INSTALL_ANCHOR, home, { userLayer: !defaultOnly })
    const layers = [loaded.layers.flatMap(layer => layer.patches)]
    if (!defaultOnly) {
      layers.push(loaded.patches, loadOptionalPatches(join(home, PROFILE_PATCH_FILENAME)) ?? [])
      layers.push(patchFiles.map(file => loadOptionalPatches(resolve(file)) ?? []))
    }
    const entries = composeEntries(layers, message => process.stderr.write(`dsh: ${message}\n`))
    process.stdout.write(stringify(entries))
    return 0
  } catch (error) {
    process.stderr.write(`dsh: ${error instanceof Error ? error.message : String(error)}\n`)
    return 1
  }
}
