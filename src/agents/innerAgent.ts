import { chat, isAbortError, type LlmMessage, type ToolDef } from '@/llm/provider'
import type { Cast, EventEntry, ModelConfig, WorldState } from '@/types'
import { buildInnerSystem, esc, stateBlock } from './prompts'

const RETRIEVE_TOOL = 'retrieve_event_details'
const MAX_RETRIEVE = 6

const retrieveTool: ToolDef = {
  name: RETRIEVE_TOOL,
  description: '选择本轮内心生成前需要展开 details 的旧长期事件。',
  parameters: {
    type: 'object',
    additionalProperties: false,
    properties: {
      orderIds: {
        type: 'array',
        items: { type: 'number' },
        description: '需要展开 details 的旧事件 order 编号。没有需要则空数组。',
      },
      reason: {
        type: 'string',
        description: '一句话说明检索这些事件的心理依据。',
      },
    },
  },
}

function memoryIndex(events: EventEntry[]): string {
  return events
    .map(
      (e) =>
        `#${e.order} ${e.storyTime ? `[${esc(e.storyTime)}] ` : ''}${esc(e.gist)}${
          e.entities.length ? ` · 实体：${esc(e.entities.join('、'))}` : ''
        }`,
    )
    .join('\n')
}

function parseRetrieveArgs(raw: string): number[] | null {
  try {
    const o = JSON.parse(raw || '{}')
    if (!o || typeof o !== 'object') return null
    return Array.isArray(o.orderIds)
      ? o.orderIds.map((x: unknown) => Number(x)).filter((n: number) => Number.isFinite(n))
      : []
  } catch {
    return null
  }
}

function extractRetrieveXml(text: string): string | null {
  const full = text.match(/<retrieve_event_details\b[^>]*>[\s\S]*?<\/retrieve_event_details>/i)
  if (full) return full[0]
  const selfClosing = text.match(/<retrieve_event_details\b[^>]*\/>/i)
  return selfClosing?.[0] ?? null
}

function parseRetrieveXml(text: string): number[] | null {
  const xml = extractRetrieveXml(text)
  if (!xml) return null
  try {
    const doc = new DOMParser().parseFromString(xml, 'application/xml')
    if (doc.getElementsByTagName('parsererror').length > 0) return null
    const root = doc.documentElement
    if (root.tagName !== 'retrieve_event_details') return null
    const idsText =
      root.getElementsByTagName('orderIds')[0]?.textContent ?? root.getAttribute('orderIds') ?? ''
    return idsText
      .split(/[,，\s]+/)
      .map((x) => Number(x))
      .filter((n) => Number.isFinite(n))
  } catch {
    return null
  }
}

function retrievalXmlInstruction(): string {
  return [
    '如果当前模型或网关不能使用工具调用，请只输出 XML：',
    '<retrieve_event_details>',
    '  <orderIds>3,7</orderIds>',
    '  <reason>为什么这些旧事件会影响此刻心理</reason>',
    '</retrieve_event_details>',
    '没有需要展开的旧事件时，orderIds 留空。',
  ].join('\n')
}

export async function selectInnerMemoryDetails(params: {
  config: ModelConfig
  cast: Cast
  state?: WorldState
  events: EventEntry[]
  activeEventContext?: string
  currentCue: string
  directive?: string
  proxyUrl?: string
  signal?: AbortSignal
  maxTokens?: number
  usageSessionId?: string
}): Promise<string[]> {
  const {
    config,
    cast,
    state,
    events,
    activeEventContext,
    currentCue,
    directive,
    proxyUrl,
    signal,
    maxTokens,
    usageSessionId,
  } = params
  if (!events.length) return []
  const sys = [
    '你判断：要刻画角色此刻的内心，需要先回忆起哪些过往事件的细节。',
    '',
    '【怎么选】',
    '对照角色当前处境与「我」本轮的言行，从下面的长期事件里挑出真正会影响此刻心理、关系判断、未了线索或场景连续性的少数几条；只泛泛相关、或近期对话已说清的，不必选。宁可少选、选得准。',
    '',
    `【角色】我：${esc(cast.user.name)}；AI角色：${esc(cast.character.name)}`,
    stateBlock(state),
  ]
    .filter(Boolean)
    .join('\n')
  const user = [
    `【长期记忆概述索引】\n${memoryIndex(events)}`,
    activeEventContext ? `【近期对话原文】\n${activeEventContext}` : '',
    directive ? `【导演提示】\n${directive}` : '',
    `【当前镜头依据】\n${currentCue}`,
    '请调用 retrieve_event_details，给出需要展开 details 的旧事件 order 编号。只选会影响角色此刻心理、关系判断、未了线索或场景连续性的事件。',
    retrievalXmlInstruction(),
  ]
    .filter(Boolean)
    .join('\n\n')
  // 优先用工具调用；失败/超时（如网关对强制 function calling 支持差）则降级为去 tools 的纯文本 XML 输出
  const runRetrieve = async (withTool: boolean): Promise<number[] | null> => {
    const { text, toolCalls } = await chat({
      config,
      system: sys,
      messages: [{ role: 'user', content: user }],
      tools: withTool ? [retrieveTool] : undefined,
      toolChoice: withTool ? RETRIEVE_TOOL : undefined,
      proxyUrl,
      signal,
      maxTokens: maxTokens ?? 300,
      usageSessionId,
    })
    const call = toolCalls.find((tc) => tc.name === RETRIEVE_TOOL)
    return call ? parseRetrieveArgs(call.arguments) : parseRetrieveXml(text)
  }
  let orderIds: number[] | null
  try {
    orderIds = await runRetrieve(true)
  } catch (e) {
    if (isAbortError(e)) throw e // 用户中断：穿透
    orderIds = await runRetrieve(false) // 降级：去 tools 纯文本 XML（user 里已含 XML 格式说明）
  }
  if (!orderIds) return []
  const selected = events.filter((e) => orderIds!.includes(e.order)).slice(0, MAX_RETRIEVE)
  return selected.map((e) => e.id)
}

// 内心 Agent：生成角色此刻一整段完整的内心活动（非流式，折叠隐藏）。
// 整段既折叠展示给玩家，也整段交给表面层作为表演的唯一幕后依据（不再单列「表演要点」）。
export async function generateInnerThought(params: {
  config: ModelConfig
  cast: Cast
  state?: WorldState
  memory?: EventEntry[]
  activeEventContext?: string
  retrievedMemoryDetails?: string
  history: LlmMessage[]
  recentInner?: string
  directive?: string
  instruction?: string
  proxyUrl?: string
  signal?: AbortSignal
  maxTokens?: number
  usageSessionId?: string
}): Promise<string> {
  const {
    config,
    cast,
    state,
    memory,
    activeEventContext,
    retrievedMemoryDetails,
    history,
    recentInner,
    directive,
    instruction,
    proxyUrl,
    signal,
    maxTokens,
    usageSessionId,
  } = params
  const sys = buildInnerSystem(
    cast,
    state,
    memory,
    recentInner,
    directive,
    instruction,
    activeEventContext,
    retrievedMemoryDetails,
  )
  const { text } = await chat({
    config,
    system: sys,
    messages: history,
    proxyUrl,
    signal,
    maxTokens: maxTokens ?? 1000,
    usageSessionId,
  })
  return text.trim()
}
