import {
  registerRetryCurrentAgentHandler,
  useSession,
  type NewMessage,
  type PlannerSnapshot,
  type TurnCheckpoint,
  type TurnStage,
} from '@/store/useSession'
import { useCast } from '@/store/useCast'
import { useSettings } from '@/store/useSettings'
import { emptyWorldState, useWorldState } from '@/store/useWorldState'
import { useMemory } from '@/store/useMemory'
import { useUsage } from '@/store/useUsage'
import { usePlanner } from '@/store/usePlanner'
import { getActiveSessionId } from '@/storage/sessionScope'
import { applyTransitionClock, clockBreaks, formatClock } from '@/lib/storyClock'
import {
  SessionContext,
  getOrCreateActiveContext,
  disposeContextIfIdle,
  hasSessionRuntime,
} from './sessionContext'
import { polishUserExpression } from './actionAgent'
import { generateScenePlan } from './plannerAgent'
import { generateInnerThought, selectInnerMemoryDetails } from './innerAgent'
import { generateCharacterReply } from './actorAgent'
import { decideSceneTransition, type SceneTransitionDecision } from './transitionAgent'
import { updateWorldState } from './stateAgent'
import { summarizeToEvents, condenseEvents } from './memoryAgent'
import { selectRecallIds } from '@/memory/recall'
import { parseTranscript } from '@/lib/transcript'
import { newId } from '@/lib/id'
import * as timeline from '@/memory/timeline'
import { isAbortError, type LlmMessage } from '@/llm/provider'
import type {
  AgentRole,
  Cast,
  ChatMessage,
  EnvironmentState,
  EventEntry,
  WorldState,
} from '@/types'
import { AGENT_LABELS } from './labels'

function renderForLlm(m: ChatMessage): string {
  if (m.text) return m.text
  const parts: string[] = []
  if (m.action) parts.push(`*${m.action}*`)
  if (m.dialogue) parts.push(m.dialogue)
  return parts.join(' ')
}

function toLlmHistory(messages: ChatMessage[]): LlmMessage[] {
  return messages
    .filter((m) => m.speaker === 'user' || m.speaker === 'character' || m.speaker === 'system')
    .map((m) => ({
      role: m.speaker === 'character' ? 'assistant' : 'user',
      content:
        m.speaker === 'system'
          ? `【系统提示】${renderForLlm(m)}`
          : m.speaker === 'user'
            ? `【我方输入（角色言行或旁白事实）】${renderForLlm(m)}`
            : renderForLlm(m),
    }))
    .filter((m) => m.content.trim() !== '') as LlmMessage[]
}

function speakerName(m: ChatMessage, cast: Cast): string {
  if (m.speaker === 'user') return `我方（${cast.user.name}/旁白）`
  if (m.speaker === 'character') return cast.character.name
  return '系统'
}

function renderRecent(messages: ChatMessage[], n: number, cast: Cast): string {
  return messages
    .slice(-n)
    .map((m) => `${speakerName(m, cast)}：${renderForLlm(m)}`)
    .join('\n')
}

function renderRawStoryRecord(m: ChatMessage, cast: Cast): string {
  const name = speakerName(m, cast)
  const before = m.stateBefore?.clock ? `前:${formatClock(m.stateBefore.clock)}` : ''
  const after = m.stateAfter?.clock ? `后:${formatClock(m.stateAfter.clock)}` : ''
  const clock = [before, after].filter(Boolean).join(' / ')
  const prefix = clock ? `【${clock}】` : ''
  if (m.speaker === 'system') return `${prefix}【转场】${renderForLlm(m)}`
  if (m.speaker === 'user') {
    if (m.text?.trim()) return `${prefix}${name}：${m.text.trim()}` // 润色版优先
    const parts = [m.action ? `动作：${m.action}` : '', m.dialogue ? `输入：${m.dialogue}` : '']
      .filter(Boolean)
      .join('；')
    return `${prefix}${name}：${parts || renderForLlm(m)}`
  }
  const parts = [m.text ? `可见输出：${m.text}` : '', m.inner ? `心理：${m.inner}` : '']
    .filter(Boolean)
    .join('\n')
  return `${prefix}${name}：${parts || renderForLlm(m)}`
}

function boundByUserTurns(messages: ChatMessage[], maxUserTurns: number): ChatMessage[] {
  const maxTurns = Math.max(1, maxUserTurns)
  let seen = 0
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].speaker === 'user') {
      seen++
      if (seen === maxTurns) return messages.slice(i)
    }
  }
  return messages
}

function renderRawRecord(list: ChatMessage[], cast: Cast): string {
  return list
    .filter((m) => renderForLlm(m).trim() || m.inner?.trim())
    .map((m) => renderRawStoryRecord(m, cast))
    .join('\n\n')
}

function findMessage(ctx: SessionContext, messageId: string | undefined): ChatMessage | undefined {
  if (!messageId) return undefined
  return ctx.session.messages.find((m) => m.id === messageId)
}

// 注入内心层的「短期上下文」：最近 K 轮对话原文（取代旧的 active event 区间原文）。
const RECENT_RAW_TURNS = 8
function recentRawContext(ctx: SessionContext): string {
  return renderRawRecord(boundByUserTurns(ctx.session.messages, RECENT_RAW_TURNS), ctx.cast.cast)
}

// 「继续」＝自主推进信号：仅由“继续”（可带标点）构成的我方输入，跳过润色、由内心层自主推进剧情。
const CONTINUE_RE = /^继续[。．.、…!！~～\s]*$/
const AUTONOMOUS_CUE = [
  '【本轮无「我」的新输入：角色自主推进】',
  '此刻「我」没有给出新的言行或旁白。请基于当前状态、人设与最近剧情，让角色凭自己的主观能动性思考并行动，主动把剧情自然地向前推进一步。',
  '方向不必预设、可自由发挥，只要贴合人物与情境、不跳跃、不脱离当前状态即可。',
].join('\n')

function currentCueHistory(cue: string): LlmMessage[] {
  return [
    {
      role: 'user',
      content: [
        '【当前镜头依据】',
        cue,
        '',
        '请只生成 AI 角色此刻的内心活动与表演边界；历史、长期记忆和近期对话原文已在系统上下文中给出。',
      ].join('\n'),
    },
  ]
}

function retrievedDetailsText(events: EventEntry[], ids: string[]): string {
  const selected = events.filter((e) => ids.includes(e.id))
  return selected
    .map(
      (e) =>
        `#${e.order} ${e.storyTime ? `[${e.storyTime}] ` : ''}${e.gist}\n细节：${e.details || e.gist}`,
    )
    .join('\n\n')
}

// LLM/网络类调用的自动重试：失败或结果无效时重试 attempts 次，AbortError 穿透不重试。
// attempts 默认读全局超参 settings.retryAttempts —— 所有 agent 调用统一以此次数自动重试。
async function retryLlm<T>(
  fn: () => Promise<T>,
  opts: { attempts?: number; signal?: AbortSignal; valid?: (r: T) => boolean } = {},
): Promise<T> {
  const attempts = opts.attempts ?? useSettings.getState().settings.retryAttempts ?? 2
  let lastErr: unknown = new Error('调用失败')
  for (let i = 0; i <= attempts; i++) {
    try {
      const r = await fn()
      if (opts.valid && !opts.valid(r)) throw new Error('结果无效')
      return r
    } catch (e) {
      if (isAbortError(e) || opts.signal?.aborted) throw e
      lastErr = e
      if (i < attempts) {
        await new Promise((res) => setTimeout(res, 300 * (i + 1)))
        if (opts.signal?.aborted) throw makeAbortError('Agent 已中断')
      }
    }
  }
  throw lastErr
}

