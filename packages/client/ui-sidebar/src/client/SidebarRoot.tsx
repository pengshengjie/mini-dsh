/**
 * 侧栏：顶部的新会话按钮，加上按工作区目录分组的会话列表。
 *
 * 工作区不是一个独立实体，而是会话 `cwd` 的聚合：同一个目录下的会话归为一组，
 * 组名取目录的最后一段。这样不需要新的后端接口。
 *
 * @module mini-dsh/client/ui-sidebar
 */

import { useCallback, useEffect, useMemo, useState } from 'react'
import { rpc } from '@/packages/client/connection/src/client/connection.ts'

/** 会话视图（与网关 `session.list` 对齐）。 */
export interface SessionRow {
  id: string
  createdAt: number
  cwd: string
  model: string
  running: boolean
  live: boolean
}

/** 一个工作区：同一个 `cwd` 下的全部会话。 */
interface Workspace {
  /** 工作区目录的绝对路径。 */
  cwd: string
  /** 展示名：目录的最后一段。 */
  name: string
  /** 这个目录下的会话，最近创建的在前。 */
  sessions: SessionRow[]
}

/** 侧栏属性。 */
export interface SidebarRootProps {
  /** 当前会话 id。 */
  current: string | null
  /** 新建一个会话。 */
  onNew: () => void
  /** 切换到一个会话。 */
  onOpen: (id: string) => void
  /** 列表需要刷新时由父组件递增。 */
  revision: number
}

/**
 * 取路径的最后一段作为展示名。
 *
 * @param path - 目录路径。
 * @returns 最后一段；路径为空时返回 `(无目录)`。
 */
function basename(path: string): string {
  const parts = path.split(/[\\/]+/).filter(Boolean)
  return parts.at(-1) ?? '(无目录)'
}

/**
 * 把会话按 `cwd` 分组。
 *
 * @param sessions - 会话列表。
 * @returns 工作区列表，按目录名排序。
 */
function groupByWorkspace(sessions: readonly SessionRow[]): Workspace[] {
  const groups = new Map<string, SessionRow[]>()
  for (const session of sessions) {
    const key = session.cwd || ''
    groups.set(key, [...(groups.get(key) ?? []), session])
  }
  return [...groups.entries()]
    .map(([cwd, rows]) => ({
      cwd,
      name: basename(cwd),
      sessions: [...rows].sort((left, right) => right.createdAt - left.createdAt),
    }))
    .sort((left, right) => left.name.localeCompare(right.name))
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

/** 侧栏。 */
export function SidebarRoot({ current, onNew, onOpen, revision }: SidebarRootProps): React.JSX.Element {
  const [sessions, setSessions] = useState<SessionRow[]>([])
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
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
    void refresh()
  }, [refresh, revision])

  const workspaces = useMemo(() => groupByWorkspace(sessions), [sessions])

  // 没有目录的会话（早期版本写下的）默认折叠，免得淹没真正的工作区。
  const isCollapsed = (cwd: string): boolean => collapsed[cwd] ?? cwd === ''

  return (
    <aside className="sidebar">
      <div className="sidebar-head">
        <span className="brand">mini-dsh</span>
        <button type="button" className="new-session" onClick={onNew} title="新建会话">
          + 新会话
        </button>
      </div>

      {error && <div className="error">{error}</div>}

      <nav className="workspaces" aria-label="工作区">
        {workspaces.length === 0 && <div className="empty">还没有会话</div>}
        {workspaces.map((workspace) => {
          const folded = isCollapsed(workspace.cwd)
          return (
            <section key={workspace.cwd || '(none)'} className="workspace">
              <button
                type="button"
                className="workspace-row"
                aria-expanded={!folded}
                title={workspace.cwd || '(无目录)'}
                onClick={() => setCollapsed((previous) => ({ ...previous, [workspace.cwd]: !folded }))}
              >
                <span className="chevron" aria-hidden>{folded ? '▸' : '▾'}</span>
                <span className="name">{workspace.name}</span>
                <span className="count">{workspace.sessions.length}</span>
              </button>
              {!folded && (
                <ul>
                  {workspace.sessions.map((session) => (
                    <li key={session.id}>
                      <button
                        type="button"
                        className={session.id === current ? 'session on' : 'session'}
                        onClick={() => onOpen(session.id)}
                        title={session.id}
                      >
                        <span className="id">{session.id.slice(0, 8)}</span>
                        <span className="when">{when(session.createdAt)}</span>
                        {session.running && <span className="running">运行中</span>}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )
        })}
      </nav>
    </aside>
  )
}
