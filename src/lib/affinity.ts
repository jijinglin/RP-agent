import type { PsychologyState } from '@/types'

// 对“我”的宏观态度：单一主轴，由负到正有序排列（索引即关系亲疏）。
// 它是长期、稳定的关系定位，只随累积缓慢递进——与「随每轮变化的情绪」相对。
export const DEFAULT_ATTITUDE_LEVELS = [
  '仇视',
  '厌恶',
  '敌意',
  '戒备',
  '疏离',
  '中立',
  '好感',
  '亲近',
  '信赖',
  '倾慕',
  '崇拜',
] as const

export const ATTITUDE_LEVELS = DEFAULT_ATTITUDE_LEVELS
export const DEFAULT_AFFINITY = 0

export function normalizeAttitudeLevels(levels?: unknown): string[] {
  const list = Array.isArray(levels)
    ? levels.map((x) => (typeof x === 'string' ? x.trim() : '')).filter(Boolean)
    : []
  return list.length >= 2 ? list.slice(0, 31) : [...DEFAULT_ATTITUDE_LEVELS]
}

// 根据等级数量把 [-100, 100] 自动均分；最后一档强制覆盖 100。
function levelUpperBounds(count: number): number[] {
  const safeCount = Math.max(2, count)
  const step = 200 / safeCount
  return Array.from({ length: safeCount }, (_, i) =>
    i === safeCount - 1 ? 100 : Math.round(-100 + step * (i + 1)),
  )
}

// 好感度权威值：整数，限定在 [-100, 100]
export function clampAffinity(n: unknown): number {
  const v = typeof n === 'number' && Number.isFinite(n) ? Math.round(n) : 0
  return Math.max(-100, Math.min(100, v))
}

// 单轮态度推力上限：防止单轮跳变，保证态度只能小步、缓慢递进
export function clampShift(n: unknown): number {
  const v = typeof n === 'number' && Number.isFinite(n) ? Math.round(n) : 0
  return Math.max(-8, Math.min(8, v))
}

// 程序累积：在原好感度上施加本轮推力（模型只报推力，程序维护权威值，防态度随轮抖动）
export function applyAffinity(prev: number, shift: unknown): number {
  return clampAffinity(clampAffinity(prev) + clampShift(shift))
}

// 好感度 → 态度等级标签
export function affinityToLevel(affinity: number, levels?: string[]): string {
  const a = clampAffinity(affinity)
  const labels = normalizeAttitudeLevels(levels)
  const uppers = levelUpperBounds(labels.length)
  for (let i = 0; i < uppers.length; i++) {
    if (a <= uppers[i]) return labels[i]
  }
  return labels[labels.length - 1]
}

// 渲染为「敌意（好感度 -42）」
export function formatAttitude(p: Pick<PsychologyState, 'affinity'>, levels?: string[]): string {
  const a = clampAffinity(p.affinity)
  const sign = a > 0 ? '+' : ''
  return `${affinityToLevel(a, levels)}（好感度 ${sign}${a}）`
}