// 记忆压缩（阈值驱动的单一长期记忆路径）：未归档区累积到触发轮数后，按比例算出压缩上限，
// 在上限内优先把切点落在最靠后的「故事时间断点」（跨天/换时段/转场），把切点前段交 summarizeToEvents
// 切成多个事件写入 timeline，再从 messages 删除前段。仅在回合末调用（本轮消息已定稿，删的是更早前段，不悬空）。
// 未归档区的「轮数」= 当前 messages 中 character 回复条数（删消息后 messages 即未归档区）。
function unarchivedRounds(ctx: SessionContext): number {
  return ctx.session.messages.filter((m) => m.speaker === 'character').length
}
function compressionTrigger(): number {
  return Math.max(5, Math.floor(useSettings.getState().settings.memoryCompressTriggerTurns ?? 30))
}
// 压缩失败退避：记录某会话「下次允许重试压缩时的最低轮数」。压缩持续失败时（产不出有效事件→不删消息→N 始终≥阈值），
// 若不退避就会每回合空跑一次压缩、白耗时间。失败后退避 COMPRESS_BACKOFF_ROUNDS 轮再试；成功则清除。
const compressRetryFloor = new Map<string, number>()
const COMPRESS_BACKOFF_ROUNDS = 8
// 是否已达压缩阈值且不在失败退避期内（决定本回合是否进入压缩阶段）。
function needsCompression(ctx: SessionContext): boolean {
  const rounds = unarchivedRounds(ctx)
  if (rounds < compressionTrigger()) return false
  return rounds >= (compressRetryFloor.get(ctx.sessionId) ?? 0)
}

async function compressMemoryFor(ctx: SessionContext, signal?: AbortSignal): Promise<void> {
  const { settings, resolveConfig } = useSettings.getState()
  const messages = ctx.session.messages
  // 每条 character 回复视作「一轮结束」；未归档区 = 当前 messages（删消息后即未归档区，无需锚点）
  const charIdxs: number[] = []
  messages.forEach((m, i) => {
    if (m.speaker === 'character') charIdxs.push(i)
  })
  const N = charIdxs.length
  const trigger = compressionTrigger()
  if (N < trigger) return
  const ratio = Math.min(0.8, Math.max(0.1, settings.memoryCompressRatio ?? 0.5))
  const maxRounds = Math.floor(N * ratio)
  if (maxRounds < 1) return

  // 切点选择：以「比例上限 maxRounds」为目标，优先把切点对齐到最靠后的故事时间断点。
  // 关键：只在 [minRounds, maxRounds] 窗口内找断点——避免切到很早的断点只删几条、导致下一轮又超阈值频繁触发。
  // 断点 = 该轮与下一轮之间 clock 跨天/换时段，或两轮之间存在 system 转场消息。
  const minRounds = Math.max(1, Math.ceil(maxRounds * 0.5))
  let chosenRound = -1
  for (let r = minRounds; r <= maxRounds; r++) {
    const curIdx = charIdxs[r - 1]
    const nextCharIdx = r < N ? charIdxs[r] : -1
    if (nextCharIdx === -1) continue
    let isBreak = clockBreaks(messages[curIdx].stateAfter?.clock, messages[nextCharIdx].stateAfter?.clock)
    if (!isBreak) {
      for (let k = curIdx + 1; k < nextCharIdx; k++) {
        if (messages[k].speaker === 'system') {
          isBreak = true
          break
        }
      }
    }
    if (isBreak) chosenRound = r // 取窗口内最靠后的断点
  }
  const cutRound = chosenRound > 0 ? chosenRound : maxRounds // 窗口内无断点 → 纯比例兜底（切在上限处）
  const cutIdx = charIdxs[cutRound - 1] + 1 // 前段 = messages[0, cutIdx)
  const head = messages.slice(0, cutIdx)
  const rest = messages.slice(cutIdx)
  if (head.length === 0) return

  const proxyUrl = settings.useProxy ? settings.proxyUrl : undefined
  const startOrder = await timeline.getMaxOrder(ctx.sessionId)
  const firstClock = head[0]?.stateBefore?.clock ?? head[0]?.stateAfter?.clock
  const last = head[head.length - 1]
  const lastClock = last?.stateAfter?.clock ?? last?.stateBefore?.clock
  const t0 = firstClock ? formatClock(firstClock) : ''
  const t1 = lastClock ? formatClock(lastClock) : ''
  const storyTime = t0 && t1 ? (t0 === t1 ? t0 : `${t0}–${t1}`) : t0 || t1 || undefined

  const events = await retryLlm(
    () =>
      summarizeToEvents({
        config: resolveConfig('recall'),
        cast: ctx.cast.cast,
        messages: head,
        startOrder,
        storyTime,
        instruction: settings.perAgent.recall?.prompt,
        proxyUrl,
        signal,
        // 压缩要一次输出多个事件的 JSON，给足额度；兼容旧 recall override 残留的小 maxTokens（如生命周期时期的 350），设下限防截断
        maxTokens: Math.max(settings.perAgent.recall?.maxTokens ?? 0, 1500),
        usageSessionId: ctx.sessionId,
      }),
    { signal, valid: (r) => r.length > 0 },
  )
  if (signal?.aborted) throw makeAbortError('记忆压缩 Agent 已中断')
  if (!events.length) return // 兜底（理论不会到这：retryLlm 校验空结果会先抛错）
  await timeline.addEvents(events, ctx.sessionId)
  ctx.session.setMessages(rest)
  await ctx.memory.refresh()
}


function messagesAfterAnchor(ctx: SessionContext, anchorMessageId: string | undefined): ChatMessage[] {
  const messages = ctx.session.messages
  const idx = anchorMessageId ? messages.findIndex((m) => m.id === anchorMessageId) : -1
  return idx >= 0 ? messages.slice(idx + 1) : messages
}

// 自上次概述以来已完成的回合数 = anchor（最后一条已概述的 AI 回复）之后的 AI 回复条数。
// recall 跑在本轮 actor 之前，本轮回复尚未生成，因此这里计入的都是「已完成的整轮」。
function completedRoundsSinceAnchor(ctx: SessionContext, anchorMessageId: string | undefined): number {
  return messagesAfterAnchor(ctx, anchorMessageId).filter((m) => m.speaker === 'character').length
}

// 给内心层：anchor 之后的全部原样记录（含本轮刚输入、尚无回复的台词）；anchor 缺失时按最近 fallbackTurns 轮兜底。
function rawContextForInner(
  ctx: SessionContext,
  anchorMessageId: string | undefined,
  fallbackTurns: number,
): string {
  const after = anchorMessageId
    ? messagesAfterAnchor(ctx, anchorMessageId)
    : boundByUserTurns(ctx.session.messages, fallbackTurns)
  return renderRawRecord(after, ctx.cast.cast)
}

// 给概述：anchor 之后、截至最后一条 AI 回复为止的完整回合（剔除本轮尚无回复的半轮，避免重复吸收本轮输入）。
function rawContextForDigest(ctx: SessionContext, anchorMessageId: string | undefined): string {
  const after = messagesAfterAnchor(ctx, anchorMessageId)
  let lastChar = -1
  for (let i = after.length - 1; i >= 0; i--) {
    if (after[i].speaker === 'character') {
      lastChar = i
      break
    }
  }
  return lastChar >= 0 ? renderRawRecord(after.slice(0, lastChar + 1), ctx.cast.cast) : ''
}

