/**
 * JSONL 会话持久化。
 *
 * 一个会话一个文件，一行一条事件，按提交顺序追加。重开时逐行喂给
 * `Session.adopt()`，于是派生出的模型历史与运行中的完全一致，
 * 不需要另一套序列化逻辑。
 *
 * 写入按会话排队，且从不阻塞循环；写失败只报告一次，之后静默，
 * 因为丢失持久性不应该把正在跑的轮次弄停。
 *
 * @module mini-dsh/core/session/persistence
 */

import { appendFile, mkdir, open, readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { Service, type Context } from '@deepseek-ai/cordis'
import type { SessionEvent, SessionMeta } from '@/packages/core/session/src/index.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 持久化句柄：加载、枚举、刷盘。 */
    sessionLog: SessionLogService
  }
}

/** 持久化服务的配置。 */
export interface Config {
  /** 存放 `<id>.jsonl` 文件的目录。 */
  directory: string
  /** 是否写盘；`false` 表示会话只留在内存里。 */
  enabled: boolean
}

/** 持久化文件解码后的内容。 */
export interface StoredSession {
  /** 从首条 `session/start` 读出的身份。 */
  meta: SessionMeta
  /** 所有可解码的事件，按提交顺序排列。 */
  events: SessionEvent[]
}

/**
 * 读取并解码一个会话文件。
 *
 * 解析失败的行会被跳过，而不是让整次加载失败：进程被强杀留下的半行末尾，
 * 不应该让之前的轮次全都读不出来。
 *
 * @param file - JSONL 文件的绝对路径。
 * @returns 解码后的会话；文件不存在时返回 `undefined`。
 */
async function readSessionFile(file: string): Promise<StoredSession | undefined> {
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return undefined
    throw error
  }

  const events: SessionEvent[] = []
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      events.push(JSON.parse(trimmed) as SessionEvent)
    } catch {
      continue
    }
  }

  const start = events.find((event) => event.type === 'session/start')
  if (!start || start.type !== 'session/start') return undefined
  return { meta: start.meta, events }
}

/**
 * 为挂载期间创建的每个会话维护追加式 JSONL 日志。
 *
 * 写穿是"挂载"这个动作带来的：不挂载这个服务，会话就只留在内存里，
 * resume 也就无从谈起。
 */
export class SessionLogService extends Service {
  readonly _directory: string
  readonly _queue = new Map<string, Promise<void>>()
  readonly _reported = new Set<string>()

  /**
   * @param ctx - 所属上下文；服务把自己注册为 `sessionLog`。
   * @param config - 存储目录与是否写盘。
   */
  constructor(ctx: Context, config: Config) {
    super(ctx, 'sessionLog')
    this._directory = config.directory

    if (!config.enabled) return

    ctx.on('session/event', (session, event) => {
      const file = join(this._directory, `${session.id}.jsonl`)
      const previous = this._queue.get(session.id) ?? mkdir(this._directory, { recursive: true }).then(() => undefined)
      const next = previous
        .then(() => appendFile(file, `${JSON.stringify(event)}\n`, 'utf8'))
        .catch((error: unknown) => {
          if (this._reported.has(session.id)) return
          this._reported.add(session.id)
          const message = error instanceof Error ? error.message : String(error)
          this.ctx.logger('session-persistence').warn(`cannot persist session ${session.id}: ${message}`)
        })
      this._queue.set(session.id, next)
    })
  }

  /**
   * 读取一个持久化的会话。
   *
   * @param id - 会话 id。
   * @returns 解码后的会话；从未写过时返回 `undefined`。
   */
  async load(id: string): Promise<StoredSession | undefined> {
    return readSessionFile(join(this._directory, `${id}.jsonl`))
  }

  /**
   * 列出磁盘上的全部会话，最近写入的在前。
   *
   * 每个会话的 `cwd` 取自它首条 `session/start` 事件，所以列表能按工作区分组
   * 而不必把整个日志读进内存。
   *
   * @returns 会话 id、最后写入时间与工作目录。
   */
  async list(): Promise<{ id: string; updatedAt: number; cwd: string }[]> {
    let entries: string[]
    try {
      entries = await readdir(this._directory)
    } catch (error) {
      if ((error as { code?: string }).code === 'ENOENT') return []
      throw error
    }

    const files = entries.filter((entry) => entry.endsWith('.jsonl'))
    const stamped = await Promise.all(
      files.map(async (entry) => {
        const path = join(this._directory, entry)
        return {
          id: entry.slice(0, -'.jsonl'.length),
          updatedAt: (await stat(path)).mtimeMs,
          cwd: await this._readCwd(path),
        }
      }),
    )
    return stamped.sort((left, right) => right.updatedAt - left.updatedAt)
  }

  /**
   * 读出一个日志文件首条 `session/start` 事件里的工作目录。
   *
   * @param path - 日志文件路径。
   * @returns 工作目录；文件为空或首条事件不是 `session/start` 时返回空串。
   */
  private async _readCwd(path: string): Promise<string> {
    const handle = await open(path, 'r')
    try {
      // 首条事件就是 session/start，一行足够。
      const buffer = Buffer.alloc(4096)
      await handle.read(buffer, 0, buffer.byteLength, 0)
      for (const line of buffer.toString('utf8').split('\n')) {
        if (line.trim() === '') continue
        try {
          const event = JSON.parse(line) as { type?: string; meta?: { cwd?: string } }
          return event.type === 'session/start' ? (event.meta?.cwd ?? '') : ''
        } catch {
          return ''
        }
      }
      return ''
    } catch {
      return ''
    } finally {
      await handle.close()
    }
  }

  /**
   * 找出最近写入的那个会话。
   *
   * @returns 最新的会话 id；目录为空时返回 `undefined`。
   */
  async latest(): Promise<string | undefined> {
    return (await this.list())[0]?.id
  }

  /** 所有排队中的写入落定后 resolve。 */
  async flush(): Promise<void> {
    await Promise.allSettled(this._queue.values())
  }
}

export default SessionLogService
