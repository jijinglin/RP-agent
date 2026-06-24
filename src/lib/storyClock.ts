import type { StoryClock, TimePeriod } from '@/types'

// 固定的「大致时段」集合，按一天内的先后顺序排列（索引即先后）。
// 时间只用来锚定「第几天 + 大致什么时候」，不做精确钟点、不做真实分钟推进。
export const PERIODS: TimePeriod[] = ['清晨', '上午', '中午', '下午', '傍晚', '晚上', '深夜']

export const initialClock: StoryClock = { day: 1, period: '上午' }

export function periodIndex(p: unknown): number {
  return PERIODS.indexOf(p as TimePeriod)
}

// 旧版本曾用 minutes 表示时间；把分钟映射到时段，便于无损迁移老存档
function minutesToPeriod(minutes: number): TimePeriod {
  const h = Math.floor((((minutes % 1440) + 1440) % 1440) / 60)
  if (h < 5) return '深夜'
  if (h < 8) return '清晨'
  if (h < 11) return '上午'
  if (h < 13) return '中午'
  if (h < 17) return '下午'
  if (h < 19) return '傍晚'
  if (h < 23) return '晚上'
  return '深夜'
}

// 规范化时间钟（迁移/容错）：day>=1，period 为合法时段。
// 兼容三种来源：新结构{day,period}、旧结构{day,minutes}、空/损坏数据。
export function normalizeClock(c: any): StoryClock {
  const day = c && Number.isFinite(c.day) ? Math.max(1, Math.floor(c.day)) : 1
  let period: TimePeriod
  if (c && PERIODS.includes(c.period)) period = c.period
  else if (c && Number.isFinite(c.minutes)) period = minutesToPeriod(c.minutes)
  else period = '上午'
  return { day, period }
}

// 取（天, 时段）较晚的一个，保证时间只前进不倒流（防幻觉的核心）。
// 仅用于模型驱动的更新；用户在状态面板手动编辑不经过此函数，可自由回拨。
export function forwardClock(prev: StoryClock, candidate: StoryClock): StoryClock {
  const a = normalizeClock(prev)
  const b = normalizeClock(candidate)
  if (b.day !== a.day) return b.day > a.day ? b : a
  return periodIndex(b.period) >= periodIndex(a.period) ? b : a
}

// 状态层：模型只报「当前大致是什么时段」，天数不变；非法/缺省则维持原样；不允许回退。
export function applyPeriod(prev: StoryClock, period: unknown): StoryClock {
  const base = normalizeClock(prev)
  if (!PERIODS.includes(period as TimePeriod)) return base
  return forwardClock(base, { day: base.day, period: period as TimePeriod })
}

// 转场层：可跨天（dayAdvance 为跨越的天数，>=0）并落到指定时段；同样保证不倒流。
export function applyTransitionClock(
  prev: StoryClock,
  opts: { dayAdvance?: unknown; period?: unknown },
): StoryClock {
  const base = normalizeClock(prev)
  const inc = Number.isFinite(opts.dayAdvance as number)
    ? Math.max(0, Math.min(Math.floor(opts.dayAdvance as number), 3650))
    : 0
  const period = PERIODS.includes(opts.period as TimePeriod) ? (opts.period as TimePeriod) : base.period
  return forwardClock(base, { day: base.day + inc, period })
}

// 渲染为「第N天 时段」，如「第2天 上午」
export function formatClock(clock?: StoryClock): string {
  if (!clock) return ''
  const c = normalizeClock(clock)
  return `第${c.day}天 ${c.period}`
}

// 两个时间钟之间是否发生了「故事时间断点」（跨天或换时段）。
// 供记忆压缩挑切点：优先把压缩段的末尾落在时间断点处，使归档出的事件不跨越时段。
export function clockBreaks(a?: StoryClock, b?: StoryClock): boolean {
  if (!a || !b) return false
  const x = normalizeClock(a)
  const y = normalizeClock(b)
  return x.day !== y.day || x.period !== y.period
}
