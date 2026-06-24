import { useState } from 'react'
import { useMemory } from '@/store/useMemory'
import { useSession } from '@/store/useSession'
import { condenseMemory } from '@/agents/orchestrator'
import { clearEvents } from '@/memory/timeline'

export default function MemoryPanel() {
  const events = useMemory((s) => s.events)
  const refresh = useMemory((s) => s.refresh)
  const busy = useSession((s) => s.busy)
  const [working, setWorking] = useState(false)
  const [note, setNote] = useState('')
  const [expanded, setExpanded] = useState<string | null>(null)

  async function onCondense() {
    setWorking(true)
    setNote('')
    try {
      const r = await condenseMemory()
      setNote(r.after < r.before ? `已概括旧记忆：${r.before} → ${r.after} 个事件` : '事件较少或无需概括')
    } catch (e: any) {
      setNote('概括失败：' + (e?.message ?? String(e)))
    } finally {
      setWorking(false)
    }
  }

  async function onClear() {
    await clearEvents()
    await refresh()
    setNote('已清空长期记忆')
  }

  return (
    <div className="space-y-2 border-t border-stone-700/70 px-3 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-[11px] font-semibold uppercase tracking-wider text-amber-200/70">
          长期记忆 · 事件序列（{events.length}）
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={onCondense}
            disabled={working || busy}
            className="rounded-md border border-stone-700/70 bg-stone-900/60 px-2.5 py-1 text-xs text-stone-200 transition hover:bg-stone-800 active:scale-95 disabled:opacity-40"
          >
            概括旧记忆
          </button>
          {events.length > 0 && (
            <button onClick={onClear} className="text-xs text-stone-500 transition hover:text-stone-300">
              清空
            </button>
          )}
        </div>
      </div>
      {note && <div className="text-xs text-stone-500">{note}</div>}
      <div className="space-y-1.5">
        {events.length === 0 && (
          <div className="text-xs text-stone-500">暂无。对话里的事件结束后会自动归档进来，也可在设置里导入对话记录。</div>
        )}
        {events.map((e) => (
          <div
            key={e.id}
            className="rounded-md border border-stone-700/70 bg-stone-950/40 px-2.5 py-1.5 text-xs text-stone-300"
          >
            <button
              onClick={() => setExpanded(expanded === e.id ? null : e.id)}
              className="block w-full text-left"
            >
              <span className="text-amber-200/60">#{e.order}</span> {e.gist}
              {e.abstractionLevel > 0 && (
                <span className="ml-1 rounded border border-stone-700 bg-stone-900 px-1 text-[10px] text-stone-400">
                  概括{e.abstractionLevel}
                </span>
              )}
            </button>
            {expanded === e.id && e.details && (
              <div className="mt-1.5 border-t border-stone-700/70 pt-1.5 text-stone-400">{e.details}</div>
            )}
          </div>
        ))}
      </div>
    </div>
  )
}
