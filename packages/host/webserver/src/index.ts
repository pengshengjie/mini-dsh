/**
 * 宿主 HTTP 服务。
 *
 * 三个端点：`GET /api/health`、`GET /api/events`（SSE）、`POST /api/rpc`；
 * 以及 `web/` 目录下的静态页面。前端只通过这三种方式与宿主交互。
 *
 * @module mini-dsh/host
 */

import { readFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { Service, type Context } from '@deepseek-ai/cordis'
import type { HealthResponse, RpcRequest, ServerEvent } from '@/packages/api/gateway/src/stream-protocol.ts'
import { RpcRouter } from '@/packages/api/gateway/src/index.ts'
import { HarnessError } from '@/packages/util/error/src/index.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 宿主 HTTP 服务。 */
    webServer: WebServer
  }
}

/** 配置。 */
export interface Config {
  /** 监听地址。 */
  host: string
  /** 监听端口；0 表示由系统分配。 */
  port: number
  /** 健康检查里报告的版本号。 */
  version: string
}

/** 心跳间隔。 */
const HEARTBEAT_MS = 15_000

/** 单个 RPC 请求体的上限。 */
const MAX_BODY_BYTES = 1_000_000

/** 浏览器构建产物的目录（相对本文件）：`apps/web/dist`。 */
const CLIENT_DIR = new URL('../../../../apps/web/dist/', import.meta.url)

/** 常见静态资源的内容类型。 */
const CONTENT_TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  svg: 'image/svg+xml',
  json: 'application/json; charset=utf-8',
}

/**
 * 把一条事件写成 SSE 帧。
 *
 * @param response - 客户端连接。
 * @param event - 要推送的事件。
 */
function writeEvent(response: ServerResponse, event: ServerEvent): void {
  response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
}

/**
 * 读取并解析 JSON 请求体。
 *
 * @param request - 入站请求。
 * @returns 解析后的值。
 * @throws {HarnessError} 体积超限或不是合法 JSON。
 */
async function readJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    const buffer = chunk as Buffer
    size += buffer.byteLength
    if (size > MAX_BODY_BYTES) throw new HarnessError('BODY_TOO_LARGE', 'request body exceeds 1 MB')
    chunks.push(buffer)
  }
  if (size === 0) return undefined
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch (error) {
    throw new HarnessError('BAD_JSON', `request body is not valid JSON: ${(error as Error).message}`)
  }
}

/**
 * 宿主 HTTP 服务。
 */
export class WebServer extends Service {
  /** 健康检查需要会话计数与当前模型。 */
  static inject = ['sessions', 'settings']

  /** RPC 方法表；由 `api/handlers` 插件往里注册。 */
  readonly router = new RpcRouter()

  private readonly _config: Config
  private _server: Server | undefined
  private _url: string | undefined
  private _heartbeat: NodeJS.Timeout | undefined
  private readonly _clients = new Set<ServerResponse>()
  private readonly _disposers: Array<() => boolean> = []

  /**
   * @param ctx - 所属上下文；服务把自己注册为 `webServer`。
   * @param config - 监听地址、端口与版本号。
   */
  constructor(ctx: Context, config: Config) {
    super(ctx, 'webServer')
    this._config = config
  }

  /** @returns 启动后的访问地址；未启动时为 `undefined`。 */
  get url(): string | undefined {
    return this._url
  }

