/**
 * 启动期配置解析。
 *
 * 每个随部署变化的取值，都从 argv 与环境解析一次，得到一个显式的 {@link MiniConfig}。
 * 下游不再读 `process.env`，也不改全局状态。
 *
 * @module mini-dsh/util/config
 */

import { join, resolve } from 'node:path'
import { HarnessError } from '@/packages/util/error/src/index.ts'
import { expandHome, homePath, parseArgs, type ParsedArgs } from '@/packages/util/env/src/index.ts'

/** 完全解析后的运行时配置。 */
export interface MiniConfig {
  /** agent 看到并执行命令的工作目录。 */
  cwd: string
  /** 注册到 `ctx.llm` 上的适配器键，例如 `deepseek`。 */
  provider: string
  /** 每次请求都携带的模型标识。 */
  model: string
  /** API 根地址；适配器会拼上 `/chat/completions`。 */
  baseUrl: string
  /** provider 凭据。 */
  apiKey: string
  /** 单次回复的长度上限。 */
  maxTokens: number
  /** 采样温度。 */
  temperature: number
  /** 循环停止之前，单轮允许的最大模型步数。 */
  maxSteps: number
  /** 存放 `<session>.jsonl` 文件的目录。 */
  sessionDir: string
  /** 是否把会话事件写到磁盘。 */
  persist: boolean
  /** 一次性输入；缺省时启动交互式 REPL。 */
  input: string | undefined
  /** 要重新打开的会话 id。 */
  resume: string | undefined
  /** 继续 `sessionDir` 里最近的那个会话。 */
  continue: boolean
  /** 启动宿主 HTTP 服务时的端口；`undefined` 表示不启动。 */
  port: number | undefined
  /** 只跑宿主服务，不开终端 REPL。 */
  serve: boolean
  /** 单个目标最多自动续跑多少轮。 */
  goalMaxRounds: number
}

/** 配置查找的结果，附带解析好的 argv 供后置消费者使用。 */
export interface ResolvedConfig {
  /** 解析后的配置。 */
  config: MiniConfig
  /** 解析好的 argv，留作诊断用。 */
  args: ParsedArgs
}

/**
 * 读取一个数值选项，拒绝低于下限的值。
 *
 * @param raw - 选项被给出时的原始字符串。
 * @param fallback - 缺省时使用的值。
 * @param label - 出现在失败信息里的选项名。
 * @param minimum - 允许的最小值；计数类选项用 1，温度用 0。
 * @returns 解析出的数值。
 */
function numberOption(raw: string | undefined, fallback: number, label: string, minimum: number): number {
  if (raw === undefined) return fallback
  const parsed = Number(raw)
  if (!Number.isFinite(parsed) || parsed < minimum) {
    throw new HarnessError('BAD_OPTION', `--${label} expects a number >= ${minimum}, received "${raw}"`)
  }
  return parsed
}

/**
 * 从 argv 与环境解析配置。
 *
 * 优先级固定为：显式参数 > 环境变量 > 内置默认值。
 *
 * @param argv - 不含可执行文件与脚本路径的参数。
 * @param env - 环境对象；默认 `process.env`。
 * @returns 解析后的配置与 argv。
 * @throws {HarnessError} 数值格式错误时抛 `BAD_OPTION`；没有凭据时抛 `MISSING_API_KEY`。
 */
export function resolveConfig(argv: string[], env: NodeJS.ProcessEnv = process.env): ResolvedConfig {
  const args = parseArgs(argv)
  const value = (name: string) => args.values.get(name)

  const apiKey = value('api-key') ?? env['DEEPSEEK_API_KEY']
  if (apiKey === undefined || apiKey === '') {
    throw new HarnessError(
      'MISSING_API_KEY',
      'no API key found: set DEEPSEEK_API_KEY, add it to .env, or pass --api-key',
    )
  }

  const config: MiniConfig = {
    cwd: resolve(expandHome(value('cwd') ?? process.cwd())),
    provider: value('provider') ?? env['MINI_DSH_PROVIDER'] ?? 'deepseek',
    model: value('model') ?? env['MINI_DSH_MODEL'] ?? 'deepseek-flash',
    baseUrl: (value('base-url') ?? env['DEEPSEEK_BASE_URL'] ?? 'https://api.deepseek.com').replace(/\/+$/, ''),
    apiKey,
    maxTokens: numberOption(value('max-tokens') ?? env['MINI_DSH_MAX_TOKENS'], 8192, 'max-tokens', 1),
    temperature: numberOption(value('temperature') ?? env['MINI_DSH_TEMPERATURE'], 0.2, 'temperature', 0),
    maxSteps: numberOption(value('max-steps') ?? env['MINI_DSH_MAX_STEPS'], 32, 'max-steps', 1),
    sessionDir: resolve(expandHome(env['MINI_DSH_SESSION_DIR'] ?? join(homePath(env), 'sessions'))),
    persist: !args.flags.has('no-persist'),
    input: value('print'),
    resume: value('resume'),
    continue: args.flags.has('continue'),
    port: value('port') === undefined && !args.flags.has('serve') ? undefined : numberOption(value('port'), 0, 'port', 0),
    serve: args.flags.has('serve'),
    goalMaxRounds: numberOption(env['MINI_DSH_GOAL_MAX_ROUNDS'], 8, 'goal-max-rounds', 1),
  }

  return { config, args }
}

/** `--help` 打印的用法文本。 */
export const USAGE = `mini-dsh — a minimal Cordis agent harness

Usage
  mini-dsh [options]

Options
  --cwd <dir>        working directory for the agent (default: cwd)
  --model <name>     model identifier (default: deepseek-flash)
  --provider <name>  adapter key (default: deepseek)
  --base-url <url>   OpenAI-compatible API root
  --api-key <key>    credential; prefer DEEPSEEK_API_KEY or .env
  --max-steps <n>    maximum model steps per turn (default: 32)
  --max-tokens <n>   completion budget per response (default: 8192)
  --temperature <n>  sampling temperature (default: 0.2)
  --print <text>     run one turn for <text>, print, and exit
  --resume <id>      reopen a persisted session by id
  --continue         reopen the most recent persisted session
  --no-persist       keep the session in memory only
  --port <n>         start the web host on port <n> (0 picks a free port)
  --serve            run the web host only, without the terminal REPL
  --help             print this text

Slash commands (interactive)
  /new        start a fresh session
  /stats      print session counters
  /tools      list registered tools
  /help       print this text
  /exit       leave
`
