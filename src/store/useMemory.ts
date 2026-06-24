import { create } from 'zustand'
import type { EventEntry } from '@/types'
import * as timeline from '@/memory/timeline'

interface MemoryStore {
  events: EventEntry[]
  loaded: boolean
  load: () => Promise<void>
  refresh: () => Promise<void>
}

// 事件序列的响应式镜像（UI 展示 + 注入上下文用）；真源在 IndexedDB
export const useMemory = create<MemoryStore>((set) => ({
  events: [],
  loaded: false,
  load: async () => set({ events: await timeline.getAllEvents(), loaded: true }),
  refresh: async () => set({ events: await timeline.getAllEvents() }),
}))
