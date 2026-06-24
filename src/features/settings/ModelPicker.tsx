import { useEffect, useId, useState } from 'react'
import { useModels, modelCacheKey } from '@/store/useModels'
import type { ModelConfig } from '@/types'

const MODEL_PICKER_OPEN_EVENT = 'rp-agent:model-picker-open'

// 模型选择：保留手动输入，并提供「获取模型」从服务的 /models 拉取列表，浮窗中搜索/选择。
export default function ModelPicker({
  value,
  onChange,
  config,
  proxyUrl,
  placeholder,
}: {
  value: string
  onChange: (v: string) => void
  config: ModelConfig
  proxyUrl?: string
  placeholder?: string
}) {
  const pickerId = useId()
  const key = modelCacheKey(config)
  const models = useModels((s) => s.cache[key])
  const loading = useModels((s) => s.loadingKey === key)
  const error = useModels((s) => s.errors[key])
  const fetchModels = useModels((s) => s.fetchModels)

  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')

  useEffect(() => {
    const onOpen = (e: Event) => {
      const id = (e as CustomEvent<string>).detail
      if (id !== pickerId) setOpen(false)
    }
    window.addEventListener(MODEL_PICKER_OPEN_EVENT, onOpen)
    return () => window.removeEventListener(MODEL_PICKER_OPEN_EVENT, onOpen)
  }, [pickerId])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open])

  async function openAndFetch() {
    setQuery('')
    window.dispatchEvent(new CustomEvent(MODEL_PICKER_OPEN_EVENT, { detail: pickerId }))
    setOpen(true)
    if (!models && !loading) await fetchModels(config, proxyUrl)
  }

  const q = query.trim().toLowerCase()
  const filtered = (models ?? []).filter(
    (m) => !q || m.id.toLowerCase().includes(q) || (m.label?.toLowerCase().includes(q) ?? false),
  )

  return (
    <>
      <div className="flex gap-2">
        <input
          className="input-field flex-1"
          value={value}
          placeholder={placeholder}
          onChange={(e) => onChange(e.target.value)}
        />
        <button
          type="button"
          onClick={() => void openAndFetch()}
          disabled={!config.apiKey}
          title={config.apiKey ? '从服务获取可用模型' : '请先填写 API Key'}
          className="shrink-0 rounded-md border border-amber-300/30 bg-amber-300/15 px-3 text-xs text-amber-100 transition hover:bg-amber-300/20 active:scale-95 disabled:opacity-40 disabled:active:scale-100"
        >
          获取模型
        </button>
      </div>

      {open && (
        <div
          className="modal-scrim fixed inset-0 z-50 flex items-center justify-center p-4"
          onClick={() => setOpen(false)}
        >
          <div
            className="modal-panel flex w-full max-w-[22rem] flex-col rounded-lg p-2.5"
            style={{ maxHeight: 'min(58vh, 26rem)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-2 flex items-center gap-2">
              <input
                autoFocus
                className="input-field flex-1 text-sm"
                placeholder="搜索或输入模型名…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              <button
                type="button"
                onClick={() => void fetchModels(config, proxyUrl)}
                disabled={loading}
                className="shrink-0 rounded px-2 py-1.5 text-xs text-stone-400 transition hover:text-stone-200 disabled:opacity-40"
              >
                {loading ? '…' : '刷新'}
              </button>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto">
              {loading && <div className="py-6 text-center text-xs text-stone-400">获取中…</div>}
              {!loading && error && (
                <div className="px-1 py-2 text-xs text-red-300">
                  {error}
                  <div className="mt-1 text-stone-500">可直接在输入框手动填写模型名。</div>
                </div>
              )}
              {!loading && !error && models && filtered.length === 0 && (
                <div className="py-6 text-center text-xs text-stone-500">
                  {query ? '无匹配模型' : '该服务未返回任何模型'}
                </div>
              )}
              {!loading && !error && filtered.length > 0 && (
                <ul className="space-y-0.5">
                  {filtered.map((m) => (
                    <li key={m.id}>
                      <button
                        type="button"
                        onClick={() => {
                          onChange(m.id)
                          setOpen(false)
                        }}
                        className={`flex w-full flex-col items-start rounded px-2 py-1.5 text-left transition hover:bg-stone-800 ${
                          m.id === value ? 'bg-amber-300/10 text-amber-100' : 'text-stone-200'
                        }`}
                      >
                        <span className="font-mono text-[13px]">{m.id}</span>
                        {m.label && m.label !== m.id && (
                          <span className="text-[11px] text-stone-500">{m.label}</span>
                        )}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="mt-2 flex items-center justify-between border-t border-stone-800 pt-2 text-[11px] text-stone-500">
              <span>{models ? `${models.length} 个模型` : ''}</span>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="text-stone-400 transition hover:text-stone-200"
              >
                关闭
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
