// Resolve the `@/` alias to the repository root at import time.
//
// `@/packages/core/tools/src/index.ts` and `@/apps/cli/src/bin.ts` both resolve
// against the directory holding this file's parent, so a package imports another
// package by its repository path instead of counting `../`.

import { registerHooks } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, resolve } from 'node:path'

/** Repository root: this file lives in `scripts/`. */
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** Alias prefix every repository-relative specifier starts with. */
const PREFIX = '@/'

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (!specifier.startsWith(PREFIX)) return nextResolve(specifier, context)
    return {
      url: pathToFileURL(resolve(root, specifier.slice(PREFIX.length))).href,
      shortCircuit: true,
    }
  },
})
