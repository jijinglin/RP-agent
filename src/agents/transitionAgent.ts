import { chat, isAbortError, type ToolDef } from '@/llm/provider'
import type {
  AppearanceState,
  Cast,
  EnvironmentState,
  EventEntry,
  ModelConfig,
  PoseState,
  TimePeriod,
  WorldState,
} from '@/types'
import { buildTransitionSystem } from './prompts'
import { PERIODS } from '@/lib/storyClock'

export type TransitionPhase = 'after_user' | 'after_character'
export type NextSpeaker = 'user' | 'character'

export interface SceneTransitionDecision {
  shouldTransition: boolean
  transitionText?: string
  environment?: Partial<EnvironmentState>
  pose?: Partial<PoseState> // 转场后人物姿态/接触的变化（旧场景姿态默认作废）
  appearance?: Partial<AppearanceState> // 转场后衣着的变化（因睡觉/换衣/出门等时间跳跃）
  nextSpeaker?: NextSpeaker
  dayAdvance?: number // 本次转场跨越的天数（0=同一天内，1=次日，依此类推）
  period?: TimePeriod // 转场后落到的大致时段
}

const TRANSITION_TOOL = 'decide_scene_transition'

const transitionTool: ToolDef = {
  name: TRANSITION_TOOL,
  description: '判断是否需要切换场景。空对象表示不转场；带参数表示执行转场。',
  parameters: {
    type: 'object',
    additionalProperties: false,
    properties: {
      transitionText: {
        type: 'string',
        description: '需要转场时的简短系统提示，不写角色台词。',
      },
      environment: {
        type: 'object',
        additionalProperties: false,
        properties: {
          location: { type: 'string' },
          time: { type: 'string' },
          macroEvent: { type: 'string' },
          activity: { type: 'string' },
        },
      },
      pose: {
        type: 'object',
        additionalProperties: false,
        description: '转场后人物的姿态/接触应重新设定（人已到新地点/新时间，旧姿态作废）。',
        properties: {
          userPose: { type: 'string', description: '“我”在新场景的姿态/动作' },
          characterPose: { type: 'string', description: 'AI角色在新场景的姿态/动作' },
          contact: { type: 'string', description: '两人新的接触/相对关系（如“相距数步”“同桌而坐”）' },
        },
      },
      appearance: {
        type: 'object',
        additionalProperties: false,
        description: '若时间跳跃导致换衣（睡觉换睡衣、洗澡、出门更衣等）则更新衣着，否则可省略。',
        properties: {
          userClothing: { type: 'string', description: '“我”在新场景的衣着' },
          characterClothing: { type: 'string', description: 'AI角色在新场景的衣着' },
        },
      },
      nextSpeaker: {
        type: 'string',
        enum: ['user', 'character'],
        description: '转场后由谁先行动或开口。',
      },
      dayAdvance: {
        type: 'number',
        description: '本次转场跨越的天数。同一天内的时间推移填 0；睡到次日/明确“第二天”填 1；跳过更多天填对应整数。',
      },
      period: {
        type: 'string',
        enum: PERIODS,
        description: '转场后落到的大致时段（如“睡到次日清晨”填 清晨）。',
      },
    },
  },
}

function cleanString(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined
}

function parseArgs(raw: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(raw || '{}')
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
  } catch {
    return null
  }
}

function getElementText(parent: Element, tagName: string): string | undefined {
  const el = parent.getElementsByTagName(tagName)[0]
  const text = el?.textContent?.trim()
  return text || undefined
}

function extractTransitionXml(text: string): string | null {
  const selfClosing = text.match(/<decide_scene_transition\b[^>]*\/>/i)
  if (selfClosing) return selfClosing[0]
  const full = text.match(/<decide_scene_transition\b[^>]*>[\s\S]*?<\/decide_scene_transition>/i)
  return full?.[0] ?? null
}

