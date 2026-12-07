/**
 * 文件系统访问。
 *
 * `ctx.fs` 是 agent 主动发起的工作中唯一碰磁盘的地方。路径总是相对每次调用显式
 * 给出的工作目录解析，因此会话不会莫名其妙地取到别处的 `process.cwd()`。
 *
 * @module mini-dsh/fs
 */

import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve as resolvePath, sep } from 'node:path'
import { Service, type Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@/packages/util/error/src/index.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 面向 agent 的文件系统操作。 */
    fs: FsService
  }
}

/** 一个目录条目。 */
export interface DirEntry {
  /** 条目名，不含父路径。 */
  name: string
  /** 条目类型。 */
  kind: 'file' | 'dir' | 'other'
  /** 文件为字节大小，其他类型为 `0`。 */
  size: number
}

/** 一次写入的结果。 */
export interface WriteResult {
  /** 实际写入的绝对路径。 */
  path: string
  /** 写入的字节数。 */
  bytes: number
  /** 这次写入之前文件是否不存在。 */
  created: boolean
}

/** 一次精确字符串替换的结果。 */
export interface EditResult {
  /** 被编辑的绝对路径。 */
  path: string
  /** 实际执行的替换次数。 */
  replacements: number
}

/** 服务单次读取的最大文件字节数。 */
const MAX_READ_BYTES = 8 * 1024 * 1024

/**
 * 面向 agent 的文件系统操作，绑定到显式的工作目录。
 */
export class FsService extends Service {
  /**
   * @param ctx - 所属上下文；服务把自己注册为 `fs`。
   */
  constructor(ctx: Context) {
    super(ctx, 'fs')
  }

  /**
   * 把用户或模型给出的路径解析到工作目录下。
   *
   * @param path - 绝对路径，或相对工作目录的路径。
   * @param cwd - 工作目录。
   * @returns 绝对路径。
   */
  resolve(path: string, cwd: string): string {
    return isAbsolute(path) ? resolvePath(path) : resolvePath(cwd, path)
  }

