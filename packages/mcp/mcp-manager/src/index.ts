/**
 * MCP 管理器：登记服务端、建立连接、把远端工具注入本地注册表。
 *
 * 注入的工具命名是 `mcp__<server>__<tool>`，参数 Schema 直接沿用服务端声明，
 * 执行时转发给 `tools/call`。断开连接时工具随 effect 一起撤销。
 * 对应 DSH 的 `packages/mcp/mcp-manager`。
 *
 * @module mini-dsh/mcp/mcp-manager
 */

import { readFile } from 'node:fs/promises'
import { Service, type Context } from '@deepseek-ai/cordis'
import type { ToolDefinition } from '@/packages/core/tools/src/index.ts'
import { McpClient, type McpTool } from '@/packages/mcp/mcp-client/src/index.ts'
import { HarnessError, errorMessage } from '@/packages/util/error/src/index.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** MCP 服务端管理。 */
    mcpManager: McpManagerService
  }
}

/** 一个服务端的配置。 */
export interface McpServerConfig {
  /** 本地引用名。 */
  name: string
  /** 可执行文件。 */
  command: string
  /** 参数。 */
  args?: string[]
  /** 附加环境变量。 */
  env?: Record<string, string>
  /** 是否在启动时自动连接。 */
  autoStart?: boolean
}

/** 服务端视图。 */
export interface McpServerView {
  /** 引用名。 */
  name: string
  /** 连接状态。 */
  status: 'idle' | 'connecting' | 'connected' | 'failed'
  /** 已注入的工具数。 */
  tools: number
  /** 最近一次失败原因。 */
  error?: string
}

/** 运行时记录。 */
interface ServerRecord {
  config: McpServerConfig
  client: McpClient | undefined
  view: McpServerView
  dispose: (() => void) | undefined
}

/**
 * 把远端工具名映射成本地名字。
 *
 * @param server - 服务端引用名。
 * @param tool - 远端工具名。
 * @returns 本地工具名。
 */
export function qualifiedName(server: string, tool: string): string {
  return `mcp__${server}__${tool}`
}

/**
 * 把内容块折成模型可读的文本。
 *
 * @param result - 服务端返回。
 * @returns 文本；非文本块用类型标注。
 */
function renderContent(result: { content?: Array<{ type: string; text?: string }> }, isError: boolean): string {
  const blocks = result.content ?? []
  const text = blocks
    .map((block) => (block.type === 'text' && block.text !== undefined ? block.text : `[${block.type}]`))
    .join('\n')
  if (text === '') return isError ? 'Error: the MCP tool reported a failure' : '(no output)'
  return text
}

/** 配置。 */
export interface Config {
  /** 服务端配置文件；缺省时从 `$DSH_HOME/mcp.json` 读取。 */
  configPath?: string
}

/**
 * MCP 服务端注册表。
 */
export class McpManagerService extends Service {
  /** 注入远端工具需要本地工具注册表。 */
  static inject = ['tools']

  private readonly _servers = new Map<string, ServerRecord>()
  private readonly _config: Config

  /**
   * @param ctx - 所属上下文；服务把自己注册为 `mcpManager`。
   * @param config - 服务端配置文件位置。
   */
  constructor(ctx: Context, config: Config = {}) {
    super(ctx, 'mcpManager')
    this._config = config
  }

  /**
   * 服务就绪后登记配置文件里的服务端，并连接标记了 `autoStart` 的那些。
   */
  async [Service.init](): Promise<void> {
    const file = this._config.configPath
    if (file === undefined) return
    for (const server of await loadMcpConfig(file)) {
      this.register(server)
      if (server.autoStart === true) await this.connect(server.name).catch(() => undefined)
    }
  }

  /**
   * 登记一个服务端。
   *
   * @param config - 连接配置。
   * @returns 注销函数。
   */
  register(config: McpServerConfig): () => void {
    return this.ctx.effect(() => {
      const record: ServerRecord = {
        config,
        client: undefined,
        view: { name: config.name, status: 'idle', tools: 0 },
        dispose: undefined,
      }
      this._servers.set(config.name, record)
      return () => {
        record.dispose?.()
        void record.client?.close()
        this._servers.delete(config.name)
      }
    }, `ctx.mcpManager.register(${config.name})`)
  }

