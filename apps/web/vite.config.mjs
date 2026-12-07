/**
 * 浏览器端构建配置。
 *
 * 入口是 `apps/web`（编译壳），产物输出到 `apps/web/dist`，
 * 由 `host/webserver` 直接托管。
 *
 * `--mode poll`（或 `DSH_WEB_POLL`）把监听器切到轮询：网络挂载不投递
 * inotify 事件，原生监听只会看到首次构建。
 */

import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const root = fileURLToPath(new URL('../..', import.meta.url))
const poll = process.env.DSH_WEB_POLL === 'true'

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  plugins: [react()],
  resolve: {
    alias: { '@': root },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
    watch: poll ? { usePolling: true, interval: Number(process.env.DSH_WEB_POLL_INTERVAL ?? 500) } : null,
  },
  server: {
    port: 5173,
    proxy: { '/api': 'http://127.0.0.1:62620' },
  },
})
