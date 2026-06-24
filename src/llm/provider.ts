import type { ModelConfig } from '@/types'

// ===== 统一的 LLM 调用层：OpenAI 兼容 + Anthropic =====
// - 需要流式输出（传了 onDelta）：走流式（打字机效果）
// - 否则走非流式（动作/状态/记忆等一次性结果，usage 更可靠）
// - 传了 tools：走非流式并解析 tool_calls

export interface LlmMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string
  tool_call_id?: string
  name?: string
}

export interface ToolDef {
  name: string
  description: string
  parameters: Record<string, unknown> // JSON schema
}

export interface ToolCall {
  id: string
  name: string
  arguments: string // JSON 字符串
}

export interface Usage {
  promptTokens: number
  completionTokens: number
}

export interface ChatOptions {
  config: ModelConfig
  messages: LlmMessage[]
  system?: string
  maxTokens?: number
  signal?: AbortSignal
  onDelta?: (textChunk: string) => void
  tools?: ToolDef[]
  toolChoice?: string
  proxyUrl?: string
  usageSessionId?: string // 用量归属的会话 id（后台/detached 回合用；缺省记到当前 active）
}

export interface ChatResult {
  text: string
  toolCalls: ToolCall[]
  usage?: Usage
  finishReason?: string
  truncated?: boolean
}

// 全局用量上报钩子（在 app 启动时注册，把 usage 累加进 store）
type UsageReporter = (u: Usage & { model: string; sessionId?: string }) => void
let usageReporter: UsageReporter | null = null
export function setUsageReporter(fn: UsageReporter | null): void {
  usageReporter = fn
}

export async function chat(opts: ChatOptions): Promise<ChatResult> {
  const result =
    opts.config.providerKind === 'anthropic' ? await chatAnthropic(opts) : await chatOpenAI(opts)
  if (usageReporter && result.usage) {
    try {
      usageReporter({ ...result.usage, model: opts.config.model, sessionId: opts.usageSessionId })
    } catch {
      // 上报失败不影响主流程
    }
  }
  return result
}

// ===== 模型列表：从 provider 的 /models 拉取可用模型，供「获取模型」浮窗选择 =====
export interface ModelOption {
  id: string
  label?: string
}

function dedupeSortModels(list: ModelOption[]): ModelOption[] {
  const map = new Map<string, ModelOption>()
  for (const m of list) if (m.id && !map.has(m.id)) map.set(m.id, m)
  return [...map.values()].sort((a, b) => a.id.localeCompare(b.id))
}

async function fetchModelList(
  url: string,
  headers: Record<string, string>,
  signal?: AbortSignal,
): Promise<any> {
  let res: Response
  try {
    res = await fetch(url, { headers, signal })
  } catch (e: any) {
    if (isAbortError(e)) throw e
    throw new Error(`获取模型列表失败：${e?.message ?? String(e)}。请检查网络/CORS/代理。`)
  }
  if (!res.ok) {
    const t = await res.text().catch(() => '')
    throw new Error(
      `获取模型列表失败 ${res.status}：${t.slice(0, 200) || '该服务可能不支持 /models，请手动填写模型名。'}`,
    )
  }
  const data = await res.json().catch(() => null)
  if (!data) throw new Error('返回内容无法解析为 JSON，请手动填写模型名。')
  return data
}

