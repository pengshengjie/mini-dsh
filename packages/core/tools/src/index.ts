/**
 * 工具注册表与受保护执行管线。
 *
 * 注册一个工具，等于把它的 JSON Schema 交给模型、把它的 `execute` 交给管线。
 * 执行走 `tools/execute` 瀑布事件，因此超时、日志、审批这类策略插件
 * 能包住每一次调用（包括被其他工具发起的调用），而循环完全不知道它们的存在。
 *
 * @module mini-dsh/core/tools
 */

import { Service, type Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import type { ToolCall, ToolSchema } from '@/packages/llm/llm/src/index.ts'
import { HarnessError, errorMessage } from '@/packages/util/error/src/index.ts'
import type { Session } from '@/packages/core/session/src/index.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 带作用域的工具注册表。 */
    tools: ToolRegistry
  }

  interface Events {
    /**
     * 包住一次工具执行。调用 `next()` 表示交给后续链路；
     * 不调用直接返回结果，等于替换这次执行。
     *
     * @param exec - 可变的执行记录。
     * @param next - 执行剩余监听器，并最终执行工具本身。
     * @mode waterfall
     */
    'tools/execute'(exec: ToolExecution, next: () => Promise<ToolOutput>): Promise<ToolOutput>

    /**
     * 一次工具调用即将执行。
     *
     * @param call - 被请求的调用。
     * @param definition - 解析出的定义；工具不存在时为 `undefined`。
     * @mode emit
     */
    'tool/start'(call: ToolCall, definition: ToolDefinition | undefined): void

    /**
     * 一次工具调用已落定。
     *
     * @param result - 已记录的结果。
     * @mode emit
     */
    'tool/end'(result: ToolResult): void
  }
}

/** 工具返回给模型的任何内容。 */
export interface ToolOutput {
  /** 模型可见的文本。 */
  content: string
  /** 把这段文本标记为失败，让模型据此推理。 */
  isError?: boolean
}

/** 工具执行时可以读取的环境状态。 */
export interface ToolExecutionContext {
  /** 工具路径与 shell 解析所依据的工作目录。 */
  cwd: string
  /** 所属步骤的取消信号。 */
  signal: AbortSignal
  /** 这次调用所属的会话。 */
  session: Session
}

/** 注册表存储、管线调用的工具形态。 */
export interface ToolDefinition {
  /** 模型必须调用的名字。 */
  name: string
  /** 展示给模型的描述。 */
  description: string
  /** 参数使用的 zod schema。 */
  parameters: z.ZodType
  /** 由 {@link parameters} 派生出的 JSON Schema。 */
  schema: Record<string, unknown>
  /** 由超时策略插件执行的协作式预算。 */
  timeoutMs: number
  /**
   * 执行工具。
   *
   * @param raw - 未经信任的 JSON 参数；外层包装会先校验。
   * @param context - 执行时的环境状态。
   * @returns 面向模型的结果。
   */
  execute(raw: unknown, context: ToolExecutionContext): Promise<ToolOutput>
}

/** 面向作者的工具体说明。 */
export interface ToolSpec<S extends z.ZodType> {
  /** 模型必须调用的名字。 */
  name: string
  /** 展示给模型的描述。 */
  description: string
  /** 参数使用的 zod schema。 */
  parameters: S
  /** 协作式预算；默认两分钟。 */
  timeoutMs?: number
  /**
   * 用已校验的参数执行工具。
   *
   * @param args - 已由 {@link parameters} 解析过的参数。
   * @param context - 执行时的环境状态。
   * @returns 面向模型的结果。
   */
  execute(args: z.infer<S>, context: ToolExecutionContext): Promise<ToolOutput>
}

/** 一次执行中的调用，可被瀑布监听器改写。 */
export interface ToolExecution {
  /** 被请求的调用。 */
  call: ToolCall
  /** 解析出的定义；工具名未知时为空。 */
  definition: ToolDefinition | undefined
  /** 执行时的环境状态。 */
  context: ToolExecutionContext
  /** 管线与工具都必须遵守的取消信号。 */
  signal: AbortSignal
}

/** 一次工具调用落定后的结果。 */
export interface ToolResult {
  /** 发起这次调用的 id。 */
  callId: string
  /** 工具名。 */
  name: string
  /** 面向模型的输出。 */
  content: string
  /** 这次调用是否失败。 */
  isError: boolean
  /** 墙钟耗时。 */
  durationMs: number
}

/**
 * 派生随请求一起发出的参数 schema。
 *
 * @param parameters - 工具的 zod schema。
 * @returns 去掉 `$schema` 方言标记的 JSON Schema 对象。
 */
export function toJsonSchema(parameters: z.ZodType): Record<string, unknown> {
  const generated = z.toJSONSchema(parameters, { io: 'input', unrepresentable: 'any' }) as Record<string, unknown>
  const { $schema: _dialect, ...rest } = generated
  return rest
}

