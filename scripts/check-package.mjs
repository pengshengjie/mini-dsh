/**
 * 发布前检查：tarball 会出现什么、缺什么。
 *
 * npm 只会打包 `files` 里列出的目录加上几个固定文件，所以这里先在本机把清单
 * 打出来，避免把 `tests/`、`.env` 之类的边角料带上，也避免漏掉 README 或许可文件。
 *
 * @module mini-dsh/scripts/check-package
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const root = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))

const problems = []

if (pkg.private === true) problems.push('package.json 仍然是 private，无法发布')
if (!pkg.engines?.node) problems.push('缺少 engines.node；本包依赖 Node 的原生 TypeScript 执行')
if (!pkg.publishConfig?.access) problems.push('缺少 publishConfig.access')

for (const name of ['mini-dsh']) {
  const entry = pkg.bin?.[name]
  if (!entry) problems.push(`缺少 bin.${name}`)
  else if (!existsSync(join(root, entry))) problems.push(`bin.${name} 指向的文件不存在：${entry}`)
}

for (const file of ['LICENSE', 'NOTICE', 'README.md', 'README.en.md']) {
  if (!existsSync(join(root, file))) problems.push(`缺少 ${file}`)
}

/** 递归列出目录下的文件。 */
function walk(dir, prefix) {
  const out = []
  for (const entry of readdirSync(join(root, dir))) {
    const relative = `${prefix}/${entry}`
    if (statSync(join(root, dir, entry)).isDirectory()) out.push(...walk(`${dir}/${entry}`, relative))
    else out.push(relative)
  }
  return out
}

const included = []
for (const entry of pkg.files ?? []) {
  if (!existsSync(join(root, entry))) {
    problems.push(
      entry === 'lib'
        ? 'files 里的路径不存在：lib（先跑 pnpm run build 生成发布产物）'
        : `files 里的路径不存在：${entry}`,
    )
    continue
  }
  if (statSync(join(root, entry)).isDirectory()) included.push(...walk(entry, entry))
  else included.push(entry)
}

const forbidden = included.filter((file) => /(^|\/)(\.env|node_modules|tests)\//.test(file) || file.endsWith('.env'))
if (forbidden.length > 0) problems.push(`会被打进 tarball 的敏感/无关文件：${forbidden.join(', ')}`)

console.log(`mini-dsh@${pkg.version} 将包含 ${included.length} 个文件：`)
for (const file of included) console.log(`  ${file}`)
console.log(`外加 npm 固定包含的 package.json、README、LICENSE。`)

if (problems.length > 0) {
  console.error('\n有问题：')
  for (const problem of problems) console.error(`  - ${problem}`)
  process.exit(1)
}

console.log('\n发布检查通过。')
