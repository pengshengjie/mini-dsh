/**
 * 系统提示词组装。
 *
 * `ctx.systemPrompt` 持有各插件按序投稿的段落，每个模型步骤渲染一次。
 * 段落以 effect 注册，于是新增指引的插件在卸载时也会把它一并撤掉。
 *
 * @module mini-dsh/core/system-prompt
 */

import { Service, type Context } from '@deepseek-ai/cordis'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 有序的提示词段落及其渲染器。 */
    systemPrompt: SystemPromptService
  }
}

/** 段落渲染器可以读到的事实。 */
export interface PromptContext {
  /** agent 操作所在的工作目录。 */
  cwd: string
  /** 运行时平台，例如 `win32`。 */
  platform: string
  /** 绑定的模型标识。 */
  model: string
  /** 当前日期，ISO 形式，不含时间。 */
  date: string
}

/** 投给系统提示词的一段内容。 */
export interface PromptSection {
  /** 稳定的段落名；同名注册两次属于缺陷。 */
  name: string
  /** 渲染顺序，数值升序。 */
  order: number
  /**
   * 渲染段落正文。
   *
   * @param context - 本次运行的事实。
   * @returns 段落文本；空字符串会被丢弃。
   */
  render(context: PromptContext): string | Promise<string>
}

/**
 * 提示词段落的注册表，以及负责渲染它们的组装器。
 */
export class SystemPromptService extends Service {
  readonly _sections = new Map<string, PromptSection>()

  /**
   * @param ctx - 所属上下文；服务把自己注册为 `systemPrompt`。
   */
  constructor(ctx: Context) {
    super(ctx, 'systemPrompt')
  }

  /**
   * 注册一个段落。
   *
   * @param section - 要投稿的内容。
   * @returns 把它撤下来的 disposer。
   */
  register(section: PromptSection): () => void {
    return this.ctx.effect(() => {
      this._sections.set(section.name, section)
      return () => {
        this._sections.delete(section.name)
      }
    }, `ctx.systemPrompt.register(${section.name})`)
  }

  /** @returns 按渲染顺序排列的已注册段落。 */
  sections(): PromptSection[] {
    return [...this._sections.values()].sort((left, right) => left.order - right.order)
  }

  /**
   * 组装完整的系统提示词。
   *
   * @param context - 本次运行的事实。
   * @returns 用空行连接的段落文本，空段落被省略。
   */
  async assemble(context: PromptContext): Promise<string> {
    const parts: string[] = []
    for (const section of this.sections()) {
      const text = (await section.render(context)).trim()
      if (text) parts.push(text)
    }
    return parts.join('\n\n')
  }
}

export default SystemPromptService
