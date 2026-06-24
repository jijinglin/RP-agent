import { create } from 'zustand'
import { getActiveSessionId } from '@/storage/sessionScope'

const BASE = 'rp-agent:usage'

interface UsageState {
  calls: number
  promptTokens: number
  completionTokens: number
}

const keyFor = (id: string) => `${BASE}:${id}`

// 按显式会话 id 读写（供后台/detached 回合的用量归属到正确会话）
export function loadUsageFor(id: string): UsageState {
  try {
    const raw = localStorage.getItem(keyFor(id))
    if (raw) return JSON.parse(raw) as UsageState
  } catch {
    // ignore
  }
  return { calls: 0, promptTokens: 0, completionTokens: 0 }
}

export function persistUsageFor(id: string, s: UsageState): void {
  try {
    localStorage.setItem(keyFor(id), JSON.stringify(s))
  } catch {
    // ignore
  }
}

function load(): UsageState {
  return loadUsageFor(getActiveSessionId())
}

interface UsageStore extends UsageState {
  add: (u: { promptTokens: number; completionTokens: number }) => void
  addFor: (id: string, u: { promptTokens: number; completionTokens: number }) => void
  reset: () => void
  hydrate: () => void
}

export const useUsage = create<UsageStore>((set, get) => ({
  ...load(),
  add: (u) =>
    set((s) => {
      const next = {
        calls: s.calls + 1,
        promptTokens: s.promptTokens + (u.promptTokens || 0),
        completionTokens: s.completionTokens + (u.completionTokens || 0),
      }
      persistUsageFor(getActiveSessionId(), next)
      return next
    }),
  // 把一次用量记到指定会话：active 走 add（更新 UI + persist）；后台会话只读改 persist，不碰当前 UI
  addFor: (id, u) => {
    if (id === getActiveSessionId()) {
      get().add(u)
      return
    }
    const cur = loadUsageFor(id)
    persistUsageFor(id, {
      calls: cur.calls + 1,
      promptTokens: cur.promptTokens + (u.promptTokens || 0),
      completionTokens: cur.completionTokens + (u.completionTokens || 0),
    })
  },
  reset: () =>
    set(() => {
      const z = { calls: 0, promptTokens: 0, completionTokens: 0 }
      persistUsageFor(getActiveSessionId(), z)
      return z
    }),
  hydrate: () => set(load()),
}))
