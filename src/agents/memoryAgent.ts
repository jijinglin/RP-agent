import { chat } from '@/llm/provider'
import { newId } from '@/lib/id'
import type { Cast, ChatMessage, EventEntry, ModelConfig } from '@/types'
import { DEFAULT_MEMORY_PROMPT } from './prompts'

function renderMsg(m: ChatMessage, cast: Cast): string {
  const who =
    m.speaker === 'user' ? `我方（${cast.user.name}/旁白）` : m.speaker === 'character' ? cast.character.name : '系统'
  const body = m.text ?? [m.action ? `*${m.action}*` : '', m.dialogue ?? ''].filter(Boolean).join(' ')
  return `${who}：${body}`
}

function extractJsonArray(text: string): any[] {
  let t = text.trim()
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fence) t = fence[1].trim()
  const start = t.indexOf('[')
  const end = t.lastIndexOf(']')
  if (start === -1 || end === -1) throw new Error('未找到 JSON 数组')
  return JSON.parse(t.slice(start, end + 1))
}

function extractJsonObject(text: string): any {
  let t = text.trim()
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fence) t = fence[1].trim()
  const start = t.indexOf('{')
  const end = t.lastIndexOf('}')
  if (start === -1 || end === -1) throw new Error('未找到 JSON 对象')
  return JSON.parse(t.slice(start, end + 1))
}

function clamp01(n: unknown, fallback = 0.5): number {
  const x = typeof n === 'number' && Number.isFinite(n) ? n : fallback
  return Math.max(0, Math.min(1, x))
}

const CONDENSE_SYSTEM = `你是角色扮演引擎的“记忆概括器”。把给定的、较旧的多个事件合并概括为更少、更高层的事件：保留对后续剧情仍重要的信息，省略细枝末节。
要求：
- 输出的事件数量应明显少于输入。
- 每个事件含 gist(更概括的一句话)、details(可空或极简)、entities(关键实体数组)、importance(0~1)。
- 概括时保留关键事实的先后顺序与时间线索，不要打乱时序或混淆不同时间发生的事。
- 严格只输出 JSON 数组，不要任何额外文字：[{"gist":"","details":"","entities":[],"importance":0.5}]`

// 记忆 Agent：把一段（较旧的）对话压缩为按时间顺序的事件条目序列（提示词可被覆盖）。
// 同时服务两条路径：①实时阈值压缩（把前段短期原文切成多个长期事件）②导入剧本切分。
// storyTime 由调用方按这段对话的故事时间范围盖戳（程序确定，不靠模型）。
export async function summarizeToEvents(params: {
  config: ModelConfig
  cast: Cast
  messages: ChatMessage[]
  startOrder: number
  instruction?: string
  proxyUrl?: string
  signal?: AbortSignal
  maxTokens?: number
  usageSessionId?: string
  storyTime?: string
}): Promise<EventEntry[]> {
  const { config, cast, messages, startOrder, instruction, proxyUrl, signal, maxTokens, usageSessionId, storyTime } = params
  const convo = messages.map((m) => renderMsg(m, cast)).join('\n')
  const { text } = await chat({
    config,
    system: (instruction && instruction.trim()) || DEFAULT_MEMORY_PROMPT,
    messages: [{ role: 'user', content: `【待压缩的对话】\n${convo}` }],
    proxyUrl,
    signal,
    maxTokens: maxTokens ?? 1000,
    usageSessionId,
  })
  let arr: any[]
  try {
    arr = extractJsonArray(text)
  } catch {
    return []
  }
  return arr
    .map((e, i) => ({
      id: newId('ev-'),
      order: startOrder + i + 1,
      gist: String(e?.gist ?? '').trim(),
      details: String(e?.details ?? '').trim(),
      entities: Array.isArray(e?.entities) ? e.entities.map((x: any) => String(x)) : [],
      importance: typeof e?.importance === 'number' ? e.importance : 0.5,
      abstractionLevel: 0,
      storyTime: storyTime || undefined,
      createdAt: Date.now(),
    }))
    .filter((e) => e.gist) as EventEntry[]
}

// 时间衰减概括：把最旧的一批事件合并为更少、更高层（abstractionLevel +1）的事件
export async function condenseEvents(params: {
  config: ModelConfig
  events: EventEntry[]
  proxyUrl?: string
  signal?: AbortSignal
  maxTokens?: number
  usageSessionId?: string
}): Promise<EventEntry[]> {
  const { config, events, proxyUrl, signal, maxTokens, usageSessionId } = params
  if (events.length === 0) return []
  const listText = events
    .map((e) => `#${e.order} ${e.gist}${e.details ? `（细节：${e.details}）` : ''}`)
    .join('\n')
  const { text } = await chat({
    config,
    system: CONDENSE_SYSTEM,
    messages: [{ role: 'user', content: `【待概括的旧事件】\n${listText}` }],
    proxyUrl,
    signal,
    maxTokens: maxTokens ?? 800,
    usageSessionId,
  })
  let arr: any[]
  try {
    arr = extractJsonArray(text)
  } catch {
    return []
  }
  const baseOrder = events[0].order
  const maxLevel = Math.max(...events.map((e) => e.abstractionLevel))
  // 合并后的高层事件盖上被合并组的时间范围（关键：概括不丢时间）
  const times = events.map((e) => e.storyTime).filter((t): t is string => !!t)
  const rangeTime =
    times.length === 0 ? undefined : times.length === 1 ? times[0] : `${times[0]}–${times[times.length - 1]}`
  return arr
    .map((e, i) => ({
      id: newId('ev-'),
      order: baseOrder + i,
      gist: String(e?.gist ?? '').trim(),
      details: String(e?.details ?? '').trim(),
      entities: Array.isArray(e?.entities) ? e.entities.map((x: any) => String(x)) : [],
      importance: typeof e?.importance === 'number' ? e.importance : 0.5,
      abstractionLevel: maxLevel + 1,
      storyTime: rangeTime,
      createdAt: Date.now(),
    }))
    .filter((e) => e.gist) as EventEntry[]
}
