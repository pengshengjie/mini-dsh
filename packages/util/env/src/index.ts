/**
 * 进程环境相关的助手：`.env` 加载、家目录路径，以及 argv 解析。
 *
 * @module mini-dsh/util/env
 */

import { readFileSync, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parseEnv } from 'node:util'

/** 解析后的命令行选项；取值保持原始字符串，默认值由配置解析负责。 */
export interface ParsedArgs {
  /** `--flag value` 或 `--flag=value` 取到的值，键不带短横线。 */
  values: Map<string, string>
  /** 不带取值的开关。 */
  flags: Set<string>
  /** 选项解析之后剩余的位置参数。 */
  positionals: string[]
}

/**
 * 把 argv 解析成开关、带值选项与位置参数。
 *
 * @param argv - 不含可执行文件与脚本路径的参数。
 * @returns 解析后的参数集合。
 */
export function parseArgs(argv: string[]): ParsedArgs {
  const values = new Map<string, string>()
  const flags = new Set<string>()
  const positionals: string[] = []

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]!
    if (!token.startsWith('-') || token === '-' || token === '--') {
      positionals.push(token)
      continue
    }
    const trimmed = token.replace(/^--?/, '')
    const eq = trimmed.indexOf('=')
    if (eq >= 0) {
      values.set(trimmed.slice(0, eq), trimmed.slice(eq + 1))
      continue
    }
    const next = argv[index + 1]
    if (next !== undefined && !next.startsWith('-')) {
      values.set(trimmed, next)
      index += 1
      continue
    }
    flags.add(trimmed)
  }

  return { values, flags, positionals }
}

/**
 * 把开头的 `~` 展开成当前用户的家目录。
 *
 * @param path - 可能以 `~` 开头的路径。
 * @returns 绝对路径。
 */
export function expandHome(path: string): string {
  if (path === '~') return homedir()
  if (path.startsWith('~/') || path.startsWith('~\\')) return join(homedir(), path.slice(2))
  return path
}

/**
 * 把 dotenv 文件里的 `KEY=VALUE` 读进一个环境对象。
 *
 * 已存在的键优先，因此真实环境变量总是压过文件里的值。
 * 文件不存在时直接忽略：没有 `.env` 的项目不算出错。
 *
 * @param file - dotenv 文件路径。
 * @param env - 要填充的环境对象；默认 `process.env`。
 * @returns 实际写入的键名。
 */
export function loadDotEnv(file: string, env: NodeJS.ProcessEnv = process.env): string[] {
  if (!existsSync(file)) return []

  const parsed = parseEnv(readFileSync(file, 'utf8'))
  const applied: string[] = []
  for (const [key, value] of Object.entries(parsed)) {
    if (env[key] !== undefined) continue
    env[key] = value
    applied.push(key)
  }

  return applied
}

/**
 * 解析 Harness 家目录，用于存放会话与本地状态。
 *
 * @param env - 要读取的环境对象。
 * @returns 家目录路径。
 */
export function homePath(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env['MINI_DSH_HOME']
  return configured ? expandHome(configured) : join(homedir(), '.mini-dsh')
}
