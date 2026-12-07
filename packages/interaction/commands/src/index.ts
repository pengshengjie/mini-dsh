/**
 * 人可触发的斜杠命令注册表，由各交互前端共用。
 *
 * @module mini-dsh/interaction/commands
 */

import { Service, type Context } from '@deepseek-ai/cordis'
import type { Agent } from '@/packages/core/agent/src/index.ts'
import { HarnessError } from '@/packages/util/error/src/index.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 斜杠命令注册表。 */
    commands: CommandRegistry
  }
}

/** 传给一个已登记命令处理器的调用。 */
export interface CommandInvocation {
  /** 收到命令的那个 agent。 */
  readonly agent: Agent
  /** 命令名之后的原文，含分隔空白。 */
  readonly rawInput: string
  /** 发起这次调用的取消信号。 */
  readonly signal: AbortSignal
}

/** 一次命令执行的结果。 */
export interface CommandResult {
  /** 结果种类。 */
  readonly kind: 'success' | 'error'
  /** 展示给用户的文本。 */
  readonly text: string
}

/** 插件登记的一条命令。 */
export interface CommandDefinition {
  /** 不带前导斜杠的小写命令名。 */
  readonly name: string
  /** 发现界面里展示的说明。 */
  readonly description: string
  /** 执行这条命令。 */
  handler(invocation: CommandInvocation): Promise<CommandResult>
}

/** 列表里的一条命令。 */
export interface CommandDescriptor {
  readonly name: string
  readonly description: string
}

/** 命令名允许的形状。 */
const COMMAND_NAME = /^[a-z][a-z0-9_-]*$/u

/**
 * 斜杠命令注册表。
 */
export class CommandRegistry extends Service {
  private readonly _commands = new Map<string, CommandDefinition>()

  /**
   * @param ctx - 所属上下文；服务把自己注册为 `commands`。
   */
  constructor(ctx: Context) {
    super(ctx, 'commands')
  }

  /**
   * 登记一条命令。
   *
   * @param definition - 命令定义。
   * @returns 撤销登记的函数。
   * @throws {HarnessError} 名字不合法或重复时抛出。
   */
  register(definition: CommandDefinition): () => void {
    if (!COMMAND_NAME.test(definition.name)) {
      throw new HarnessError('BAD_COMMAND', `invalid command name ${JSON.stringify(definition.name)}`)
    }
    if (this._commands.has(definition.name)) {
      throw new HarnessError('DUPLICATE_COMMAND', `command "/${definition.name}" is already registered`)
    }
    return this.ctx.effect(() => {
      this._commands.set(definition.name, definition)
      return () => { this._commands.delete(definition.name) }
    }, `ctx.commands.register(${definition.name})`)
  }

  /** @returns 已登记的命令，按名字排序。 */
  list(): CommandDescriptor[] {
    return [...this._commands.values()]
      .map(({ name, description }) => ({ name, description }))
      .sort((left, right) => left.name.localeCompare(right.name))
  }

  /**
   * 执行一条命令。
   *
   * @param agent - 收到命令的 agent。
   * @param name - 不带前导斜杠的命令名。
   * @param rawInput - 命令名之后的原文。
   * @param signal - 取消信号。
   * @returns 命令结果。
   * @throws {HarnessError} 命令未登记时抛出。
   */
  async execute(agent: Agent, name: string, rawInput: string, signal: AbortSignal): Promise<CommandResult> {
    const definition = this._commands.get(name)
    if (!definition) throw new HarnessError('NO_COMMAND', `unknown command "/${name}"`)
    return definition.handler({ agent, rawInput, signal })
  }
}

export default CommandRegistry
