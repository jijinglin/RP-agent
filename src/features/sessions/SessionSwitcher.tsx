import { useEffect, useRef, useState } from 'react'
import { useSessions } from '@/store/useSessions'

// 标题栏会话下拉：切换 / 新建 / 重命名 / 删除 多套扮演
export default function SessionSwitcher({ onSwitched }: { onSwitched?: () => void }) {
  const sessions = useSessions((s) => s.sessions)
  const activeId = useSessions((s) => s.activeId)
  const switchTo = useSessions((s) => s.switchTo)
  const create = useSessions((s) => s.create)
  const rename = useSessions((s) => s.rename)
  const remove = useSessions((s) => s.remove)

  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const active = sessions.find((s) => s.id === activeId)

  useEffect(() => {
    if (!open) return
    function onDown(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])

  function handleSwitch(id: string) {
    switchTo(id)
    setOpen(false)
    onSwitched?.()
  }
  function handleCreate() {
    const name = window.prompt('新扮演的名称', '')
    if (name === null) return
    create(name)
    setOpen(false)
    onSwitched?.()
  }
  function handleRename(id: string, current: string) {
    const name = window.prompt('重命名扮演', current)
    if (name === null) return
    rename(id, name)
  }
  function handleRemove(id: string, name: string) {
    if (!confirm(`删除扮演「${name}」？其对话、人设、状态、记忆都会被清除，不可恢复。`)) return
    remove(id)
  }

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="app-title flex items-center gap-1 text-sm font-semibold tracking-[0.12em]"
      >
        <span className="max-w-[9rem] truncate">{active?.name ?? '角色扮演'}</span>
        <span className="text-[10px] text-stone-500">▾</span>
      </button>

      {open && (
        <div className="absolute left-0 z-50 mt-1.5 w-64 rounded-lg border border-stone-700 bg-stone-950/95 p-1.5 shadow-2xl">
          <div className="max-h-[50vh] overflow-y-auto">
            {sessions.map((s) => (
              <div
                key={s.id}
                className={`flex items-center gap-1 rounded ${s.id === activeId ? 'bg-amber-300/10' : ''}`}
              >
                <button
                  type="button"
                  onClick={() => handleSwitch(s.id)}
                  className={`flex-1 truncate px-2 py-1.5 text-left text-sm transition hover:text-amber-100 ${
                    s.id === activeId ? 'text-amber-100' : 'text-stone-200'
                  }`}
                >
                  {s.id === activeId ? '● ' : ''}
                  {s.name}
                </button>
                <button
                  type="button"
                  onClick={() => handleRename(s.id, s.name)}
                  className="shrink-0 px-1.5 py-1 text-[11px] text-stone-500 transition hover:text-stone-300"
                >
                  改名
                </button>
                <button
                  type="button"
                  onClick={() => handleRemove(s.id, s.name)}
                  className="shrink-0 px-1.5 py-1 text-[11px] text-red-300/60 transition hover:text-red-200"
                >
                  删除
                </button>
              </div>
            ))}
          </div>
          <button
            type="button"
            onClick={handleCreate}
            className="mt-1 w-full rounded border border-amber-300/30 bg-amber-300/10 px-2 py-1.5 text-xs text-amber-100 transition hover:bg-amber-300/20"
          >
            ＋ 新建扮演
          </button>
        </div>
      )}
    </div>
  )
}
