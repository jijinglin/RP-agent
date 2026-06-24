// 会话状态门面：让一个回合绑定到它所属的会话（sessionId），全程通过 ctx 读写而非直接碰全局单例 store。
// - active 模式（ctx 所属会话 == 当前 active）：所有读写直接委托现有全局 store（行为同现状，UI 实时、persist 走当前会话 key）。
// - detached 模式（被切走）：读写 ctx 自持的副本（data）+ 按显式 sessionId persist，完全不碰全局 store；记忆走 timeline.*(…, sessionId)。
// 切换会话时 detach 当前回合（不 abort，让其后台跑完）、attach 目标会话的后台回合（镜像回全局 store、续上流式）。
import {
  useSession,
  persistMessagesFor,
  replaceAgentErrorsFor,
  addAgentErrorFor,
  clearAgentErrorsFor,
  type RuntimePatch,
  type NewMessage,
  type TurnCheckpoint,
  type TurnStage,
  type TurnStatus,
  type AbortMode,
  type PlannerSnapshot,
  type AgentProcessError,
} from '@/store/useSession'
import { useWorldState, persistWorldStateFor } from '@/store/useWorldState'
import { usePlanner, persistPlannerFor } from '@/store/usePlanner'
import { useCast } from '@/store/useCast'
import { useMemory } from '@/store/useMemory'
import * as timeline from '@/memory/timeline'
import { getActiveSessionId } from '@/storage/sessionScope'
import { newId } from '@/lib/id'
import type { AgentRole, Cast, ChatMessage, EventEntry, WorldState } from '@/types'

interface RuntimeFields {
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
}

interface DetachedData {
  messages: ChatMessage[]
  world: WorldState
  planner: PlannerSnapshot
  events: EventEntry[]
  agentErrors: AgentProcessError[]
  runtime: RuntimeFields
  cast: Cast
}

interface SessionFacade {
  readonly messages: ChatMessage[]
  readonly agentErrors: AgentProcessError[]
  readonly turnCheckpoint: TurnCheckpoint | null
  readonly abortMode: AbortMode
  readonly turnStatus: TurnStatus
  readonly busy: boolean
  readonly aborter: AbortController | null
  addMessage(m: NewMessage): string
  updateMessage(id: string, patch: Partial<ChatMessage>): void
  appendText(id: string, chunk: string): void
  removeMessage(id: string): void
  setMessages(messages: ChatMessage[]): void
  setTurnCheckpoint(ck: TurnCheckpoint | null): void
  updateTurnCheckpoint(updater: (ck: TurnCheckpoint) => TurnCheckpoint): void
  setRuntime(patch: RuntimePatch): void
  addAgentError(err: AgentProcessError): void
  clearAgentErrors(): void
}
interface WorldFacade {
  readonly state: WorldState
  replaceState(next: WorldState): void
}
interface PlannerFacade {
  readonly directive: string
  readonly lastSceneKey: string
  readonly stagnantTurns: number
  readonly lastPlannedTurn: number
  update(patch: Partial<PlannerSnapshot>): void
}
interface CastFacade {
  readonly cast: Cast
}
interface MemoryFacade {
  readonly events: EventEntry[]
  refresh(): Promise<void>
}

export class SessionContext {
  mode: 'active' | 'detached'
  private data?: DetachedData
  readonly session: SessionFacade
  readonly world: WorldFacade
  readonly planner: PlannerFacade
  readonly cast: CastFacade
  readonly memory: MemoryFacade

