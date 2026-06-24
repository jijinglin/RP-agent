import { create } from 'zustand'
import {
  readRegistry,
  writeRegistry,
  setActiveSessionId,
  getActiveSessionId,
  removeSessionKeys,
  newSessionId,
  type SessionMeta,
} from '@/storage/sessionScope'
import { clearAgentErrorsFor, useSession } from './useSession'
import { useCast } from './useCast'
import { useWorldState } from './useWorldState'
import { useUsage } from './useUsage'
import { usePlanner } from './usePlanner'
import { useMemory } from './useMemory'
import * as timeline from '@/memory/timeline'
import {
  detachActiveContext,
  attachBackgroundContext,
  removeSessionRuntime,
} from '@/agents/sessionContext'

// 把目标会话的数据加载进各「每会话」store（localStorage 同步 hydrate + 记忆异步 load）。
// 仅用于目标会话没有「后台进行中回合」时；有后台回合则由 attachBackgroundContext 接管。
function hydrateAll(): void {
  useSession.getState().hydrate()
  useCast.getState().hydrate()
  useWorldState.getState().hydrate()
  useUsage.getState().hydrate()
  usePlanner.getState().hydrate()
  void useMemory.getState().load()
}

// 切入目标会话：若它有后台（detached）回合则接管（续上运行态/流式），否则常规 hydrate。
function enterSession(id: string): void {
  if (!attachBackgroundContext(id)) hydrateAll()
}

interface SessionsStore {
  sessions: SessionMeta[]
  activeId: string
  switchTo: (id: string) => void
  create: (name?: string) => string
  rename: (id: string, name: string) => void
  remove: (id: string) => void
}

export const useSessions = create<SessionsStore>((set, get) => ({
  sessions: readRegistry(),
  activeId: getActiveSessionId(),

  switchTo: (id) => {
    if (id === get().activeId || !get().sessions.some((s) => s.id === id)) return
    detachActiveContext() // 当前会话若有进行中/挂起回合 → 后台化（不中断，继续跑）
    setActiveSessionId(id)
    enterSession(id)
    set({ activeId: id })
  },

  create: (name) => {
    const id = newSessionId()
    const meta: SessionMeta = {
      id,
      name: (name && name.trim()) || `扮演 ${get().sessions.length + 1}`,
      createdAt: Date.now(),
    }
    const sessions = [...get().sessions, meta]
    writeRegistry(sessions)
    detachActiveContext() // 当前会话后台化
    setActiveSessionId(id)
    hydrateAll() // 新会话无数据、无后台回合 → 各 store 回落默认
    set({ sessions, activeId: id })
    return id
  },

  rename: (id, name) => {
    const sessions = get().sessions.map((s) =>
      s.id === id ? { ...s, name: name.trim() || s.name } : s,
    )
    writeRegistry(sessions)
    set({ sessions })
  },

  remove: (id) => {
    // 中止该会话进行中的回合（若有）并清除其数据
    removeSessionRuntime(id)
    removeSessionKeys(id)
    clearAgentErrorsFor(id)
    void timeline.clearEvents(id)
    const remaining = get().sessions.filter((s) => s.id !== id)

    if (remaining.length === 0) {
      // 删光了 → 立即建一个空会话顶上
      const nid = newSessionId()
      const meta: SessionMeta = { id: nid, name: '扮演 1', createdAt: Date.now() }
      writeRegistry([meta])
      setActiveSessionId(nid)
      hydrateAll()
      set({ sessions: [meta], activeId: nid })
      return
    }

    writeRegistry(remaining)
    if (id === get().activeId) {
      // 删的是当前会话 → 切到剩余的第一个（其若有后台回合则接管）
      setActiveSessionId(remaining[0].id)
      enterSession(remaining[0].id)
      set({ sessions: remaining, activeId: remaining[0].id })
    } else {
      set({ sessions: remaining })
    }
  },
}))
