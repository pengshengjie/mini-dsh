/**
 * Harness 用户数据根目录的路径助手。
 *
 * @module mini-dsh/util/home-paths
 */

import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

/** 默认 Harness 家目录在操作系统家目录下的名字。 */
export const DSH_HOME_DIR_NAME = '.dsh'

/** 覆盖默认 Harness 家目录的环境变量。 */
export const DSH_HOME_ENV = 'DSH_HOME'

/**
 * 按平台路径规则解析默认 Harness 家目录。
 *
 * @returns 绝对路径。
 */
export function defaultDshHome(): string {
  return join(homedir(), DSH_HOME_DIR_NAME)
}

/**
 * 展开受支持的 `~` 前缀。
 *
 * @param path - 可能以 `~`、`~/` 或 `~\` 开头的路径。
 * @returns 展开后的路径；没有前缀时原样返回。
 */
export function expandHomePath(path: string): string {
  if (path === '~') return homedir()
  if (path.startsWith('~/') || path.startsWith('~\\')) return join(homedir(), path.slice(2))
  return path
}

/**
 * 解析 Harness 家目录。优先级：显式路径 > `$DSH_HOME` > `~/.dsh`。
 *
 * @param configured - 显式指定的家目录，优先级最高。
 * @param env - 要读取的环境对象。
 * @returns 规范化后的绝对路径。
 */
export function resolveDshHome(configured?: string, env: Record<string, string | undefined> = process.env): string {
  const fromEnv = env[DSH_HOME_ENV]
  const selected = configured ?? (fromEnv !== undefined && fromEnv.trim().length > 0 ? fromEnv : defaultDshHome())
  return resolve(expandHomePath(selected))
}

/**
 * 把路径段拼到解析后的 Harness 家目录下，不创建目录。
 *
 * @param segments - 追加到家目录的路径段；空列表返回家目录本身。
 * @returns 规范化后的绝对路径。
 */
export function dshHomePath(...segments: string[]): string {
  return join(resolveDshHome(), ...segments)
}
