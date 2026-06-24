import { db } from '@/storage/db'
import type { EventEntry } from '@/types'
import { getActiveSessionId } from '@/storage/sessionScope'

// 事件序列（长期记忆）的存取：按 order 升序的一条时间线，按会话隔离。
// 全部函数接受可选 sessionId（默认当前 active），供后台/detached 回合指向正确会话。
export async function getAllEvents(sessionId?: string): Promise<EventEntry[]> {
  const sid = sessionId ?? getActiveSessionId()
  return db.events.where('sessionId').equals(sid).sortBy('order')
}

export async function getMaxOrder(sessionId?: string): Promise<number> {
  const sid = sessionId ?? getActiveSessionId()
  const events = await db.events.where('sessionId').equals(sid).toArray()
  return events.reduce((max, e) => Math.max(max, e.order), 0)
}

export async function addEvents(entries: EventEntry[], sessionId?: string): Promise<void> {
  const sid = sessionId ?? getActiveSessionId()
  await db.events.bulkPut(entries.map((e) => ({ ...e, sessionId: e.sessionId ?? sid })))
}

export async function putEvent(entry: EventEntry, sessionId?: string): Promise<void> {
  const sid = sessionId ?? getActiveSessionId()
  await db.events.put({ ...entry, sessionId: entry.sessionId ?? sid })
}

export async function deleteEvent(id: string): Promise<void> {
  await db.events.delete(id)
}

// 清空某会话的全部事件（默认当前会话）
export async function clearEvents(sessionId?: string): Promise<void> {
  const sid = sessionId ?? getActiveSessionId()
  await db.events.where('sessionId').equals(sid).delete()
}

// 时间衰减概括：用更少的高层事件替换一批旧事件（原子操作）
export async function replaceWithCondensed(
  oldIds: string[],
  newEvents: EventEntry[],
  sessionId?: string,
): Promise<void> {
  const sid = sessionId ?? getActiveSessionId()
  await db.transaction('rw', db.events, async () => {
    await db.events.bulkDelete(oldIds)
    await db.events.bulkPut(newEvents.map((e) => ({ ...e, sessionId: e.sessionId ?? sid })))
  })
}
