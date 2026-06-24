import { chat } from '@/llm/provider'
import type { Cast, ModelConfig, WorldState } from '@/types'
import { buildActionSystem } from './prompts'

const NORMAL_FINISH_REASONS = new Set([
  undefined,
  'stop',
  'end_turn',
  'eos_token',
  'complete',
  'completed',
])

function hasUnclosedPair(text: string, open: string, close: string): boolean {
  return text.split(open).length > text.split(close).length
}

function looksInterrupted(text: string): boolean {
  const t = text.trim()
  if (!t) return false
  if (/[，,、；;：:（(「『“《]$/.test(t)) return true
  if (/(把|被|向|朝|往|对|在|从|和|与|但|却|只是|然后|一边|像是|似乎|因为|所以|并|而|又|轻轻地|缓缓地)$/.test(t)) {
    return true
  }
  return (
    hasUnclosedPair(t, '（', '）') ||
    hasUnclosedPair(t, '(', ')') ||
    hasUnclosedPair(t, '「', '」') ||
    hasUnclosedPair(t, '『', '』') ||
    hasUnclosedPair(t, '“', '”') ||
    hasUnclosedPair(t, '《', '》')
  )
}

function assertComplete(text: string, finishReason?: string, truncated?: boolean): void {
  if (truncated || finishReason === 'length' || finishReason === 'max_tokens') {
    throw new Error(`润色 Agent 输出被模型截断（finish_reason=${finishReason ?? 'unknown'}）。`)
  }
  if (finishReason === 'content_filter') {
    throw new Error('润色 Agent 输出被内容策略中断，返回了不完整内容。')
  }
  if (finishReason === 'stop_sequence') {
    throw new Error('润色 Agent 输出被 stop_sequence 提前停止，返回了不完整内容。')
  }
  if (!NORMAL_FINISH_REASONS.has(finishReason)) {
    throw new Error(`润色 Agent 异常结束（finish_reason=${finishReason}），已拒绝采用可能不完整的结果。`)
  }
  if (looksInterrupted(text)) {
    throw new Error(`润色 Agent 输出疑似半句中断：${text}`)
  }
}

// 我方表达润色器：把本轮输入的角色言行或旁白叙事润色为更自然的表达，
// 严格不超出用户本意（不新增动作/意图/情绪/剧情）。
export async function polishUserExpression(params: {
  config: ModelConfig
  cast: Cast
  state?: WorldState
  userInput: string
  recentContext?: string
  instruction?: string
  proxyUrl?: string
  signal?: AbortSignal
  maxTokens?: number
  usageSessionId?: string
}): Promise<string> {
  const { config, cast, state, userInput, recentContext, instruction, proxyUrl, signal, maxTokens, usageSessionId } =
    params
  const sys = buildActionSystem(cast, state, instruction)
  const userMsg = [
    recentContext ? `【最近剧情】\n${recentContext}\n` : '',
    `【我方这一轮输入（可能是角色台词/动作/神态，也可能是旁白/场景叙事；需润色但不得超出原意）】`,
    userInput,
    `请按输入类型输出润色后的表达本身：角色言行用第一人称，旁白叙事保留旁白语气。`,
  ]
    .filter(Boolean)
    .join('\n')
  const result = await chat({
    config,
    system: sys,
    messages: [{ role: 'user', content: userMsg }],
    proxyUrl,
    signal,
    maxTokens: maxTokens ?? 400,
    usageSessionId,
  })
  const text = result.text.trim()
  assertComplete(text, result.finishReason, result.truncated)
  return text
}