// 当前最后一条 AI 回复消息 id：概述完成后用作新的 anchor。
function lastCharacterMessageId(ctx: SessionContext): string | undefined {
  const messages = ctx.session.messages
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].speaker === 'character') return messages[i].id
  }
  return undefined
}

function messagesBefore(ctx: SessionContext, messageId: string): ChatMessage[] {
  const messages = ctx.session.messages
  const idx = messages.findIndex((m) => m.id === messageId)
  return idx === -1 ? messages : messages.slice(0, idx)
}

function collectRecentInner(messages: ChatMessage[], n: number): string {
  return messages
    .filter((m) => m.speaker === 'character' && m.inner && m.inner.trim())
    .slice(-n)
    .map((m) => m.inner!.trim())
    .join('\n---\n')
}

function sceneKey(state: WorldState): string {
  return `${state.environment.location}|${state.environment.macroEvent}`
}

function selectTransitionMemory(events: EventEntry[], expandedIds: Set<string>): EventEntry[] {
  const selected = new Map<string, EventEntry>()
  for (const e of events.slice(-8)) selected.set(e.id, e)
  for (const e of events) {
    if (e.pinned || expandedIds.has(e.id)) selected.set(e.id, e)
  }
  return [...selected.values()].sort((a, b) => a.order - b.order).slice(-16)
}

function mergeEnvironment(state: WorldState, patch?: Partial<EnvironmentState>): WorldState {
  const pick = (next: string | undefined, prev: string) => (next && next.trim() ? next.trim() : prev)
  return {
    ...state,
    environment: {
      location: pick(patch?.location, state.environment.location),
      time: pick(patch?.time, state.environment.time),
      macroEvent: pick(patch?.macroEvent, state.environment.macroEvent),
      activity: pick(patch?.activity, state.environment.activity ?? ''),
    },
  }
}

function cloneWorldState(state: WorldState): WorldState {
  return structuredClone(state)
}

function findStateBeforeMessage(messages: ChatMessage[], idx: number): WorldState {
  const target = messages[idx]
  if (target?.stateBefore) return cloneWorldState(target.stateBefore)
  for (let i = idx - 1; i >= 0; i--) {
    const snap = messages[i].stateAfter
    if (snap) return cloneWorldState(snap)
  }
  return cloneWorldState(emptyWorldState)
}

function plannerSnapshot(ctx: SessionContext): PlannerSnapshot {
  return {
    directive: ctx.planner.directive,
    lastSceneKey: ctx.planner.lastSceneKey,
    stagnantTurns: ctx.planner.stagnantTurns,
    lastPlannedTurn: ctx.planner.lastPlannedTurn,
  }
}

function restorePlanner(ctx: SessionContext, snapshot: PlannerSnapshot): void {
  ctx.planner.update(snapshot)
}

function applySceneProgress(ctx: SessionContext, prev: WorldState, next: WorldState): void {
  if (sceneKey(next) !== sceneKey(prev)) {
    ctx.planner.update({ lastSceneKey: sceneKey(next), stagnantTurns: 0, directive: '' })
  } else {
    ctx.planner.update({ stagnantTurns: ctx.planner.stagnantTurns + 1 })
  }
}

function resetPlannerScene(ctx: SessionContext, state: WorldState): void {
  ctx.planner.update({ lastSceneKey: sceneKey(state), stagnantTurns: 0, directive: '' })
}

function resetPlannerIfSceneChanged(ctx: SessionContext, prev: WorldState, next: WorldState): void {
  if (sceneKey(next) !== sceneKey(prev)) resetPlannerScene(ctx, next)
}

function makeAbortError(message: string): DOMException {
  return new DOMException(message, 'AbortError')
}

function redactSensitive(text: string): string {
  const { settings } = useSettings.getState()
  let next = text
  const keys = [
    settings.shared.apiKey,
    ...Object.values(settings.perAgent).map((x) => x?.apiKey).filter((x): x is string => !!x),
  ]
  for (const key of keys) {
    if (!key.trim()) continue
    next = next.split(key).join('[redacted api key]')
  }
  return next
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, 'sk-[redacted]')
}

function errorDetails(error: unknown): string {
  if (error instanceof Error) {
    const lines = [
      `name: ${error.name}`,
      `message: ${error.message}`,
      error.stack ? `stack:\n${error.stack}` : '',
    ].filter(Boolean)
    return redactSensitive(lines.join('\n'))
  }
  if (typeof error === 'string') return redactSensitive(error)
  try {
    return redactSensitive(JSON.stringify(error, Object.getOwnPropertyNames(error), 2))
  } catch {
    return redactSensitive(String(error))
  }
}

function stageAgent(stage: TurnStage | null): AgentRole | null {
  if (!stage || stage === 'complete') return null
  if (stage === 'transition_after_user' || stage === 'transition_after_character') return 'transition'
  if (stage === 'compress') return 'recall'
  if (stage === 'inner_retrieval') return 'inner'
  if (
    stage === 'state' ||
    stage === 'state_after_user' ||
    stage === 'state_after_character' ||
    stage === 'state_after_transition'
  ) {
    return 'state'
  }
  return stage
}

function stageLabel(stage: TurnStage | null): string {
  if (stage === 'inner_retrieval') return '内心 · 检索'
  if (stage === 'compress') return '记忆压缩'
  const agent = stageAgent(stage)
  return agent ? AGENT_LABELS[agent] : '当前'
}

function saveCheckpoint(ctx: SessionContext, checkpoint: TurnCheckpoint): TurnCheckpoint {
  ctx.session.setTurnCheckpoint(checkpoint)
  return checkpoint
}

function patchCheckpoint(
  ctx: SessionContext,
  checkpoint: TurnCheckpoint,
  patch: Partial<TurnCheckpoint>,
): TurnCheckpoint {
  return saveCheckpoint(ctx, { ...checkpoint, ...patch })
}

function beginStage(
  ctx: SessionContext,
  checkpoint: TurnCheckpoint,
  stage: TurnStage,
): { checkpoint: TurnCheckpoint; signal: AbortSignal } {
  const agent = stageAgent(stage)
  const staged = saveCheckpoint(ctx, { ...checkpoint, stage })
  const existingAbortMode = ctx.session.abortMode
  if (existingAbortMode) {
    ctx.session.setRuntime({
      busy: true,
      turnStatus: 'running',
      currentAgent: agent,
      currentStage: stage,
      failedStage: null,
      activeTurnInput: staged.input,
      stageError: null,
      aborter: null,
      turnCheckpoint: staged,
      lastError: null,
    })
    throw makeAbortError('请求已中断')
  }

  const aborter = new AbortController()
  ctx.session.setRuntime({
    busy: true,
    turnStatus: 'running',
    currentAgent: agent,
    currentStage: stage,
    failedStage: null,
    activeTurnInput: staged.input,
    stageError: null,
    aborter,
    abortMode: null,
    turnCheckpoint: staged,
    lastError: null,
  })
  return { checkpoint: staged, signal: aborter.signal }
}

function addTrackedMessage(
  ctx: SessionContext,
  checkpoint: TurnCheckpoint,
  message: NewMessage,
): { checkpoint: TurnCheckpoint; id: string } {
  const id = ctx.session.addMessage(message)
  const next = patchCheckpoint(ctx, checkpoint, {
    createdMessageIds: [...checkpoint.createdMessageIds, id],
  })
  return { checkpoint: next, id }
}