export async function listModels(opts: {
  config: ModelConfig
  proxyUrl?: string
  signal?: AbortSignal
}): Promise<ModelOption[]> {
  const { config, proxyUrl, signal } = opts
  const base = proxyUrl || config.baseUrl

  if (config.providerKind === 'anthropic') {
    const data = await fetchModelList(
      joinUrl(base, '/models?limit=1000'),
      {
        'x-api-key': config.apiKey,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      signal,
    )
    const list = Array.isArray(data.data) ? data.data : null
    if (!list) throw new Error('返回格式无法识别，请手动填写模型名。')
    return dedupeSortModels(
      list.map((m: any) => ({
        id: String(m?.id ?? ''),
        label: typeof m?.display_name === 'string' ? m.display_name : undefined,
      })),
    )
  }

  // OpenAI 兼容：{ data: [{ id }] }，个别网关直接返回数组
  const data = await fetchModelList(
    joinUrl(base, '/models'),
    { Authorization: `Bearer ${config.apiKey}` },
    signal,
  )
  const list = Array.isArray(data.data) ? data.data : Array.isArray(data) ? data : null
  if (!list) throw new Error('返回格式无法识别，请手动填写模型名。')
  return dedupeSortModels(
    list.map((m: any) => (typeof m === 'string' ? { id: m } : { id: String(m?.id ?? '') })),
  )
}

// 判断错误是否为「请求被中断」（用户手动中断 / signal abort）。
// 用于让 abort 错误穿透各 agent 的降级 catch，并在 orchestrator 中与真实失败区分开。
export function isAbortError(e: unknown): boolean {
  return !!e && typeof e === 'object' && (e as { name?: string }).name === 'AbortError'
}

// 单次 LLM 请求的默认超时（ms）。防止网关对某些请求（如强制工具调用）hang 时无限卡住。
const REQUEST_TIMEOUT_MS = 60000

// 给单次请求加超时：把用户 signal 与一个超时合并为新 signal；超时触发时把底层 AbortError
// 翻译成「普通可重试错误」，以区别于用户主动中断（后者需穿透、不重试）。
function beginTimeout(userSignal: AbortSignal | undefined, ms: number) {
  const ctrl = new AbortController()
  let timedOut = false
  const onAbort = () => ctrl.abort()
  if (userSignal) {
    if (userSignal.aborted) ctrl.abort()
    else userSignal.addEventListener('abort', onAbort, { once: true })
  }
  const timer = setTimeout(() => {
    timedOut = true
    ctrl.abort()
  }, ms)
  return {
    signal: ctrl.signal,
    cleanup() {
      clearTimeout(timer)
      userSignal?.removeEventListener('abort', onAbort)
    },
    translate(e: any): Error {
      if (timedOut) {
        return new Error(
          `LLM 请求超时（>${Math.round(ms / 1000)}s）已自动中止：网关可能对该请求（如强制工具调用）响应过慢或无响应，可重试或改用更快的模型/连接。`,
        )
      }
      if (isAbortError(e)) return e as Error // 用户主动中断：穿透
      if (e instanceof Error && e.message.startsWith('LLM 请求失败')) return e // res.ok 检查抛的，保留
      return new Error(
        `LLM 网络请求失败：${e?.message ?? String(e)}。请检查网络/CORS/代理，或缩短请求上下文。`,
      )
    },
  }
}

function joinUrl(base: string, path: string): string {
  return base.replace(/\/+$/, '') + path
}

function endpoint(opts: ChatOptions, path: string): string {
  if (opts.proxyUrl) return joinUrl(opts.proxyUrl, path)
  return joinUrl(opts.config.baseUrl, path)
}

async function chatOpenAI(opts: ChatOptions): Promise<ChatResult> {
  const { config, messages, system, tools, toolChoice, onDelta, signal: userSignal, maxTokens } = opts
  const useTools = !!tools && tools.length > 0
  const stream = !useTools && !!onDelta

  const allMessages: LlmMessage[] = system
    ? [{ role: 'system', content: system }, ...messages]
    : messages

  const body: Record<string, unknown> = {
    model: config.model,
    messages: allMessages,
    temperature: config.temperature,
    stream,
  }
  if (maxTokens) body.max_tokens = maxTokens
  if (useTools) {
    body.tools = tools!.map((t) => ({
      type: 'function',
      function: { name: t.name, description: t.description, parameters: t.parameters },
    }))
    if (toolChoice) body.tool_choice = { type: 'function', function: { name: toolChoice } }
  }
  if (stream) body.stream_options = { include_usage: true }

  const url = endpoint(opts, '/chat/completions')
  const to = beginTimeout(userSignal, REQUEST_TIMEOUT_MS)
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify(body),
      signal: to.signal,
    })
    if (!res.ok) {
      const errText = await res.text().catch(() => '')
      throw new Error(`LLM 请求失败 ${res.status}: ${errText.slice(0, 500)}`)
    }

    if (!stream) {
      const data = await res.json()
      const choice = data.choices?.[0] ?? {}
      const msg = choice.message ?? {}
      const finishReason: string | undefined = choice.finish_reason
      const text: string = msg.content ?? ''
      const toolCalls: ToolCall[] = (msg.tool_calls ?? []).map((tc: any) => ({
        id: tc.id,
        name: tc.function?.name,
        arguments: tc.function?.arguments ?? '{}',
      }))
      const usage = data.usage
        ? {
            promptTokens: data.usage.prompt_tokens ?? 0,
            completionTokens: data.usage.completion_tokens ?? 0,
          }
        : undefined
      return { text, toolCalls, usage, finishReason, truncated: finishReason === 'length' }
    }

    let usage: Usage | undefined
    let finishReason: string | undefined
    const text = await readSSE(res, to.signal, (json) => {
      const choice = json.choices?.[0]
      if (typeof choice?.finish_reason === 'string') {
        finishReason = choice.finish_reason
      }
      if (json.usage) {
        usage = {
          promptTokens: json.usage.prompt_tokens ?? 0,
          completionTokens: json.usage.completion_tokens ?? 0,
        }
      }
      const delta = choice?.delta?.content
      if (typeof delta === 'string' && delta) {
        onDelta?.(delta)
        return delta
      }
      return ''
    })
    return { text, toolCalls: [], usage, finishReason, truncated: finishReason === 'length' }
  } catch (e) {
    throw to.translate(e)
  } finally {
    to.cleanup()
  }
}

