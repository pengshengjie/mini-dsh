/**
 * 审批权限：输入框里的下拉，选中后写进设置。
 *
 * @module mini-dsh/client/ui-permission-presets
 */

import { useCallback, useEffect, useState } from 'react'
import { rpc } from '@/packages/client/connection/src/client/connection.ts'

/** 审批策略。 */
export type ApprovalMode = 'always' | 'writes' | 'never'

/** 每个策略的展示名与说明。 */
const PRESETS: Record<ApprovalMode, { label: string; description: string }> = {
  always: { label: '全部确认', description: '每次工具调用都要人工确认' },
  writes: { label: '写操作确认', description: '只有会改动磁盘或执行命令的工具需要确认' },
  never: { label: '全部放行', description: '不再询问，直接执行' },
}

/** 属性。 */
export interface PermissionSelectProps {
  /** 锁定时不可选。 */
  locked?: boolean
}

/** 审批权限下拉。 */
export function PermissionSelect({ locked = false }: PermissionSelectProps): React.JSX.Element {
  const [mode, setMode] = useState<ApprovalMode>('writes')

  useEffect(() => {
    void rpc<{ approval: ApprovalMode }>('settings.get')
      .then((settings) => setMode(settings.approval))
      .catch(() => undefined)
  }, [])

  const choose = useCallback(async (next: ApprovalMode) => {
    setMode(next)
    await rpc('settings.update', { patch: { approval: next } }).catch(() => undefined)
  }, [])

  return (
    <select
      className="permission-select"
      value={mode}
      disabled={locked}
      aria-label="审批权限"
      title={PRESETS[mode].description}
      onChange={(event) => void choose(event.target.value as ApprovalMode)}
    >
      {(Object.keys(PRESETS) as ApprovalMode[]).map((key) => (
        <option key={key} value={key}>
          {PRESETS[key].label}
        </option>
      ))}
    </select>
  )
}
