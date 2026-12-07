/**
 * `dsh` 命令行的参数解析。
 *
 * 启动器只解析它自己拥有的部分——启动哪个 profile、额外叠哪些 patch 覆盖、
 * 以及配置导出——然后把**它自己标志之后的所有参数**原样交给启动后的树，
 * 由注入的应用插件解析自己的参数族并打印自己的 `--help`。
 *
 * 因此启动器标志必须写在前面：解析器不认识的第一个记号就开始内层参数，
 * 所以 `dsh --profile web --resume abc` 用 `--resume abc` 启动 web profile，
 * 而 `dsh --profile web -h` 打印的是 Web 应用自己的帮助。
 *
 * `dsh <name>` 是 `dsh --profile <name>` 的简写。
 *
 * @module mini-dsh/cli/args
 */

/** 启动一个具名 profile，并把内层参数交给它。 */
export interface ProfileInvocation {
  mode: 'profile'
  profile: string
  /** 启动前替换该 profile 的模板名。 */
  fromDefaultProfile?: string | undefined
  /** 在 profile 自己的层之后应用的额外 patch 覆盖，按 argv 顺序。 */
  patches: string[]
  /** 启动器标志之后的所有参数，原样保留。 */
  args: string[]
}

/** 打印组合后的 profile 树，不启动就退出。 */
export interface DumpConfigInvocation {
  mode: 'dump-config'
  profile: string
  fromDefaultProfile?: string | undefined
  /** 省略 profile 的用户层与 `--patch` 覆盖，只打印 bundle 层。 */
  defaultOnly: boolean
  patches: string[]
}

/** 已经打印过帮助、版本或用法诊断；调用方设置退出码后返回。 */
export interface ExitInvocation {
  mode: 'exit'
  exitCode: number
}

/** 解析后的 `dsh` 调用。 */
export type DshInvocation = ProfileInvocation | DumpConfigInvocation | ExitInvocation

/** 启动器自己的帮助文本；每个应用打印自己的。 */
const HELP = `dsh — a minimal Cordis agent harness

Usage
  dsh [launcher flags] [profile] [app arguments]

Launcher flags
  --profile <name>               profile to boot (default: tui)
  --from-default-profile <name>  recreate the profile from a shipped template, then boot it
  --patch <file>                 extra patch overlay; repeatable
  --dump-config                  print the composed profile tree and exit
  --dump-default-config          print the bundle layers only and exit
  --version                      print the version and exit
  --help                         print this text

Examples
  dsh web                                   boot the web profile
  dsh web --port 62620                      arguments after the launcher flags reach the app
  dsh --profile headless "run the tests"    answer one task, print the result, and exit
  dsh --profile tui --resume <session>      reopen a session in the terminal
  dsh web --patch ./extra.yml               boot with one extra overlay
`

/**
 * 解析 `dsh` 命令行。
 *
 * @param argv - 不含可执行文件与脚本路径的参数。
 * @param version - `--version` 打印的版本号。
 * @returns 解析后的调用；需要直接退出时为 `exit`。
 */
export function parseDshArgs(argv: readonly string[], version: string): DshInvocation {
  let profile: string | undefined
  let fromDefaultProfile: string | undefined
  const patches: string[] = []
  let dumpConfig = false
  let dumpDefaultConfig = false

  const dump = (args: string[]): DshInvocation => (dumpConfig || dumpDefaultConfig
    ? { mode: 'dump-config', profile: profile ?? 'tui', ...(fromDefaultProfile === undefined ? {} : { fromDefaultProfile }), defaultOnly: dumpDefaultConfig, patches }
    : { mode: 'profile', profile: profile ?? 'tui', ...(fromDefaultProfile === undefined ? {} : { fromDefaultProfile }), patches, args })

  for (let position = 0; position < argv.length; position += 1) {
    const arg = argv[position]!
    const next = (): string | undefined => {
      const value = argv[position + 1]
      position += 1
      return value
    }
    if (arg === '--help' || arg === '-h') {
      process.stdout.write(HELP)
      return { mode: 'exit', exitCode: 0 }
    }
    if (arg === '--version' || arg === '-v') {
      process.stdout.write(`${version}\n`)
      return { mode: 'exit', exitCode: 0 }
    }
    if (arg === '--profile' || arg.startsWith('--profile=')) {
      const value = arg === '--profile' ? next() : arg.slice('--profile='.length)
      if (profile !== undefined) {
        process.stderr.write('dsh: select a profile only once\n')
        return { mode: 'exit', exitCode: 1 }
      }
      if (value === undefined || value === '' || value.startsWith('-')) {
        process.stderr.write('dsh: --profile needs a name\n')
        return { mode: 'exit', exitCode: 1 }
      }
      profile = value
      continue
    }
    if (arg === '--from-default-profile' || arg.startsWith('--from-default-profile=')) {
      fromDefaultProfile = arg === '--from-default-profile' ? next() : arg.slice('--from-default-profile='.length)
      continue
    }
    if (arg === '--patch' || arg.startsWith('--patch=')) {
      const value = arg === '--patch' ? next() : arg.slice('--patch='.length)
      if (value === undefined) {
        process.stderr.write('dsh: --patch needs a file\n')
        return { mode: 'exit', exitCode: 1 }
      }
      patches.push(value)
      continue
    }
    if (arg === '--dump-config') {
      dumpConfig = true
      continue
    }
    if (arg === '--dump-default-config') {
      dumpDefaultConfig = true
      continue
    }
    // 第一个不认识的记号开始内层参数；一个不带 `-` 的首记号是 profile 简写。
    if (profile === undefined && !arg.startsWith('-')) {
      profile = arg
      continue
    }
    return dump([...argv.slice(position)])
  }

  return dump([])
}