  /**
   * 路径位于工作目录之下时，渲染成相对路径。
   *
   * @param path - 绝对路径。
   * @param cwd - 工作目录。
   * @returns 用于展示的短路径。
   */
  display(path: string, cwd: string): string {
    const rel = relative(cwd, path)
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) return path
    return rel.split(sep).join('/')
  }

  /**
   * 读取一个文本文件。
   *
   * @param path - 文件路径。
   * @param cwd - 工作目录。
   * @returns 文件的 UTF-8 文本。
   * @throws {HarnessError} `NOT_FOUND`、`NOT_A_FILE` 或 `FILE_TOO_LARGE`。
   */
  async readText(path: string, cwd: string): Promise<string> {
    const absolute = this.resolve(path, cwd)
    const info = await this._stat(absolute)
    if (info.isDirectory()) throw new HarnessError('NOT_A_FILE', `${path} is a directory`)
    if (info.size > MAX_READ_BYTES) {
      throw new HarnessError(
        'FILE_TOO_LARGE',
        `${path} is ${info.size} bytes, above the ${MAX_READ_BYTES}-byte read limit; read a narrower file or use bash`,
      )
    }
    return readFile(absolute, 'utf8')
  }

  /**
   * 写一个文本文件，按需创建父目录。
   *
   * @param path - 文件路径。
   * @param content - UTF-8 文本。
   * @param cwd - 工作目录。
   * @returns 绝对路径、字节数，以及是否属于新建。
   */
  async writeText(path: string, content: string, cwd: string): Promise<WriteResult> {
    const absolute = this.resolve(path, cwd)
    const created = !(await this._exists(absolute))
    await mkdir(dirname(absolute), { recursive: true })
    await writeFile(absolute, content, 'utf8')
    return { path: absolute, bytes: Buffer.byteLength(content), created }
  }

  /**
   * 替换文件里的一段精确字符串。
   *
   * @param path - 文件路径。
   * @param search - 要查找的精确文本。
   * @param replace - 替换成的文本。
   * @param replaceAll - 替换所有出现处，而不是要求只出现一次。
   * @param cwd - 工作目录。
   * @returns 绝对路径与替换次数。
   * @throws {HarnessError} `NO_MATCH` 或 `AMBIGUOUS_MATCH`。
   */
  async editText(
    path: string,
    search: string,
    replace: string,
    replaceAll: boolean,
    cwd: string,
  ): Promise<EditResult> {
    const absolute = this.resolve(path, cwd)
    const text = await this.readText(path, cwd)
    const count = countOccurrences(text, search)

    if (count === 0) {
      throw new HarnessError('NO_MATCH', `the search text does not appear in ${path}`)
    }
    if (count > 1 && !replaceAll) {
      throw new HarnessError(
        'AMBIGUOUS_MATCH',
        `the search text appears ${count} times in ${path}; add surrounding lines or set replaceAll`,
      )
    }

    const next = replaceAll ? text.split(search).join(replace) : text.replace(search, replace)
    await writeFile(absolute, next, 'utf8')
    return { path: absolute, replacements: replaceAll ? count : 1 }
  }

  /**
   * 列出一个目录。
   *
   * @param path - 目录路径。
   * @param cwd - 工作目录。
   * @returns 目录在前的条目列表，各组内按名字排序。
   * @throws {HarnessError} `NOT_FOUND` 或 `NOT_A_DIRECTORY`。
   */
  async list(path: string, cwd: string): Promise<DirEntry[]> {
    const absolute = this.resolve(path, cwd)
    const info = await this._stat(absolute)
    if (!info.isDirectory()) throw new HarnessError('NOT_A_DIRECTORY', `${path} is not a directory`)

    const entries = await readdir(absolute, { withFileTypes: true })
    const result: DirEntry[] = []
    for (const entry of entries.slice(0, 500)) {
      if (entry.isDirectory()) {
        result.push({ name: entry.name, kind: 'dir', size: 0 })
        continue
      }
      if (!entry.isFile()) {
        result.push({ name: entry.name, kind: 'other', size: 0 })
        continue
      }
      const fileInfo = await stat(resolvePath(absolute, entry.name)).catch(() => undefined)
      result.push({ name: entry.name, kind: 'file', size: fileInfo?.size ?? 0 })
    }

    return result.sort((left, right) => {
      if (left.kind !== right.kind) return left.kind === 'dir' ? -1 : right.kind === 'dir' ? 1 : 0
      return left.name.localeCompare(right.name)
    })
  }

  /**
   * 对路径取 stat，把缺失映射成 `NOT_FOUND`。
   *
   * @param absolute - 绝对路径。
   * @returns stat 结果。
   */
  async _stat(absolute: string) {
    try {
      return await stat(absolute)
    } catch (error) {
      if ((error as { code?: string }).code === 'ENOENT') {
        throw new HarnessError('NOT_FOUND', `no such file or directory: ${absolute}`)
      }
      throw error
    }
  }

  /**
   * 判断是否存在，不抛异常。
   *
   * @param absolute - 绝对路径。
   * @returns 路径是否存在。
   */
  async _exists(absolute: string): Promise<boolean> {
    try {
      await stat(absolute)
      return true
    } catch (error) {
      if ((error as { code?: string }).code === 'ENOENT') return false
      throw error
    }
  }
}

/**
 * 统计 `needle` 在 `haystack` 中不重叠的出现次数。
 *
 * @param haystack - 被搜索的文本。
 * @param needle - 精确子串。
 * @returns 出现次数。
 */
function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0
  let count = 0
  let index = haystack.indexOf(needle)
  while (index >= 0) {
    count += 1
    index = haystack.indexOf(needle, index + needle.length)
  }
  return count
}

export default FsService
