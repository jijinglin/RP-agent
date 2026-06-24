import { create } from 'zustand'
import type { AgentOverride, AgentRole, ModelConfig, ProviderProfile, Settings } from '@/types'
import { loadSettings, saveSettings } from '@/storage/settings'
import { newId } from '@/lib/id'

interface SettingsStore {
  settings: Settings
  setSettings: (patch: Partial<Settings>) => void
  setShared: (patch: Partial<ModelConfig>) => void
  setAgentOverride: (role: AgentRole, patch: Partial<AgentOverride>) => void
  // 提供商预设：保存当前 shared、套用到全局或某 agent、更新、删除、重命名
  saveProviderProfile: (name: string) => string
  applyProviderProfile: (id: string) => void
  applyProfileToAgent: (role: AgentRole, id: string) => void
  updateProviderProfile: (id: string) => void
  deleteProviderProfile: (id: string) => void
  renameProviderProfile: (id: string, name: string) => void
  // 解析某个 Agent 实际使用的连接配置（shared + 该 Agent 覆盖）
  resolveConfig: (role: AgentRole) => ModelConfig
}

export const useSettings = create<SettingsStore>((set, get) => ({
  settings: loadSettings(),
  setSettings: (patch) =>
    set((s) => {
      const next = { ...s.settings, ...patch }
      saveSettings(next)
      return { settings: next }
    }),
  setShared: (patch) =>
    set((s) => {
      const next = { ...s.settings, shared: { ...s.settings.shared, ...patch } }
      saveSettings(next)
      return { settings: next }
    }),
  setAgentOverride: (role, patch) =>
    set((s) => {
      const merged: AgentOverride = { ...(s.settings.perAgent[role] ?? {}), ...patch }
      // 清理空值，空 = 继承全局
      ;(Object.keys(merged) as (keyof AgentOverride)[]).forEach((k) => {
        const v = merged[k]
        if (
          v === undefined ||
          v === '' ||
          (k === 'prompt' && typeof v === 'string' && v.trim() === '') ||
          (typeof v === 'number' && Number.isNaN(v))
        ) {
          delete merged[k]
        }
      })
      const perAgent = { ...s.settings.perAgent }
      if (Object.keys(merged).length === 0) delete perAgent[role]
      else perAgent[role] = merged
      const next = { ...s.settings, perAgent }
      saveSettings(next)
      return { settings: next }
    }),
  saveProviderProfile: (name) => {
    const id = newId('prof-')
    const { shared } = get().settings
    const profile: ProviderProfile = { id, name: name.trim() || '未命名预设', ...shared }
    set((s) => {
      const next = { ...s.settings, providerProfiles: [...s.settings.providerProfiles, profile] }
      saveSettings(next)
      return { settings: next }
    })
    return id
  },
  applyProviderProfile: (id) => {
    const p = get().settings.providerProfiles.find((x) => x.id === id)
    if (!p) return
    get().setShared({
      providerKind: p.providerKind,
      baseUrl: p.baseUrl,
      apiKey: p.apiKey,
      model: p.model,
      temperature: p.temperature,
    })
  },
  applyProfileToAgent: (role, id) => {
    const p = get().settings.providerProfiles.find((x) => x.id === id)
    if (!p) return
    get().setAgentOverride(role, {
      providerKind: p.providerKind,
      baseUrl: p.baseUrl,
      apiKey: p.apiKey,
      model: p.model,
      temperature: p.temperature,
    })
  },
  updateProviderProfile: (id) =>
    set((s) => {
      const { shared } = s.settings
      const providerProfiles = s.settings.providerProfiles.map((p) =>
        p.id === id
          ? {
              ...p,
              providerKind: shared.providerKind,
              baseUrl: shared.baseUrl,
              apiKey: shared.apiKey,
              model: shared.model,
              temperature: shared.temperature,
            }
          : p,
      )
      const next = { ...s.settings, providerProfiles }
      saveSettings(next)
      return { settings: next }
    }),
  deleteProviderProfile: (id) =>
    set((s) => {
      const next = {
        ...s.settings,
        providerProfiles: s.settings.providerProfiles.filter((p) => p.id !== id),
      }
      saveSettings(next)
      return { settings: next }
    }),
  renameProviderProfile: (id, name) =>
    set((s) => {
      const providerProfiles = s.settings.providerProfiles.map((p) =>
        p.id === id ? { ...p, name: name.trim() || p.name } : p,
      )
      const next = { ...s.settings, providerProfiles }
      saveSettings(next)
      return { settings: next }
    }),
  resolveConfig: (role) => {
    const { shared, perAgent } = get().settings
    const ov = perAgent[role] ?? {}
    return {
      providerKind: ov.providerKind || shared.providerKind,
      baseUrl: ov.baseUrl || shared.baseUrl,
      apiKey: ov.apiKey || shared.apiKey,
      model: ov.model || shared.model,
      temperature: ov.temperature ?? shared.temperature,
    }
  },
}))
