/**
 * 启动器持有的 profile 位置与组装输入。
 *
 * @module mini-dsh/boot/app-boot/profile-context
 */

import { join } from 'node:path'
import type { PatchOptions } from '@deepseek-ai/cordis-plugin-include'
import { loadOptionalPatches, PROFILE_PATCH_FILENAME, type Profile } from './profile.ts'

/** 本次运行的 profile 事实。 */
export interface ProfileContext {
  readonly name: string
  readonly dir: string
  readonly patchPath: string
  readonly installAnchor: string
  readonly cwd: string
  readonly home: string
  /** 启动本进程时用到的 bundle 包名。 */
  readonly startedBundles: readonly string[]
  /** 命令行 `--patch` 覆盖文件的绝对路径，按 argv 顺序。 */
  readonly overlayPaths: readonly string[]
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 只有由 dsh 启动的 profile 里才有。 */
    profileContext: ProfileContext
  }
}

/**
 * 读取一个 profile 的全部 patch 层：bundle 层、用户层、家目录用户层、`--patch` 覆盖。
 *
 * @param context - 启动器提供的数据。
 * @param profile - 已加载的 profile。
 * @returns 按应用顺序排列的 patch。
 */
export function readProfilePatches(context: ProfileContext, profile: Profile): PatchOptions[] {
  return structuredClone([
    ...profile.layers.flatMap(layer => layer.patches),
    ...profile.patches,
    ...(loadOptionalPatches(join(context.home, PROFILE_PATCH_FILENAME)) ?? []),
    ...context.overlayPaths.flatMap(path => loadOptionalPatches(path) ?? []),
  ])
}
