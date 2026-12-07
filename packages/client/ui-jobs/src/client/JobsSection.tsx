/**
 * 作业面板：列出后台作业、查看输出、终止进程。
 *
 * 与对话界面同构：数据只从 `job.*` RPC 拿，打开时轮询，关闭即停止。
 * 对应 DSH 的 `packages/client/ui-jobs`。
 *
 * @module mini-dsh/client/ui-jobs
 */

import { useCallback, useEffect, useState } from 'react'
import { rpc } from '@/packages/client/connection/src/client/connection.ts'

/** 与宿主 `jobs/jobs` 对齐的视图结构（浏览器侧只读）。 */
interface JobView {
  id: string
  command: string
  status: 'running' | 'exited' | 'killed' | 'failed'
  startedAt: number
  endedAt?: number
  exitCode?: number
}

/** 面板属性。 */
export interface JobsPanelProps {
  /** 是否展开。 */
  open: boolean
  /** 关闭回调。 */
  onClose: () => void
}

/**
 * 把时间差渲染成秒。
 *
 * @param ms - 毫秒。
 * @returns 形如 `12s` 的字符串。
 */
function seconds(ms: number): string {
  return `${Math.max(0, Math.round(ms / 1000))}s`
}

/** 作业面板。 */
export function JobsPanel({ open, onClose }: JobsPanelProps): React.JSX.Element | null {
  const [jobs, setJobs] = useState<JobView[]>([])
  const [selected, setSelected] = useState<string | null>(null)
  const [output, setOutput] = useState('')
  const [error, setError] = useState('')

  const refresh = useCallback(async () => {
    try {
      const list = await rpc<JobView[]>('job.list')
      setJobs(list)
      const target = selected ?? list[0]?.id ?? null
      if (target && target !== selected) setSelected(target)
      if (target) {
        const read = await rpc<{ output: string }>('job.output', { id: target })
        setOutput(read.output)
      } else {
        setOutput('')
      }
      setError('')
    } catch (failure) {
      setError((failure as Error).message)
    }
  }, [selected])

  useEffect(() => {
    if (!open) return
    void refresh()
    const timer = setInterval(() => void refresh(), 2000)
    return () => clearInterval(timer)
  }, [open, refresh])

  const kill = useCallback(
    async (id: string) => {
      await rpc('job.kill', { id }).catch((failure: Error) => setError(failure.message))
      await refresh()
    },
    [refresh],
  )

  if (!open) return null

  return (
    <section className="jobs">
      <header>
        <strong>后台作业</strong>
        <button type="button" className="ghost" onClick={onClose}>
          收起
        </button>
      </header>
      {error && <div className="error">{error}</div>}
      {jobs.length === 0 && <div className="empty">还没有作业。让模型用 bash 的 background 参数启动一个。</div>}
      <ul>
        {jobs.map((job) => (
          <li key={job.id} className={job.status}>
            <button type="button" className="row-button" onClick={() => setSelected(job.id)}>
              <span className="status">{job.status}</span>
              <span className="command">{job.command}</span>
              <span className="meta">{seconds((job.endedAt ?? Date.now()) - job.startedAt)}</span>
            </button>
            {job.status === 'running' && (
              <button type="button" className="deny" onClick={() => void kill(job.id)}>
                终止
              </button>
            )}
          </li>
        ))}
      </ul>
      <pre className="output">{output || '（没有输出）'}</pre>
    </section>
  )
}
