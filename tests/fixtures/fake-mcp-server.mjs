#!/usr/bin/env node
/**
 * 测试用的假 MCP 服务端：只说 stdio 上的最小 JSON-RPC。
 *
 * 支持 initialize / tools/list / tools/call 三个方法，
 * 提供一个 `echo` 工具，用来验证 manager 的握手、注入与调用。
 */

const state = { initialized: false }

/**
 * 写一行 JSON 响应。
 *
 * @param {object} message - 响应体。
 */
function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}

let buffer = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let index = buffer.indexOf('\n')
  while (index >= 0) {
    const line = buffer.slice(0, index).trim()
    buffer = buffer.slice(index + 1)
    index = buffer.indexOf('\n')
    if (!line) continue

    let request
    try {
      request = JSON.parse(line)
    } catch {
      continue
    }

    switch (request.method) {
      case 'initialize':
        state.initialized = true
        send({
          jsonrpc: '2.0',
          id: request.id,
          result: {
            protocolVersion: '2024-11-05',
            capabilities: { tools: {} },
            serverInfo: { name: 'fake', version: '1.0.0' },
          },
        })
        break
      case 'tools/list':
        send({
          jsonrpc: '2.0',
          id: request.id,
          result: {
            tools: [
              {
                name: 'echo',
                description: 'Echo the given text back',
                inputSchema: {
                  type: 'object',
                  properties: { text: { type: 'string', description: 'text to echo' } },
                  required: ['text'],
                },
              },
            ],
          },
        })
        break
      case 'tools/call':
        send({
          jsonrpc: '2.0',
          id: request.id,
          result: {
            content: [{ type: 'text', text: `echo: ${request.params?.arguments?.text ?? ''}` }],
          },
        })
        break
      default:
        if (request.id !== undefined) {
          send({ jsonrpc: '2.0', id: request.id, error: { code: -32601, message: 'method not found' } })
        }
    }
  }
})