  /**
   * 启动监听。
   *
   * @param port - 覆盖配置里的端口；0 表示由系统分配。
   * @returns 实际访问地址，例如 `http://127.0.0.1:62620`。
   * @throws {HarnessError} `ALREADY_LISTENING` 当服务已在运行。
   */
  async listen(port: number = this._config.port): Promise<string> {
    if (this._server) throw new HarnessError('ALREADY_LISTENING', 'web server is already listening')

    const server = createServer((request, response) => {
      this._handle(request, response).catch((error: unknown) => {
        if (!response.headersSent) response.writeHead(500, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }))
      })
    })

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, this._config.host, () => resolve())
    })

    const address = server.address()
    if (address === null || typeof address === 'string') {
      server.close()
      throw new HarnessError('BAD_BIND', 'web server did not report a port')
    }

    this._server = server
    this._url = `http://${this._config.host}:${address.port}`
    this._forward()
    this._heartbeat = setInterval(() => {
      for (const client of this._clients) client.write(': ping\n\n')
    }, HEARTBEAT_MS)
    this._heartbeat.unref()

    return this._url
  }

  /** 停止监听并断开所有客户端。 */
  async close(): Promise<void> {
    if (this._heartbeat) clearInterval(this._heartbeat)
    this._heartbeat = undefined
    for (const dispose of this._disposers) dispose()
    this._disposers.length = 0
    for (const client of this._clients) client.end()
    this._clients.clear()

    const server = this._server
    this._server = undefined
    this._url = undefined
    if (!server) return
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }

  /**
   * 路由分发。
   *
   * @param request - 入站请求。
   * @param response - 出站响应。
   */
  private async _handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const path = (request.url ?? '/').split('?')[0] ?? '/'

    if (request.method === 'GET' && path === '/api/health') {
      const body: HealthResponse = {
        ok: true,
        version: this._config.version,
        sessions: this.ctx.sessions.list().length,
        model: this.ctx.settings.get().model,
      }
      response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      response.end(JSON.stringify(body))
      return
    }

    if (request.method === 'GET' && path === '/api/events') {
      response.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
      })
      response.write('retry: 3000\n\n')
      this._clients.add(response)
      request.on('close', () => {
        this._clients.delete(response)
      })
      return
    }

    if (request.method === 'POST' && path === '/api/rpc') {
      const payload = (await readJson(request)) as RpcRequest | undefined
      const result = await this.router.handle(payload as RpcRequest)
      response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      response.end(JSON.stringify(result))
      return
    }

    if (request.method === 'GET' && !path.startsWith('/api/')) {
      await this._serveStatic(path, response)
      return
    }

    response.writeHead(404, { 'content-type': 'application/json; charset=utf-8' })
    response.end(JSON.stringify({ error: 'not found' }))
  }

  /**
   * 托管浏览器构建产物；未构建时给出可操作的提示。
   *
   * @param path - 请求路径。
   * @param response - 出站响应。
   */
  private async _serveStatic(path: string, response: ServerResponse): Promise<void> {
    const relativePath = path === '/' ? 'index.html' : path.slice(1)
    const file = new URL(relativePath, CLIENT_DIR)

    let body: Buffer
    try {
      body = await readFile(file)
    } catch {
      if (path === '/') {
        response.writeHead(503, { 'content-type': 'text/plain; charset=utf-8' })
        response.end('客户端尚未构建：先运行 pnpm run build:web，再刷新本页。')
        return
      }
      response.writeHead(404, { 'content-type': 'application/json; charset=utf-8' })
      response.end(JSON.stringify({ error: 'not found' }))
      return
    }

    const extension = relativePath.split('.').pop() ?? ''
    response.writeHead(200, { 'content-type': CONTENT_TYPES[extension] ?? 'application/octet-stream' })
    response.end(body)
  }

  /** 订阅领域事件，转成 SSE 推给前端。 */
  private _forward(): void {
    const push = (event: ServerEvent): void => {
      for (const client of this._clients) writeEvent(client, event)
    }

    this._disposers.push(
      this.ctx.on('session/created', (session, restored) =>
        push({ type: 'session/created', sessionId: session.id, data: { restored }, at: Date.now() }),
      ),
      this.ctx.on('turn/start', (agent, input) =>
        push({ type: 'turn/start', sessionId: agent.id, data: { input }, at: Date.now() }),
      ),
      this.ctx.on('turn/end', (agent, reason) =>
        push({ type: 'turn/end', sessionId: agent.id, data: { reason }, at: Date.now() }),
      ),
      this.ctx.on('step/start', (agent, step) =>
        push({ type: 'step/start', sessionId: agent.id, data: { step }, at: Date.now() }),
      ),
      this.ctx.on('llm/chunk', (chunk, request) => {
        if (chunk.type !== 'content' && chunk.type !== 'reasoning') return
        push({ type: 'llm/chunk', sessionId: request.sessionId, data: chunk, at: Date.now() })
      }),
      this.ctx.on('approval/request', (request) =>
        push({ type: 'approval/request', sessionId: request.sessionId, data: request, at: Date.now() }),
      ),
      this.ctx.on('question/request', (request) =>
        push({ type: 'question/request', sessionId: request.sessionId, data: request, at: Date.now() }),
      ),
      this.ctx.on('tool/start', (call) =>
        push({ type: 'tool/start', data: { id: call.id, name: call.name, arguments: call.arguments }, at: Date.now() }),
      ),
      this.ctx.on('tool/end', (result) =>
        push({
          type: 'tool/end',
          data: { id: result.callId, name: result.name, isError: result.isError, durationMs: result.durationMs },
          at: Date.now(),
        }),
      ),
    )
  }
}
export default WebServer
