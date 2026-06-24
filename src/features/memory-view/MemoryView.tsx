import { useEffect, useState } from 'react'
import { useMemory } from '@/store/useMemory'
import { useSession } from '@/store/useSession'
import { condenseMemory } from '@/agents/orchestrator'
import type { EventEntry } from '@/types'

function levelStyle(level: number): { dot: string; ring: string } {
  if (level <= 0) return { dot: 'from-amber-200 to-amber-300', ring: 'rgba(245,200,120,0.35)' }
  if (level === 1) return { dot: 'from-stone-300 to-stone-400', ring: 'rgba(214,211,209,0.28)' }
  return { dot: 'from-emerald-200 to-emerald-300', ring: 'rgba(110,231,183,0.24)' }
}

function MemoryNode({ e, index, total }: { e: EventEntry; index: number; total: number }) {
  const [open, setOpen] = useState(false)
  const s = levelStyle(e.abstractionLevel)
  const importance = e.importance ?? 0.5
  const size = 14 + Math.round(importance * 14) // 14~28px
  const recency = total > 1 ? index / (total - 1) : 1 // 0=最旧 1=最新
  const opacity = 0.55 + recency * 0.45 // 越久远越淡

  return (
    <div
      className="relative animate-fade-up pl-14 pr-1"
      style={{ animationDelay: `${Math.min(index * 55, 700)}ms`, opacity }}
    >
      {/* 时间轴上的节点 */}
      <div
        className={`absolute left-[18px] top-2 -translate-x-1/2 rounded-sm bg-gradient-to-br ${s.dot} ${
          importance > 0.6 ? 'animate-pulse-glow' : ''
        }`}
        style={{ width: size, height: size, boxShadow: `0 0 12px 2px ${s.ring}` }}
      />
      {/* 事件卡片 */}
      <button
        onClick={() => setOpen((v) => !v)}
        className="glass mb-3 block w-full rounded-lg px-4 py-3 text-left transition hover:bg-stone-900/70"
      >
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-[11px] text-amber-200/60">#{e.order}</span>
          {e.storyTime && <span className="text-[11px] text-stone-500">{e.storyTime}</span>}
          {e.abstractionLevel > 0 && (
            <span className="rounded border border-amber-300/20 bg-amber-300/10 px-1.5 py-0.5 text-[10px] text-amber-100/70">
              概括 L{e.abstractionLevel}
            </span>
          )}
        </div>
        <div className="mt-1 text-sm leading-relaxed text-stone-100">{e.gist}</div>
        {/* 重要性条 */}
        <div className="mt-2 h-px w-full overflow-hidden bg-stone-800">
          <div
            className="h-full bg-amber-300/70"
            style={{ width: `${Math.round(importance * 100)}%` }}
          />
        </div>
        {open && (
          <div className="mt-3 space-y-2 border-t border-stone-700/70 pt-2">
            {e.details && <div className="text-xs leading-relaxed text-stone-300">{e.details}</div>}
            {e.entities.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {e.entities.map((ent, i) => (
                  <span
                    key={i}
                    className="rounded border border-stone-700 bg-stone-900/70 px-1.5 py-0.5 text-[10px] text-stone-300"
                  >
                    {ent}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}
      </button>
    </div>
  )
}

export default function MemoryView() {
  const events = useMemory((s) => s.events)
  const refresh = useMemory((s) => s.refresh)
  const busy = useSession((s) => s.busy)
  const [working, setWorking] = useState(false)
  const [note, setNote] = useState('')

  useEffect(() => {
    void refresh()
  }, [refresh])

  async function run(fn: () => Promise<unknown>, okMsg: string) {
    setWorking(true)
    setNote('')
    try {
      await fn()
      setNote(okMsg)
    } catch (e: any) {
      setNote('操作失败：' + (e?.message ?? String(e)))
    } finally {
      setWorking(false)
    }
  }

  return (
    <div className="relative h-full overflow-y-auto">
      <div className="relative px-4 pb-10 pt-4">
        <div className="mb-3">
          <h1 className="text-base font-semibold tracking-[0.12em] text-stone-100">记忆长河</h1>
          <p className="mt-1 text-xs text-stone-500">
            {events.length > 0 ? `${events.length} 段记忆 · 由远及近` : '记忆尚未沉淀'}
          </p>
        </div>

        <div className="mb-5 flex gap-2">
          <button
            onClick={() => run(condenseMemory, '已概括久远记忆')}
            disabled={working || busy}
            className="btn-ghost border border-stone-700/70 px-3 py-1.5 text-xs disabled:opacity-40"
          >
            概括旧记忆
          </button>
        </div>
        {note && <div className="mb-3 text-xs text-stone-500">{note}</div>}

        {events.length === 0 ? (
          <div className="mt-16 flex flex-col items-center gap-3 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-lg border border-stone-700 bg-stone-950/60 text-xl text-amber-100">
              ✦
            </div>
            <div className="text-sm text-stone-300">还没有长期记忆</div>
            <div className="max-w-[16rem] text-xs leading-relaxed text-stone-500">
              对话里的事件结束后会自动归档，或在设置里导入对话记录，旧的剧情会沉淀成这条记忆长河。
            </div>
          </div>
        ) : (
          <div className="relative">
            {/* 发光时间轴 */}
            <div
              className="animate-grow-line absolute bottom-2 left-[18px] top-0 w-px bg-stone-700/80"
            />
            <div className="relative">
              {events.map((e, i) => (
                <MemoryNode key={e.id} e={e} index={i} total={events.length} />
              ))}
            </div>
            {/* 末端：此刻 */}
            <div className="relative pl-14 pt-1">
              <div className="absolute left-[18px] top-1 h-2.5 w-2.5 -translate-x-1/2 rounded-sm bg-amber-200" />
              <span className="text-xs text-stone-400">此刻</span>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