function untrackMessage(ctx: SessionContext, checkpoint: TurnCheckpoint, id: string): TurnCheckpoint {
  return patchCheckpoint(ctx, checkpoint, {
    createdMessageIds: checkpoint.createdMessageIds.filter((x) => x !== id),
  })
}

function removeTrackedMessage(
  ctx: SessionContext,
  checkpoint: TurnCheckpoint,
  id: string,
): TurnCheckpoint {
  ctx.session.removeMessage(id)
  return untrackMessage(ctx, checkpoint, id)
}

function buildExpandedIds(ctx: SessionContext, userText: string): string[] {
  const { settings } = useSettings.getState()
  const events = ctx.memory.events
  const queryText = `${userText} ${renderRecent(ctx.session.messages, 4, ctx.cast.cast)}`
  return [...selectRecallIds(events, queryText, settings.recallTokenBudget)]
}

function autoOpenerCue(ctx: SessionContext, transitionText: string): string {
  const cast = ctx.cast.cast
  return `【场景转换】${transitionText}\n请让${cast.character.name}在新场景中自然开口或做出开场反应。`
}

function applyTransition(
  ctx: SessionContext,
  checkpoint: TurnCheckpoint,
  decision: SceneTransitionDecision,
  baseState: WorldState,
): { checkpoint: TurnCheckpoint; state: WorldState; messageId?: string } {
  if (!decision.shouldTransition || !decision.transitionText) {
    return { checkpoint, state: baseState }
  }
  const merged = mergeEnvironment(baseState, decision.environment)
  // 转场后人物姿态/接触按新场景重设、衣着按需更新（旧场景姿态作废，修复转场后人物状态停留旧场景的问题）
  const pickField = (next: string | undefined, prev: string) =>
    next && next.trim() ? next.trim() : prev
  // 转场可跨天/换时段：程序按模型给的 dayAdvance+period 推进时间轴（保证只前进不倒流，不靠模型写钟点）
  const next: WorldState = {
    ...merged,
    pose: {
      userPose: pickField(decision.pose?.userPose, baseState.pose.userPose),
      characterPose: pickField(decision.pose?.characterPose, baseState.pose.characterPose),
      contact: pickField(decision.pose?.contact, baseState.pose.contact),
    },
    appearance: {
      userClothing: pickField(decision.appearance?.userClothing, baseState.appearance.userClothing),
      characterClothing: pickField(
        decision.appearance?.characterClothing,
        baseState.appearance.characterClothing,
      ),
    },
    clock: applyTransitionClock(baseState.clock, { dayAdvance: decision.dayAdvance, period: decision.period }),
  }
  const added = addTrackedMessage(ctx, checkpoint, {
    speaker: 'system',
    text: decision.transitionText,
    stateBefore: cloneWorldState(baseState),
    stateAfter: cloneWorldState(next),
  })
  ctx.world.replaceState(next)
  resetPlannerScene(ctx, next)
  return { checkpoint: added.checkpoint, state: next, messageId: added.id }
}

async function checkTransition(
  ctx: SessionContext,
  params: {
    phase: 'after_user' | 'after_character'
    state: WorldState
    userText?: string
    characterText?: string
    signal: AbortSignal
  },
): Promise<SceneTransitionDecision> {
  const cast = ctx.cast.cast
  const { settings, resolveConfig } = useSettings.getState()
  const events = ctx.memory.events
  const expandedIds = new Set(ctx.session.turnCheckpoint?.expandedIds ?? [])
  const proxyUrl = settings.useProxy ? settings.proxyUrl : undefined
  // 重试耗尽不降级：直接抛出 → continueTurn 捕获 → pause「从当前 Agent 重试」
  const decision = await retryLlm(
    () =>
      decideSceneTransition({
        config: resolveConfig('transition'),
        cast,
        state: params.state,
        memory: selectTransitionMemory(events, expandedIds),
        expandedIds,
        recentContext: renderRecent(ctx.session.messages, 10, cast) || undefined,
        phase: params.phase,
        userText: params.userText,
        characterText: params.characterText,
        instruction: settings.perAgent.transition?.prompt,
        proxyUrl,
        signal: params.signal,
        maxTokens: settings.perAgent.transition?.maxTokens ?? 300,
        usageSessionId: ctx.sessionId,
      }),
    { signal: params.signal },
  )
  if (params.signal.aborted) throw makeAbortError('场景转换 Agent 已中断')
  return decision
}

async function runActionStage(ctx: SessionContext, checkpoint: TurnCheckpoint): Promise<TurnCheckpoint> {
  const { checkpoint: ck, signal } = beginStage(ctx, checkpoint, 'action')
  // 「继续」＝自主推进：跳过润色，不把“继续”当作角色言行，交由内心层自主推进剧情
  if (CONTINUE_RE.test(ck.input.trim())) {
    return patchCheckpoint(ctx, ck, {
      userAction: '',
      userText: '',
      autonomous: true,
      expandedIds: buildExpandedIds(ctx, ''),
      stage: 'state_after_user',
    })
  }
  const cast = ctx.cast.cast
  const { settings, resolveConfig } = useSettings.getState()
  const proxyUrl = settings.useProxy ? settings.proxyUrl : undefined

  // 复用 userAction 字段存「润色后的我方表达」（不再是单独的动作）
  let polished = ck.userAction
  if (settings.autoAdoptUserAction) {
    const recent = renderRecent(messagesBefore(ctx, ck.userMessageId), 14, cast)
    polished = await retryLlm(
      () =>
        polishUserExpression({
          config: resolveConfig('action'),
          cast,
          state: ck.initialState,
          userInput: ck.input,
          recentContext: recent || undefined,
          instruction: settings.perAgent.action?.prompt,
          proxyUrl,
          signal,
          maxTokens: settings.perAgent.action?.maxTokens ?? 400,
          usageSessionId: ctx.sessionId,
        }),
      { signal },
    )
    if (signal.aborted) throw makeAbortError('润色 Agent 已中断')
    // 润色版写入 text（展示优先 + 进 history）；dialogue 保留原文供编辑回溯
    if (polished) ctx.session.updateMessage(ck.userMessageId, { text: polished })
  }

  const userText = polished || ck.input
  return patchCheckpoint(ctx, ck, {
    userAction: polished,
    userText,
    expandedIds: buildExpandedIds(ctx, userText),
    stage: 'state_after_user',
  })
}

async function runStateAfterUserStage(
  ctx: SessionContext,
  checkpoint: TurnCheckpoint,
): Promise<TurnCheckpoint> {
  const { checkpoint: ck, signal } = beginStage(ctx, checkpoint, 'state_after_user')
  const cast = ctx.cast.cast
  const { settings, resolveConfig } = useSettings.getState()
  const proxyUrl = settings.useProxy ? settings.proxyUrl : undefined
  const next = await retryLlm(
    () =>
      updateWorldState({
        config: resolveConfig('state'),
        cast,
        prevState: ck.initialState,
        userText: ck.userText,
        replyText: '',
        contextLabel: '我方刚输入的角色言行或旁白事实',
        instruction: settings.perAgent.state?.prompt,
        proxyUrl,
        signal,
        maxTokens: settings.perAgent.state?.maxTokens ?? 500,
        usageSessionId: ctx.sessionId,
      }),
    { signal },
  )
  if (signal.aborted) throw makeAbortError('状态 Agent 已中断')
  ctx.world.replaceState(next)
  ctx.session.updateMessage(ck.userMessageId, { stateAfter: cloneWorldState(next) })
  resetPlannerIfSceneChanged(ctx, ck.initialState, next)
  return patchCheckpoint(ctx, ck, {
    aiBaseState: cloneWorldState(next),
    aiCueText: ck.autonomous ? AUTONOMOUS_CUE : ck.userText,
    nextState: cloneWorldState(next),
    stage: 'transition_after_user',
  })
}

