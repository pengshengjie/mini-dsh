/**
 * 技能接缝：一组可被模型按需加载的说明文档。
 *
 * 服务只维护目录（名字 + 一句话描述）；正文由提供者在被读取时才加载，
 * 这样 skill 再多也不会撑爆提示词。对应 DSH 的 `packages/skill/skill`。
 *
 * @module mini-dsh/skill/skill
 */

import { Service, type Context } from '@deepseek-ai/cordis'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 技能目录。 */
    skills: SkillsService
  }
}

/** 技能来源。 */
export type SkillSource = 'project' | 'user' | 'runtime' | (string & {})

/** 目录里的一条技能摘要。 */
export interface SkillSummary {
  /** 技能名，模型用它来调用。 */
  name: string
  /** 一句话描述，进入提示词。 */
  description: string
  /** 来源。 */
  source: SkillSource
}

/** 一条完整技能。 */
export interface SkillDefinition extends SkillSummary {
  /** 正文（Markdown）。 */
  body: string
  /** 来源文件路径，便于诊断。 */
  path?: string
}

/** 提供者写目录时提交的记录。 */
export type SkillRegistration = SkillDefinition

/** 目录快照。 */
export interface SkillCatalogSnapshot {
  /** 全部技能摘要。 */
  skills: SkillSummary[]
}

/** 技能来源实现。 */
export interface SkillProvider {
  /** 提供者名字，用于诊断。 */
  readonly name: string
  /** @returns 它能提供的全部技能摘要。 */
  list(): SkillSummary[] | Promise<SkillSummary[]>
  /**
   * 读取一条技能的正文。
   *
   * @param name - 技能名。
   * @returns 技能；不存在时为 `undefined`。
   */
  get(name: string): SkillDefinition | undefined | Promise<SkillDefinition | undefined>
}

/**
 * 技能目录服务的实现。
 *
 * 手工注册的技能优先于提供者发现的技能（同名时覆盖）。
 */
export class SkillsService extends Service {
  private readonly _providers: SkillProvider[] = []
  private readonly _registered = new Map<string, SkillDefinition>()

  /**
   * @param ctx - 所属上下文；服务把自己注册为 `skills`。
   */
  constructor(ctx: Context) {
    super(ctx, 'skills')
  }

  /**
   * 注册一个提供者。
   *
   * @param create - 由控制对象构造提供者的工厂。
   * @returns 注销函数。
   */
  registerProvider(create: () => SkillProvider): () => void {
    return this.ctx.effect(() => {
      const provider = create()
      this._providers.push(provider)
      return () => {
        const index = this._providers.indexOf(provider)
        if (index >= 0) this._providers.splice(index, 1)
      }
    }, 'ctx.skills.registerProvider')
  }

  /**
   * 直接注册一条技能。
   *
   * @param skill - 技能定义。
   * @returns 注销函数。
   */
  register(skill: SkillRegistration): () => void {
    return this.ctx.effect(() => {
      this._registered.set(skill.name, skill)
      return () => {
        this._registered.delete(skill.name)
      }
    }, `ctx.skills.register(${skill.name})`)
  }

  /**
   * 列出全部技能摘要。
   *
   * @returns 按名字排序的摘要；同名时手工注册的版本优先。
   */
  async list(): Promise<SkillSummary[]> {
    const byName = new Map<string, SkillSummary>()
    for (const provider of this._providers) {
      for (const summary of await provider.list()) {
        if (!byName.has(summary.name)) byName.set(summary.name, summary)
      }
    }
    for (const skill of this._registered.values()) {
      byName.set(skill.name, { name: skill.name, description: skill.description, source: skill.source })
    }
    return [...byName.values()].sort((left, right) => left.name.localeCompare(right.name))
  }

  /**
   * 读取一条技能的正文。
   *
   * @param name - 技能名。
   * @returns 技能定义；不存在时为 `undefined`。
   */
  async get(name: string): Promise<SkillDefinition | undefined> {
    const manual = this._registered.get(name)
    if (manual) return manual
    for (const provider of this._providers) {
      const skill = await provider.get(name)
      if (skill) return skill
    }
    return undefined
  }

  /**
   * 取目录快照。
   *
   * @returns 全部技能摘要。
   */
  async snapshot(): Promise<SkillCatalogSnapshot> {
    return { skills: await this.list() }
  }
}

export default SkillsService
