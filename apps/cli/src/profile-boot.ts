/**
 * 每个 `dsh` 界面共用的 profile 启动：解析 profile、叠好它的 patch 层、
 * 把树挂到 profile 的空根配置上。
 *
 * @module mini-dsh/cli/profile-boot
 */

import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import { runProfile, type RunProfileOptions } from '@/packages/boot/app-boot/src/index.ts'
import { resolveDshHome } from '@/packages/util/home-paths/src/index.ts'

/** 诊断前缀。 */
const NAME = 'dsh'

/** 本 dsh 安装的 `package.json` 绝对路径（`apps/cli/src` 与 `apps/cli/lib` 都在它下面两层）。 */
export const INSTALL_ANCHOR = fileURLToPath(new URL('../../../package.json', import.meta.url))

/**
 * 加载一个 profile 并（重）写它的空根配置。
 *
 * @param name - profile 名。
 * @param fromDefaultProfile - 启动前替换该 profile 的模板名。
 * @returns 已加载的 profile。
 */
export function prepareProfile(name: string, fromDefaultProfile?: string) {
  return { name, fromDefaultProfile, home: resolveDshHome() }
}

/**
 * 启动一次 profile 调用。
 *
 * @param options - 环境快照、profile 名、覆盖文件，以及启动后应用自己的参数。
 * @returns 落定后的根上下文。
 */
export async function bootProfile(options: Omit<RunProfileOptions, 'installAnchor' | 'cwd' | 'home'>): Promise<Context> {
  return runProfile({
    ...options,
    installAnchor: INSTALL_ANCHOR,
    cwd: process.cwd(),
    home: resolveDshHome(),
  })
}

/** 诊断用的 profile 根配置路径。 */
export function profileRootPath(profile: string): string {
  return join(resolveDshHome(), 'profiles', profile, 'cordis.yml')
}

export { NAME }