async function runTransitionAfterUserStage(
  ctx: SessionContext,
  checkpoint: TurnCheckpoint,
): Promise<TurnCheckpoint> {
  let { checkpoint: ck, signal } = beginStage(ctx, checkpoint, 'transition_after_user')
  const baseState = ck.aiBaseState ?? ck.nextState ?? ck.initialState
  const decision = await checkTransition(ctx, {
    phase: 'after_user',
    state: baseState,
    userText: ck.userText,
    signal,
  })

  if (decision.shouldTransition) {
    const applied = applyTransition(ctx, ck, decision, baseState)
    ck = applied.checkpoint
    return patchCheckpoint(ctx, ck, {
      aiBaseState: cloneWorldState(applied.state),
      aiCueText: decision.transitionText ? autoOpenerCue(ctx, decision.transitionText) : ck.autonomous ? AUTONOMOUS_CUE : ck.userText,
      directive: undefined,
      activeEventContext: undefined,
      retrievedEventIds: undefined,
      retrievedMemoryDetails: undefined,
      inner: undefined,
      replyMessageId: undefined,
      replyText: undefined,
      nextState: cloneWorldState(applied.state),
      transitionMessageId: applied.messageId,
      transitionText: decision.transitionText,
      transitionNextSpeaker: decision.nextSpeaker,
      stage: 'state_after_transition',
    })
  }

  return patchCheckpoint(ctx, ck, {
    aiMode: 'main',
    aiBaseState: cloneWorldState(baseState),
    aiCueText: ck.autonomous ? AUTONOMOUS_CUE : ck.userText,
    stage: 'planner',
  })
}

async function runPlannerStage(ctx: SessionContext, checkpoint: TurnCheckpoint): Promise<TurnCheckpoint> {
  const { checkpoint: ck, signal } = beginStage(ctx, checkpoint, 'planner')
  const cast = ctx.cast.cast
  const { settings, resolveConfig } = useSettings.getState()
  const proxyUrl = settings.useProxy ? settings.proxyUrl : undefined
  const userTurns = ctx.session.messages.filter((m) => m.speaker === 'user').length

  if (
    settings.enablePlanner &&
    ctx.planner.stagnantTurns >= settings.plannerStagnantThreshold &&
    userTurns - ctx.planner.lastPlannedTurn >= settings.plannerStagnantThreshold
  ) {
    // 重试耗尽不降级：直接抛出 → continueTurn 捕获 → pause「从当前 Agent 重试」
    const newDirective = await retryLlm(
      () =>
        generateScenePlan({
          config: resolveConfig('planner'),
          cast,
          state: ck.aiBaseState,
          memory: ctx.memory.events,
          recentContext: renderRecent(ctx.session.messages, 8, cast) || undefined,
          currentDirective: ctx.planner.directive || undefined,
          instruction: settings.perAgent.planner?.prompt,
          proxyUrl,
          signal,
          maxTokens: settings.perAgent.planner?.maxTokens ?? 400,
          usageSessionId: ctx.sessionId,
        }),
      { signal },
    )
    if (signal.aborted) throw makeAbortError('导演 Agent 已中断')
    if (newDirective) {
      ctx.planner.update({ directive: newDirective, lastPlannedTurn: userTurns })
    }
  }

  return patchCheckpoint(ctx, ck, {
    directive: ctx.planner.directive || undefined,
    aiBaseState: cloneWorldState(ck.aiBaseState || ck.initialState),
    aiCueText: ck.aiCueText || ck.userText,
    stage: 'inner_retrieval',
  })
}

async function runInnerRetrievalStage(
  ctx: SessionContext,
  checkpoint: TurnCheckpoint,
): Promise<TurnCheckpoint> {
  const { checkpoint: ck, signal } = beginStage(ctx, checkpoint, 'inner_retrieval')
  const cast = ctx.cast.cast
  const { settings, resolveConfig } = useSettings.getState()
  const proxyUrl = settings.useProxy ? settings.proxyUrl : undefined
  const activeRaw = recentRawContext(ctx) || undefined
  const retrievedIds = await retryLlm(
    () =>
      selectInnerMemoryDetails({
        config: resolveConfig('inner'),
        cast,
        state: ck.aiBaseState,
        events: ctx.memory.events,
        activeEventContext: activeRaw,
        currentCue: ck.aiCueText,
        directive: ck.directive,
        proxyUrl,
        signal,
        maxTokens: Math.min(settings.perAgent.inner?.maxTokens ?? 300, 600),
        usageSessionId: ctx.sessionId,
      }),
    { signal },
  )
  if (signal.aborted) throw makeAbortError('内心 Agent · 检索已中断')
  // 兜底：关键词检索命中的事件 details 也并入（与 LLM 检索结果去重），避免 LLM 检索漏选时丢失细节
  const detailIds = [...new Set([...ck.expandedIds, ...retrievedIds])]
  return patchCheckpoint(ctx, ck, {
    activeEventContext: activeRaw,
    retrievedEventIds: retrievedIds,
    retrievedMemoryDetails: retrievedDetailsText(ctx.memory.events, detailIds) || undefined,
    stage: 'inner',
  })
}

async function runInnerStage(ctx: SessionContext, checkpoint: TurnCheckpoint): Promise<TurnCheckpoint> {
  const { checkpoint: ck, signal } = beginStage(ctx, checkpoint, 'inner')
  const cast = ctx.cast.cast
  const { settings, resolveConfig } = useSettings.getState()
  const messages = ctx.session.messages
  const proxyUrl = settings.useProxy ? settings.proxyUrl : undefined
  const inner = await retryLlm(
    () =>
      generateInnerThought({
        config: resolveConfig('inner'),
        cast,
        state: ck.aiBaseState,
        memory: ctx.memory.events,
        activeEventContext: ck.activeEventContext || recentRawContext(ctx) || undefined,
        retrievedMemoryDetails: ck.retrievedMemoryDetails || undefined,
        history: currentCueHistory(ck.aiCueText),
        recentInner: collectRecentInner(messages, 3) || undefined,
        directive: ck.directive,
        instruction: settings.perAgent.inner?.prompt,
        proxyUrl,
        signal,
        maxTokens: settings.perAgent.inner?.maxTokens ?? 1000,
        usageSessionId: ctx.sessionId,
      }),
    { signal },
  )
  if (signal.aborted) throw makeAbortError('内心 Agent 已中断')
  return patchCheckpoint(ctx, ck, { inner, stage: 'actor' })
}

function cleanupActorDraft(ctx: SessionContext, checkpoint: TurnCheckpoint): TurnCheckpoint {
  if (!checkpoint.replyMessageId) return checkpoint
  return patchCheckpoint(ctx, removeTrackedMessage(ctx, checkpoint, checkpoint.replyMessageId), {
    replyMessageId: undefined,
    replyText: undefined,
  })
}