function parseXmlArgs(text: string): Record<string, unknown> | null {
  const xml = extractTransitionXml(text)
  if (!xml) return null
  try {
    const doc = new DOMParser().parseFromString(xml, 'application/xml')
    if (doc.getElementsByTagName('parsererror').length > 0) return null
    const root = doc.documentElement
    if (root.tagName !== 'decide_scene_transition') return null
    const transitionText = getElementText(root, 'transitionText') ?? root.getAttribute('transitionText') ?? undefined
    const nextSpeaker = getElementText(root, 'nextSpeaker') ?? root.getAttribute('nextSpeaker') ?? undefined
    const envEl = root.getElementsByTagName('environment')[0]
    const environment = envEl
      ? {
          location: getElementText(envEl, 'location') ?? envEl.getAttribute('location') ?? undefined,
          time: getElementText(envEl, 'time') ?? envEl.getAttribute('time') ?? undefined,
          macroEvent: getElementText(envEl, 'macroEvent') ?? envEl.getAttribute('macroEvent') ?? undefined,
          activity: getElementText(envEl, 'activity') ?? envEl.getAttribute('activity') ?? undefined,
        }
      : undefined
    const poseEl = root.getElementsByTagName('pose')[0]
    const pose = poseEl
      ? {
          userPose: getElementText(poseEl, 'userPose') ?? poseEl.getAttribute('userPose') ?? undefined,
          characterPose: getElementText(poseEl, 'characterPose') ?? poseEl.getAttribute('characterPose') ?? undefined,
          contact: getElementText(poseEl, 'contact') ?? poseEl.getAttribute('contact') ?? undefined,
        }
      : undefined
    const appEl = root.getElementsByTagName('appearance')[0]
    const appearance = appEl
      ? {
          userClothing: getElementText(appEl, 'userClothing') ?? appEl.getAttribute('userClothing') ?? undefined,
          characterClothing:
            getElementText(appEl, 'characterClothing') ?? appEl.getAttribute('characterClothing') ?? undefined,
        }
      : undefined
    const dayAdvanceText = getElementText(root, 'dayAdvance') ?? root.getAttribute('dayAdvance') ?? undefined
    const period = getElementText(root, 'period') ?? root.getAttribute('period') ?? undefined
    const args: Record<string, unknown> = {}
    if (transitionText) args.transitionText = transitionText
    if (nextSpeaker) args.nextSpeaker = nextSpeaker
    if (environment) args.environment = environment
    if (pose) args.pose = pose
    if (appearance) args.appearance = appearance
    if (dayAdvanceText && Number.isFinite(Number(dayAdvanceText))) {
      args.dayAdvance = Number(dayAdvanceText)
    }
    if (period) args.period = period
    return args
  } catch {
    return null
  }
}

function normalizeDecision(args: Record<string, unknown> | null): SceneTransitionDecision {
  if (!args || Object.keys(args).length === 0) return { shouldTransition: false }

  const transitionText = cleanString(args.transitionText)
  const nextSpeaker = args.nextSpeaker === 'character' || args.nextSpeaker === 'user' ? args.nextSpeaker : undefined
  if (!transitionText || !nextSpeaker) return { shouldTransition: false }

  const rawEnv = args.environment && typeof args.environment === 'object' ? args.environment : {}
  const env = rawEnv as Record<string, unknown>
  const environment: Partial<EnvironmentState> = {
    location: cleanString(env.location),
    time: cleanString(env.time),
    macroEvent: cleanString(env.macroEvent),
    activity: cleanString(env.activity),
  }

  const rawPose = args.pose && typeof args.pose === 'object' ? (args.pose as Record<string, unknown>) : {}
  const pose: Partial<PoseState> = {
    userPose: cleanString(rawPose.userPose),
    characterPose: cleanString(rawPose.characterPose),
    contact: cleanString(rawPose.contact),
  }

  const rawApp =
    args.appearance && typeof args.appearance === 'object' ? (args.appearance as Record<string, unknown>) : {}
  const appearance: Partial<AppearanceState> = {
    userClothing: cleanString(rawApp.userClothing),
    characterClothing: cleanString(rawApp.characterClothing),
  }

  const dayAdvance =
    typeof args.dayAdvance === 'number' && Number.isFinite(args.dayAdvance) ? args.dayAdvance : undefined
  const period = PERIODS.includes(args.period as TimePeriod) ? (args.period as TimePeriod) : undefined

  return {
    shouldTransition: true,
    transitionText,
    nextSpeaker,
    environment,
    pose,
    appearance,
    dayAdvance,
    period,
  }
}