/**
 * 把带类型的工具实现包装成注册表定义。
 *
 * 返回的定义每次调用都会校验原始参数，于是工具实现可以信任自己的参数类型，
 * 不必重复做检查。
 *
 * @param spec - 名字、描述、schema 与带类型的实现。
 * @returns 注册表保存的定义。
 */
export function defineTool<S extends z.ZodType>(spec: ToolSpec<S>): ToolDefinition {
  return {
    name: spec.name,
    description: spec.description,
    parameters: spec.parameters,
    schema: toJsonSchema(spec.parameters),
    timeoutMs: spec.timeoutMs ?? 120_000,
    execute: async (raw, context) => spec.execute(spec.parameters.parse(raw), context),
  }
}

/**
 * 构造一个模型能读懂、并能据此反应的失败结果。
 *
 * @param message - 面向模型的解释。
 * @param code - 用于诊断的稳定错误码。
 * @returns 错误输出。
 */
export function toolError(message: string, code = 'TOOL_ERROR'): ToolOutput {
  return { content: `Error (${code}): ${message}`, isError: true }
}

/**
 * 面向模型的工具注册表，连同执行管线。
 */
export class ToolRegistry extends Service {
  readonly _tools = new Map<string, ToolDefinition>()

  /**
   * @param ctx - 所属上下文；服务把自己注册为 `tools`。
   */
  constructor(ctx: Context) {
    super(ctx, 'tools')
  }

  /**
   * 注册一个工具。
   *
   * @param definition - 要发布的工具。
   * @returns 把它撤下来的 disposer。
   * @throws {HarnessError} 名字已被占用时抛 `DUPLICATE_TOOL`。
   */
  register(definition: ToolDefinition): () => void {
    if (this._tools.has(definition.name)) {
      throw new HarnessError('DUPLICATE_TOOL', `tool "${definition.name}" is already registered`)
    }
    return this.ctx.effect(() => {
      this._tools.set(definition.name, definition)
      return () => {
        this._tools.delete(definition.name)
      }
    }, `ctx.tools.register(${definition.name})`)
  }

  /**
   * 查找一个工具。
   *
   * @param name - 工具名。
   * @returns 该定义；未注册时返回 `undefined`。
   */
  get(name: string): ToolDefinition | undefined {
    return this._tools.get(name)
  }

  /** @returns 已注册的定义，按注册顺序排列。 */
  list(): ToolDefinition[] {
    return [...this._tools.values()]
  }

  /** @returns 随每次模型请求发出的 JSON Schema。 */
  schemas(): ToolSchema[] {
    return this.list().map((tool) => ({
      name: tool.name,
      description: tool.description,
      parameters: tool.schema,
    }))
  }

  /**
   * 通过管线执行一次模型请求的调用。
   *
   * @param call - 被请求的调用。
   * @param context - 执行时的环境状态。
   * @returns 落定后的结果；失败也是一种结果，不会抛异常。
   */
  async execute(call: ToolCall, context: ToolExecutionContext): Promise<ToolResult> {
    const definition = this._tools.get(call.name)
    const exec: ToolExecution = { call, definition, context, signal: context.signal }
    const started = Date.now()

    this.ctx.emit('tool/start', call, definition)

    let output: ToolOutput
    try {
      output = await this.ctx.waterfall('tools/execute', exec, () => this._invoke(exec))
    } catch (error) {
      output = toolError(errorMessage(error), 'TOOL_THREW')
    }

    const result: ToolResult = {
      callId: call.id,
      name: call.name,
      content: output.content,
      isError: output.isError === true,
      durationMs: Date.now() - started,
    }
    this.ctx.emit('tool/end', result)
    return result
  }

  /**
   * 校验参数并执行工具。
   *
   * @param exec - 执行记录。
   * @returns 工具输出，或一条说明哪里出错的失败结果。
   */
  async _invoke(exec: ToolExecution): Promise<ToolOutput> {
    if (!exec.definition) {
      const available = this.list().map((tool) => tool.name).join(', ')
      return toolError(`unknown tool "${exec.call.name}". Available tools: ${available || 'none'}`, 'UNKNOWN_TOOL')
    }

    let args: unknown
    try {
      args = JSON.parse(exec.call.arguments || '{}')
    } catch (error) {
      return toolError(`arguments for "${exec.call.name}" are not valid JSON: ${errorMessage(error)}`, 'BAD_ARGUMENTS')
    }

    try {
      return await exec.definition.execute(args, exec.context)
    } catch (error) {
      if (error instanceof z.ZodError) {
        return toolError(`invalid arguments for "${exec.call.name}": ${z.prettifyError(error)}`, 'BAD_ARGUMENTS')
      }
      return toolError(errorMessage(error), 'TOOL_FAILED')
    }
  }
}

export default ToolRegistry
