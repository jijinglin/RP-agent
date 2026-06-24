import { create } from 'zustand'
import type { AgentRole, ChatMessage, WorldState } from '@/types'
import { newId } from '@/lib/id'
import { getActiveSessionId } from '@/storage/sessionScope'

const BASE = 'rp-agent:session'

export type TurnStatus = 'idle' | 'running' | 'paused'
export type AbortMode = 'stage' | 'whole' | null
export type AiTurnMode = 'main' | 'auto_opener'

export type TurnStage =
  | 'action'
  | 'state_after_user'
  | 'transition_after_user'
  | 'planner'
  | 'recall'
  | 'inner_retrieval'
  | 'inner'
  | 'actor'
  | 'state'
  | 'state_after_character'
  | 'transition_after_character'
  | 'state_after_transition'
  | 'compress'
  | 'complete'

export interface AgentProcessError {
  id: string
  createdAt: number
  agent: AgentRole | null
  stage: TurnStage | null
  stageLabel: string
  kind: 'error' | 'abort'
  summary: string
  details: string
  turnInput: string
}

export interface PlannerSnapshot {
  directive: string
  lastSceneKey: string
  stagnantTurns: number
  lastPlannedTurn: number
}

export interface TurnCheckpoint {
  input: string
  stage: TurnStage
  createdMessageIds: string[]
  initialState: WorldState
  initialPlanner: PlannerSnapshot
  userMessageId: string
  userAction: string
  userText: string
  expandedIds: string[]
  directive?: string
  aiMode: AiTurnMode
  aiBaseState: WorldState
  aiCueText: string
  createdEventIds: string[]
  activeEventContext?: string
  retrievedEventIds?: string[]
  retrievedMemoryDetails?: string
  inner?: string
  replyMessageId?: string
  replyText?: string
  nextState?: WorldState
  transitionMessageId?: string
  transitionText?: string
  transitionNextSpeaker?: 'user' | 'character'
  autoOpenerUsed: boolean
  autonomous?: boolean // “继续”＝本轮跳过润色、由内心层自主推进剧情的标记
}

export type RuntimePatch = Partial<{
  busy: boolean
  turnStatus: TurnStatus
  currentAgent: AgentRole | null
  currentStage: TurnStage | null
  failedStage: TurnStage | null
  activeTurnInput: string | null
  stageError: string | null
  aborter: AbortController | null
  abortMode: AbortMode
  turnCheckpoint: TurnCheckpoint | null
  lastError: string | null
  lastUserInput: string | null
}>

export type NewMessage = {
  speaker: ChatMessage['speaker']
  dialogue?: string
  action?: string
  text?: string
  inner?: string
  stateBefore?: ChatMessage['stateBefore']
  stateAfter?: ChatMessage['stateAfter']
  id?: string
}

type RetryHandler = (() => void | Promise<void>) | null
let retryCurrentAgentHandler: RetryHandler = null

export function registerRetryCurrentAgentHandler(handler: RetryHandler): void {
  retryCurrentAgentHandler = handler
}

const keyFor = (id: string) => `${BASE}:${id}`
const agentErrorsBySession = new Map<string, AgentProcessError[]>()

export function loadAgentErrorsFor(id: string): AgentProcessError[] {
  return [...(agentErrorsBySession.get(id) ?? [])]
}

// 按显式会话 id 读写消息（供后台/detached 回合落库到正确会话）
export function loadMessagesFor(id: string): ChatMessage[] {
  try {
    const raw = localStorage.getItem(keyFor(id))
    return raw ? (JSON.parse(raw) as ChatMessage[]) : []
  } catch {
    return []
  }
}

export function persistMessagesFor(id: string, messages: ChatMessage[]): void {
  try {
    localStorage.setItem(keyFor(id), JSON.stringify(messages))
  } catch {
    // Ignore quota or storage failures; the in-memory session still works.
  }
}

function loadMessages(): ChatMessage[] {
  return loadMessagesFor(getActiveSessionId())
}

function persist(messages: ChatMessage[]) {
  persistMessagesFor(getActiveSessionId(), messages)
}

interface SessionStore {
  messages: ChatMessage[]
  agentErrors: AgentProcessError[]
  busy: boolean
  turnStatus: TurnStatus
  currentAgent: AgentRole | null
  currentStage: TurnStage | null
  failedStage: TurnStage | null
  activeTurnInput: string | null
  stageError: string | null
  aborter: AbortController | null
  abortMode: AbortMode
  turnCheckpoint: TurnCheckpoint | null
  lastError: string | null
  lastUserInput: string | null
  setBusy: (b: boolean) => void
  setCurrentAgent: (role: AgentRole | null) => void
  setCurrentStage: (stage: TurnStage | null) => void
  setAborter: (a: AbortController | null) => void
  setRuntime: (patch: RuntimePatch) => void
  setTurnCheckpoint: (checkpoint: TurnCheckpoint | null) => void
  updateTurnCheckpoint: (updater: (checkpoint: TurnCheckpoint) => TurnCheckpoint) => void
  abort: () => void
  abortCurrentAgent: () => void
  abortWholeTurn: () => void
  retryCurrentAgent: () => void
  setError: (err: string | null, input?: string | null) => void
  setStageError: (err: string | null) => void
  addAgentError: (err: AgentProcessError) => void
  clearAgentErrors: () => void
  addMessage: (m: NewMessage) => string
  updateMessage: (id: string, patch: Partial<ChatMessage>) => void
  appendText: (id: string, chunk: string) => void
  removeMessage: (id: string) => void
  setMessages: (messages: ChatMessage[]) => void
  reset: () => void
  hydrate: () => void
}

