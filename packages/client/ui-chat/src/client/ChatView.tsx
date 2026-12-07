/**
 * 聊天界面：左侧导航（新会话 + 按工作区分组的会话列表），右侧当前会话的消息流
 * 与底部输入栏（`/` 菜单、审批权限、模型选择、发送/停止）。
 *
 * 组件只通过 `connection` 与宿主通信，不认识会话日志的内部结构：
 * 历史由 `session.history` 回放，增量由 SSE 追加。对应 DSH 的
 * `packages/client/ui-chat`、`ui-sidebar` 与 `ui-conversation`。
 *
 * @module mini-dsh/client/ui-chat
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { ApprovalDecision, ServerEvent } from '@/packages/api/gateway/src/stream-protocol.ts'
import { health, rpc, subscribe } from '@/packages/client/connection/src/client/connection.ts'
import { SidebarRoot } from '@/packages/client/ui-sidebar/src/client/SidebarRoot.tsx'
import { InputBar } from '@/packages/client/ui-conversation/src/client/skeleton/InputBar.tsx'
import { JobsPanel } from '@/packages/client/ui-jobs/src/client/JobsSection.tsx'
import { PluginManager } from '@/packages/client/ui-plugin-manager/src/client/PluginManagerPage.tsx'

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

/** 待办列表里的一条。 */
interface Todo {
  content: string
  status: 'pending' | 'in_progress' | 'completed'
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

/** 聊天主组件：两栏布局。 */
export function ChatApp(): React.JSX.Element {
  const [items, setItems] = useState<Item[]>([])
  const [sessionId, setSessionId] = useState<string | null>(null)
  const [cwd, setCwd] = useState('')
  const [model, setModel] = useState('')
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('连接中')
  const [prompt, setPrompt] = useState<Prompt | null>(null)
  const [jobsOpen, setJobsOpen] = useState(false)
  const [pluginsOpen, setPluginsOpen] = useState(false)
  const [todos, setTodos] = useState<Todo[]>([])
  const [planning, setPlanning] = useState(false)
  const [revision, setRevision] = useState(0)

  const streamingId = useRef<string | null>(null)
  const logRef = useRef<HTMLDivElement | null>(null)

  const append = useCallback((kind: Item['kind'], text: string): string => {
    const id = nextId()
    setItems((previous) => [...previous, { id, kind, text }])
    return id
  }, [])

  /** 拉取当前会话的待办列表与计划模式状态。 */
  const refreshSide = useCallback(async (id: string) => {
    const [todoResult, planResult] = await Promise.all([
      rpc<{ todos: Todo[] }>('todo.list', { id }).catch(() => ({ todos: [] as Todo[] })),
      rpc<{ active: boolean }>('plan.get', { id }).catch(() => ({ active: false })),
    ])
    setTodos(todoResult.todos)
    setPlanning(planResult.active)
  }, [])

  // 首屏：健康检查 → 复用或新建会话 → 回放历史 → 订阅事件。
  useEffect(() => {
    let cancelled = false
    let disconnect: (() => void) | undefined

    void (async () => {
      try {
        const info = await health()
        const catalog = await rpc<{ current: string }>('models.list')
        // 复用宿主启动时已经开启的会话；只有它不存在时才新建，避免同一进程里有两个 agent。
        const open = await rpc<Array<{ id: string; cwd: string; live: boolean }>>('session.list')
        const live = open.find((row) => row.live)
        const session = live
          ? await rpc<{ id: string; cwd: string }>('session.open', { id: live.id })
          : await rpc<{ id: string; cwd: string }>('session.create', {})
        const history = await rpc<{ events: Array<Record<string, unknown>> }>('session.history', { id: session.id })
        if (cancelled) return

        setModel(catalog.current)
        setSessionId(session.id)
        setCwd(session.cwd)
        setStatus(`已连接 · v${info.version}`)

        setItems(replayItems(history.events))
        void refreshSide(session.id)

        disconnect = subscribe({
          'turn/start': () => {
            streamingId.current = append('assistant', '')
            setBusy(true)
            setStatus('思考中')
          },
          // 每一步都开一个新的助手气泡：一步是"一次模型请求 + 它要求的工具调用"，
          // 工具调用之后模型会接着说，那属于下一步而不是当前气泡。
          'step/start': () => {
            streamingId.current = append('assistant', '')
          },
          'llm/chunk': (event: ServerEvent) => {
            const data = event.data as { type: string; delta?: string }
            if (data.type !== 'content' || !data.delta) return
            // 事件可能早于 step/start 到达（例如审批期间 SSE 重连之后），所以缺气泡时自己补一个。
            const id = streamingId.current ?? (streamingId.current = append('assistant', ''))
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
            void refreshSide(session.id)
            setRevision((value) => value + 1)
          },
          'session/created': () => setRevision((value) => value + 1),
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
  }, [append, refreshSide])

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
      void refreshSide(id)
      setStatus('已切换会话')
    } catch (failure) {
      append('note', `打开会话失败：${(failure as Error).message}`)
    }
  }, [append, refreshSide])

  const newSession = useCallback(async () => {
    try {
      const session = await rpc<{ id: string; cwd: string }>('session.create', {})
      setSessionId(session.id)
      setCwd(session.cwd)
      setItems([])
      setTodos([])
      setPlanning(false)
      setStatus('新会话')
      setRevision((value) => value + 1)
    } catch (failure) {
      append('note', `新建会话失败：${(failure as Error).message}`)
    }
  }, [append])

  const submit = useCallback(async (text: string) => {
    if (!sessionId) return
    append('user', text)
    try {
      await rpc('session.send', { id: sessionId, input: text })
    } catch (error) {
      append('note', (error as Error).message)
    }
  }, [append, sessionId])

  const runCommand = useCallback(async (name: string, input: string) => {
    if (!sessionId) return
    try {
      const result = await rpc<{ kind: string; text: string }>('command.run', { id: sessionId, name, input })
      append('note', result.text)
      void refreshSide(sessionId)
    } catch (error) {
      append('note', `命令失败：${(error as Error).message}`)
    }
  }, [append, refreshSide, sessionId])

  // 快捷键：Esc 中断当前轮次，Ctrl/Cmd+K 清屏。
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && sessionId && busy) void rpc('session.cancel', { id: sessionId })
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setItems([])
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, sessionId])

