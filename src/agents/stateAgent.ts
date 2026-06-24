import { chat } from '@/llm/provider'
import type { Cast, ModelConfig, WorldState } from '@/types'
import { DEFAULT_STATE_PROMPT } from './prompts'
import { applyPeriod } from '@/lib/storyClock'
import { applyAffinity } from '@/lib/affinity'

// 从模型输出中提取 JSON，兼容 ```json 代码块和前后解释文字。
function extractJson(text: string): any {
  let t = text.trim()
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fence) t = fence[1].trim()
  const start = t.indexOf('{')
  const end = t.lastIndexOf('}')
  if (start === -1 || end === -1) throw new Error('未找到 JSON')
  return JSON.parse(t.slice(start, end + 1))
}

function mergeState(prev: WorldState, p: any): WorldState {
  const pick = (o: any, k: string, fallback: string) =>
    typeof o?.[k] === 'string' && o[k].trim() ? o[k] : fallback
  return {
    environment: {
      location: pick(p?.environment, 'location', prev.environment.location),
      time: pick(p?.environment, 'time', prev.environment.time),
      macroEvent: pick(p?.environment, 'macroEvent', prev.environment.macroEvent),
      activity: pick(p?.environment, 'activity', prev.environment.activity ?? ''),
    },
    pose: {
      userPose: pick(p?.pose, 'userPose', prev.pose.userPose),
      characterPose: pick(p?.pose, 'characterPose', prev.pose.characterPose),
      contact: pick(p?.pose, 'contact', prev.pose.contact),
    },
    appearance: {
      userClothing: pick(p?.appearance, 'userClothing', prev.appearance.userClothing),
      characterClothing: pick(p?.appearance, 'characterClothing', prev.appearance.characterClothing),
    },
    psychology: {
      emotion: pick(p?.psychology, 'emotion', prev.psychology.emotion),
      // 态度长期稳定：模型只报告本次事件的 affinityShift，程序负责缓慢累积。
      affinity: applyAffinity(prev.psychology.affinity, p?.affinityShift),
      intent: pick(p?.psychology, 'intent', prev.psychology.intent),
    },
    // 时段由程序维护：模型只报告本次事件结束时的大致时段，程序保证不倒退。
    clock: applyPeriod(prev.clock, p?.period),
  }
}

function buildStateInput(params: {
  cast: Cast
  prevState: WorldState
  userText: string
  replyText?: string
  contextLabel?: string
}): string {
  const { cast, prevState, userText, replyText, contextLabel } = params
  const lines = [
    '【上一状态】',
    JSON.stringify(prevState),
    '',
    `【本次状态事件：${contextLabel?.trim() || '本轮交互'}】`,
    `我方输入（${cast.user.name} / 旁白）：${userText || '（无新增输入）'}`,
  ]

  if (replyText?.trim()) {
    lines.push(`${cast.character.name}：${replyText.trim()}`)
  } else {
    lines.push('（本阶段 AI 角色没有新增可见输出；不要凭空改写其动作、台词或决定。）')
  }

  lines.push('', '请只依据本次状态事件输出更新后的状态 JSON。')
  return lines.join('\n')
}

// 状态更新 Agent：可在用户输入后、角色输出后、场景转换后分别调用，逐段刷新世界状态。
export async function updateWorldState(params: {
  config: ModelConfig
  cast: Cast
  prevState: WorldState
  userText: string
  replyText?: string
  contextLabel?: string
  instruction?: string
  proxyUrl?: string
  signal?: AbortSignal
  maxTokens?: number
  usageSessionId?: string
}): Promise<WorldState> {
  const {
    config,
    cast,
    prevState,
    userText,
    replyText,
    contextLabel,
    instruction,
    proxyUrl,
    signal,
    maxTokens,
    usageSessionId,
  } = params
  const input = buildStateInput({ cast, prevState, userText, replyText, contextLabel })
  const { text } = await chat({
    config,
    system: (instruction && instruction.trim()) || DEFAULT_STATE_PROMPT,
    messages: [{ role: 'user', content: input }],
    proxyUrl,
    signal,
    maxTokens: maxTokens ?? 500,
    usageSessionId,
  })
  try {
    return mergeState(prevState, extractJson(text))
  } catch {
    return prevState
  }
}
