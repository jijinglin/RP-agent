// ===== 领域类型定义 =====

// 大模型 provider 种类
export type ProviderKind = 'openai' | 'anthropic'

// 各职责 Agent
export type AgentRole = 'action' | 'planner' | 'recall' | 'inner' | 'actor' | 'state' | 'memory' | 'transition'

// 单个连接的模型配置
export interface ModelConfig {
  providerKind: ProviderKind
  baseUrl: string
  apiKey: string
  model: string
  temperature: number
}

// 已保存的「提供商预设」：一整套连接配置 + 标识，供全局与各 Agent 快速套用
export interface ProviderProfile extends ModelConfig {
  id: string
  name: string
}

// 每个 Agent 可覆盖的配置（不填则继承 shared）
export interface AgentOverride {
  providerKind?: ProviderKind // 不填＝继承全局 provider 类型
  model?: string
  temperature?: number
  baseUrl?: string
  apiKey?: string
  prompt?: string // 覆盖该 Agent 的默认指令提示词
  maxTokens?: number // 该 Agent 的最大输出 token 数
}

// 全局设置（存 localStorage）
export interface Settings {
  shared: ModelConfig
  providerProfiles: ProviderProfile[] // 已保存的提供商预设
  perAgent: Partial<Record<AgentRole, AgentOverride>>
  theme: 'dark' | 'light'
  // 记忆超参
  recallTokenBudget: number // 回忆注入的粗略 token 预算
  memoryCompressTriggerTurns: number // 累积多少轮 AI 回复后触发一次批量压缩（短期原文→长期事件）
  memoryCompressRatio: number // 每次压缩前段占未归档区的比例上限（实际切点优先对齐故事时间断点）
  // 直连 / 代理
  useProxy: boolean
  proxyUrl: string
  // 我的动作生成方式
  autoAdoptUserAction: boolean // true=自动润色我的输入；false=用原文不润色
  attitudeLevels: string[] // 从负向到正向的态度等级标签，按 affinity -100~100 自动均分
  // 导演 / 剧情推进
  enablePlanner: boolean // 剧情停滞时是否启用导演推进
  plannerStagnantThreshold: number // 场景连续多少轮未变即触发导演（也作触发后冷却轮数）
  // 运行控制
  retryAttempts: number // 各 Agent 调用失败/网络抖动后的自动重试次数（0=不重试）
}

// ===== 对话 =====
export type Speaker = 'user' | 'character' | 'system'

export interface ChatMessage {
  id: string
  speaker: Speaker
  dialogue?: string // 台词
  action?: string // 动作神态
  text?: string // 兜底纯文本（system 等）
  inner?: string // 内心活动（折叠展示，不进对话历史）
  stateBefore?: WorldState // 生成该消息前的世界状态快照，用于编辑历史时回滚
  stateAfter?: WorldState // 该消息生成完成后的世界状态快照
  createdAt: number
}

// ===== 状态块（当前快照） =====
export interface EnvironmentState {
  location: string // 地点
  time: string // 天气/氛围词（如“雨”“晴”“闷热”；可留空。天数与时段见 WorldState.clock）
  macroEvent: string // 场景/情境（较大、变化慢，如“周末在家”“约会”），参与场景切换判定
  activity: string // 当前具体活动（较快变，如吃饭/做饭/看电视）
}

export interface PoseState {
  userPose: string // “我”当前姿态/动作
  characterPose: string // AI 角色当前姿态/动作
  contact: string // 接触/相对关系（如”相拥””相距两步”）
}

export interface AppearanceState {
  userClothing: string // “我”当前衣着状态（穿着什么、穿了多少）
  characterClothing: string // AI 角色当前衣着状态
}

export interface PsychologyState {
  emotion: string // AI 角色情绪（短期，随每轮变化）
  affinity: number // 对”我”的好感度 -100~100（程序累积、缓慢递进；态度等级由它派生）
  intent: string // 当前意图（随每轮变化）
}

// 大致时段：只用于锚定“大概什么时候”，不做精确钟点
export type TimePeriod = '清晨' | '上午' | '中午' | '下午' | '傍晚' | '晚上' | '深夜'

// 故事内时间轴：只锚定“第几天 + 大致时段”，程序保证只前进不倒流，防时间幻觉
export interface StoryClock {
  day: number // 第几天（从 1 起）
  period: TimePeriod // 大致时段（非精确钟点）
}

export interface WorldState {
  environment: EnvironmentState
  pose: PoseState
  appearance: AppearanceState
  psychology: PsychologyState
  clock: StoryClock // 明确、累积的故事时间轴
}

// ===== 角色设定 =====
export interface Persona {
  name: string
  avatar?: string
  profile: string // 人设/性格/背景
}

export interface Cast {
  character: Persona // AI 扮演的角色
  user: Persona // “我”扮演的角色
}

// ===== 长期记忆：按时间顺序的事件序列 =====
export interface EventEntry {
  id: string
  order: number // 发生顺序（递增）
  storyTime?: string // 故事内时间
  gist: string // 结构化概述（常驻上下文）
  details: string // 完整细节（默认折叠，按意图展开）
  entities: string[] // 涉及实体（人物/地点/物品）
  importance: number // 0~1
  abstractionLevel: number // 0=原始事件，越大越概括
  pinned?: boolean // 钉住，不被概括
  sourceStartMessageId?: string // 事件归档时对应的原文起点
  sourceEndMessageId?: string // 事件归档时对应的原文终点
  createdAt: number
  sessionId?: string // 所属会话（多会话隔离）；旧数据由 db v2 迁移补默认会话
}
