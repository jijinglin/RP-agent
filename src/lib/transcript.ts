import { newId } from './id'
import type { ChatMessage } from '@/types'

// 把粘贴的对话记录文本解析为消息序列。
// 约定：每条以「名字：」或「名字:」开头；匹配 user 名字/别名的归为“我”，其余归为对方。
// 没有名字前缀的行，续接到上一条（支持多行内容）。
export function parseTranscript(raw: string, userName: string): ChatMessage[] {
  const aliases = new Set(
    [userName, '我', 'user', 'you', '你'].filter(Boolean).map((x) => x.toLowerCase()),
  )
  const lines = raw.split(/\r?\n/)
  const msgs: ChatMessage[] = []
  let cur: ChatMessage | null = null

  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const m = trimmed.match(/^([^:：\n]{1,24})[:：]\s*(.*)$/)
    if (m) {
      const name = m[1].trim()
      const content = m[2]
      const speaker: ChatMessage['speaker'] = aliases.has(name.toLowerCase())
        ? 'user'
        : 'character'
      cur = { id: newId('msg-'), createdAt: Date.now(), speaker, text: content }
      msgs.push(cur)
    } else if (cur) {
      cur.text = (cur.text ? cur.text + '\n' : '') + trimmed
    } else {
      // 开头没有名字前缀，按对方旁白处理
      cur = { id: newId('msg-'), createdAt: Date.now(), speaker: 'character', text: trimmed }
      msgs.push(cur)
    }
  }
  return msgs
}
