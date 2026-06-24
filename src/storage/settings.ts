import type { Settings } from '@/types'
import { DEFAULT_ATTITUDE_LEVELS, normalizeAttitudeLevels } from '@/lib/affinity'

const KEY = 'rp-agent:settings'

export const defaultSettings: Settings = {
  shared: {
    providerKind: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    apiKey: '',
    model: 'gpt-4o-mini',
    temperature: 0.8,
  },
  providerProfiles: [],
  perAgent: {},
  theme: 'dark',
  recallTokenBudget: 1200,
  memoryCompressTriggerTurns: 30,
  memoryCompressRatio: 0.5,
  retryAttempts: 2,
  useProxy: false,
  proxyUrl: '',
  autoAdoptUserAction: true,
  attitudeLevels: [...DEFAULT_ATTITUDE_LEVELS],
  enablePlanner: true,
  plannerStagnantThreshold: 3,
}

export function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return structuredClone(defaultSettings)
    const parsed = JSON.parse(raw)
    const theme = parsed.theme === 'light' ? 'light' : 'dark'
    // 合并默认值，容忍旧版本缺字段
    return {
      ...structuredClone(defaultSettings),
      ...parsed,
      theme,
      shared: { ...defaultSettings.shared, ...(parsed.shared ?? {}) },
      providerProfiles: Array.isArray(parsed.providerProfiles) ? parsed.providerProfiles : [],
      perAgent: parsed.perAgent ?? {},
      attitudeLevels: normalizeAttitudeLevels(parsed.attitudeLevels),
    }
  } catch {
    return structuredClone(defaultSettings)
  }
}

export function saveSettings(s: Settings): void {
  localStorage.setItem(KEY, JSON.stringify(s))
}