  constructor(
    public readonly sessionId: string,
    mode: 'active' | 'detached' = 'active',
  ) {
    this.mode = mode
    const self = this

    const plannerSnap = (): PlannerSnapshot => {
      if (self.mode === 'active') {
        const p = usePlanner.getState()
        return {
          directive: p.directive,
          lastSceneKey: p.lastSceneKey,
          stagnantTurns: p.stagnantTurns,
          lastPlannedTurn: p.lastPlannedTurn,
        }
      }
      return self.data!.planner
    }

    this.session = {
      get messages() {
        return self.mode === 'active' ? useSession.getState().messages : self.data!.messages
      },
      get agentErrors() {
        return self.mode === 'active' ? useSession.getState().agentErrors : self.data!.agentErrors
      },
      get turnCheckpoint() {
        return self.mode === 'active'
          ? useSession.getState().turnCheckpoint
          : self.data!.runtime.turnCheckpoint
      },
      get abortMode() {
        return self.mode === 'active'
          ? useSession.getState().abortMode
          : self.data!.runtime.abortMode
      },
      get turnStatus() {
        return self.mode === 'active'
          ? useSession.getState().turnStatus
          : self.data!.runtime.turnStatus
      },
      get busy() {
        return self.mode === 'active' ? useSession.getState().busy : self.data!.runtime.busy
      },
      get aborter() {
        return self.mode === 'active' ? useSession.getState().aborter : self.data!.runtime.aborter
      },
      addMessage(m) {
        if (self.mode === 'active') return useSession.getState().addMessage(m)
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
        self.data!.messages = [...self.data!.messages, msg]
        persistMessagesFor(self.sessionId, self.data!.messages)
        return id
      },
      updateMessage(id, patch) {
        if (self.mode === 'active') return useSession.getState().updateMessage(id, patch)
        self.data!.messages = self.data!.messages.map((x) => (x.id === id ? { ...x, ...patch } : x))
        persistMessagesFor(self.sessionId, self.data!.messages)
      },
      appendText(id, chunk) {
        // 与 active 的 appendText 对称：仅改内存，不 persist（定稿 updateMessage 时落库）
        if (self.mode === 'active') return useSession.getState().appendText(id, chunk)
        self.data!.messages = self.data!.messages.map((x) =>
          x.id === id ? { ...x, text: (x.text ?? '') + chunk } : x,
        )
      },
      removeMessage(id) {
        if (self.mode === 'active') return useSession.getState().removeMessage(id)
        self.data!.messages = self.data!.messages.filter((x) => x.id !== id)
        persistMessagesFor(self.sessionId, self.data!.messages)
      },
      setMessages(messages) {
        if (self.mode === 'active') return useSession.getState().setMessages(messages)
        self.data!.messages = messages
        persistMessagesFor(self.sessionId, messages)
      },
      setTurnCheckpoint(ck) {
        if (self.mode === 'active') return useSession.getState().setTurnCheckpoint(ck)
        self.data!.runtime.turnCheckpoint = ck
      },
      updateTurnCheckpoint(updater) {
        if (self.mode === 'active') return useSession.getState().updateTurnCheckpoint(updater)
        const ck = self.data!.runtime.turnCheckpoint
        if (ck) self.data!.runtime.turnCheckpoint = updater(ck)
      },
      setRuntime(patch) {
        if (self.mode === 'active') return useSession.getState().setRuntime(patch)
        Object.assign(self.data!.runtime, patch)
      },
      addAgentError(err) {
        if (self.mode === 'active') return useSession.getState().addAgentError(err)
        self.data!.agentErrors = [...self.data!.agentErrors, err]
        addAgentErrorFor(self.sessionId, err)
      },
      clearAgentErrors() {
        if (self.mode === 'active') return useSession.getState().clearAgentErrors()
        self.data!.agentErrors = []
        clearAgentErrorsFor(self.sessionId)
      },
    }

    this.world = {
      get state() {
        return self.mode === 'active' ? useWorldState.getState().state : self.data!.world
      },
      replaceState(next) {
        if (self.mode === 'active') return useWorldState.getState().replaceState(next)
        self.data!.world = next
        persistWorldStateFor(self.sessionId, next)
      },
    }

    this.planner = {
      get directive() {
        return plannerSnap().directive
      },
      get lastSceneKey() {
        return plannerSnap().lastSceneKey
      },
      get stagnantTurns() {
        return plannerSnap().stagnantTurns
      },
      get lastPlannedTurn() {
        return plannerSnap().lastPlannedTurn
      },
      update(patch) {
        if (self.mode === 'active') return usePlanner.getState().update(patch)
        const next = { ...self.data!.planner, ...patch }
        self.data!.planner = next
        persistPlannerFor(self.sessionId, next)
      },
    }

    this.cast = {
      get cast() {
        return self.mode === 'active' ? useCast.getState().cast : self.data!.cast
      },
    }

    this.memory = {
      get events() {
        return self.mode === 'active' ? useMemory.getState().events : self.data!.events
      },
      async refresh() {
        if (self.mode === 'active') {
          await useMemory.getState().refresh()
          return
        }
        self.data!.events = await timeline.getAllEvents(self.sessionId)
      },
    }
  }

