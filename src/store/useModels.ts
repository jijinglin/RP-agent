import { create } from 'zustand'
import { listModels, type ModelOption } from '@/llm/provider'
import type { ModelConfig } from '@/types'

// 缓存键：同一 provider + baseUrl 视为同一服务（不含 apiKey，避免把密钥放进键）
export function modelCacheKey(config: ModelConfig): string {
  return `${config.providerKind}|${config.baseUrl}`
}

interface ModelsStore {
  cache: Record<string, ModelOption[]> // 按服务缓存拉取到的模型列表
  loadingKey: string | null // 正在拉取的服务键
  errors: Record<string, string> // 各服务最近一次拉取的错误
  fetchModels: (config: ModelConfig, proxyUrl?: string) => Promise<void>
}

// 模型列表缓存（内存单例，跨页签保留；刷新页面重拉，不持久化）
export const useModels = create<ModelsStore>((set, get) => ({
  cache: {},
  loadingKey: null,
  errors: {},
  fetchModels: async (config, proxyUrl) => {
    const key = modelCacheKey(config)
    if (get().loadingKey === key) return // 同一服务正在拉取，忽略重复请求
    set((s) => {
      const errors = { ...s.errors }
      delete errors[key]
      return { loadingKey: key, errors }
    })
    try {
      const models = await listModels({ config, proxyUrl })
      set((s) => ({ cache: { ...s.cache, [key]: models }, loadingKey: null }))
    } catch (e: any) {
      set((s) => ({ errors: { ...s.errors, [key]: e?.message ?? String(e) }, loadingKey: null }))
    }
  },
}))
