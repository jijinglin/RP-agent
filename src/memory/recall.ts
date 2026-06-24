import type { EventEntry } from '@/types'

// 意图驱动展开：当本轮的输入/近期上下文“提及”某事件涉及的实体时，
// 视为有使用该段记忆的意图，展开其 details。其余事件只保留 gist。
export function selectRecallIds(
  events: EventEntry[],
  queryText: string,
  budget: number,
): Set<string> {
  if (!events.length || !queryText.trim()) return new Set()
  const q = queryText
  const hits = events.filter(
    (e) => e.pinned || e.entities.some((ent) => ent.length >= 2 && q.includes(ent)),
  )
  // 用 token 预算粗略换算可展开的条数
  const maxExpand = Math.min(6, Math.max(1, Math.floor(budget / 300)))
  const chosen = hits
    .slice()
    .sort((a, b) => b.importance - a.importance)
    .slice(0, maxExpand)
  return new Set(chosen.map((e) => e.id))
}
