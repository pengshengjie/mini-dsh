/**
 * 流式渲染器：把循环事件画在终端上。
 *
 * 它订阅的事件与 GUI 会订阅的完全一致：文本走分片，进度走工具事件。
 * 渲染器从不碰会话，因此无头前端可以换一个订阅者复用同一个循环。
 *
 * @module mini-dsh/cli/renderer
 */

import type { Context } from '@deepseek-ai/cordis'

/**
 * 往 stdout 写一段文本，不追加换行。
 *
 * @param text - 要写的文本。
 */
function write(text: string): void {
  process.stdout.write(text)
}

/**
 * 取一段文本里第一行有意义的内容，用于单行摘要。
 *
 * @param text - 整段文本。
 * @param maxLength - 保留的最大字符数。
 * @returns 截断后的单行文本。
 */
function firstLine(text: string, maxLength = 80): string {
  const line = text.split('\n').find((candidate) => candidate.trim() !== '') ?? ''
  return line.length > maxLength ? `${line.slice(0, maxLength)}...` : line
}

/**
 * 在终端上渲染循环事件。
 */
export class StreamRenderer {
  readonly #disposers: Array<() => boolean> = []
  #open = false
  #streamed = false
  #thinking = false

  /**
   * @param ctx - 其事件被渲染的上下文。
   */
  constructor(ctx: Context) {
    this.#disposers.push(
      ctx.on('step/start', () => {
        this.#streamed = false
      }),
      ctx.on('llm/chunk', (chunk) => {
        if (chunk.type === 'content') {
          if (!this.#streamed && this.#thinking) {
            write('\n')
            this.#thinking = false
          }
          this.#streamed = true
          this.#open = true
          write(chunk.delta)
          return
        }
        if (chunk.type === 'reasoning') {
          if (!this.#thinking && !this.#streamed) {
            write('thinking: ')
            this.#thinking = true
            this.#open = true
          }
          if (this.#thinking) write(chunk.delta)
        }
      }),
      ctx.on('tool/start', (call) => {
        if (this.#open) write('\n')
        this.#open = false
        this.#thinking = false
        write(`-> ${call.name}(${firstLine(call.arguments)})\n`)
      }),
      ctx.on('tool/end', (result) => {
        const status = result.isError ? 'error' : 'ok'
        write(`   | ${status} ${result.durationMs}ms | ${firstLine(result.content, 100)}\n`)
      }),
    )
  }

  /**
   * 在下一个提示符之前收尾当前输出行。
   *
   * @param trailingNewline - 即使什么都没输出，也强制换行。
   */
  finish(trailingNewline = false): void {
    if (this.#open || trailingNewline) write('\n')
    this.#open = false
    this.#thinking = false
    this.#streamed = false
  }

  /** 摘掉所有事件订阅。 */
  dispose(): void {
    for (const dispose of this.#disposers) dispose()
    this.#disposers.length = 0
  }
}
