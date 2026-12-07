/**
 * 模型选择：输入框里的下拉，选中后写进设置。
 *
 * @module mini-dsh/client/ui-model-selection
 */

import { useCallback, useEffect, useState } from 'react'
import { rpc } from '@/packages/client/connection/src/client/connection.ts'

/** 模型列表项。 */
export interface ModelOption {
  provider: string
  model: string
  label: string
}

/** 属性。 */
export interface ModelSelectProps {
  /** 当前模型标识。 */
  value: string
  /** 选中后回调。 */
  onChange: (model: string) => void
  /** 锁定时不可选。 */
  locked?: boolean
}

/** 模型下拉。 */
export function ModelSelect({ value, onChange, locked = false }: ModelSelectProps): React.JSX.Element {
  const [models, setModels] = useState<ModelOption[]>([])

  useEffect(() => {
    void rpc<{ current: string; models: ModelOption[] }>('models.list')
      .then((catalog) => setModels(catalog.models))
      .catch(() => setModels([]))
  }, [])

  const choose = useCallback(
    async (model: string) => {
      onChange(model)
      await rpc('settings.update', { patch: { model } }).catch(() => undefined)
    },
    [onChange],
  )

  return (
    <select
      className="model-select"
      value={value}
      disabled={locked}
      aria-label="模型"
      title="选择模型"
      onChange={(event) => void choose(event.target.value)}
    >
      {models.length === 0 && <option value={value}>{value || '模型'}</option>}
      {models.map((option) => (
        <option key={option.model} value={option.model}>
          {option.label}
        </option>
      ))}
    </select>
  )
}