const idleRuntime = {
  busy: false,
  turnStatus: 'idle' as TurnStatus,
  currentAgent: null,
  currentStage: null,
  failedStage: null,
  activeTurnInput: null,
  stageError: null,
  aborter: null,
  abortMode: null,
  turnCheckpoint: null,
}

export const useSession = create<SessionStore>((set, get) => ({
  messages: loadMessages(),
  agentErrors: loadAgentErrorsFor(getActiveSessionId()),
  ...idleRuntime,
  lastError: null,
  lastUserInput: null,
  setBusy: (b) => set({ busy: b, turnStatus: b ? 'running' : get().turnStatus }),
  setCurrentAgent: (role) => set({ currentAgent: role }),
  setCurrentStage: (stage) => set({ currentStage: stage }),
  setAborter: (a) => set({ aborter: a }),
  setRuntime: (patch) => set(patch),
  setTurnCheckpoint: (checkpoint) => set({ turnCheckpoint: checkpoint }),
  updateTurnCheckpoint: (updater) =>
    set((s) => (s.turnCheckpoint ? { turnCheckpoint: updater(s.turnCheckpoint) } : {})),
  abort: () => get().abortWholeTurn(),
  abortCurrentAgent: () => {
    set({ abortMode: 'stage' })
    get().aborter?.abort()
  },
  abortWholeTurn: () => {
    set({ abortMode: 'whole' })
    get().aborter?.abort()
  },
  retryCurrentAgent: () => {
    void retryCurrentAgentHandler?.()
  },
  setError: (err, input) => set({ lastError: err, lastUserInput: input ?? null }),
  setStageError: (err) => set({ stageError: err }),
  addAgentError: (err) => addAgentErrorFor(getActiveSessionId(), err),
  clearAgentErrors: () => clearAgentErrorsFor(getActiveSessionId()),
  addMessage: (m) => {
    const id = m.id ?? newId('msg-')
    const msg: ChatMessage = {
      id,
      createdAt: Date.now(),
      speaker: m.speaker,
      dialogue: m.dialogue,
      action: m.action,
      text: m.text,
      inner: m.inner,
      stateBefore: m.stateBefore,
      stateAfter: m.stateAfter,
    }
    set((s) => {
      const messages = [...s.messages, msg]
      persist(messages)
      return { messages }
    })
    return id
  },
  updateMessage: (id, patch) =>
    set((s) => {
      const messages = s.messages.map((x) => (x.id === id ? { ...x, ...patch } : x))
      persist(messages)
      return { messages }
    }),
  appendText: (id, chunk) =>
    set((s) => ({
      messages: s.messages.map((x) => (x.id === id ? { ...x, text: (x.text ?? '') + chunk } : x)),
    })),
  removeMessage: (id) =>
    set((s) => {
      const messages = s.messages.filter((x) => x.id !== id)
      persist(messages)
      return { messages }
    }),
  setMessages: (messages) => {
    persist(messages)
    set({ messages })
  },
  reset: () => {
    persist([])
    clearAgentErrorsFor(getActiveSessionId())
    set({ messages: [], agentErrors: [], ...idleRuntime, lastError: null, lastUserInput: null })
  },
  // 切换会话时：中止进行中的轮，加载目标会话的消息并复位运行态
  hydrate: () => {
    get().aborter?.abort()
    set({
      messages: loadMessages(),
      agentErrors: loadAgentErrorsFor(getActiveSessionId()),
      ...idleRuntime,
      lastError: null,
      lastUserInput: null,
    })
  },
}))

export function replaceAgentErrorsFor(id: string, errors: AgentProcessError[]): void {
  const next = [...errors]
  if (next.length) agentErrorsBySession.set(id, next)
  else agentErrorsBySession.delete(id)
  if (getActiveSessionId() === id) useSession.setState({ agentErrors: next })
}

export function addAgentErrorFor(id: string, err: AgentProcessError): void {
  replaceAgentErrorsFor(id, [...loadAgentErrorsFor(id), err])
}

export function clearAgentErrorsFor(id: string): void {
  replaceAgentErrorsFor(id, [])
}
