/**
 * 插件管理页：列出本地插件，就地启用或停用。
 *
 * 与 DSH 的 `packages/client/ui-plugin-manager` 对应，只保留最小能力：
 * 列表、状态、开关。
 *
 * @module mini-dsh/client/ui-plugin-manager
 */

import { useCallback, useEffect, useState } from 'react'
import { rpc } from '@/packages/client/connection/src/client/connection.ts'

/** 插件视图（与宿主 `boot/plugin-manager` 对齐）。 */
interface PluginView {
  name: string
  version: string
  description: string
  enabled: boolean
  error?: string
}

/** 面板属性。 */
export interface PluginManagerProps {
  /** 是否展开。 */
  open: boolean
  /** 关闭回调。 */
  onClose: () => void
}

/** 插件管理面板。 */
export function PluginManager({ open, onClose }: PluginManagerProps): React.JSX.Element | null {
  const [plugins, setPlugins] = useState<PluginView[]>([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')

  const refresh = useCallback(async () => {
    try {
      setPlugins(await rpc<PluginView[]>('plugin.list'))
      setError('')
    } catch (failure) {
      setError((failure as Error).message)
    }
  }, [])

  useEffect(() => {
    if (open) void refresh()
  }, [open, refresh])

  const toggle = useCallback(
    async (plugin: PluginView) => {
      setBusy(plugin.name)
      try {
        await rpc(plugin.enabled ? 'plugin.disable' : 'plugin.enable', { name: plugin.name })
        await refresh()
      } catch (failure) {
        setError((failure as Error).message)
      } finally {
        setBusy('')
      }
    },
    [refresh],
  )

  if (!open) return null

  return (
    <section className="plugins">
      <header>
        <strong>插件</strong>
        <button type="button" className="ghost" onClick={onClose}>
          收起
        </button>
      </header>
      {error && <div className="error">{error}</div>}
      {plugins.length === 0 && <div className="empty">插件目录是空的。把包放进 ~/.mini-dsh/plugins 再刷新。</div>}
      <ul>
        {plugins.map((plugin) => (
          <li key={plugin.name} className={plugin.enabled ? 'on' : 'off'}>
            <div className="info">
              <span className="name">{plugin.name}</span>
              <span className="version">v{plugin.version}</span>
              <span className="description">{plugin.description}</span>
              {plugin.error && <span className="error">{plugin.error}</span>}
            </div>
            <button
              type="button"
              className={plugin.enabled ? 'deny' : 'allow'}
              disabled={busy === plugin.name}
              onClick={() => void toggle(plugin)}
            >
              {plugin.enabled ? '停用' : '启用'}
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}
