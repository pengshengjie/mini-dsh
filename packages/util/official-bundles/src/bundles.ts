/**
 * 安装自带的 bundle 清单：profile 模板如何拼装一个 profile。
 *
 * @module mini-dsh/util/official-bundles
 */

/** 安装自带、profile 首次打开时使用的默认值。 */
export interface ProfileTemplate {
  /** 有序的 bundle 层列表。 */
  bundles: readonly string[]
}

/** 随源码发布的 profile 模板，按名字索引。 */
export const PROFILE_TEMPLATES: Record<string, ProfileTemplate> = {
  web: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'] },
  tui: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-tui'] },
  headless: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-headless'] },
}

/** `dsh plugin` 初始化一个没有模板的名字时使用的 bundle 列表。 */
export const DEFAULT_PROFILE_BUNDLES: readonly string[] = ['@deepseek-ai/dsh-base']
