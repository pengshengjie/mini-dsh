/**
 * 启动期环境快照：记录每个值来自哪一层，插件通过它而不是扁平的 `process.env` 解析。
 *
 * @module mini-dsh/util/launch-environment
 */

import type { Context } from '@deepseek-ai/cordis'

/** 值的来源层，从最可信到最不可信。 */
export type LaunchEnvironmentSource = 'process' | 'project-env' | 'user-env'

/** 层顺序，最可信在前。 */
const SOURCE_ORDER: readonly LaunchEnvironmentSource[] = ['process', 'project-env', 'user-env']

/** 一个解析出的变量，以及它来自哪一层。 */
export interface LaunchEnvironmentEntry {
  /** 该层提供的值。 */
  value: string
  /** 提供它的层。 */
  source: LaunchEnvironmentSource
  /** 提供它的文件绝对路径；`process` 层没有。 */
  path?: string
}

/** 一次启动的冻结环境。 */
export interface LaunchEnvironmentSnapshot {
  /**
   * 按可信顺序解析一个名字。
   *
   * @param name - 变量名。
   * @returns 胜出的条目；没有任何层提供时返回 `undefined`。
   */
  get(name: string): LaunchEnvironmentEntry | undefined
  /**
   * 只在指定层里解析一个名字。
   *
   * @param name - 变量名。
   * @param sources - 允许的层，保持规范的可信顺序。
   * @returns 第一个匹配的条目。
   */
  getFrom(name: string, sources: readonly LaunchEnvironmentSource[]): LaunchEnvironmentEntry | undefined
}

/**
 * Windows 上环境变量名不区分大小写，其它平台区分。
 *
 * @param name - 写出来的变量名。
 * @returns 存取用的键。
 */
function lookupKey(name: string): string {
  return process.platform === 'win32' ? name.toUpperCase() : name
}

/** 一层的原始内容。 */
export interface LaunchEnvironmentLayerInput {
  source: LaunchEnvironmentSource
  /** 该层背后文件的绝对路径；`process` 层省略。 */
  path?: string
  values: Readonly<Record<string, string>>
}

/**
 * 由各层内容构造快照。
 *
 * @param layers - 任意顺序的层；结果按规范可信顺序检索。
 * @returns 不可变快照。
 */
export function createLaunchEnvironmentSnapshot(layers: readonly LaunchEnvironmentLayerInput[]): LaunchEnvironmentSnapshot {
  const bySource = new Map<LaunchEnvironmentSource, { path?: string; values: Map<string, string> }>()
  for (const layer of layers) {
    bySource.set(layer.source, {
      ...layer.path === undefined ? {} : { path: layer.path },
      values: new Map(Object.entries(layer.values).map(([name, value]) => [lookupKey(name), value])),
    })
  }
  const getFrom = (name: string, sources: readonly LaunchEnvironmentSource[]): LaunchEnvironmentEntry | undefined => {
    const key = lookupKey(name)
    for (const source of SOURCE_ORDER) {
      if (!sources.includes(source)) continue
      const layer = bySource.get(source)
      const value = layer?.values.get(key)
      if (value === undefined) continue
      return { value, source, ...layer?.path === undefined ? {} : { path: layer.path } }
    }
    return undefined
  }
  return { get: name => getFrom(name, SOURCE_ORDER), getFrom }
}

/** 启动器在任何配置条目挂载之前填入本次快照的上下文槽位。 */
export const DSH_LAUNCH_ENVIRONMENT_KEY = 'launchEnvironment'

/**
 * 取启动器的快照；宿主没提供时退回只含继承环境的一层。
 *
 * @param ctx - 消费插件的上下文。
 * @returns 用于解析用户可见取值的快照。
 */
export function launchEnvironmentOf(ctx: Context): LaunchEnvironmentSnapshot {
  return ctx.get(DSH_LAUNCH_ENVIRONMENT_KEY)
    ?? createLaunchEnvironmentSnapshot([{ source: 'process', values: process.env as Record<string, string> }])
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 本次运行的启动器环境快照。 */
    launchEnvironment?: LaunchEnvironmentSnapshot
  }
}
