import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

/**
 * 浏览器端构建配置。
 *
 * 入口是 `src/client/web`（引导内核），产物输出到 `dist/client`，
 * 由 `host/webserver` 直接托管。与 DSH 的 `apps/web` + `client/web` 结构对应。
 */
export default defineConfig({
  root: 'src/client/web',
  plugins: [react()],
  build: {
    outDir: '../../../dist/client',
    emptyOutDir: true,
    target: 'es2022',
  },
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:62620',
    },
  },
})
