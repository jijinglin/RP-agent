import { useRef, useState } from 'react'
import { applyBackup, buildBackup, downloadJson, type Backup } from '@/lib/backup'

export default function BackupSection() {
  const [includeSettings, setIncludeSettings] = useState(true)
  const [note, setNote] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)

  async function onExport() {
    const b = await buildBackup(includeSettings)
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')
    downloadJson(`rp-archive-${stamp}.json`, b)
    setNote('已导出存档（不含 API Key）')
  }

  async function onImportFile(file: File) {
    try {
      const text = await file.text()
      const b = JSON.parse(text) as Backup
      await applyBackup(b)
      setNote('已导入存档并恢复')
    } catch (e: any) {
      setNote('导入失败：' + (e?.message ?? String(e)))
    }
  }

  return (
    <section className="card space-y-3">
      <h2 className="section-title">存档（备份 / 分享）</h2>
      <label className="flex cursor-pointer items-center gap-2.5 text-sm text-stone-300">
        <input
          type="checkbox"
          className="h-4 w-4 accent-amber-300"
          checked={includeSettings}
          onChange={(e) => setIncludeSettings(e.target.checked)}
        />
        包含玩法设置（不含 API Key）
      </label>
      <div className="flex gap-2">
        <button
          onClick={() => void onExport()}
          className="flex-1 rounded-md border border-stone-700/70 bg-stone-900/60 px-3 py-2.5 text-sm text-stone-100 transition hover:bg-stone-800 active:scale-95"
        >
          导出存档
        </button>
        <button
          onClick={() => fileRef.current?.click()}
          className="flex-1 rounded-md border border-stone-700/70 bg-stone-900/60 px-3 py-2.5 text-sm text-stone-100 transition hover:bg-stone-800 active:scale-95"
        >
          导入存档
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="application/json,.json"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0]
            if (f) void onImportFile(f)
            e.target.value = ''
          }}
        />
      </div>
      {note && <div className="text-xs text-stone-500">{note}</div>}
      <p className="text-xs text-stone-500">
        导出文件含角色、剧情、状态与记忆，可发给朋友导入续玩；导入会覆盖当前内容。
      </p>
    </section>
  )
}
