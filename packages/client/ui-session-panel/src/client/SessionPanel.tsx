/**
 * 会话列表：列出内存与磁盘上的会话，点一条就切过去。
 *
 * 对应 DSH 的 `packages/client/ui-session`（精简版只保留列表与切换）。
 *
 * @module mini-dsh/client/ui-session-list
 */

import { useCallback, useEffect, useState } from 'react'
import { rpc } from '@/packages/client/connection/src/client/connection.ts'

/** 会话视图（与网关 `session.list` 对齐）。 */
interface SessionRow {
  id: string
  createdAt: number
  cwd: string
  model: string
  running: boolean
  live: boolean
}

/** 面板属性。 */
export interface SessionListProps {
  /** 是否展开。 */
  open: boolean
  /** 当前会话 id。 */
  current: string | null
  /** 关闭回调。 */
  onClose: () => void
  /** 选中一个会话。 */
  onOpen: (id: string) => void
}

/**
 * 把时间戳渲染成短时间。
 *
 * @param stamp - 毫秒时间戳。
 * @returns 本地 `MM-DD HH:mm`。
 */
function when(stamp: number): string {
  const date = new Date(stamp)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** 会话列表面板。 */
export function SessionList({ open, current, onClose, onOpen }: SessionListProps): React.JSX.Element | null {
  const [sessions, setSessions] = useState<SessionRow[]>([])
  const [error, setError] = useState('')

  const refresh = useCallback(async () => {
    try {
      setSessions(await rpc<SessionRow[]>('session.list'))
      setError('')
    } catch (failure) {
      setError((failure as Error).message)
    }
  }, [])

  useEffect(() => {
    if (open) void refresh()
  }, [open, refresh])

  const choose = useCallback(
    (id: string) => {
      onOpen(id)
      onClose()
    },
    [onClose, onOpen],
  )

  if (!open) return null

  return (
    <section className="plugins">
      <header>
        <strong>会话</strong>
        <button type="button" className="ghost" onClick={() => void refresh()}>
          刷新
        </button>
      </header>
      {error && <div className="error">{error}</div>}
      <ul>
        {sessions.map((session) => (
          <li key={session.id} className={session.id === current ? 'on' : 'off'}>
            <button type="button" className="row-button" onClick={() => choose(session.id)}>
              <span className="name">{session.id.slice(0, 8)}</span>
              <span className="version">{when(session.createdAt)}</span>
              <span className="description">{session.model || (session.live ? '内存中' : '磁盘上')}</span>
              {session.running && <span className="version">运行中</span>}
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}
