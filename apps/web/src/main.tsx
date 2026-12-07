/**
 * 浏览器端引导入口。
 *
 * 只做三件事：挂载 React、注入样式、把根组件交给 `ui-chat`。
 * 对应 DSH 的 `packages/client/web`（引导内核）与 `packages/client/ui-chat`（界面）。
 *
 * @module mini-dsh/client/web
 */

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { ChatApp } from '@/packages/client/ui-chat/src/client/ChatView.tsx'
import '@/packages/client/web/src/base.css'

const container = document.getElementById('root')
if (!container) throw new Error('missing #root')

createRoot(container).render(
  <StrictMode>
    <ChatApp />
  </StrictMode>,
)
