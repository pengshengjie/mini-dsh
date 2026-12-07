/**
 * 命令行与启动选项：启动器把参数交给树，树里的应用插件从这里读。
 *
 * @module mini-dsh/boot/cmdline
 */

import { resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { expandHome } from '@/packages/util/env/src/index.ts'
import { HarnessError } from '@/packages/util/error/src/index.ts'
import { launchEnvironmentOf, type LaunchEnvironmentSnapshot } from '@/packages/util/launch-environment/src/index.ts'

/** 启动器交给树的启动选项；每个随部署变化的取值只在这里解析一次。 */
export interface LaunchOptions {
  /** agent 看到并执行命令的工作目录。 */
  cwd: string
  /** 注册到 `ctx.llm` 上的适配器键。 */
  provider: string
  /** 每次请求都携带的模型标识。 */
  model: string
  /** API 根地址。 */
  baseUrl: string
  /** provider 凭据。 */
  apiKey: string
  /** 单次回复的长度上限。 */
  maxTokens: number
  /** 采样温度。 */
  temperature: number
  /** 单轮允许的最大模型步数。 */
  maxSteps: number
  /** 单个目标最多自动续跑多少轮。 */
  goalMaxRounds: number
  /** 存放 `<session>.jsonl` 的目录。 */
  sessionDir: string
  /** 是否把会话事件写到磁盘。 */
  persist: boolean
  /** 要重新打开的会话 id。 */
  resume: string | undefined
  /** 继续最近的那个会话。 */
  continue: boolean
  /** 一次性输入；缺省时由应用决定交互方式。 */
  input: string | undefined
  /** 启动宿主 HTTP 服务时的端口；`undefined` 表示不启动。 */
  port: number | undefined
  /** 插件目录。 */
  pluginsDir: string
  /** 后台任务输出目录。 */
  jobsDir: string
  /** 技能根目录。 */
  skillRoots: string[]
  /** MCP 服务器配置文件。 */
  mcpConfigPath: string
  /** 设置文件路径。 */
  settingsPath: string
  /** 定时任务文件路径。 */
  schedulePath: string
  /** 覆盖出厂默认设置。 */
  settings: {
    provider: string
    model: string
    workingDirectory: string
    maxSteps: number
    temperature: number
    maxTokens: number
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 本次运行的启动选项。 */
    launchOptions: LaunchOptions
    /** 本次调用的内层参数，原样保留。 */
    cmdlineArgs: readonly string[]
  }
}

/**
 * 读取一个数值选项，拒绝低于下限的值。
 *
 * @param raw - 选项的原始字符串。
 * @param fallback - 缺省值。
 * @param label - 失败信息里的选项名。
 * @param minimum - 允许的最小值。
 * @returns 解析出的数值。
 * @throws {HarnessError} 格式错误或低于下限时抛出。
 */
function numberOption(raw: string | undefined, fallback: number, label: string, minimum: number): number {
  if (raw === undefined || raw === '') return fallback
  const parsed = Number(raw)
  if (!Number.isFinite(parsed) || parsed < minimum) {
    throw new HarnessError('BAD_OPTION', `--${label} expects a number >= ${minimum}, received "${raw}"`)
  }
  return parsed
}

/**
 * 从内层参数与环境解析启动选项。优先级：显式参数 > 环境变量 > 内置默认值。
 *
 * @param args - 应用的参数，不含启动器自己的标志。
 * @param environment - 本次运行的环境快照。
 * @param home - Harness 家目录。
 * @param cwd - 进程工作目录。
 * @returns 解析后的启动选项。
 * @throws {HarnessError} 没有凭据或数值格式错误时抛出。
 */
export function resolveLaunchOptions(
  args: readonly string[],
  environment: LaunchEnvironmentSnapshot,
  home: string,
  cwd: string = process.cwd(),
): LaunchOptions {
  const values = new Map<string, string>()
  const flags = new Set<string>()
  const positionals: string[] = []
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index]!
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
    const next = args[index + 1]
    if (next !== undefined && !next.startsWith('-')) {
      values.set(trimmed, next)
      index += 1
      continue
    }
    flags.add(trimmed)
  }

  const value = (name: string) => values.get(name)
  const env = (name: string) => environment.get(name)?.value

  const apiKey = value('api-key') ?? env('DEEPSEEK_API_KEY')
  if (apiKey === undefined || apiKey === '') {
    throw new HarnessError(
      'MISSING_API_KEY',
      'no API key found: set DEEPSEEK_API_KEY, add it to .env, or pass --api-key',
    )
  }

  const workdir = resolve(expandHome(value('cwd') ?? cwd))
  return {
    cwd: workdir,
    provider: value('provider') ?? env('MINI_DSH_PROVIDER') ?? 'deepseek',
    model: value('model') ?? env('MINI_DSH_MODEL') ?? 'deepseek-flash',
    baseUrl: (value('base-url') ?? env('DEEPSEEK_BASE_URL') ?? 'https://api.deepseek.com').replace(/\/+$/, ''),
    apiKey,
    maxTokens: numberOption(value('max-tokens') ?? env('MINI_DSH_MAX_TOKENS'), 8192, 'max-tokens', 1),
    temperature: numberOption(value('temperature') ?? env('MINI_DSH_TEMPERATURE'), 0.2, 'temperature', 0),
    maxSteps: numberOption(value('max-steps') ?? env('MINI_DSH_MAX_STEPS'), 32, 'max-steps', 1),
    goalMaxRounds: numberOption(env('MINI_DSH_GOAL_MAX_ROUNDS'), 8, 'goal-max-rounds', 1),
    sessionDir: resolve(expandHome(env('MINI_DSH_SESSION_DIR') ?? `${home}/sessions`)),
    persist: !flags.has('no-persist'),
    resume: value('resume'),
    continue: flags.has('continue'),
    input: value('print') ?? (positionals.length > 0 ? positionals.join(' ') : undefined),
    port: value('port') === undefined ? undefined : numberOption(value('port'), 0, 'port', 0),
    pluginsDir: `${home}/plugins`,
    jobsDir: `${home}/jobs`,
    skillRoots: [`${workdir}/.mini-dsh/skills`, `${home}/skills`],
    mcpConfigPath: `${home}/mcp.json`,
    settingsPath: `${home}/settings.json`,
    schedulePath: `${home}/schedules.json`,
    settings: {
      provider: value('provider') ?? env('MINI_DSH_PROVIDER') ?? 'deepseek',
      model: value('model') ?? env('MINI_DSH_MODEL') ?? 'deepseek-flash',
      workingDirectory: workdir,
      maxSteps: numberOption(value('max-steps') ?? env('MINI_DSH_MAX_STEPS'), 32, 'max-steps', 1),
      temperature: numberOption(value('temperature') ?? env('MINI_DSH_TEMPERATURE'), 0.2, 'temperature', 0),
      maxTokens: numberOption(value('max-tokens') ?? env('MINI_DSH_MAX_TOKENS'), 8192, 'max-tokens', 1),
    },
  }
}

/**
 * 把启动选项与参数发布到上下文里，供每个插件读取。
 *
 * @param ctx - 宿主上下文。
 * @param args - 应用的参数。
 * @param home - Harness 家目录。
 */
export function provideCmdline(ctx: Context, args: readonly string[], home: string): void {
  ctx.provide('cmdlineArgs', Object.freeze([...args]))
  ctx.provide('launchOptions', resolveLaunchOptions(args, launchEnvironmentOf(ctx), home))
}

/** 把 {@link provideCmdline} 挂成插件行，让 bundle 能按名字挂载它。 */
export const name = 'cmdline'

/** 启动器已经发布过 `cmdlineArgs` 与 `launchOptions`，这里只需要注入它们。 */
export const inject = ['cmdlineArgs', 'launchOptions']

/**
 * @param ctx - 所属上下文。
 */
export function apply(ctx: Context): void {
  // 启动器已经发布过这两个值；这个插件行存在的意义，是让后面每个读取
  // `ctx.launchOptions` 的条目都能把它写进自己的 `inject`。
  void ctx
}
