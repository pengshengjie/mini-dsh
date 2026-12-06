/**
 * 聊天界面：消息流、工具卡片、审批/提问弹层与输入框。
 *
 * 组件只通过 `transport` 与宿主通信，不认识会话日志的内部结构：
 * 历史由 `session.history` 回放，增量由 SSE 追加。对应 DSH 的
 * `packages/client/ui-chat` 与 `client/ui-conversation`。
 *
 * @module mini-dsh/client/ui-chat
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { ApprovalDecision, ServerEvent } from '../../api/gateway/protocol.ts'
import { health, rpc, subscribe } from '../web/transport.ts'
import { JobsPanel } from '../ui-jobs/index.tsx'
import { PluginManager } from '../ui-plugin-manager/index.tsx'
import { SessionList } from '../ui-session-list/index.tsx'

/** 日志区里的一条内容。 */
interface Item {
  /** 稳定的 key。 */
  id: string
  /** 呈现形式。 */
  kind: 'user' | 'assistant' | 'tool' | 'note'
  /** 文本。 */
  text: string
}

/** 待处理的交互请求。 */
type Prompt =
  | { kind: 'approval'; id: string; tool: string; args: string }
  | { kind: 'question'; id: string; question: string; options: string[] }

/** 模型列表项。 */
interface ModelOption {
  provider: string
  model: string
  label: string
}

/**
 * 生成一个短 id。
 *
 * @returns 随机 id。
 */
const nextId = (): string => Math.random().toString(36).slice(2)

/**
 * 把绝对路径压短用于顶栏展示。
 *
 * @param path - 绝对路径。
 * @returns 展示用路径。
 */
function shortPath(path: string): string {
  const parts = path.split(/[\\/]+/).filter(Boolean)
  return parts.length <= 2 ? path : `…/${parts.slice(-2).join('/')}`
}

/**
 * 把会话事件回放成日志条目。
 *
 * @param events - 会话事件。
 * @returns 日志条目。
 */
function replayItems(events: Array<Record<string, unknown>>): Item[] {
  const items: Item[] = []
  for (const event of events) {
    const type = event['type']
    if (type === 'user/message') items.push({ id: nextId(), kind: 'user', text: String(event['content']) })
    if (type === 'assistant/message' && event['content']) {
      items.push({ id: nextId(), kind: 'assistant', text: String(event['content']) })
    }
    if (type === 'tool/result') {
      const name = String(event['name'])
      const head = String(event['content']).split('\n')[0] ?? ''
      items.push({ id: nextId(), kind: 'tool', text: `${name} → ${event['isError'] ? 'error' : 'ok'} · ${head}` })
    }
  }
  return items
}

