import { useState } from 'react'
import { importTranscript } from '@/agents/orchestrator'

export default function TranscriptImport() {
  const [text, setText] = useState('')
  const [clearFirst, setClearFirst] = useState(false)
  const [working, setWorking] = useState(false)
  const [note, setNote] = useState('')

  async function onImport() {
    if (!text.trim()) return
    setWorking(true)
    setNote('')
    try {
      const r = await importTranscript(text, clearFirst)
      if (r.added === 0) {
        setNote('没有解析到对话内容')
      } else {
        setNote(
          `已导入 ${r.added} 条` +
            (r.events > 0 ? `，并切分为 ${r.events} 个长期记忆事件` : ''),
        )
        setText('')
      }
    } catch (e: any) {
      setNote('导入失败：' + (e?.message ?? String(e)))
    } finally {
      setWorking(false)
    }
  }

  return (
    <section className="card space-y-3">
      <h2 className="section-title">导入对话记录</h2>
      <textarea
        className="input-field leading-relaxed"
        rows={5}
        placeholder={'粘贴对话记录，每条以「名字：内容」开头，例如：\n我：你好啊\n林夏：*她抬眸轻笑* 来了呀'}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <label className="flex cursor-pointer items-center gap-2.5 text-sm text-stone-300">
        <input
          type="checkbox"
          className="h-4 w-4 accent-amber-300"
          checked={clearFirst}
          onChange={(e) => setClearFirst(e.target.checked)}
        />
        导入前先清空当前对话
      </label>
      <button onClick={() => void onImport()} disabled={working || !text.trim()} className="btn-primary w-full">
        {working ? '导入并切分事件中…' : '导入并切分为长期记忆'}
      </button>
      {note && <div className="text-xs text-stone-500">{note}</div>}
      <p className="text-xs text-stone-500">
        每条以「名字：」开头；“我”那方用你的角色名或“我”。导入的历史会按事件切分写入长期记忆，原文保留在对话里。
      </p>
    </section>
  )
}
