import { create } from 'zustand'
import type { EnvironmentState, PoseState, AppearanceState, PsychologyState, WorldState } from '@/types'
import { getActiveSessionId } from '@/storage/sessionScope'
import { normalizeClock } from '@/lib/storyClock'
import { clampAffinity } from '@/lib/affinity'

const BASE = 'rp-agent:worldstate'

export const emptyWorldState: WorldState = {
  environment: { location: '', time: '', macroEvent: '', activity: '' },
  pose: { userPose: '', characterPose: '', contact: '' },
  appearance: { userClothing: '', characterClothing: '' },
  psychology: { emotion: '', affinity: 0, intent: '' },
  clock: { day: 1, period: '上午' },
}

const keyFor = (id: string) => `${BASE}:${id}`

// 按显式会话 id 读写（供后台/detached 回合落库到正确会话，不依赖当前 activeId）
export function loadWorldStateFor(id: string): WorldState {
  try {
    const raw = localStorage.getItem(keyFor(id))
    if (!raw) return structuredClone(emptyWorldState)
    const p = JSON.parse(raw)
    return {
      environment: { ...emptyWorldState.environment, ...(p.environment ?? {}) },
      pose: { ...emptyWorldState.pose, ...(p.pose ?? {}) },
      appearance: { ...emptyWorldState.appearance, ...(p.appearance ?? {}) },
      psychology: {
        emotion: typeof p.psychology?.emotion === 'string' ? p.psychology.emotion : '',
        // 旧存档的自由文本 attitude 无法可靠转成数值，统一从中立(0)重新累积
        affinity: clampAffinity(p.psychology?.affinity),
        intent: typeof p.psychology?.intent === 'string' ? p.psychology.intent : '',
      },
      clock: normalizeClock(p.clock),
    }
  } catch {
    return structuredClone(emptyWorldState)
  }
}

export function persistWorldStateFor(id: string, s: WorldState): void {
  localStorage.setItem(keyFor(id), JSON.stringify(s))
}

function load(): WorldState {
  return loadWorldStateFor(getActiveSessionId())
}

function persist(s: WorldState) {
  persistWorldStateFor(getActiveSessionId(), s)
}

interface WorldStateStore {
  state: WorldState
  setEnvironment: (patch: Partial<EnvironmentState>) => void
  setPose: (patch: Partial<PoseState>) => void
  setAppearance: (patch: Partial<AppearanceState>) => void
  setPsychology: (patch: Partial<PsychologyState>) => void
  replaceState: (next: WorldState) => void
  reset: () => void
  hydrate: () => void
}

export const useWorldState = create<WorldStateStore>((set) => ({
  state: load(),
  setEnvironment: (patch) =>
    set((s) => {
      const state = { ...s.state, environment: { ...s.state.environment, ...patch } }
      persist(state)
      return { state }
    }),
  setPose: (patch) =>
    set((s) => {
      const state = { ...s.state, pose: { ...s.state.pose, ...patch } }
      persist(state)
      return { state }
    }),
  setAppearance: (patch) =>
    set((s) => {
      const state = { ...s.state, appearance: { ...s.state.appearance, ...patch } }
      persist(state)
      return { state }
    }),
  setPsychology: (patch) =>
    set((s) => {
      const state = { ...s.state, psychology: { ...s.state.psychology, ...patch } }
      persist(state)
      return { state }
    }),
  replaceState: (next) =>
    set(() => {
      // 兜底规范 clock：旧存档/旧快照可能无 clock，避免 state.clock 为 undefined
      const state = { ...next, clock: normalizeClock(next.clock) }
      persist(state)
      return { state }
    }),
  reset: () =>
    set(() => {
      const state = structuredClone(emptyWorldState)
      persist(state)
      return { state }
    }),
  hydrate: () => set({ state: load() }),
}))
