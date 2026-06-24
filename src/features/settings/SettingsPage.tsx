import { useState } from 'react'
import { useSettings } from '@/store/useSettings'
import { chat } from '@/llm/provider'
import type { ProviderKind } from '@/types'
import { DEFAULT_ATTITUDE_LEVELS, normalizeAttitudeLevels } from '@/lib/affinity'
import ModelPicker from './ModelPicker'
import BackupSection from './BackupSection'
import TranscriptImport from './TranscriptImport'
import UsageSection from './UsageSection'

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-sm text-stone-300">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-stone-500">{hint}</span>}
    </label>
  )
}

function Toggle({
  checked,
  onChange,
  label,
}: {
  checked: boolean
  onChange: (v: boolean) => void
  label: string
}) {
  return (
    <label className="flex cursor-pointer items-center gap-2.5 text-sm text-stone-300">
      <input
        type="checkbox"
        className="h-4 w-4 accent-amber-300"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      {label}
    </label>
  )
}

export default function SettingsPage() {
  const { settings: s, setSettings, setShared, resolveConfig, saveProviderProfile, applyProviderProfile, updateProviderProfile, deleteProviderProfile } = useSettings()
  const [testing, setTesting] = useState(false)
  const [testOut, setTestOut] = useState('')
  const [testErr, setTestErr] = useState('')
  const [profileId, setProfileId] = useState('')
  const [attitudeDraft, setAttitudeDraft] = useState(() => s.attitudeLevels.join('\n'))

  function saveAsProfile() {
    let domain = s.shared.baseUrl
    try {
      domain = new URL(s.shared.baseUrl).hostname
    } catch {
      // baseUrl 非合法 URL 时直接用原串
    }
    const fallback = `${s.shared.providerKind} · ${domain}`
    const name = window.prompt('预设名称', fallback)
    if (name === null) return
    setProfileId(saveProviderProfile(name || fallback))
  }

  function deleteSelectedProfile() {
    if (!profileId) return
    if (!confirm('删除该预设？此操作不可恢复。')) return
    deleteProviderProfile(profileId)
    setProfileId('')
  }

  function onChangeProvider(kind: ProviderKind) {
    if (kind === 'anthropic') {
      setShared({ providerKind: kind, baseUrl: 'https://api.anthropic.com/v1', model: 'claude-3-5-haiku-latest' })
    } else {
      setShared({ providerKind: kind, baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' })
    }
  }

  async function testConnection() {
    setTesting(true)
    setTestOut('')
    setTestErr('')
    try {
      await chat({
        config: resolveConfig('actor'),
        system: '你是一个简短的助手。',
        messages: [{ role: 'user', content: '用一句话做自我介绍。' }],
        proxyUrl: s.useProxy ? s.proxyUrl : undefined,
        onDelta: (chunk) => setTestOut((t) => t + chunk),
      })
    } catch (e: any) {
      setTestErr(e?.message ?? String(e))
    } finally {
      setTesting(false)
    }
  }

  function saveAttitudeLevels(raw = attitudeDraft) {
    const levels = raw
      .split(/\r?\n|[，,]/)
      .map((x) => x.trim())
      .filter(Boolean)
    const normalized = normalizeAttitudeLevels(levels)
    setSettings({ attitudeLevels: normalized })
    setAttitudeDraft(normalized.join('\n'))
  }

  function resetAttitudeLevels() {
    const levels = [...DEFAULT_ATTITUDE_LEVELS]
    setSettings({ attitudeLevels: levels })
    setAttitudeDraft(levels.join('\n'))
  }

  return (
    <div className="h-full overflow-y-auto px-4 pb-6 pt-2">
      <div className="space-y-4">
        <section className="card space-y-3">
          <h2 className="section-title">大模型连接</h2>

          <Field label="提供商预设" hint="保存多套连接配置，快速切换；切换会套用到下面的全局连接。">
            <div className="flex gap-2">
              <select
                className="input-field flex-1"
                value={profileId}
                onChange={(e) => {
                  const id = e.target.value
                  setProfileId(id)
                  if (id) applyProviderProfile(id)
                }}
              >
                <option value="">选择预设…</option>
                {s.providerProfiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={saveAsProfile}
                className="shrink-0 rounded-md border border-amber-300/30 bg-amber-300/15 px-3 text-xs text-amber-100 transition hover:bg-amber-300/20 active:scale-95"
              >
                存为预设
              </button>
            </div>
            {profileId && (
              <div className="mt-1.5 flex gap-3">
                <button
                  type="button"
                  onClick={() => updateProviderProfile(profileId)}
                  className="text-xs text-amber-100/70 transition hover:text-amber-100"
                >
                  用当前连接更新所选
                </button>
                <button
                  type="button"
                  onClick={deleteSelectedProfile}
                  className="text-xs text-red-300/70 transition hover:text-red-200"
                >
                  删除所选
                </button>
              </div>
            )}
          </Field>

          <Field label="服务类型">
            <select
              className="input-field"
              value={s.shared.providerKind}
              onChange={(e) => onChangeProvider(e.target.value as ProviderKind)}
            >
              <option value="openai">OpenAI 兼容（含多数国内服务/网关）</option>
              <option value="anthropic">Anthropic</option>
            </select>
          </Field>

          <Field label="Base URL">
            <input
              className="input-field"
              value={s.shared.baseUrl}
              onChange={(e) => setShared({ baseUrl: e.target.value })}
              placeholder="https://api.openai.com/v1"
            />
          </Field>

          <Field label="API Key" hint="仅保存在你自己的浏览器，不会上传到任何服务器。">
            <input
              className="input-field"
              type="password"
              value={s.shared.apiKey}
              onChange={(e) => setShared({ apiKey: e.target.value })}
              placeholder="sk-..."
            />
          </Field>

          <Field label="默认模型" hint="手动填写，或点「获取模型」从服务拉取后选择。">
            <ModelPicker
              value={s.shared.model}
              onChange={(m) => setShared({ model: m })}
              config={s.shared}
              proxyUrl={s.useProxy ? s.proxyUrl : undefined}
            />
          </Field>

          <Field label={`温度 ${s.shared.temperature.toFixed(2)}`}>
            <input
              type="range"
              min={0}
              max={2}
              step={0.05}
              className="w-full accent-amber-300"
              value={s.shared.temperature}
              onChange={(e) => setShared({ temperature: Number(e.target.value) })}
            />
          </Field>
        </section>

        <section className="card space-y-3">
          <h2 className="section-title">代理（CORS 兜底）</h2>
          <Toggle
            checked={s.useProxy}
            onChange={(v) => setSettings({ useProxy: v })}
            label="通过薄代理转发（浏览器直连被拦时启用）"
          />
          {s.useProxy && (
            <Field label="代理地址">
              <input
                className="input-field"
                value={s.proxyUrl}
                onChange={(e) => setSettings({ proxyUrl: e.target.value })}
                placeholder="https://your-domain/llm"
              />
            </Field>
          )}
        </section>

        <section className="card space-y-3">
          <h2 className="section-title">玩法与记忆</h2>
          <Toggle
            checked={s.autoAdoptUserAction}
            onChange={(v) => setSettings({ autoAdoptUserAction: v })}
            label="自动润色我的输入"
          />
          <Field label="态度等级" hint="每行一个，从最负向到最正向；会按好感度 -100~100 自动均分。">
            <textarea
              className="input-field min-h-32 resize-y"
              value={attitudeDraft}
              onChange={(e) => setAttitudeDraft(e.target.value)}
              onBlur={() => saveAttitudeLevels()}
            />
            <div className="mt-2 flex items-center justify-between gap-2 text-xs">
              <span className="text-stone-500">当前 {normalizeAttitudeLevels(s.attitudeLevels).length} 档</span>
              <button type="button" className="btn-ghost text-xs" onClick={resetAttitudeLevels}>
                恢复默认
              </button>
            </div>
          </Field>
          <Toggle
            checked={s.enablePlanner}
            onChange={(v) => setSettings({ enablePlanner: v })}
            label="剧情停滞时启用导演推进"
          />
          {s.enablePlanner && (
            <Field label="停滞触发轮数" hint="场景连续这么多轮没推进就触发导演（也作触发后冷却）">
              <input
                type="number"
                min={1}
                className="input-field"
                value={s.plannerStagnantThreshold}
                onChange={(e) => setSettings({ plannerStagnantThreshold: Number(e.target.value) })}
              />
            </Field>
          )}
          <Field
            label="记忆压缩触发轮数"
            hint="累积这么多轮 AI 回复后，自动把较早的剧情压成长期记忆事件"
          >
            <input
              type="number"
              min={5}
              className="input-field"
              value={s.memoryCompressTriggerTurns}
              onChange={(e) => setSettings({ memoryCompressTriggerTurns: Number(e.target.value) })}
            />
          </Field>
          <Field
            label={`压缩比例（${Math.round((s.memoryCompressRatio ?? 0.5) * 100)}%）`}
            hint="每次压缩前段占比上限；实际切点优先对齐故事时间断点（跨天/换时段/转场）"
          >
            <input
              type="range"
              min={0.2}
              max={0.8}
              step={0.05}
              className="w-full accent-amber-500"
              value={s.memoryCompressRatio}
              onChange={(e) => setSettings({ memoryCompressRatio: Number(e.target.value) })}
            />
          </Field>
          <Field
            label="失败自动重试次数"
            hint="每个智能体调用失败后自动重试的次数，0＝不重试"
          >
            <input
              type="number"
              min={0}
              max={5}
              className="input-field"
              value={s.retryAttempts}
              onChange={(e) => setSettings({ retryAttempts: Number(e.target.value) })}
            />
          </Field>
        </section>

        <section className="card space-y-3">
          <h2 className="section-title">连接测试</h2>
          <button onClick={testConnection} disabled={testing || !s.shared.apiKey} className="btn-primary w-full">
            {testing ? '测试中…' : '测试连接'}
          </button>
          {testOut && (
            <div className="rounded-md border border-stone-700/80 bg-stone-950/40 p-3 text-sm text-stone-200">
              {testOut}
            </div>
          )}
          {testErr && (
            <div className="rounded-md border border-red-400/30 bg-red-400/10 p-3 text-sm text-red-200">
              {testErr}
            </div>
          )}
        </section>

        <BackupSection />
        <TranscriptImport />
        <UsageSection />
      </div>
    </div>
  )
}
