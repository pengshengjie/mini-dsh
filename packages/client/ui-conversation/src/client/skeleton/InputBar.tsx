/**
 * 输入栏：文本框加一排控件——`/` 唤起菜单、审批权限、模型选择、发送/停止。
 *
 * @module mini-dsh/client/ui-conversation
 */

import { useCallback, useState } from 'react'
import { ModelSelect } from '@/packages/client/ui-model-selection/src/client/ModelSelect.tsx'
import { PermissionSelect } from '@/packages/client/ui-permission-presets/src/client/PermissionSelect.tsx'
import { MenuView, commandToken } from '@/packages/client/ui-input-trigger/src/client/MenuView.tsx'

/** 输入栏属性。 */
export interface InputBarProps {
  /** 当前模型标识。 */
  model: string
  /** 选中模型。 */
  onModelChange: (model: string) => void
  /** 是否有轮次在跑；跑着时主按钮是停止。 */
  busy: boolean
  /** 发送一条消息。 */
  onSubmit: (text: string) => Promise<void> | void
  /** 停止当前轮次。 */
  onStop: () => void
  /** 执行一条 `/` 命令。 */
  onCommand: (name: string, input: string) => Promise<void> | void
  /** 计划模式是否激活；激活时占位文案提示只读。 */
  planning?: boolean
}

/** 输入栏。 */
export function InputBar({
  model,
  onModelChange,
  busy,
  onSubmit,
  onStop,
  onCommand,
  planning = false,
}: InputBarProps): React.JSX.Element {
  const [draft, setDraft] = useState('')
  const [menuDismissed, setMenuDismissed] = useState(false)
  const token = commandToken(draft)
  // 草稿以 `/` 开头且还没有参数时菜单打开；选中或 Esc 之后本次输入不再弹出。
  const menuOpen = token !== undefined && !draft.includes(' ') && !menuDismissed

  const updateDraft = useCallback((value: string) => {
    setDraft(value)
    setMenuDismissed(false)
  }, [])

  const submit = useCallback(async () => {
    const text = draft.trim()
    if (!text || busy) return
    setDraft('')
    setMenuDismissed(false)
    if (text.startsWith('/')) {
      const [name = '', ...rest] = text.slice(1).split(/\s+/)
      await onCommand(name, rest.join(' '))
      return
    }
    await onSubmit(text)
  }, [busy, draft, onCommand, onSubmit])

  const pickCommand = useCallback((name: string) => {
    setDraft(`/${name} `)
    setMenuDismissed(true)
  }, [])

  return (
    <footer className="composer">
      <MenuView
        draft={draft}
        open={menuOpen}
        onPick={pickCommand}
        onClose={() => setMenuDismissed(true)}
      />

      <textarea
        rows={2}
        value={draft}
        placeholder={planning ? '计划模式：只读工具可用，先调查再调用 plan 退出' : '说点什么，Enter 发送，Shift+Enter 换行；输入 / 唤起命令'}
        onChange={(event) => updateDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.shiftKey) return
          // 菜单打开时回车由菜单接管（选中一条命令）。
          if (menuOpen) return
          event.preventDefault()
          void submit()
        }}
      />

      <div className="composer-row">
        <div className="composer-left">
          <button
            type="button"
            className="ghost"
            title="唤起命令菜单"
            aria-haspopup="listbox"
            aria-expanded={menuOpen}
            onClick={() => updateDraft(menuOpen ? '' : '/')}
          >
            /
          </button>
          <PermissionSelect />
        </div>

        <div className="composer-right">
          <ModelSelect value={model} onChange={onModelChange} />
          {busy ? (
            <button type="button" className="stop" onClick={onStop}>
              停止
            </button>
          ) : (
            <button type="button" className="send" disabled={draft.trim() === ''} onClick={() => void submit()}>
              发送
            </button>
          )}
        </div>
      </div>
    </footer>
  )
}