  isActive(): boolean {
    return this.mode === 'active'
  }

  // active → detached：把当前全局 store 的状态（含运行态 + aborter）快照进 data，回合改走副本。
  // 此时 activeId 仍是本会话（在 setActiveSessionId 之前调），全局 store 已 persist 到正确 key，无需再写。
  detach(): void {
    if (this.mode === 'detached') return
    const s = useSession.getState()
    const p = usePlanner.getState()
    this.data = {
      messages: s.messages,
      world: useWorldState.getState().state,
      planner: {
        directive: p.directive,
        lastSceneKey: p.lastSceneKey,
        stagnantTurns: p.stagnantTurns,
        lastPlannedTurn: p.lastPlannedTurn,
      },
      events: useMemory.getState().events,
      agentErrors: useSession.getState().agentErrors,
      runtime: {
        busy: s.busy,
        turnStatus: s.turnStatus,
        currentAgent: s.currentAgent,
        currentStage: s.currentStage,
        failedStage: s.failedStage,
        activeTurnInput: s.activeTurnInput,
        stageError: s.stageError,
        aborter: s.aborter,
        abortMode: s.abortMode,
        turnCheckpoint: s.turnCheckpoint,
        lastError: s.lastError,
        lastUserInput: s.lastUserInput,
      },
      cast: useCast.getState().cast,
    }
    this.mode = 'detached'
  }

  // detached → active：把副本镜像回全局 store（UI 真源），恢复运行态/流式。须在 setActiveSessionId(本会话) 之后调。
  attach(): void {
    if (this.mode === 'active') return
    const d = this.data!
    useSession.getState().setMessages(d.messages)
    useSession.getState().setRuntime({ ...d.runtime })
    useWorldState.getState().replaceState(d.world)
    usePlanner.getState().update(d.planner)
    replaceAgentErrorsFor(this.sessionId, d.agentErrors)
    useCast.getState().setCast(d.cast)
    void useMemory.getState().refresh()
    this.mode = 'active'
    this.data = undefined
  }
}

// ===== 运行时注册表：持有所有「有进行中/挂起回合」的会话 ctx（active 或 detached）=====
const runtimeRegistry = new Map<string, SessionContext>()

// 取/建当前 active 会话的上下文（供 runTurn / retry 启动回合）。复用 registry 里的同会话 ctx。
export function getOrCreateActiveContext(): SessionContext {
  const id = getActiveSessionId()
  const existing = runtimeRegistry.get(id)
  if (existing) {
    if (!existing.isActive()) existing.attach() // 防御：理应在切入时已 attach
    return existing
  }
  const ctx = new SessionContext(id, 'active')
  runtimeRegistry.set(id, ctx)
  return ctx
}

// 回合结束为 idle：从 registry 移除（数据已落库；下次切回走 hydrate 读 persist）。
export function disposeContextIfIdle(ctx: SessionContext): void {
  if (runtimeRegistry.get(ctx.sessionId) === ctx) runtimeRegistry.delete(ctx.sessionId)
}

// 切走当前 active 会话：若有进行中/挂起回合，后台化（不 abort，让其继续跑）。
export function detachActiveContext(): void {
  const id = getActiveSessionId()
  const ctx = runtimeRegistry.get(id)
  if (ctx && ctx.isActive()) ctx.detach()
}

// 切入会话：若它有后台（detached）回合则接管并返回 true；否则返回 false（调用方走常规 hydrate）。
export function attachBackgroundContext(id: string): boolean {
  const ctx = runtimeRegistry.get(id)
  if (ctx && !ctx.isActive()) {
    ctx.attach()
    return true
  }
  return false
}

// 删除会话：中止其进行中回合并移除运行时。
export function removeSessionRuntime(id: string): void {
  const ctx = runtimeRegistry.get(id)
  if (!ctx) return
  ctx.session.aborter?.abort()
  runtimeRegistry.delete(id)
}

// 该会话是否存在运行时上下文（进行中/挂起）。
export function hasSessionRuntime(id: string): boolean {
  return runtimeRegistry.has(id)
}
