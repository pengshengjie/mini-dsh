#!/usr/bin/env node
/**
 * CLI 启动器。
 *
 * 三步：挡住过老的 Node、加载构建产物、把控制权交给 `main()`。
 *
 * 为什么要加载 `lib/` 而不是 `src/index.ts`：Node 拒绝对 `node_modules` 里的文件
 * 做类型擦除（`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`），所以发布到 npm 的
 * 包必须携带编译后的 JavaScript。仓库内开发仍然直接跑 TypeScript（`pnpm start`）。
 *
 * @module mini-dsh/bin
 */

const [major] = process.versions.node.split('.').map(Number)

if (major < 24) {
  console.error(`mini-dsh 需要 Node >= 24，当前是 ${process.versions.node}。`)
  console.error('升级方式：https://nodejs.org/ ，或用 nvm / fnm 切换到 24。')
  process.exit(1)
}

let entry
try {
  entry = await import('../lib/index.js')
} catch (error) {
  if (error.code === 'ERR_MODULE_NOT_FOUND' && String(error.message).includes('lib/index.js')) {
    console.error('未找到构建产物 lib/。')
    console.error('  源码运行：node src/index.ts')
    console.error('  本地打包：pnpm run build')
    process.exit(1)
  }
  throw error
}

process.exitCode = await entry.main(process.argv.slice(2))
