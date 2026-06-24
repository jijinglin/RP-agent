import { chat } from '@/llm/provider'
import type { Cast, ModelConfig, WorldState } from '@/types'
import { buildActorSystem } from './prompts'

// 角色扮演 Agent：生成 AI 角色的动作 + 语言（流式）
export async function generateCharacterReply(params: {
  config: ModelConfig
  cast: Cast
  state?: WorldState
  currentUserText: string
  inner?: string
  directive?: string
  instruction?: string
  proxyUrl?: string
  signal?: AbortSignal
  onDelta?: (chunk: string) => void
  maxTokens?: number
  usageSessionId?: string
}): Promise<string> {
  const { config, cast, state, currentUserText, inner, directive, instruction, proxyUrl, signal, onDelta, maxTokens, usageSessionId } =
    params
  const sys = buildActorSystem(cast, state, inner, directive, instruction)
  const { text } = await chat({
    config,
    system: sys,
    messages: [
      {
        role: 'user',
        content: [
          '【当前镜头依据】',
          currentUserText,
          '',
          '请只演出 AI 角色对此刻镜头依据的回应；若依据中含旁白事实，只回应事实，不要继续替用户写旁白。',
        ].join('\n'),
      },
    ],
    proxyUrl,
    signal,
    onDelta,
    maxTokens: maxTokens ?? 2000,
    usageSessionId,
  })
  return text.trim()
}
