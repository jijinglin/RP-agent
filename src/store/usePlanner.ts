import { create } from 'zustand'
import { getActiveSessionId } from '@/storage/sessionScope'

// 导演（剧情推进）的运行时状态：当前生效的软指引 + 停滞检测元数据
const BASE = 'rp-agent:planner'

export interface PlannerState {
  directive: string // 当前生效的导演提示（软指引），场景推进后清空
  lastSceneKey: string // 上次结算时的场景键：`${location}|${macroEvent}`
  stagnantTurns: number // 场景连续未变的轮数
  lastPlannedTurn: number // 上次触发导演时的用户轮数（用于触发后冷却）
}

const initial: PlannerState = {
  directive: '',
  lastSceneKey: '',
  stagnantTurns: 0,
  lastPlannedTurn: 0,
}

const keyFor = (id: string) => `${BASE}:${id}`

// 按显式会话 id 读写（供后台/detached 回合落库到正确会话）
export function loadPlannerFor(id: string): PlannerState {
  try {
    const raw = localStorage.getItem(keyFor(id))
    return raw ? { ...initial, ...JSON.parse(raw) } : { ...initial }
  } catch {
    return { ...initial }
  }
}

export function persistPlannerFor(id: string, s: PlannerState): void {
  try {
    localStorage.setItem(keyFor(id), JSON.stringify(s))
  } catch {
    // 忽略写入失败（如配额超限）
  }
}

function load(): PlannerState {
  return loadPlannerFor(getActiveSessionId())
}

function persist(s: PlannerState) {
  persistPlannerFor(getActiveSessionId(), s)
}

interface PlannerStore extends PlannerState {
  update: (patch: Partial<PlannerState>) => void
  reset: () => void
  hydrate: () => void
}

export const usePlanner = create<PlannerStore>((set) => ({
  ...load(),
  update: (patch) =>
    set((s) => {
      const next = { ...s, ...patch }
      persist({
        directive: next.directive,
        lastSceneKey: next.lastSceneKey,
        stagnantTurns: next.stagnantTurns,
        lastPlannedTurn: next.lastPlannedTurn,
      })
      return next
    }),
  reset: () =>
    set(() => {
      persist(initial)
      return { ...initial }
    }),
  hydrate: () => set(load()),
}))
