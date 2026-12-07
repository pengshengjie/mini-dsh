/**
 * `/` 唤起菜单：输入框里打 `/` 弹出已登记的命令，回车或点击执行。
 *
 * @module mini-dsh/client/ui-input-trigger
 */

import { useCallback, useEffect, useMemo, useState } from 'react'
import { rpc } from '@/packages/client/connection/src/client/connection.ts'

/** 一条已登记的命令。 */
export interface CommandRow {
  name: string
  description: string
}

/** 属性。 */
export interface MenuViewProps {
  /** 草稿的当前文本。 */
  draft: string
  /** 选中一条命令。 */
  onPick: (name: string) => void
  /** 菜单是否展开。 */
  open: boolean
  /** 关闭菜单。 */
  onClose: () => void
}

/** 菜单里最多显示多少条。 */
const MAX_ROWS = 8

/**
 * 取草稿里 `/` 之后的部分作为过滤词。
 *
 * @param draft - 草稿文本。
 * @returns 过滤词；草稿不以 `/` 开头时返回 `undefined`。
 */
export function commandToken(draft: string): string | undefined {
  if (!draft.startsWith('/')) return undefined
  // 第二个 `/` 之前是命令名；带参数的整行交给宿主解析。
  return draft.slice(1).split(/\s/)[0] ?? ''
}

/** `/` 命令菜单。 */
export function MenuView({ draft, onPick, open, onClose }: MenuViewProps): React.JSX.Element | null {
  const [commands, setCommands] = useState<CommandRow[]>([])
  const [active, setActive] = useState(0)

  useEffect(() => {
    if (!open) return
    void rpc<CommandRow[]>('command.list').then(setCommands).catch(() => setCommands([]))
  }, [open])

  const token = commandToken(draft) ?? ''
  const rows = useMemo(
    () => commands.filter((command) => command.name.startsWith(token)).slice(0, MAX_ROWS),
    [commands, token],
  )

  useEffect(() => { setActive(0) }, [token])

  const pick = useCallback((name: string) => {
    onPick(name)
    onClose()
  }, [onClose, onPick])
  // 菜单打开时接管上下键与回车。
  useEffect(() => {
    if (!open || rows.length === 0) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        setActive((index) => (index + 1) % rows.length)
      } else if (event.key === 'ArrowUp') {
        event.preventDefault()
        setActive((index) => (index - 1 + rows.length) % rows.length)
      } else if (event.key === 'Enter') {
        event.preventDefault()
        const row = rows[active]
        if (row) pick(row.name)
      } else if (event.key === 'Escape') {
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [active, onClose, open, pick, rows])

  if (!open || rows.length === 0) return null

  return (
    <div className="menu" role="listbox" aria-label="命令">
      {rows.map((command, index) => (
        <button
          key={command.name}
          type="button"
          role="option"
          aria-selected={index === active}
          className={index === active ? 'menu-row on' : 'menu-row'}
          onMouseEnter={() => setActive(index)}
          onClick={() => pick(command.name)}
        >
          <span className="name">/{command.name}</span>
          <span className="description">{command.description}</span>
        </button>
      ))}
    </div>
  )
}
