import { useEffect, useRef, useState } from 'react'
import { useSession } from '@/store/useSession'
import { useCast } from '@/store/useCast'
import { useSettings } from '@/store/useSettings'
import { useWorldState } from '@/store/useWorldState'
import { useUsage } from '@/store/useUsage'
import { runTurn, resendFrom, retryLastTurn, clearAllContext, revertScene } from '@/agents/orchestrator'
import { AGENT_LABELS } from '@/agents/labels'
import StatePanel from '@/features/state-panel/StatePanel'
import MemoryPanel from '@/features/state-panel/MemoryPanel'
import type { AgentProcessError, TurnStage } from '@/store/useSession'
import type { Cast, ChatMessage, WorldState } from '@/types'

// 把 *动作* 渲染为斜体淡色（继承气泡文字色），其余正常
function RichText({ text }: { text: string }) {
  const parts = text.split(/(\*[^*]+\*)/g)
  return (
    <>
      {parts.map((p, i) =>
        p.startsWith('*') && p.endsWith('*') && p.length > 2 ? (
          <em key={i} className="italic opacity-70">
            {p.slice(1, -1)}
          </em>
        ) : (
          <span key={i}>{p}</span>
        ),
      )}
    </>
  )
}

function Avatar({ name }: { name: string }) {
  return (
    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-stone-700 bg-stone-900 text-xs font-semibold text-amber-100">
      {name.slice(0, 1)}
    </div>
  )
}

function SendIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-5 w-5" fill="currentColor">
      <path d="M3.4 20.4l17.45-7.48a1 1 0 000-1.84L3.4 3.6a.993.993 0 00-1.39.91L2 9.12c0 .5.37.93.87.99L17 12 2.87 13.88c-.5.07-.87.5-.87 1l.01 4.61c0 .65.65 1.12 1.39.91z" />
    </svg>
  )
}

function StopIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-5 w-5" fill="currentColor">
      <rect x="6.5" y="6.5" width="11" height="11" rx="2" />
    </svg>
  )
}

function MessageBubble({
  m,
  cast,
  streaming,
  onEdit,
  onRevert,
}: {
  m: ChatMessage
  cast: Cast
  streaming: boolean
  onEdit?: () => void
  onRevert?: () => void
}) {
  const [showInner, setShowInner] = useState(false)
  if (m.speaker === 'system') {
    return (
      <div className="my-3 flex flex-col items-center gap-1">
        <span className="max-w-[88%] rounded border border-amber-300/20 bg-amber-300/5 px-3 py-1.5 text-center text-xs leading-relaxed text-amber-100/70">
          {m.text}
        </span>
        {onRevert && (
          <button
            onClick={onRevert}
            className="text-[11px] text-stone-500 transition hover:text-red-200"
          >
            撤回此转场
          </button>
        )}
      </div>
    )
  }
  const isUser = m.speaker === 'user'
  const text =
    m.text ?? [m.action ? `*${m.action}*` : '', m.dialogue ?? ''].filter(Boolean).join(' ')

  if (isUser) {
    return (
      <div className="my-2.5 flex animate-fade-up flex-col items-end">
        <div className="max-w-[82%] rounded-lg rounded-br-sm border border-amber-300/20 bg-amber-300/12 px-4 py-2.5 text-[15px] leading-relaxed text-amber-50">
          <div className="whitespace-pre-wrap">
            <RichText text={text} />
          </div>
        </div>
        {onEdit && (
          <button
            onClick={onEdit}
            className="mr-1 mt-1 text-[11px] text-stone-500 transition hover:text-stone-300"
          >
            编辑
          </button>
        )}
      </div>
    )
  }

  return (
    <div className="my-2.5 flex animate-fade-up items-start gap-2.5">
      <Avatar name={cast.character.name} />
      <div className="min-w-0 max-w-[82%]">
        <div className="mb-1 ml-1 text-xs text-stone-500">{cast.character.name}</div>
        {m.inner && (
          <div className="mb-1.5">
            <button
              onClick={() => setShowInner((v) => !v)}
              className="flex items-center gap-1 rounded border border-stone-700/70 bg-stone-900/60 px-2.5 py-1 text-[11px] text-stone-400 transition hover:bg-stone-800 hover:text-stone-200"
            >
              <span>内心活动</span>
              <span className="text-stone-500">{showInner ? '收起' : '展开'}</span>
            </button>
            {showInner && (
              <div className="mt-1.5 animate-fade-up whitespace-pre-wrap rounded-md border border-stone-700/70 bg-stone-950/60 px-3 py-2 text-xs italic leading-relaxed text-stone-400">
                {m.inner}
              </div>
            )}
          </div>
        )}
        <div className="glass rounded-lg rounded-tl-sm px-4 py-2.5 text-[15px] leading-relaxed text-stone-100">
          <div className={`whitespace-pre-wrap ${streaming ? 'typing-cursor' : ''}`}>
            <RichText text={text} />
          </div>
        </div>
      </div>
    </div>
  )
}

