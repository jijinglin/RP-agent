import Dexie, { type Table } from 'dexie'
import type { ChatMessage, EventEntry } from '@/types'
import { getMigrationDefaultId } from '@/storage/sessionScope'

// IndexedDB：事件序列（长期记忆）+ 对话消息（持久化短期历史）
export class RpDatabase extends Dexie {
  events!: Table<EventEntry, string>
  messages!: Table<ChatMessage, string>

  constructor() {
    super('rp-agent')
    this.version(1).stores({
      events: 'id, order, importance, abstractionLevel',
      messages: 'id, createdAt, speaker',
    })
    // v2：事件按会话隔离（加 sessionId 与 [sessionId+order] 复合索引），并把旧事件补到默认会话
    this.version(2)
      .stores({
        events: 'id, order, importance, abstractionLevel, sessionId, [sessionId+order]',
        messages: 'id, createdAt, speaker',
      })
      .upgrade(async (tx) => {
        const defaultId = getMigrationDefaultId()
        await tx
          .table('events')
          .toCollection()
          .modify((e: EventEntry) => {
            if (!e.sessionId) e.sessionId = defaultId
          })
      })
  }
}

export const db = new RpDatabase()
