/**
 * 本机 shell provider。
 *
 * Windows 上走 PowerShell，其他平台走 bash；两个输出流都在字节上限内捕获，
 * 超时或取消时杀掉整个进程树。这里不解释命令本身：引号与语义都归它所启动的 shell。
 *
 * @module mini-dsh/shell/local
 */

import { spawn } from 'node:child_process'
import type { Context } from '@deepseek-ai/cordis'
import type { ShellProvider, ShellRequest, ShellResult } from '@/packages/shell/shell/src/index.ts'

/** 用于诊断的插件名。 */
export const name = 'shell-local'

/** 这个插件提供给哪个服务。 */
export const inject = ['shell']

/** 每个输出流的默认字节上限。 */
const DEFAULT_MAX_OUTPUT_BYTES = 256 * 1024

/**
 * 选择本平台使用的解释器。
 *
 * @param command - 要执行的命令行。
 * @returns 可执行文件及其参数列表。
 */
function shellCommand(command: string): [string, string[]] {
  if (process.platform === 'win32') {
    return ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command]]
  }
  return ['bash', ['-lc', command]]
}

/**
 * 杀掉一个进程，Windows 上连同它的子孙进程。
 *
 * @param child - 已启动的进程。
 */
function killTree(child: ReturnType<typeof spawn>): void {
  if (child.exitCode !== null || child.signalCode !== null) return
  if (process.platform === 'win32' && child.pid !== undefined) {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on(
      'error',
      () => child.kill(),
    )
    return
  }
  child.kill('SIGKILL')
}

/**
 * 本机进程 provider。
 */
export class LocalShellProvider implements ShellProvider {
  readonly name = 'local'

  /**
   * 在本机进程树里执行一条命令。
   *
   * @param request - 命令及其预算。
   * @returns 落定后的结果；`timedOut` 表示这是预算杀。
   */
  async exec(request: ShellRequest): Promise<ShellResult> {
    const started = Date.now()
    const cap = request.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES
    const [file, args] = shellCommand(request.command)
    const child = spawn(file, args, {
      cwd: request.cwd,
      env: process.env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    let stdoutBytes = 0
    let stderrBytes = 0
    let timedOut = false

    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdoutBytes >= cap) return
      stdoutBytes += chunk.byteLength
      stdout.push(chunk)
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderrBytes >= cap) return
      stderrBytes += chunk.byteLength
      stderr.push(chunk)
    })

    const timer = setTimeout(() => {
      timedOut = true
      killTree(child)
    }, request.timeoutMs)

    const onAbort = () => killTree(child)
    request.signal?.addEventListener('abort', onAbort, { once: true })

    const outcome = await new Promise<{ code: number | null }>((resolve, reject) => {
      child.on('error', reject)
      child.on('close', (code) => resolve({ code }))
    }).finally(() => {
      clearTimeout(timer)
      request.signal?.removeEventListener('abort', onAbort)
    })

    return {
      stdout: Buffer.concat(stdout).subarray(0, cap).toString('utf8'),
      stderr: Buffer.concat(stderr).subarray(0, cap).toString('utf8'),
      exitCode: outcome.code,
      timedOut,
      durationMs: Date.now() - started,
    }
  }
}

/**
 * 挂载本机 provider。
 *
 * @param ctx - 提供 `ctx.shell` 的上下文。
 */
export function apply(ctx: Context): void {
  ctx.shell.register(new LocalShellProvider())
}