function EditBox({
  value,
  onChange,
  onResend,
  onCancel,
}: {
  value: string
  onChange: (v: string) => void
  onResend: () => void
  onCancel: () => void
}) {
  return (
    <div className="my-2.5 flex animate-fade-up justify-end">
      <div className="w-[88%] space-y-2 rounded-lg rounded-br-sm border border-amber-300/30 bg-stone-950/70 p-2.5">
        <textarea
          autoFocus
          className="w-full resize-none rounded-md border border-stone-700 bg-stone-950/40 px-3 py-2 text-[15px] text-stone-100 outline-none focus:border-amber-400/60"
          rows={2}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
        <div className="flex items-center justify-between gap-2">
          <span className="text-[10px] text-stone-500">重发会清除此条之后的对话并重新生成</span>
          <div className="flex shrink-0 gap-2">
            <button
              onClick={onCancel}
              className="rounded-md px-3 py-1 text-xs text-stone-400 transition hover:text-stone-200"
            >
              取消
            </button>
            <button
              onClick={onResend}
              className="rounded-md border border-amber-300/30 bg-amber-300/15 px-3 py-1 text-xs font-medium text-amber-100 transition active:scale-95"
            >
              重发
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

function stateSummary(s: WorldState): string {
  const loc = s.environment.location || '—'
  const rel = s.pose.contact || s.pose.userPose || s.pose.characterPose || ''
  return rel ? `${loc} · ${rel}` : loc
}

function runningLabel(stage: TurnStage | null, agent: ReturnType<typeof useSession.getState>['currentAgent']): string {
  if (stage === 'inner_retrieval') return '内心 Agent · 检索'
  if (stage === 'inner') return '内心 Agent'
  if (stage === 'compress') {
    return '记忆压缩 Agent'
  }
  if (agent) return `${AGENT_LABELS[agent]} Agent`
  return '当前 Agent'
}

function timeLabel(ts: number): string {
  return new Date(ts).toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
}

function AgentProcessLog({
  errors,
  onClear,
}: {
  errors: AgentProcessError[]
  onClear: () => void
}) {
  const [open, setOpen] = useState(false)
  const [expandedId, setExpandedId] = useState<string | null>(null)
  if (errors.length === 0) return null
  const latest = errors[errors.length - 1]
  const list = [...errors].sort((a, b) => b.createdAt - a.createdAt)
  return (
    <div className="mx-3 mt-1 rounded-md border border-red-400/25 bg-red-400/8 text-xs text-red-100/85">
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left"
      >
        <span className="min-w-0 truncate">
          Agent 过程记录 · {errors.length} 条 · 最近：{latest.stageLabel} · {latest.kind === 'abort' ? '中断' : '报错'}
        </span>
        <span className="shrink-0 text-red-200/70">{open ? '收起' : '展开'}</span>
      </button>
      {open && (
        <div className="border-t border-red-400/20 px-3 pb-2">
          <div className="flex justify-end py-1">
            <button
              onClick={onClear}
              className="text-[11px] text-red-200/70 transition hover:text-red-100"
            >
              清空记录
            </button>
          </div>
          <div className="max-h-56 space-y-2 overflow-y-auto pb-1">
            {list.map((err) => {
              const expanded = expandedId === err.id
              return (
                <div key={err.id} className="rounded border border-red-400/15 bg-stone-950/35 px-2.5 py-2">
                  <button
                    onClick={() => setExpandedId(expanded ? null : err.id)}
                    className="flex w-full items-start justify-between gap-3 text-left"
                  >
                    <span className="min-w-0">
                      <span className="block text-red-100">
                        {timeLabel(err.createdAt)} · {err.stageLabel} · {err.kind === 'abort' ? '中断' : '报错'}
                      </span>
                      <span className="mt-0.5 block truncate text-red-100/75">{err.summary}</span>
                    </span>
                    <span className="shrink-0 text-[11px] text-red-200/60">
                      {expanded ? '隐藏详情' : '详情'}
                    </span>
                  </button>
                  {expanded && (
                    <div className="mt-2 space-y-1">
                      <div className="rounded border border-red-400/10 bg-black/20 px-2 py-1 text-[11px] text-red-100/65">
                        本轮输入：{err.turnInput || '（空）'}
                      </div>
                      <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded border border-red-400/10 bg-black/25 px-2 py-1.5 font-mono text-[11px] leading-relaxed text-red-50/80">
                        {err.details || err.summary}
                      </pre>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}

export default function ChatPage() {
  const messages = useSession((s) => s.messages)
  const agentErrors = useSession((s) => s.agentErrors)
  const turnStatus = useSession((s) => s.turnStatus)
  const currentAgent = useSession((s) => s.currentAgent)
  const currentStage = useSession((s) => s.currentStage)
  const stageError = useSession((s) => s.stageError)
  const abortCurrentAgent = useSession((s) => s.abortCurrentAgent)
  const abortWholeTurn = useSession((s) => s.abortWholeTurn)
  const retryCurrentAgent = useSession((s) => s.retryCurrentAgent)
  const clearAgentErrors = useSession((s) => s.clearAgentErrors)
  const lastError = useSession((s) => s.lastError)
  const lastUserInput = useSession((s) => s.lastUserInput)
  const reset = useSession((s) => s.reset)
  const { cast } = useCast()
  const worldState = useWorldState((s) => s.state)
  const totalTokens = useUsage((s) => s.promptTokens + s.completionTokens)
  const apiKey = useSettings((s) => s.settings.shared.apiKey)
  const [input, setInput] = useState('')
  const [showState, setShowState] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editText, setEditText] = useState('')
  const endRef = useRef<HTMLDivElement>(null)
  const scrollContainerRef = useRef<HTMLDivElement>(null)
  const statePanelRef = useRef<HTMLDivElement>(null)
  const isInitialMount = useRef(true)
  const restoredInputRef = useRef<string | null>(null)

  // 页面加载时滚动到底部
  useEffect(() => {
    if (isInitialMount.current && messages.length > 0) {
      endRef.current?.scrollIntoView({ behavior: 'instant' })
      isInitialMount.current = false
    }
  }, [messages])

  // 智能滚动：只在用户接近底部时才自动滚动
  useEffect(() => {
    if (isInitialMount.current) return // 初始加载时跳过
    const container = scrollContainerRef.current
    if (!container) return
    const isNearBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 150
    if (isNearBottom) {
      endRef.current?.scrollIntoView({ behavior: 'smooth' })
    }
  }, [messages])

  // 点击外部关闭状态面板
  useEffect(() => {
    if (!showState) return
    function handleClickOutside(e: MouseEvent) {
      if (statePanelRef.current && !statePanelRef.current.contains(e.target as Node)) {
        setShowState(false)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [showState])

  useEffect(() => {
    if (turnStatus !== 'idle' || !lastUserInput || restoredInputRef.current === lastUserInput) return
    restoredInputRef.current = lastUserInput
    if (!input.trim()) setInput(lastUserInput)
  }, [input, lastUserInput, turnStatus])

  async function send() {
    const text = input.trim()
    if (!text || turnStatus !== 'idle') return
    setInput('')
    await runTurn(text)
  }

  async function retry() {
    if (turnStatus !== 'idle') return
    await retryLastTurn()
  }

  async function clearAll() {
    if (!confirm('确认清除全部上下文（消息、记忆、状态、使用量）？此操作不可恢复。')) return
    await clearAllContext()
  }

  async function doRevert(id: string) {
    if (turnStatus !== 'idle') return
    if (!confirm('撤回此场景转换？将删除这条转场及其之后的内容，并把状态还原到转场前。')) return
    await revertScene(id)
  }

  function startEdit(m: ChatMessage) {
    setEditingId(m.id)
    setEditText(m.dialogue ?? m.text ?? '')
  }
  function cancelEdit() {
    setEditingId(null)
    setEditText('')
  }
  async function doResend(id: string) {
    const text = editText.trim()
    if (!text) return
    setEditingId(null)
    setEditText('')
    await resendFrom(id, text)
  }

  const lastMsg = messages[messages.length - 1]
  const isRunning = turnStatus === 'running'
  const isPaused = turnStatus === 'paused'
  const agentLabel = runningLabel(currentStage, currentAgent)
  const streamingId =
    isRunning && currentAgent === 'actor' && lastMsg?.speaker === 'character' ? lastMsg.id : null

  return (
    <div className="flex h-full flex-col">
      {!apiKey && (
        <div className="mx-3 mt-1 rounded-md border border-amber-300/30 bg-amber-300/10 px-3 py-2 text-center text-xs text-amber-100/80">
          请先到「设置」填入 API Key
        </div>
      )}

      {lastError && (
        <div className="mx-3 mt-1 animate-fade-up rounded-md border border-red-400/30 bg-red-400/10 px-3 py-2 text-xs text-red-200">
          {lastError}
        </div>
      )}

      {turnStatus !== 'idle' && (
        <div
          className={`mx-3 mt-1 flex animate-fade-up items-center justify-between gap-3 rounded-md border px-3 py-2 text-xs ${
            isPaused
              ? 'border-red-400/30 bg-red-400/10 text-red-100/85'
              : 'border-amber-300/25 bg-amber-300/8 text-amber-100/80'
          }`}
        >
          <div className="min-w-0">
            <div className="flex min-w-0 items-center gap-2">
              <span
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                  isRunning ? 'animate-pulse bg-amber-300' : 'bg-red-300'
                }`}
              />
              <span className="truncate">
                {isPaused
                  ? `已暂停在 ${agentLabel}`
                  : `正在运行 ${agentLabel}…`}
              </span>
            </div>
            {isPaused && stageError && (
              <div className="mt-1 truncate text-red-200/80">{stageError}</div>
            )}
          </div>
          <button
            onClick={isPaused ? retryCurrentAgent : abortCurrentAgent}
            className={`shrink-0 rounded px-2 py-0.5 underline-offset-2 transition hover:underline ${
              isPaused ? 'text-red-100 hover:text-white' : 'text-amber-200/90 hover:text-amber-100'
            }`}
          >
            {isPaused ? `重试${agentLabel.replace(' Agent', '')}` : '中断'}
          </button>
        </div>
      )}

      <AgentProcessLog errors={agentErrors} onClear={clearAgentErrors} />

      {/* 可折叠状态条 + 记忆面板 */}
      <div className="px-3 pt-1.5" ref={statePanelRef}>
        <button
          onClick={() => setShowState((v) => !v)}
          className="glass flex w-full items-center justify-between rounded-md px-3.5 py-2 text-xs text-stone-300 transition hover:bg-stone-900/70"
        >
          <span className="truncate">地点 · {stateSummary(worldState)}</span>
          <span className="ml-2 flex shrink-0 items-center gap-2">
            <span className="font-mono text-stone-500">{totalTokens}</span>
            <span className="text-stone-500">{showState ? '收起' : '状态'}</span>
          </span>
        </button>
        {showState && (
          <div className="glass mt-2 max-h-[55vh] animate-fade-up overflow-y-auto rounded-lg">
            <StatePanel />
            <MemoryPanel />
          </div>
        )}
      </div>

      {messages.length > 0 && (
        <div className="flex justify-end gap-3 px-4 pt-2">
          <button
            onClick={() => void clearAll()}
            className="text-xs text-red-300/70 transition hover:text-red-200"
          >
            清空全部
          </button>
          <button onClick={reset} className="text-xs text-stone-500 transition hover:text-stone-300">
            清空对话
          </button>
        </div>
      )}

      <div className="flex-1 overflow-y-auto px-3 py-2" ref={scrollContainerRef}>
        {messages.length === 0 && (
          <div className="mt-16 flex flex-col items-center gap-3 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-lg border border-stone-700 bg-stone-950/60 font-mono text-sm text-amber-100">
              RP
            </div>
            <div className="text-sm text-stone-200">开始当前场景</div>
            <div className="text-xs text-stone-500">输入台词、动作、神态或旁白，系统会润色并续写场景</div>
          </div>
        )}
        {messages.map((m) =>
          editingId === m.id ? (
            <EditBox
              key={m.id}
              value={editText}
              onChange={setEditText}
              onResend={() => void doResend(m.id)}
              onCancel={cancelEdit}
            />
          ) : (
            <MessageBubble
              key={m.id}
              m={m}
              cast={cast}
              streaming={m.id === streamingId}
              onEdit={m.speaker === 'user' && turnStatus === 'idle' ? () => startEdit(m) : undefined}
              onRevert={
                m.speaker === 'system' && turnStatus === 'idle' ? () => void doRevert(m.id) : undefined
              }
            />
          ),
        )}
        <div ref={endRef} />
      </div>

      <div className="px-3 pb-3 pt-2">
        <div className="glass flex items-end gap-2 rounded-lg p-1.5">
          <textarea
            className="max-h-32 flex-1 resize-none bg-transparent px-3 py-2 text-[15px] text-stone-100 placeholder-stone-500 outline-none"
            rows={1}
            placeholder={lastError ? '输入后点「重试」' : '输入台词、动作或神态…'}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                if (turnStatus !== 'idle') return
                if (lastError) void retry()
                else void send()
              }
            }}
          />
          <button
            onClick={() => {
              if (isRunning) abortWholeTurn()
              else if (turnStatus !== 'idle') return
              else if (lastError) void retry()
              else void send()
            }}
            disabled={!isRunning && (turnStatus !== 'idle' || (!lastError && !input.trim()))}
            title={isRunning ? '中断本轮' : lastError ? '重试' : '发送'}
            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-md border transition active:scale-95 disabled:opacity-40 disabled:active:scale-100 ${
              isRunning
                ? 'border-red-400/40 bg-red-400/15 text-red-200 hover:bg-red-400/25'
                : 'border-amber-300/30 bg-amber-300/15 text-amber-100 hover:bg-amber-300/20'
            }`}
          >
            {isRunning ? (
              <StopIcon />
            ) : lastError ? (
              <svg viewBox="0 0 24 24" className="h-5 w-5" fill="currentColor">
                <path d="M17.65 6.35A7.96 7.96 0 0012 4c-4.42 0-7.99 3.58-7.99 8s3.57 8 7.99 8c3.73 0 6.84-2.55 7.73-6h-2.08A5.99 5.99 0 0112 18c-3.31 0-6-2.69-6-6s2.69-6 6-6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z" />
              </svg>
            ) : (
              <SendIcon />
            )}
          </button>
        </div>
      </div>
    </div>
  )
}
