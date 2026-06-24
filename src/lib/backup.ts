import type { Cast, ChatMessage, EventEntry, Settings, WorldState } from '@/types'
import { useCast } from '@/store/useCast'
import { useWorldState } from '@/store/useWorldState'
import { useSession } from '@/store/useSession'
import { useSettings } from '@/store/useSettings'
import { useSessions } from '@/store/useSessions'
import { useMemory } from '@/store/useMemory'
import * as timeline from '@/memory/timeline'

export interface Backup {
  app: 'rp-agent'
  version: 1
  exportedAt: number
  sessionName?: string // 导出时所属扮演（会话）名，便于识别
  cast: Cast
  worldState: WorldState
  messages: ChatMessage[]
  events: EventEntry[]
  settings?: Settings // 导出时已剔除所有 apiKey（全局 / 预设 / 各 agent）
}

export async function buildBackup(includeSettings: boolean): Promise<Backup> {
  const cast = useCast.getState().cast
  const worldState = useWorldState.getState().state
  const messages = useSession.getState().messages
  const events = await timeline.getAllEvents()
  let settings: Settings | undefined
  if (includeSettings) {
    const s = useSettings.getState().settings
    // 安全：导出时剔除所有 apiKey（全局 / 预设 / 各 agent 覆盖）
    const perAgent = Object.fromEntries(
      Object.entries(s.perAgent).map(([role, ov]) => [role, ov?.apiKey ? { ...ov, apiKey: '' } : ov]),
    ) as Settings['perAgent']
    settings = {
      ...s,
      shared: { ...s.shared, apiKey: '' },
      providerProfiles: s.providerProfiles.map((p) => ({ ...p, apiKey: '' })),
      perAgent,
    }
  }
  const { sessions, activeId } = useSessions.getState()
  const sessionName = sessions.find((s) => s.id === activeId)?.name
  return {
    app: 'rp-agent',
    version: 1,
    exportedAt: Date.now(),
    sessionName,
    cast,
    worldState,
    messages,
    events,
    settings,
  }
}

export async function applyBackup(b: Backup): Promise<void> {
  if (!b || b.app !== 'rp-agent') throw new Error('不是有效的存档文件')
  if (b.cast) useCast.getState().setCast(b.cast)
  if (b.worldState) useWorldState.getState().replaceState(b.worldState)
  if (Array.isArray(b.messages)) useSession.getState().setMessages(b.messages)
  if (Array.isArray(b.events)) {
    await timeline.clearEvents()
    if (b.events.length) await timeline.addEvents(b.events)
    await useMemory.getState().refresh()
  }
  if (b.settings) {
    const cur = useSettings.getState().settings
    useSettings.getState().setSettings({
      ...b.settings,
      shared: { ...b.settings.shared, apiKey: cur.shared.apiKey }, // 保留本机已有 key
    })
  }
}

export function downloadJson(filename: string, data: unknown): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}
