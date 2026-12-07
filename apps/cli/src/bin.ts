#!/usr/bin/env node
/**
 * `dsh` 的命令行入口。
 *
 * @module mini-dsh/bin
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createLaunchEnvironmentSnapshot } from '@/packages/util/launch-environment/src/index.ts'
import { loadDotEnv } from '@/packages/util/env/src/index.ts'
import { resolveDshHome } from '@/packages/util/home-paths/src/index.ts'
import { parseDshArgs } from './args.ts'
import { bootProfile } from './profile-boot.ts'

/**
 * 运行公开的 dsh 命令行界面。
 *
 * @param argv - 不含可执行文件与脚本路径的参数。
 * @returns 进程退出码。
 */
export async function runCli(argv: string[] = process.argv.slice(2)): Promise<number> {
  const version = (JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')) as { version: string }).version
  const invocation = parseDshArgs(argv, version)

  if (invocation.mode === 'exit') return invocation.exitCode

  if (invocation.mode === 'dump-config') {
    const { runDumpConfig } = await import('./dump-config.ts')
    return runDumpConfig(invocation.profile, invocation.defaultOnly, invocation.patches)
  }

  const home = resolveDshHome()
  const projectEnv = join(process.cwd(), '.env')
  loadDotEnv(projectEnv)
  loadDotEnv(join(home, '.env'))

  try {
    const ctx = await bootProfile({
      environment: createLaunchEnvironmentSnapshot([{ source: 'process', values: process.env as Record<string, string> }]),
      profile: invocation.profile,
      ...(invocation.fromDefaultProfile === undefined ? {} : { fromDefaultProfile: invocation.fromDefaultProfile }),
      patchFiles: invocation.patches,
      args: invocation.mode === 'profile' ? invocation.args : [],
    })
    const code = ctx.get('exitCode')
    return typeof code === 'number' ? code : 0
  } catch (error) {
    process.stderr.write(`dsh failed - ${error instanceof Error ? error.message : String(error)}\n`)
    if (error instanceof Error && error.cause instanceof Error) process.stderr.write(`  caused by: ${error.cause.message}\n`)
    return 1
  }
}

if (import.meta.main) {
  process.exitCode = await runCli()
}