async function chatAnthropic(opts: ChatOptions): Promise<ChatResult> {
  const { config, messages, system, onDelta, signal: userSignal, maxTokens, tools, toolChoice } = opts
  const useTools = !!tools && tools.length > 0
  const stream = !useTools && !!onDelta

  const amsgs = messages
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .map((m) => ({ role: m.role, content: m.content }))

  const body: Record<string, unknown> = {
    model: config.model,
    messages: amsgs,
    max_tokens: maxTokens ?? 2048,
    temperature: config.temperature,
    stream,
  }
  if (system) body.system = system
  if (useTools) {
    body.tools = tools!.map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.parameters,
    }))
    if (toolChoice) body.tool_choice = { type: 'tool', name: toolChoice }
  }

  const url = endpoint(opts, '/messages')
  const to = beginTimeout(userSignal, REQUEST_TIMEOUT_MS)
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': config.apiKey,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      body: JSON.stringify(body),
      signal: to.signal,
    })
    if (!res.ok) {
      const errText = await res.text().catch(() => '')
      throw new Error(`LLM 请求失败 ${res.status}: ${errText.slice(0, 500)}`)
    }

    if (!stream) {
      const data = await res.json()
      let text = ''
      const toolCalls: ToolCall[] = []
      for (const block of data.content ?? []) {
        if (block.type === 'text') text += block.text
        else if (block.type === 'tool_use') {
          toolCalls.push({
            id: block.id,
            name: block.name,
            arguments: JSON.stringify(block.input ?? {}),
          })
        }
      }
      const usage = data.usage
        ? {
            promptTokens: data.usage.input_tokens ?? 0,
            completionTokens: data.usage.output_tokens ?? 0,
          }
        : undefined
      const finishReason: string | undefined = data.stop_reason
      return { text, toolCalls, usage, finishReason, truncated: finishReason === 'max_tokens' }
    }

    const usage: Usage = { promptTokens: 0, completionTokens: 0 }
    let finishReason: string | undefined
    const text = await readSSE(res, to.signal, (json) => {
      if (json.type === 'message_start' && json.message?.usage) {
        usage.promptTokens = json.message.usage.input_tokens ?? 0
      }
      if (json.type === 'message_delta' && json.usage) {
        usage.completionTokens = json.usage.output_tokens ?? usage.completionTokens
      }
      if (json.type === 'message_delta' && typeof json.delta?.stop_reason === 'string') {
        finishReason = json.delta.stop_reason
      }
      if (json.type === 'content_block_delta' && json.delta?.type === 'text_delta') {
        const t = json.delta.text ?? ''
        if (t) onDelta?.(t)
        return t
      }
      return ''
    })
    return { text, toolCalls: [], usage, finishReason, truncated: finishReason === 'max_tokens' }
  } catch (e) {
    throw to.translate(e)
  } finally {
    to.cleanup()
  }
}

// 通用 SSE 读取：逐行解析 data: 负载，extract 返回该块文本增量并累加
async function readSSE(
  res: Response,
  signal: AbortSignal | undefined,
  extract: (json: any) => string,
): Promise<string> {
  const reader = res.body!.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let full = ''
  try {
    while (true) {
      if (signal?.aborted) break
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) {
        const trimmed = line.trim()
        if (!trimmed.startsWith('data:')) continue
        const payload = trimmed.slice(5).trim()
        if (payload === '[DONE]') return full
        try {
          full += extract(JSON.parse(payload))
        } catch {
          // 忽略无法解析的行（注释/心跳等）
        }
      }
    }
  } finally {
    reader.releaseLock?.()
  }
  return full
}