async function runActorStage(ctx: SessionContext, checkpoint: TurnCheckpoint): Promise<TurnCheckpoint> {
  let { checkpoint: ck, signal } = beginStage(ctx, checkpoint, 'actor')
  const cast = ctx.cast.cast
  const { settings, resolveConfig } = useSettings.getState()
  const proxyUrl = settings.useProxy ? settings.proxyUrl : undefined

  ck = cleanupActorDraft(ctx, ck)
  const added = addTrackedMessage(ctx, ck, {
    speaker: 'character',
    text: '',
    inner: ck.inner,
    stateBefore: cloneWorldState(ck.aiBaseState),
  })
  ck = patchCheckpoint(ctx, added.checkpoint, { replyMessageId: added.id, replyText: undefined })

  try {
    const reply = await retryLlm(
      () => {
        // 流式重试：每次尝试先清空已写入的草稿 chunk，避免重试叠加
        ctx.session.updateMessage(added.id, { text: '' })
        return generateCharacterReply({
          config: resolveConfig('actor'),
          cast,
          state: ck.aiBaseState,
          currentUserText: ck.aiCueText,
          inner: ck.inner || undefined,
          directive: ck.directive,
          instruction: settings.perAgent.actor?.prompt,
          proxyUrl,
          signal,
          onDelta: (chunk) => ctx.session.appendText(added.id, chunk),
          maxTokens: settings.perAgent.actor?.maxTokens ?? 2000,
          usageSessionId: ctx.sessionId,
        })
      },
      { signal, valid: (r) => r.trim().length > 0 },
    )
    if (signal.aborted) throw makeAbortError('表面 Agent 已中断')
    const trimmed = reply.trim()
    if (!trimmed) {
      throw new Error('角色回复为空：可能被模型内容策略拦截，或上下文异常。可点击“重试当前 Agent”。')
    }
    ctx.session.updateMessage(added.id, { text: trimmed, inner: ck.inner })
    return patchCheckpoint(ctx, ck, { replyText: trimmed, stage: 'state_after_character' })
  } catch (e) {
    cleanupActorDraft(ctx, ctx.session.turnCheckpoint ?? ck)
    throw e
  }
}

async function runStateAfterCharacterStage(
  ctx: SessionContext,
  checkpoint: TurnCheckpoint,
): Promise<TurnCheckpoint> {
  const stage: TurnStage = checkpoint.stage === 'state' ? 'state' : 'state_after_character'
  const { checkpoint: ck, signal } = beginStage(ctx, checkpoint, stage)
  if (!ck.replyText || !ck.replyMessageId) {
    throw new Error('状态更新缺少已完成的角色回复。')
  }
  const cast = ctx.cast.cast
  const { settings, resolveConfig } = useSettings.getState()
  const proxyUrl = settings.useProxy ? settings.proxyUrl : undefined
  const next = await retryLlm(
    () =>
      updateWorldState({
        config: resolveConfig('state'),
        cast,
        prevState: ck.aiBaseState,
        userText: ck.aiCueText,
        replyText: ck.replyText,
        contextLabel: '我方输入与角色刚完成的互动',
        instruction: settings.perAgent.state?.prompt,
        proxyUrl,
        signal,
        maxTokens: settings.perAgent.state?.maxTokens ?? 500,
        usageSessionId: ctx.sessionId,
      }),
    { signal },
  )
  if (signal.aborted) throw makeAbortError('状态 Agent 已中断')
  ctx.world.replaceState(next)
  ctx.session.updateMessage(ck.replyMessageId, { stateAfter: cloneWorldState(next) })
  applySceneProgress(ctx, ck.aiBaseState, next)
  // 自动开场子回合的收尾直接进压缩判定；主回合进「角色后场景转换判断」
  return patchCheckpoint(ctx, ck, {
    nextState: cloneWorldState(next),
    stage: ck.aiMode === 'auto_opener' ? 'compress' : 'transition_after_character',
  })
}

async function runTransitionAfterCharacterStage(
  ctx: SessionContext,
  checkpoint: TurnCheckpoint,
): Promise<TurnCheckpoint> {
  let { checkpoint: ck, signal } = beginStage(ctx, checkpoint, 'transition_after_character')
  const baseState = ck.nextState ?? ctx.world.state
  const decision = await checkTransition(ctx, {
    phase: 'after_character',
    state: baseState,
    userText: ck.userText,
    characterText: ck.replyText,
    signal,
  })

  if (!decision.shouldTransition) {
    return patchCheckpoint(ctx, ck, { stage: 'compress' })
  }

  const applied = applyTransition(ctx, ck, decision, baseState)
  ck = applied.checkpoint
  return patchCheckpoint(ctx, ck, {
    aiBaseState: cloneWorldState(applied.state),
    aiCueText: decision.transitionText ? autoOpenerCue(ctx, decision.transitionText) : ck.aiCueText,
    directive: undefined,
    activeEventContext: undefined,
    retrievedEventIds: undefined,
    retrievedMemoryDetails: undefined,
    inner: undefined,
    nextState: cloneWorldState(applied.state),
    transitionMessageId: applied.messageId,
    transitionText: decision.transitionText,
    transitionNextSpeaker: decision.nextSpeaker,
    stage: 'state_after_transition',
  })
}

async function runStateAfterTransitionStage(
  ctx: SessionContext,
  checkpoint: TurnCheckpoint,
): Promise<TurnCheckpoint> {
  const { checkpoint: ck, signal } = beginStage(ctx, checkpoint, 'state_after_transition')
  const cast = ctx.cast.cast
  const { settings, resolveConfig } = useSettings.getState()
  const proxyUrl = settings.useProxy ? settings.proxyUrl : undefined
  const baseState = ck.nextState ?? ck.aiBaseState ?? ctx.world.state
  const transitionText = ck.transitionText?.trim() || '场景转换完成。'
  const next = await retryLlm(
    () =>
      updateWorldState({
        config: resolveConfig('state'),
        cast,
        prevState: baseState,
        userText: `【场景转换】${transitionText}`,
        replyText: '',
        contextLabel: '场景转换后的环境初始化',
        instruction: settings.perAgent.state?.prompt,
        proxyUrl,
        signal,
        maxTokens: settings.perAgent.state?.maxTokens ?? 500,
        usageSessionId: ctx.sessionId,
      }),
    { signal },
  )
  if (signal.aborted) throw makeAbortError('状态 Agent 已中断')
  ctx.world.replaceState(next)
  if (ck.transitionMessageId) {
    ctx.session.updateMessage(ck.transitionMessageId, { stateAfter: cloneWorldState(next) })
  }
  resetPlannerScene(ctx, next)

  // 转场后自动开场：若转场后由角色先开口且本回合尚未自动开场，进入一个内心→表面的开场子回合；否则进入回合末压缩判定。
  if (ck.transitionNextSpeaker === 'character' && !ck.autoOpenerUsed) {
    return patchCheckpoint(ctx, ck, {
      aiMode: 'auto_opener',
      aiBaseState: cloneWorldState(next),
      aiCueText: autoOpenerCue(ctx, transitionText),
      directive: undefined,
      activeEventContext: undefined,
      retrievedEventIds: undefined,
      retrievedMemoryDetails: undefined,
      inner: undefined,
      replyMessageId: undefined,
      replyText: undefined,
      nextState: cloneWorldState(next),
      autoOpenerUsed: true,
      stage: 'inner_retrieval',
    })
  }

  return patchCheckpoint(ctx, ck, {
    aiBaseState: cloneWorldState(next),
    nextState: cloneWorldState(next),
    stage: 'compress',
  })
}