  const answerApproval = useCallback(
    async (decision: ApprovalDecision) => {
      if (prompt?.kind !== 'approval') return
      const id = prompt.id
      setPrompt(null)
      try {
        const result = await rpc<{ resolved: boolean }>('approval.respond', { id, decision })
        // 请求已被超时或取消结算：告诉用户这次同意没赶上，而不是静默继续。
        if (!result.resolved) append('note', '这次审批已经过期，工具调用没有被执行')
      } catch (error) {
        append('note', `审批回传失败：${(error as Error).message}`)
      }
    },
    [append, prompt],
  )

  const answerQuestion = useCallback(
    async (answer: string) => {
      if (prompt?.kind !== 'question') return
      setPrompt(null)
      await rpc('question.respond', { id: prompt.id, answer }).catch(() => undefined)
    },
    [prompt],
  )

  const changeDirectory = useCallback(async () => {
    if (!sessionId) return
    const path = window.prompt('工作目录（绝对路径）', cwd)
    if (!path) return
    try {
      const result = await rpc<{ cwd: string }>('workspace.set', { id: sessionId, path })
      setCwd(result.cwd)
      setRevision((value) => value + 1)
    } catch (error) {
      append('note', `切换目录失败：${(error as Error).message}`)
    }
  }, [append, cwd, sessionId])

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

  return (
    <div className="app">
      <SidebarRoot
        current={sessionId}
        revision={revision}
        onNew={() => void newSession()}
        onOpen={(id) => void openSession(id)}
      />

      <div className="main">
        <header className="bar">
          <button type="button" className="ghost" onClick={() => void changeDirectory()} title="切换工作目录">
            {shortPath(cwd) || '目录'}
          </button>
          <button type="button" className="ghost" onClick={() => setJobsOpen((open) => !open)}>
            作业
          </button>
          <button type="button" className="ghost" onClick={() => setPluginsOpen((open) => !open)}>
            插件
          </button>
          <button type="button" className="ghost" onClick={() => void exportSession()}>
            导出
          </button>
          {planning && <span className="badge">计划模式</span>}
          <span className={busy ? 'status busy' : 'status'}>{status}</span>
        </header>

        <main className="log" ref={logRef}>
          {items.length === 0 && <div className="empty">开始一段新的对话</div>}
          {items.map((item) => (
            <div key={item.id} className={`row ${item.kind}`}>
              <div className="bubble">{item.text}</div>
            </div>
          ))}
        </main>

        {todos.length > 0 && (
          <aside className="todos">
            <div className="title">待办</div>
            {todos.map((todo, index) => (
              <div key={`${index}-${todo.content}`} className={`todo ${todo.status}`}>
                <span className="mark">{todo.status === 'completed' ? '✓' : todo.status === 'in_progress' ? '•' : '○'}</span>
                <span>{todo.content}</span>
              </div>
            ))}
          </aside>
        )}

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
            </div>
          </div>
        )}

        <JobsPanel open={jobsOpen} onClose={() => setJobsOpen(false)} />
        <PluginManager open={pluginsOpen} onClose={() => setPluginsOpen(false)} />

        <InputBar
          model={model}
          onModelChange={setModel}
          busy={busy}
          planning={planning}
          onSubmit={submit}
          onStop={() => sessionId && void rpc('session.cancel', { id: sessionId })}
          onCommand={runCommand}
        />
      </div>
    </div>
  )
}
