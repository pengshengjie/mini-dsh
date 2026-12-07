/**
 * 工具、提示词与循环共用的、以字节为准的文本助手。
 *
 * 模型可见的预算都是字节预算：超出声明上限的工具结果在这里截断，
 * 并在文本里写明被省略了多少。
 *
 * @module mini-dsh/util/text
 */

/**
 * 按字符追加，直到字节预算用尽。
 *
 * @param text - 源文本。
 * @param bytes - 最多保留的字节数。
 * @returns 预算之内最长的字符前缀。
 */
function takeHead(text: string, bytes: number): string {
  let out = ''
  let used = 0
  for (const char of text) {
    const size = Buffer.byteLength(char)
    if (used + size > bytes) break
    out += char
    used += size
  }
  return out
}

/**
 * 从末尾按字符回补，直到字节预算用尽。
 *
 * @param text - 源文本。
 * @param bytes - 最多保留的字节数。
 * @returns 预算之内最长的字符后缀。
 */
function takeTail(text: string, bytes: number): string {
  const chars = Array.from(text)
  let out = ''
  let used = 0
  for (let index = chars.length - 1; index >= 0; index -= 1) {
    const char = chars[index]!
    const size = Buffer.byteLength(char)
    if (used + size > bytes) break
    out = char + out
    used += size
  }
  return out
}

/**
 * 把文本截到字节预算之内，保留首尾，并写明省略了多少。
 *
 * @param text - 源文本。
 * @param maxBytes - 返回字符串的最大字节数，含省略标记。
 * @param label - 标记里使用的名词，例如 `output`。
 * @returns 原文，或带标记的首尾节选。
 */
export function truncateBytes(text: string, maxBytes: number, label = 'output'): string {
  const total = Buffer.byteLength(text)
  if (total <= maxBytes) return text
  const head = takeHead(text, Math.floor(maxBytes * 0.6))
  const tail = takeTail(text, Math.floor(maxBytes * 0.3))
  const omitted = total - Buffer.byteLength(head) - Buffer.byteLength(tail)
  return `${head}\n… [truncated ${omitted} of ${total} bytes of ${label}] …\n${tail}`
}

/**
 * 估算一段文本的 token 数。
 *
 * 估算刻意做得粗糙：每三个 UTF-8 字节算一个 token，
 * 这样按字符数估算时中文不会被严重低估。
 *
 * @param text - 要度量的文本。
 * @returns 近似的 token 数。
 */
export function estimateTokens(text: string): number {
  return Math.ceil(Buffer.byteLength(text) / 3)
}

/**
 * 把耗时渲染成面向模型与用户的文本。
 *
 * @param milliseconds - 经过的时间。
 * @returns 形如 `820ms` 或 `1.4s` 的紧凑时长。
 */
export function formatDuration(milliseconds: number): string {
  if (milliseconds < 1000) return `${Math.round(milliseconds)}ms`
  return `${(milliseconds / 1000).toFixed(1)}s`
}