// 回合末记忆压缩阶段：本轮消息已定稿，安全地把更早前段批量归档为长期记忆并删除原文。
// best-effort 后台整理——消息只在归档成功后才删，故失败/耗尽重试不打断剧情、不丢记忆：跳过本轮，下一轮(轮数更多)自动再试。用户中断仍穿透。
async function runCompressStage(ctx: SessionContext, checkpoint: TurnCheckpoint): Promise<TurnCheckpoint> {
  // 未达阈值：不进入压缩阶段、不显示「记忆压缩」标签、不建 abort，直接结束本回合
  if (!needsCompression(ctx)) {
    return patchCheckpoint(ctx, checkpoint, { stage: 'complete' })
  }
  const { checkpoint: ck, signal } = beginStage(ctx, checkpoint, 'compress')
  try {
    await compressMemoryFor(ctx, signal)
    compressRetryFloor.delete(ctx.sessionId) // 成功（已删消息、N 已降）：清除退避
  } catch (e) {
    if (isAbortError(e) || signal.aborted) throw e // 用户中断：穿透
    // 失败：消息未删、记忆不丢。退避数轮再试，避免压缩持续失败时每回合空跑、白耗时间
    compressRetryFloor.set(ctx.sessionId, unarchivedRounds(ctx) + COMPRESS_BACKOFF_ROUNDS)
    console.warn('记忆压缩失败，跳过并退避数轮再试（消息未删、记忆不丢）', e)
    // 暴露失败（不中断剧情）：写一条可见的过程记录到 Agent 过程日志，便于定位「压缩在跑却不出记忆」的真实原因
    ctx.session.addAgentError({
      id: newId('agent-err-'),
      createdAt: Date.now(),
      agent: 'recall',
      stage: 'compress',
      stageLabel: '记忆压缩',
      kind: 'error',
      summary: `记忆压缩失败，已跳过本次（不影响对话，约 ${COMPRESS_BACKOFF_ROUNDS} 轮后自动重试）：${
        e instanceof Error ? e.message : String(e)
      }`,
      details: errorDetails(e),
      turnInput: ck.input,
    })
  }
  if (signal.aborted) throw makeAbortError('记忆压缩 Agent 已中断')
  return patchCheckpoint(ctx, ck, { stage: 'complete' })
}

async function finishTurn(ctx: SessionContext, checkpoint: TurnCheckpoint): Promise<void> {
  if (!hasSessionRuntime(ctx.sessionId)) return // 会话已被删除：安全退出
  ctx.session.setRuntime({
    busy: false,
    turnStatus: 'idle',
    currentAgent: null,
    currentStage: null,
    failedStage: null,
    activeTurnInput: null,
    stageError: null,
    aborter: null,
    abortMode: null,
    turnCheckpoint: null,
    lastError: null,
    lastUserInput: null,
  })
  saveCheckpoint(ctx, { ...checkpoint, stage: 'complete' })
  ctx.session.setTurnCheckpoint(null)
  disposeContextIfIdle(ctx)
}

async function rollbackWholeTurn(ctx: SessionContext, checkpoint: TurnCheckpoint): Promise<void> {
  for (const id of [...checkpoint.createdMessageIds].reverse()) {
    ctx.session.removeMessage(id)
  }
  for (const id of [...checkpoint.createdEventIds].reverse()) {
    await timeline.deleteEvent(id)
  }
  await ctx.memory.refresh()
  ctx.world.replaceState(checkpoint.initialState)
  restorePlanner(ctx, checkpoint.initialPlanner)
  ctx.session.setRuntime({
    busy: false,
    turnStatus: 'idle',
    currentAgent: null,
    currentStage: null,
    failedStage: null,
    activeTurnInput: null,
    stageError: null,
    aborter: null,
    abortMode: null,
    turnCheckpoint: null,
    lastError: null,
    lastUserInput: checkpoint.input,
  })
  disposeContextIfIdle(ctx)
}

function pauseTurn(ctx: SessionContext, error: unknown, checkpoint: TurnCheckpoint): void {
  const stage = checkpoint.stage
  const agent = stageAgent(stage)
  const label = stageLabel(stage)
  const aborted = isAbortError(error)
  const message = aborted
    ? `已中断${label} Agent，可从当前 Agent 重试。`
    : `${label} Agent 出错：${error instanceof Error ? error.message : String(error)}`

  const cleaned = stage === 'actor' ? cleanupActorDraft(ctx, checkpoint) : checkpoint
  ctx.session.addAgentError({
    id: newId('agent-err-'),
    createdAt: Date.now(),
    agent,
    stage: cleaned.stage,
    stageLabel: label,
    kind: aborted ? 'abort' : 'error',
    summary: message,
    details: errorDetails(error),
    turnInput: cleaned.input,
  })
  ctx.session.setRuntime({
    busy: false,
    turnStatus: 'paused',
    currentAgent: agent,
    currentStage: cleaned.stage,
    failedStage: cleaned.stage,
    activeTurnInput: cleaned.input,
    stageError: message,
    aborter: null,
    abortMode: null,
    turnCheckpoint: cleaned,
    lastError: null,
  })
}

async function continueTurn(ctx: SessionContext, start: TurnCheckpoint): Promise<void> {
  let checkpoint = saveCheckpoint(ctx, start)
  try {
    while (checkpoint.stage !== 'complete') {
      switch (checkpoint.stage) {
        case 'action':
          checkpoint = await runActionStage(ctx, checkpoint)
          break
        case 'state_after_user':
          checkpoint = await runStateAfterUserStage(ctx, checkpoint)
          break
        case 'transition_after_user':
          checkpoint = await runTransitionAfterUserStage(ctx, checkpoint)
          break
        case 'planner':
          checkpoint = await runPlannerStage(ctx, checkpoint)
          break
        case 'recall':
          checkpoint = patchCheckpoint(ctx, checkpoint, { stage: 'inner_retrieval' })
          break
        case 'inner_retrieval':
          checkpoint = await runInnerRetrievalStage(ctx, checkpoint)
          break
        case 'inner':
          checkpoint = await runInnerStage(ctx, checkpoint)
          break
        case 'actor':
          checkpoint = await runActorStage(ctx, checkpoint)
          break
        case 'state':
        case 'state_after_character':
          checkpoint = await runStateAfterCharacterStage(ctx, checkpoint)
          break
        case 'transition_after_character':
          checkpoint = await runTransitionAfterCharacterStage(ctx, checkpoint)
          break
        case 'state_after_transition':
          checkpoint = await runStateAfterTransitionStage(ctx, checkpoint)
          break
        case 'compress':
          checkpoint = await runCompressStage(ctx, checkpoint)
          break
        default:
          // 兼容旧存档里残留的已废弃路由阶段（memory_after_*/recall 等）：直接结束
          checkpoint = patchCheckpoint(ctx, checkpoint, { stage: 'complete' })
      }
    }
    await finishTurn(ctx, checkpoint)
  } catch (e) {
    // 会话已被删除（runtime 被移除）：安全退出，不要把状态写回已清除的会话
    if (!hasSessionRuntime(ctx.sessionId)) return
    const liveCheckpoint = ctx.session.turnCheckpoint ?? checkpoint
    if (ctx.session.abortMode === 'whole') {
      await rollbackWholeTurn(ctx, liveCheckpoint)
      return
    }
    pauseTurn(ctx, e, liveCheckpoint)
  }
}

async function retryCurrentAgentTurn(): Promise<void> {
  const session = useSession.getState()
  if (session.turnStatus !== 'paused' || !session.turnCheckpoint) return
  const ctx = getOrCreateActiveContext()
  const stage = session.failedStage ?? session.currentStage ?? session.turnCheckpoint.stage
  const checkpoint = saveCheckpoint(ctx, { ...session.turnCheckpoint, stage })
  ctx.session.setRuntime({
    busy: true,
    turnStatus: 'running',
    currentAgent: stageAgent(stage),
    currentStage: stage,
    failedStage: null,
    activeTurnInput: checkpoint.input,
    stageError: null,
    aborter: null,
    abortMode: null,
    lastError: null,
  })
  await continueTurn(ctx, checkpoint)
}

