/**
 * 工作目录：会话当前在哪个目录里读写与执行。
 *
 * 目录是会话的一部分，所以变更要落成会话事件，重开时才能还原。
 * 对应 DSH 的 `packages/session/working-directory`。
 *
 * @module mini-dsh/session/working-directory
 */

import { stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { Service, type Context } from '@deepseek-ai/cordis'
import type { Session } from '@/packages/core/session/src/index.ts'
import { HarnessError } from '@/packages/util/error/src/index.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 会话工作目录的读取与切换。 */
    workingDirectory: WorkingDirectoryService
  }
}

/** 服务的配置。 */
export interface Config {
  /** 新建会话时的默认目录。 */
  defaultDirectory: string
}

/**
 * 工作目录的持有者。
 */
export class WorkingDirectoryService extends Service {
  private readonly _config: Config

  /**
   * @param ctx - 所属上下文；服务把自己注册为 `workingDirectory`。
   * @param config - 默认目录。
   */
  constructor(ctx: Context, config: Config) {
    super(ctx, 'workingDirectory')
    this._config = config
  }

  /** @returns 新建会话时应使用的默认目录。 */
  get defaultDirectory(): string {
    return this._config.defaultDirectory
  }

  /**
   * 读取会话当前的工作目录。
   *
   * @param session - 目标会话。
   * @returns 绝对路径。
   */
  get(session: Session): string {
    return session.meta.cwd
  }

  /**
   * 切换工作目录，并记录一条 `workspace/changed` 事件。
   *
   * @param session - 目标会话。
   * @param path - 目标目录，会解析成绝对路径。
   * @returns 切换后的绝对路径。
   * @throws {HarnessError} `NOT_A_DIRECTORY` 当路径不存在或不是目录。
   */
  async set(session: Session, path: string): Promise<string> {
    const target = resolve(path)
    const info = await stat(target).catch(() => undefined)
    if (!info?.isDirectory()) {
      throw new HarnessError('NOT_A_DIRECTORY', `${target} is not a directory`)
    }

    session.meta.cwd = target
    session.append({ type: 'workspace/changed', cwd: target })
    return target
  }
}

export default WorkingDirectoryService
