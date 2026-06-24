import { chat } from '@/llm/provider'
import type { Cast, EventEntry, ModelConfig, WorldState } from '@/types'
import { buildPlannerSystem } from './prompts'

// 导演 Agent：剧情停滞时给出简短的「剧情走向软指引」（非流式、低频）
export async function generateScenePlan(params: {
  config: ModelConfig
  cast: Cast
  state?: WorldState
  memory?: EventEntry[]
  recentContext?: string
  currentDirective?: string
  instruction?: string
  proxyUrl?: string
  signal?: AbortSignal
  maxTokens?: number
  usageSessionId?: string
}): Promise<string> {
  const { config, cast, state, memory, recentContext, currentDirective, instruction, proxyUrl, signal, maxTokens, usageSessionId } =
    params
  const sys = buildPlannerSystem(cast, state, memory, currentDirective, instruction)
  const userMsg = [
    recentContext ? `【最近对话】\n${recentContext}` : '',
    `请判断剧情是否停滞，并给出简短的「剧情走向建议」（软指引；若当前正有张力地推进，就只回“维持当前节奏，无需外力介入”）。`,
  ]
    .filter(Boolean)
    .join('\n\n')
  const { text } = await chat({
    config,
    system: sys,
    messages: [{ role: 'user', content: userMsg }],
    proxyUrl,
    signal,
    maxTokens: maxTokens ?? 400,
    usageSessionId,
  })
  return text.trim()
}
