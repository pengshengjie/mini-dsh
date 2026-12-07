/**
 * 文件系统技能提供者：扫描目录里的 `SKILL.md`。
 *
 * 文件格式与 DSH 一致：YAML frontmatter 提供 `name` 与 `description`，
 * 空行之后是正文。项目目录优先于用户目录，同名时项目里的那份生效。
 * 对应 DSH 的 `packages/skill/skill-filesystem`。
 *
 * @module mini-dsh/skill/skill-filesystem
 */

import { readFile, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { SkillDefinition, SkillProvider, SkillSource, SkillSummary } from '@/packages/skill/skill/src/index.ts'

/** 用于诊断的插件名。 */
export const name = 'skill-filesystem'

/** 依赖：技能目录与提示词。 */
export const inject = ['skills', 'systemPrompt']

/** 配置。 */
export interface Config {
  /** 要扫描的目录，按优先级从高到低。 */
  roots: string[]
}

/** 从 `SKILL.md` 解析出的内容。 */
export interface ParsedSkill {
  /** 技能名。 */
  name: string
  /** 一句话描述。 */
  description: string
  /** 正文。 */
  body: string
}

/**
 * 解析带 YAML frontmatter 的技能文件。
 *
 * 只支持 `key: value` 这种最小形式——够用且不引入 YAML 依赖。
 *
 * @param text - 文件内容。
 * @returns 解析结果；缺少 frontmatter 或 `name` 时返回 `undefined`。
 */
export function parseSkillFile(text: string): ParsedSkill | undefined {
  const normalized = text.replace(/\r\n/g, '\n')
  if (!normalized.startsWith('---\n')) return undefined

  const end = normalized.indexOf('\n---', 3)
  if (end < 0) return undefined

  const header = normalized.slice(4, end)
  const body = normalized.slice(end + 4).replace(/^\n+/, '')

  let skillName = ''
  let description = ''
  for (const line of header.split('\n')) {
    const match = /^([A-Za-z_-]+):\s*(.*)$/.exec(line.trim())
    if (!match) continue
    const [, key, raw] = match
    const value = (raw ?? '').replace(/^['"]|['"]$/g, '')
    if (key === 'name') skillName = value
    if (key === 'description') description = value
  }

  if (!skillName) return undefined
  return { name: skillName, description, body }
}

/**
 * 扫描若干目录的提供者。
 */
export class FileSystemSkillProvider implements SkillProvider {
  readonly name = 'filesystem'
  private readonly _roots: { dir: string; source: SkillSource }[]

  /**
   * @param roots - 目录与它对应的来源标签，按优先级从高到低。
   */
  constructor(roots: { dir: string; source: SkillSource }[]) {
    this._roots = roots
  }

  /** @returns 全部可发现的技能摘要。 */
  async list(): Promise<SkillSummary[]> {
    const found = new Map<string, SkillSummary>()
    for (const root of this._roots) {
      for (const summary of await this._scan(root)) {
        if (!found.has(summary.name)) found.set(summary.name, summary)
      }
    }
    return [...found.values()]
  }

  /**
   * 读取一条技能的正文。
   *
   * @param name - 技能名。
   * @returns 技能定义；不存在时为 `undefined`。
   */
  async get(name: string): Promise<SkillDefinition | undefined> {
    for (const root of this._roots) {
      const file = join(root.dir, name, 'SKILL.md')
      const parsed = parseSkillFile(await readFile(file, 'utf8').catch(() => ''))
      if (parsed) return { ...parsed, source: root.source, path: file }
    }
    return undefined
  }

  /**
   * 扫描一个根目录。
   *
   * @param root - 目录与来源。
   * @returns 该目录下的技能摘要。
   */
  private async _scan(root: { dir: string; source: SkillSource }): Promise<SkillSummary[]> {
    const entries = await readdir(root.dir).catch(() => [])
    const summaries: SkillSummary[] = []

    for (const entry of entries) {
      const file = join(root.dir, entry, 'SKILL.md')
      const info = await stat(file).catch(() => undefined)
      if (!info?.isFile()) continue
      const parsed = parseSkillFile(await readFile(file, 'utf8').catch(() => ''))
      if (!parsed) continue
      summaries.push({ name: parsed.name, description: parsed.description, source: root.source })
    }

    return summaries
  }
}

/**
 * 挂载提供者，并往系统提示词里加一段技能目录。
 *
 * @param ctx - 上下文，提供 `ctx.skills` 与 `ctx.systemPrompt`。
 * @param config - 要扫描的目录。
 */
export function apply(ctx: Context, config: Config): void {
  const provider = new FileSystemSkillProvider(
    config.roots.map((dir) => ({ dir, source: dir.includes('.mini-dsh') ? 'user' : 'project' })),
  )
  ctx.skills.registerProvider(() => provider)

  ctx.systemPrompt.register({
    name: 'skills',
    order: 30,
    render: async () => {
      const skills = await ctx.skills.list()
      if (skills.length === 0) return ''
      const lines = skills.map((skill) => `- ${skill.name}: ${skill.description}`)
      return ['可用技能（需要时用 skill 工具读取全文再执行）：', ...lines].join('\n')
    },
  })
}