registerRetryCurrentAgentHandler(retryCurrentAgentTurn)

export async function runTurn(userDialogue: string): Promise<void> {
  const text = userDialogue.trim()
  if (!text) return
  const ctx = getOrCreateActiveContext()
  if (ctx.session.turnStatus !== 'idle' || ctx.session.busy) return

  const initialState = cloneWorldState(ctx.world.state)
  const userMessageId = ctx.session.addMessage({
    speaker: 'user',
    dialogue: text,
    stateBefore: cloneWorldState(initialState),
  })
  const checkpoint: TurnCheckpoint = {
    input: text,
    stage: 'action',
    createdMessageIds: [userMessageId],
    initialState,
    initialPlanner: plannerSnapshot(ctx),
    userMessageId,
    userAction: '',
    userText: text,
    expandedIds: [],
    aiMode: 'main',
    aiBaseState: cloneWorldState(initialState),
    aiCueText: text,
    createdEventIds: [],
    autoOpenerUsed: false,
  }

  ctx.session.setRuntime({
    busy: true,
    turnStatus: 'running',
    currentAgent: 'action',
    currentStage: 'action',
    failedStage: null,
    activeTurnInput: text,
    stageError: null,
    aborter: null,
    abortMode: null,
    turnCheckpoint: checkpoint,
    lastError: null,
    lastUserInput: null,
  })
  await continueTurn(ctx, checkpoint)
}

export async function retryLastTurn(): Promise<void> {
  const { lastUserInput } = useSession.getState()
  if (!lastUserInput) return
  await runTurn(lastUserInput)
}

export async function clearAllContext(): Promise<void> {
  useSession.getState().reset()
  await timeline.clearEvents()
  await useMemory.getState().refresh()
  useWorldState.getState().reset()
  useUsage.getState().reset()
  usePlanner.getState().reset()
}

export async function planScene(): Promise<string> {
  const { cast } = useCast.getState()
  const { settings, resolveConfig } = useSettings.getState()
  const proxyUrl = settings.useProxy ? settings.proxyUrl : undefined
  const curState = useWorldState.getState().state
  const events = useMemory.getState().events
  const messages = useSession.getState().messages
  const directive = await retryLlm(
    () =>
      generateScenePlan({
        config: resolveConfig('planner'),
        cast,
        state: curState,
        memory: events,
        recentContext: renderRecent(messages, 8, cast) || undefined,
        currentDirective: usePlanner.getState().directive || undefined,
        instruction: settings.perAgent.planner?.prompt,
        proxyUrl,
        maxTokens: settings.perAgent.planner?.maxTokens ?? 400,
        usageSessionId: getActiveSessionId(),
      }),
    {},
  )
  const turns = messages.filter((m) => m.speaker === 'user').length
  if (directive) usePlanner.getState().update({ directive, lastPlannedTurn: turns })
  return directive
}

export async function condenseMemory(): Promise<{ before: number; after: number }> {
  const before = (await timeline.getAllEvents()).length
  const CONDENSE_THRESHOLD = 8
  const all = await timeline.getAllEvents()
  if (all.length < CONDENSE_THRESHOLD) return { before, after: before }

  const k = Math.min(24, Math.max(2, Math.floor(all.length * 0.5)))
  const head = all.slice(0, k)
  // 关键事件（钉住 / 高重要度 importance>=0.7）确定性保留：不参与合并、原样留存（含时间）；只概括其余琐碎旧事件
  const toMerge = head.filter((e) => !e.pinned && e.importance < 0.7)
  if (toMerge.length < 2) return { before, after: before }
  const { settings, resolveConfig } = useSettings.getState()
  const proxyUrl = settings.useProxy ? settings.proxyUrl : undefined

  const condensed = await retryLlm(
    () =>
      condenseEvents({
        config: resolveConfig('memory'),
        events: toMerge,
        proxyUrl,
        maxTokens: settings.perAgent.memory?.maxTokens ?? 800,
        usageSessionId: getActiveSessionId(),
      }),
    {},
  )
  if (condensed.length && condensed.length < toMerge.length) {
    await timeline.replaceWithCondensed(
      toMerge.map((e) => e.id),
      condensed,
    )
    await useMemory.getState().refresh()
  }
  const after = (await timeline.getAllEvents()).length
  return { before, after }
}

export async function importTranscript(
  raw: string,
  clearFirst: boolean,
): Promise<{ added: number; events: number }> {
  const userName = useCast.getState().cast.user.name
  const parsed = parseTranscript(raw, userName)
  if (parsed.length === 0) return { added: 0, events: 0 }
  const base = clearFirst ? [] : useSession.getState().messages
  useSession.getState().setMessages([...base, ...parsed])
  // 导入的历史按事件切分写入长期记忆（单一路径：事件归档；不再按轮压缩删消息）
  let events = 0
  try {
    const { settings, resolveConfig } = useSettings.getState()
    const proxyUrl = settings.useProxy ? settings.proxyUrl : undefined
    const startOrder = await timeline.getMaxOrder()
    const created = await retryLlm(
      () =>
        summarizeToEvents({
          config: resolveConfig('memory'),
          cast: useCast.getState().cast,
          messages: parsed,
          startOrder,
          instruction: settings.perAgent.memory?.prompt,
          proxyUrl,
          maxTokens: settings.perAgent.memory?.maxTokens ?? 1000,
          usageSessionId: getActiveSessionId(),
        }),
      { valid: (r) => r.length > 0 },
    )
    if (created.length) {
      await timeline.addEvents(created)
      await useMemory.getState().refresh()
      events = created.length
    }
  } catch (e) {
    console.warn('导入后切分事件失败（消息已导入）', e)
  }
  return { added: parsed.length, events }
}

// 回滚到某条消息之前：删除该消息及其之后的所有内容，并把世界状态/导演态还原到该点之前。
// 作用于当前 active 会话（编辑重发/撤回转场都是前台 idle 操作）。长期记忆已是事件序列、不随消息回滚。
function rollbackBefore(messageId: string): boolean {
  const messages = useSession.getState().messages
  const idx = messages.findIndex((m) => m.id === messageId)
  if (idx === -1) return false
  const rollbackState = findStateBeforeMessage(messages, idx)
  const keptMessages = messages.slice(0, idx)
  useSession.getState().setMessages(keptMessages)
  useWorldState.getState().replaceState(rollbackState)
  usePlanner.getState().update({
    directive: '',
    lastSceneKey: sceneKey(rollbackState),
    stagnantTurns: 0,
    lastPlannedTurn: keptMessages.filter((m) => m.speaker === 'user').length,
  })
  return true
}

// 回溯重发：编辑某条用户消息后重新发送——回滚到该消息之前，再用新内容重新生成。
export async function resendFrom(messageId: string, newText: string): Promise<void> {
  if (useSession.getState().turnStatus !== 'idle' || useSession.getState().busy) return
  const text = newText.trim()
  if (!text) return
  if (!rollbackBefore(messageId)) return
  await runTurn(text)
}

// 撤回某次场景转换：删除该转场（system）消息及其之后的内容，并把状态/导演态还原到转场前（不重新生成）。
export async function revertScene(messageId: string): Promise<void> {
  if (useSession.getState().turnStatus !== 'idle' || useSession.getState().busy) return
  rollbackBefore(messageId)
}