/** 聊天主组件。 */
export function ChatApp(): React.JSX.Element {
  const [items, setItems] = useState<Item[]>([])
  const [sessionId, setSessionId] = useState<string | null>(null)
  const [cwd, setCwd] = useState('')
  const [models, setModels] = useState<ModelOption[]>([])
  const [model, setModel] = useState('')
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('连接中')
  const [prompt, setPrompt] = useState<Prompt | null>(null)
  const [draft, setDraft] = useState('')
  const [jobsOpen, setJobsOpen] = useState(false)
  const [pluginsOpen, setPluginsOpen] = useState(false)
  const [sessionsOpen, setSessionsOpen] = useState(false)

  const streamingId = useRef<string | null>(null)
  const logRef = useRef<HTMLDivElement | null>(null)

  const append = useCallback((kind: Item['kind'], text: string): string => {
    const id = nextId()
    setItems((previous) => [...previous, { id, kind, text }])
    return id
  }, [])

  // 首屏：健康检查 → 模型列表 → 建会话 → 回放历史 → 订阅事件。
  useEffect(() => {
    let cancelled = false
    let disconnect: (() => void) | undefined

    void (async () => {
      try {
        const info = await health()
        const catalog = await rpc<{ current: string; models: ModelOption[] }>('models.list')
        const session = await rpc<{ id: string; cwd: string }>('session.create', {})
        const history = await rpc<{ events: Array<Record<string, unknown>> }>('session.history', { id: session.id })
        if (cancelled) return

        setModels(catalog.models)
        setModel(catalog.current)
        setSessionId(session.id)
        setCwd(session.cwd)
        setStatus(`已连接 · v${info.version}`)

        setItems(replayItems(history.events))

        disconnect = subscribe({
          'turn/start': () => {
            streamingId.current = append('assistant', '')
            setBusy(true)
            setStatus('思考中')
          },
          'llm/chunk': (event: ServerEvent) => {
            const data = event.data as { type: string; delta?: string }
            if (data.type !== 'content' || !data.delta) return
            const id = streamingId.current
            if (!id) return
            setItems((previous) =>
              previous.map((item) => (item.id === id ? { ...item, text: item.text + data.delta } : item)),
            )
          },
          'tool/start': (event: ServerEvent) => {
            const data = event.data as { name: string; arguments: string }
            streamingId.current = null
            append('tool', `${data.name}(${data.arguments})`)
          },
          'tool/end': (event: ServerEvent) => {
            const data = event.data as { name: string; isError: boolean }
            append('tool', `${data.name} → ${data.isError ? 'error' : 'ok'}`)
          },
          'turn/end': (event: ServerEvent) => {
            const data = event.data as { reason: string }
            streamingId.current = null
            setBusy(false)
            setStatus(data.reason === 'complete' ? '空闲' : `结束：${data.reason}`)
          },
          'approval/request': (event: ServerEvent) => {
            const data = event.data as { id: string; tool: string; arguments: string }
            setPrompt({ kind: 'approval', id: data.id, tool: data.tool, args: data.arguments })
          },
          'question/request': (event: ServerEvent) => {
            const data = event.data as { id: string; question: string; options: string[] }
            setPrompt({ kind: 'question', id: data.id, question: data.question, options: data.options ?? [] })
          },
        })
      } catch (error) {
        setStatus(`启动失败：${(error as Error).message}`)
      }
    })()

    return () => {
      cancelled = true
      disconnect?.()
    }
  }, [append])

  // 有新内容时滚到底部。
  useEffect(() => {
    const node = logRef.current
    if (node) node.scrollTop = node.scrollHeight
  }, [items])

  const openSession = useCallback(async (id: string) => {
    try {
      await rpc('session.open', { id })
      const history = await rpc<{ events: Array<Record<string, unknown>> }>('session.history', { id })
      setSessionId(id)
      setItems(replayItems(history.events))
      setStatus('已切换会话')
    } catch (failure) {
      append('note', `打开会话失败：${(failure as Error).message}`)
    }
  }, [append])

  const exportSession = useCallback(async () => {
    if (!sessionId) return
    try {
      const result = await rpc<{ format: string; content: string }>('session.export', {
        id: sessionId,
        format: 'markdown',
      })
      const blob = new Blob([result.content], { type: 'text/markdown' })
      const link = document.createElement('a')
      link.href = URL.createObjectURL(blob)
      link.download = `${sessionId}.md`
      link.click()
      URL.revokeObjectURL(link.href)
    } catch (failure) {
      append('note', `导出失败：${(failure as Error).message}`)
    }
  }, [append, sessionId])

  // 快捷键：Esc 中断当前轮次，Ctrl/Cmd+K 清屏。
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && sessionId) void rpc('session.cancel', { id: sessionId })
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setItems([])
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [sessionId])

  const submit = useCallback(async () => {
    const text = draft.trim()
    if (!text || busy || !sessionId) return
    setDraft('')
    append('user', text)
    try {
      await rpc('session.send', { id: sessionId, input: text })
    } catch (error) {
      append('note', (error as Error).message)
    }
  }, [append, busy, draft, sessionId])

  const answerApproval = useCallback(
    async (decision: ApprovalDecision) => {
      if (prompt?.kind !== 'approval') return
      setPrompt(null)
      await rpc('approval.respond', { id: prompt.id, decision }).catch(() => undefined)
    },
    [prompt],
  )

  const answerQuestion = useCallback(
    async (answer: string) => {
      if (prompt?.kind !== 'question') return
      setPrompt(null)
      await rpc('question.respond', { id: prompt.id, answer }).catch(() => undefined)
    },
    [prompt],
  )

  const changeModel = useCallback(async (value: string) => {
    setModel(value)
    await rpc('settings.update', { patch: { model: value } }).catch(() => undefined)
  }, [])

  const changeDirectory = useCallback(async () => {
    if (!sessionId) return
    const path = window.prompt('工作目录（绝对路径）', cwd)
    if (!path) return
    try {
      const result = await rpc<{ cwd: string }>('workspace.set', { id: sessionId, path })
      setCwd(result.cwd)
    } catch (error) {
      append('note', `切换目录失败：${(error as Error).message}`)
    }
  }, [append, cwd, sessionId])

  return (
    <>
      <header className="bar">
        <span className="brand">mini-dsh</span>
        <label className="field">
          <span>模型</span>
          <select value={model} onChange={(event) => void changeModel(event.target.value)}>
            {models.map((option) => (
              <option key={option.model} value={option.model}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="ghost" onClick={() => void changeDirectory()} title="切换工作目录">
          {shortPath(cwd) || '目录'}
        </button>
        <button type="button" className="ghost" onClick={() => setJobsOpen((open) => !open)}>
          作业
        </button>
        <button type="button" className="ghost" onClick={() => setPluginsOpen((open) => !open)}>
          插件
        </button>
        <button type="button" className="ghost" onClick={() => setSessionsOpen((open) => !open)}>
          会话
        </button>
        <button type="button" className="ghost" onClick={() => void exportSession()}>
          导出
        </button>
        <span className={busy ? 'status busy' : 'status'}>{status}</span>
        <button
          type="button"
          className="stop"
          disabled={!busy || !sessionId}
          onClick={() => sessionId && void rpc('session.cancel', { id: sessionId })}
        >
          停止
        </button>
      </header>

      <main className="log" ref={logRef}>
        {items.map((item) => (
          <div key={item.id} className={`row ${item.kind}`}>
            <div className="bubble">{item.text}</div>
          </div>
        ))}
      </main>

      {prompt?.kind === 'approval' && (
        <div className="prompt">
          <div className="title">需要确认：{prompt.tool}</div>
          <div className="args">{prompt.args}</div>
          <div className="actions">
            <button type="button" className="allow" onClick={() => void answerApproval('allow')}>
              允许
            </button>
            <button type="button" className="deny" onClick={() => void answerApproval('deny')}>
              拒绝
            </button>
          </div>
        </div>
      )}

      {prompt?.kind === 'question' && (
        <div className="prompt">
          <div className="title">模型在问你：</div>
          <div className="args">{prompt.question}</div>
          <div className="actions">
            {prompt.options.map((option) => (
              <button key={option} type="button" onClick={() => void answerQuestion(option)}>
                {option}
              </button>
            ))}
            <input
              placeholder={prompt.options.length > 0 ? '或直接输入…' : '输入回答…'}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void answerQuestion(event.currentTarget.value)
              }}
            />
            <button type="button" className="allow" onClick={(event) => {
              const field = (event.currentTarget.parentElement?.querySelector('input') as HTMLInputElement | null)
              void answerQuestion(field?.value ?? '')
            }}>
              回答
            </button>
          </div>
        </div>
      )}

      <JobsPanel open={jobsOpen} onClose={() => setJobsOpen(false)} />
      <PluginManager open={pluginsOpen} onClose={() => setPluginsOpen(false)} />
      <SessionList
        open={sessionsOpen}
        current={sessionId}
        onClose={() => setSessionsOpen(false)}
        onOpen={(id) => void openSession(id)}
      />

      <footer className="composer">
        <textarea
          rows={2}
          value={draft}
          placeholder="说点什么，Enter 发送，Shift+Enter 换行"
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault()
              void submit()
            }
          }}
        />
        <button type="button" onClick={() => void submit()} disabled={busy}>
          发送
        </button>
      </footer>
    </>
  )
}
