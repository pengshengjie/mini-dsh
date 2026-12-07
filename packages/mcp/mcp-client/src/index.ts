/**
 * MCP 客户端：以 stdio 传输的最小 JSON-RPC 实现。
 *
 * 只覆盖精简版需要的方法：`initialize`、`tools/list`、`tools/call`。
 * 消息按换行分隔（MCP stdio 传输的约定），请求与响应按 id 配对。
 *
 * @module mini-dsh/mcp/mcp-client
 */

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'
import { HarnessError } from '@/packages/util/error/src/index.ts'

/** 客户端配置。 */
export interface McpClientOptions {
  /** 可执行文件。 */
  command: string
  /** 参数列表。 */
  args?: string[]
  /** 附加环境变量。 */
  env?: Record<string, string>
  /** 工作目录。 */
  cwd?: string
  /** 单次请求的超时。 */
  timeoutMs?: number
}

/** 服务端声明的工具。 */
export interface McpTool {
  /** 工具名（服务端命名空间内唯一）。 */
  name: string
  /** 描述。 */
  description?: string
  /** 参数 JSON Schema。 */
  inputSchema?: Record<string, unknown>
}

/** 工具调用结果。 */
export interface McpCallResult {
  /** 内容块。 */
  content: Array<{ type: string; text?: string }>
  /** 服务端标记的失败。 */
  isError?: boolean
}

/** 一次 JSON-RPC 响应。 */
interface RpcMessage {
  id?: number
  result?: unknown
  error?: { code: number; message: string }
}

/**
 * 一条 stdio 连接上的 MCP 会话。
 */
export class McpClient {
  private readonly _options: McpClientOptions
  private _child: ChildProcessWithoutNullStreams | undefined
  private _nextId = 0
  private readonly _pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>()
  private _closed = false

  /**
   * @param options - 启动命令与超时。
   */
  constructor(options: McpClientOptions) {
    this._options = options
  }

  /** @returns 是否已经建立连接。 */
  get connected(): boolean {
    return this._child !== undefined && !this._closed
  }

  /**
   * 启动服务端并完成握手。
   *
   * @returns 服务端自报的身份。
   * @throws {HarnessError} `MCP_START_FAILED` 或 `MCP_TIMEOUT`。
   */
  async connect(): Promise<{ serverInfo?: { name?: string; version?: string } }> {
    if (this._child) throw new HarnessError('MCP_ALREADY_CONNECTED', 'client is already connected')

    const child = spawn(this._options.command, this._options.args ?? [], {
      cwd: this._options.cwd,
      env: { ...process.env, ...this._options.env },
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    this._child = child

    const reader = createInterface({ input: child.stdout })
    reader.on('line', (line) => this._onLine(line))
    child.on('exit', () => {
      this._closed = true
      for (const [, pending] of this._pending) pending.reject(new HarnessError('MCP_EXITED', 'server exited'))
      this._pending.clear()
    })
    child.stderr.on('data', () => undefined)

    const result = (await this._request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'mini-dsh', version: '0.4.0' },
    })) as { serverInfo?: { name?: string; version?: string } }

    this._notify('notifications/initialized', {})
    return result
  }

  /**
   * 列出服务端工具。
   *
   * @returns 工具声明。
   */
  async listTools(): Promise<McpTool[]> {
    const result = (await this._request('tools/list', {})) as { tools?: McpTool[] }
    return result.tools ?? []
  }

  /**
   * 调用一个工具。
   *
   * @param name - 工具名。
   * @param args - 参数。
   * @returns 服务端返回的内容。
   */
  async callTool(name: string, args: Record<string, unknown>): Promise<McpCallResult> {
    return (await this._request('tools/call', { name, arguments: args })) as McpCallResult
  }

  /** 关闭会话与子进程。 */
  async close(): Promise<void> {
    this._closed = true
    const child = this._child
    this._child = undefined
    if (!child) return
    child.stdin.end()
    child.kill()
  }

  /**
   * 处理一行响应。
   *
   * @param line - 一行 JSON。
   */
  private _onLine(line: string): void {
    const trimmed = line.trim()
    if (!trimmed) return

    let message: RpcMessage
    try {
      message = JSON.parse(trimmed) as RpcMessage
    } catch {
      // 非 JSON 行（例如服务端日志）直接忽略：MCP 允许实现往 stdout 写杂项。
      return
    }

    if (typeof message.id !== 'number') return
    const pending = this._pending.get(message.id)
    if (!pending) return
    this._pending.delete(message.id)

    if (message.error) pending.reject(new HarnessError('MCP_ERROR', message.error.message))
    else pending.resolve(message.result)
  }

  /**
   * 发一次请求并等待结果。
   *
   * @param method - 方法名。
   * @param params - 参数。
   * @returns 结果。
   */
  private _request(method: string, params: unknown): Promise<unknown> {
    const child = this._child
    if (!child || this._closed) return Promise.reject(new HarnessError('MCP_NOT_CONNECTED', 'client is not connected'))

    const id = (this._nextId += 1)
    const timeoutMs = this._options.timeoutMs ?? 20_000

    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this._pending.delete(id)
        reject(new HarnessError('MCP_TIMEOUT', `${method} timed out after ${timeoutMs}ms`))
      }, timeoutMs)
      timer.unref()

      this._pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer)
          resolve(value)
        },
        reject: (error) => {
          clearTimeout(timer)
          reject(error)
        },
      })

      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    })
  }

  /**
   * 发一条通知（不等待响应）。
   *
   * @param method - 方法名。
   * @param params - 参数。
   */
  private _notify(method: string, params: unknown): void {
    this._child?.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`)
  }
}