  /** @returns 全部服务端视图。 */
  list(): McpServerView[] {
    return [...this._servers.values()].map((record) => ({ ...record.view }))
  }

  /**
   * 建立一个连接并注入工具。
   *
   * @param name - 引用名。
   * @returns 注入的工具数。
   * @throws {HarnessError} `NO_MCP_SERVER` 当引用名未登记。
   */
  async connect(name: string): Promise<number> {
    const record = this._servers.get(name)
    if (!record) throw new HarnessError('NO_MCP_SERVER', `no MCP server named "${name}"`)
    if (record.client?.connected) return record.view.tools

    record.view.status = 'connecting'
    const client = new McpClient({
      command: record.config.command,
      ...(record.config.args === undefined ? {} : { args: record.config.args }),
      ...(record.config.env === undefined ? {} : { env: record.config.env }),
    })

    try {
      await client.connect()
      const tools = await client.listTools()
      record.client = client
      record.dispose = this._inject(record, client, tools)
      record.view = { name, status: 'connected', tools: tools.length }
      return tools.length
    } catch (error) {
      record.view = { name, status: 'failed', tools: 0, error: errorMessage(error) }
      await client.close()
      throw error
    }
  }

  /**
   * 断开一个连接并撤销注入的工具。
   *
   * @param name - 引用名。
   */
  async disconnect(name: string): Promise<void> {
    const record = this._servers.get(name)
    if (!record) return
    record.dispose?.()
    record.dispose = undefined
    await record.client?.close()
    record.client = undefined
    record.view = { name, status: 'idle', tools: 0 }
  }

  /**
   * 把远端工具注册进本地工具表。
   *
   * @param record - 服务端记录。
   * @param client - 已连接的客户端。
   * @param tools - 远端工具声明。
   * @returns 撤销全部注入的函数。
   */
  private _inject(record: ServerRecord, client: McpClient, tools: McpTool[]): () => void {
    const disposers = tools.map((tool) =>
      this.ctx.tools.register(this._definition(record.config.name, client, tool)),
    )
    return () => {
      for (const dispose of disposers) dispose()
    }
  }

  /**
   * 构造一个转发用的工具定义。
   *
   * @param server - 服务端引用名。
   * @param client - 已连接的客户端。
   * @param tool - 远端工具声明。
   * @returns 本地工具定义。
   */
  private _definition(server: string, client: McpClient, tool: McpTool): ToolDefinition {
    return {
      name: qualifiedName(server, tool.name),
      description: tool.description ?? `${server}: ${tool.name}`,
      schema: tool.inputSchema ?? { type: 'object', properties: {} },
      parameters: { parse: (value: unknown) => value } as ToolDefinition['parameters'],
      timeoutMs: 120_000,
      execute: async (raw) => {
        const args = (raw ?? {}) as Record<string, unknown>
        try {
          const result = await client.callTool(tool.name, args)
          return { content: renderContent(result, result.isError === true), isError: result.isError === true }
        } catch (error) {
          return { content: `Error (MCP_CALL_FAILED): ${errorMessage(error)}`, isError: true }
        }
      },
    }
  }
}

/**
 * 从 JSON 文件读取服务端配置；文件缺失或损坏时返回空列表。
 *
 * @param file - 配置文件路径。
 * @returns 服务端配置列表。
 */
export async function loadMcpConfig(file: string): Promise<McpServerConfig[]> {
  const text = await readFile(file, 'utf8').catch(() => '')
  if (text.trim() === '') return []

  try {
    const parsed = JSON.parse(text) as { servers?: McpServerConfig[] } | McpServerConfig[]
    const servers = Array.isArray(parsed) ? parsed : (parsed.servers ?? [])
    return servers.filter((server) => typeof server?.name === 'string' && typeof server?.command === 'string')
  } catch {
    return []
  }
}

export default McpManagerService
