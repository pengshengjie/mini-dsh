/**
 * 面向编码 agent 的默认提示词段落。
 *
 * 提示词是模型可见的产品文案：它说明 agent 是什么、身处什么环境、按什么方式工作。
 * 改它的效果与改循环本身相当，所以它单独成为一个可以整体替换的插件。
 *
 * @module mini-dsh/core/system-prompt/builtin
 */

import type { Context } from '@deepseek-ai/cordis'

/** 用于诊断的插件名。 */
export const name = 'system-prompt-builtin'

/** 这个插件向哪个注册表投稿。 */
export const inject = ['systemPrompt']

/**
 * 注册身份、环境与工作约定三段提示词。
 *
 * @param ctx - 提供 `ctx.systemPrompt` 的上下文。
 */
export function apply(ctx: Context): void {
  ctx.systemPrompt.register({
    name: 'identity',
    order: 0,
    render: () =>
      [
        'You are mini-dsh, a terminal coding agent.',
        'You help with software engineering tasks in the current working directory.',
        'Prefer doing the work with the tools you have over describing what could be done.',
        'Answer in the language the user writes in.',
      ].join('\n'),
  })

  ctx.systemPrompt.register({
    name: 'environment',
    order: 10,
    render: (context) =>
      [
        'Environment:',
        `- working directory: ${context.cwd}`,
        `- platform: ${context.platform}`,
        `- date: ${context.date}`,
        `- model: ${context.model}`,
      ].join('\n'),
  })

  ctx.systemPrompt.register({
    name: 'working-agreement',
    order: 20,
    render: () =>
      [
        'Working agreement:',
        '- Read a file before editing it.',
        '- Keep tool output small; pass narrow commands and read specific ranges.',
        '- Report what you verified, and say plainly when something failed.',
        '- Do not invent file contents, command output, or test results.',
      ].join('\n'),
  })
}
