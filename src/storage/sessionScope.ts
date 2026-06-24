// 会话作用域：持有“当前会话 id”，把各 store 的固定 localStorage key 变成带会话 id 的 scoped key。
// 本模块不 import 任何 store / db，供它们反向 import（避免循环依赖）。模块加载即同步完成迁移。

const ACTIVE_KEY = 'rp-agent:active-session'
const REGISTRY_KEY = 'rp-agent:sessions'
const MIGRATION_KEY = 'rp-agent:migration-default'

// 受会话隔离的 store 基础 key（迁移时把这些“无后缀旧 key”搬到带 id 的新 key）
export const SCOPED_BASES = [
  'rp-agent:session',
  'rp-agent:cast',
  'rp-agent:worldstate',
  'rp-agent:usage',
  'rp-agent:planner',
  'rp-agent:recall-runtime',
  'rp-agent:event-runtime',
] as const

export interface SessionMeta {
  id: string
  name: string
  createdAt: number
}

function genId(): string {
  return `sess-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

function readRegistryRaw(): SessionMeta[] {
  try {
    const raw = localStorage.getItem(REGISTRY_KEY)
    const arr = raw ? JSON.parse(raw) : null
    return Array.isArray(arr) ? (arr as SessionMeta[]) : []
  } catch {
    return []
  }
}

function init(): { activeId: string; migrationDefaultId: string } {
  let registry = readRegistryRaw()

  // 首次（无注册表）：迁移旧的单会话数据为“默认会话”，或为全新用户建一个空会话
  if (registry.length === 0) {
    const defaultId = genId()
    let migrated = false
    for (const base of SCOPED_BASES) {
      const old = localStorage.getItem(base)
      if (old !== null) {
        localStorage.setItem(`${base}:${defaultId}`, old)
        localStorage.removeItem(base)
        migrated = true
      }
    }
    registry = [{ id: defaultId, name: migrated ? '我的扮演' : '扮演 1', createdAt: Date.now() }]
    localStorage.setItem(REGISTRY_KEY, JSON.stringify(registry))
    localStorage.setItem(ACTIVE_KEY, defaultId)
    localStorage.setItem(MIGRATION_KEY, defaultId) // 供 db v2 upgrade 给旧 events 补 sessionId
    return { activeId: defaultId, migrationDefaultId: defaultId }
  }

  let active = localStorage.getItem(ACTIVE_KEY) || ''
  if (!active || !registry.some((s) => s.id === active)) {
    active = registry[0].id
    localStorage.setItem(ACTIVE_KEY, active)
  }
  return { activeId: active, migrationDefaultId: localStorage.getItem(MIGRATION_KEY) || active }
}

const initial = init()
let activeId = initial.activeId
const migrationDefaultId = initial.migrationDefaultId

export function getActiveSessionId(): string {
  return activeId
}

export function setActiveSessionId(id: string): void {
  activeId = id
  localStorage.setItem(ACTIVE_KEY, id)
}

export function scopedKey(base: string): string {
  return `${base}:${activeId}`
}

// db v2 upgrade 用：给旧 events 统一补的会话 id（与 localStorage 迁移的默认会话一致）
export function getMigrationDefaultId(): string {
  return migrationDefaultId
}

export function readRegistry(): SessionMeta[] {
  return readRegistryRaw()
}

export function writeRegistry(list: SessionMeta[]): void {
  localStorage.setItem(REGISTRY_KEY, JSON.stringify(list))
}

export function removeSessionKeys(id: string): void {
  for (const base of SCOPED_BASES) localStorage.removeItem(`${base}:${id}`)
}

export function newSessionId(): string {
  return genId()
}
