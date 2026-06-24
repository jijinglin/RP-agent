import { create } from 'zustand'
import type { Cast, Persona } from '@/types'
import { getActiveSessionId } from '@/storage/sessionScope'

const BASE = 'rp-agent:cast'

const defaultCast: Cast = {
  character: {
    name: '林夏',
    profile:
      '25岁的咖啡馆店主，性格温柔但有主见，说话带点慵懒。喜欢在雨天读书，对熟客会流露出小小的关心。',
  },
  user: {
    name: '我',
    profile: '一位刚搬来附近的常客。',
  },
}

const keyFor = (id: string) => `${BASE}:${id}`

export function loadCastFor(id: string): Cast {
  try {
    const raw = localStorage.getItem(keyFor(id))
    if (!raw) return structuredClone(defaultCast)
    const p = JSON.parse(raw)
    return {
      character: { ...defaultCast.character, ...(p.character ?? {}) },
      user: { ...defaultCast.user, ...(p.user ?? {}) },
    }
  } catch {
    return structuredClone(defaultCast)
  }
}

export function persistCastFor(id: string, cast: Cast): void {
  localStorage.setItem(keyFor(id), JSON.stringify(cast))
}

function load(): Cast {
  return loadCastFor(getActiveSessionId())
}

function persist(cast: Cast) {
  persistCastFor(getActiveSessionId(), cast)
}

interface CastStore {
  cast: Cast
  setCharacter: (patch: Partial<Persona>) => void
  setUser: (patch: Partial<Persona>) => void
  setCast: (cast: Cast) => void
  hydrate: () => void
}

export const useCast = create<CastStore>((set) => ({
  cast: load(),
  setCharacter: (patch) =>
    set((s) => {
      const cast = { ...s.cast, character: { ...s.cast.character, ...patch } }
      persist(cast)
      return { cast }
    }),
  setUser: (patch) =>
    set((s) => {
      const cast = { ...s.cast, user: { ...s.cast.user, ...patch } }
      persist(cast)
      return { cast }
    }),
  setCast: (cast) =>
    set(() => {
      persist(cast)
      return { cast }
    }),
  hydrate: () => set({ cast: load() }),
}))