function xmlFallbackInstruction(): string {
  return [
    '如果当前模型或网关不能使用工具调用，请不要输出解释，改为只输出以下 XML 之一：',
    '无转场：<decide_scene_transition />',
    '需要转场：',
    '<decide_scene_transition>',
    '  <transitionText>简短系统转场提示</transitionText>',
    '  <environment>',
    '    <location>新地点</location>',
    '    <time>新的天气/氛围（可留空）</time>',
    '    <macroEvent>新的宏观事件</macroEvent>',
    '    <activity>新的当前活动</activity>',
    '  </environment>',
    '  <pose>',
    '    <userPose>“我”在新场景的姿态</userPose>',
    '    <characterPose>AI角色在新场景的姿态</characterPose>',
    '    <contact>两人新的接触/相对关系</contact>',
    '  </pose>',
    '  <appearance>',
    '    <userClothing>“我”的新衣着（如有换衣）</userClothing>',
    '    <characterClothing>AI角色的新衣着（如有换衣）</characterClothing>',
    '  </appearance>',
    '  <nextSpeaker>user</nextSpeaker>',
    '  <dayAdvance>1</dayAdvance>',
    '  <period>清晨</period>',
    '</decide_scene_transition>',
    'nextSpeaker 只能是 user 或 character；dayAdvance 是跨越的天数(整数,0=同一天)，period 是转场后的时段(清晨/上午/中午/下午/傍晚/晚上/深夜)；environment/pose 字段应按新场景重设(旧姿态作废)，appearance 仅在因时间跳跃换衣时填，其余可留空标签或省略。',
  ].join('\n')
}

export async function decideSceneTransition(params: {
  config: ModelConfig
  cast: Cast
  state?: WorldState
  memory?: EventEntry[]
  expandedIds?: Set<string>
  recentContext?: string
  phase: TransitionPhase
  userText?: string
  characterText?: string
  instruction?: string
  proxyUrl?: string
  signal?: AbortSignal
  maxTokens?: number
  usageSessionId?: string
}): Promise<SceneTransitionDecision> {
  const {
    config,
    cast,
    state,
    memory,
    expandedIds,
    recentContext,
    phase,
    userText,
    characterText,
    instruction,
    proxyUrl,
    signal,
    maxTokens,
    usageSessionId,
  } = params
  const sys = buildTransitionSystem(cast, state, memory, expandedIds, instruction)
  const userMsg = [
    `【判断时机】${phase === 'after_user' ? '我刚输入后，AI角色尚未回复' : 'AI角色刚回复后'}`,
    recentContext ? `【最近上下文】\n${recentContext}` : '',
    userText ? `【本轮我方输入（可能含角色言行或旁白事实）】\n${userText}` : '',
    characterText ? `【本轮AI角色输出】\n${characterText}` : '',
    '请调用 decide_scene_transition。无转场时传空对象 {}；需要转场时传 transitionText、environment、nextSpeaker、dayAdvance、period。',
    xmlFallbackInstruction(),
  ]
    .filter(Boolean)
    .join('\n\n')

  try {
    const { text, toolCalls } = await chat({
      config,
      system: sys,
      messages: [{ role: 'user', content: userMsg }],
      tools: [transitionTool],
      toolChoice: TRANSITION_TOOL,
      proxyUrl,
      signal,
      maxTokens: maxTokens ?? 300,
      usageSessionId,
    })
    const call = toolCalls.find((tc) => tc.name === TRANSITION_TOOL)
    if (call) return normalizeDecision(parseArgs(call.arguments))
    return normalizeDecision(parseXmlArgs(text))
  } catch (toolError) {
    if (isAbortError(toolError)) throw toolError // 用户中断：不降级
    try {
      const { text } = await chat({
        config,
        system: sys,
        messages: [{ role: 'user', content: [userMsg, '', '当前请求将不使用工具调用；请严格按 XML fallback 格式输出。'].join('\n') }],
        proxyUrl,
        signal,
        maxTokens: maxTokens ?? 300,
        usageSessionId,
      })
      return normalizeDecision(parseXmlArgs(text))
    } catch (xmlError) {
      if (isAbortError(xmlError)) throw xmlError // 用户中断：不降级
      // 不在此处静默降级：抛出由调用层（checkTransition）统一 retryLlm 重试，耗尽后再降级为不转场
      throw xmlError
    }
  }
}
