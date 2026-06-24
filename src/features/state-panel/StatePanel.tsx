import { useState } from 'react'
import { useWorldState } from '@/store/useWorldState'
import { usePlanner } from '@/store/usePlanner'
import { useSession } from '@/store/useSession'
import { useSettings } from '@/store/useSettings'
import { planScene } from '@/agents/orchestrator'
import { normalizeClock, PERIODS } from '@/lib/storyClock'
import { affinityToLevel, clampAffinity } from '@/lib/affinity'

const inp =
  'w-full rounded-md border border-stone-700/80 bg-stone-950/40 px-2.5 py-1.5 text-sm text-stone-100 outline-none transition focus:border-amber-400/60 focus:bg-stone-900/70'

function Row({
  label,
  value,
  onChange,
}: {
  label: string
  value: string
  onChange: (v: string) => void
}) {
  return (
    <label className="flex items-center gap-2">
      <span className="w-12 shrink-0 text-xs text-stone-400">{label}</span>
      <input className={inp} value={value} onChange={(e) => onChange(e.target.value)} />
    </label>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <div className="text-[11px] font-semibold uppercase tracking-wider text-amber-200/70">
        {title}
      </div>
      {children}
    </div>
  )
}

export default function StatePanel() {
  const { state, setEnvironment, setPose, setAppearance, setPsychology, replaceState, reset } = useWorldState()
  const attitudeLevels = useSettings((s) => s.settings.attitudeLevels)
  const directive = usePlanner((s) => s.directive)
  const busy = useSession((s) => s.busy)
  const [planning, setPlanning] = useState(false)
  async function onPlan() {
    setPlanning(true)
    try {
      await planScene()
    } finally {
      setPlanning(false)
    }
  }
  return (
    <div className="space-y-3 px-3 py-3">
      <Section title="导演">
        {directive ? (
          <div className="rounded-md border border-amber-300/20 bg-amber-300/5 px-2.5 py-2 text-xs leading-relaxed text-amber-100/80">
            {directive}
          </div>
        ) : (
          <div className="text-xs text-stone-500">暂无导演提示。剧情停滞时自动出现，也可手动推进。</div>
        )}
        <button onClick={onPlan} disabled={planning || busy} className="btn-ghost text-xs disabled:opacity-40">
          {planning ? '推进中…' : '推进剧情'}
        </button>
      </Section>
      <Section title="环境">
        <Row label="地点" value={state.environment.location} onChange={(v) => setEnvironment({ location: v })} />
        <div className="flex items-center gap-1.5">
          <span className="w-12 shrink-0 text-xs text-stone-400">时间</span>
          <span className="text-xs text-stone-500">第</span>
          <input
            type="number"
            min={1}
            className={`${inp} w-14 text-center`}
            value={state.clock.day}
            onChange={(e) =>
              replaceState({ ...state, clock: normalizeClock({ ...state.clock, day: Number(e.target.value) }) })
            }
          />
          <span className="text-xs text-stone-500">天</span>
          <select
            className={`${inp} flex-1`}
            value={state.clock.period}
            onChange={(e) =>
              replaceState({ ...state, clock: normalizeClock({ ...state.clock, period: e.target.value }) })
            }
          >
            {PERIODS.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </div>
        <Row label="天气" value={state.environment.time} onChange={(v) => setEnvironment({ time: v })} />
        <Row label="场景" value={state.environment.macroEvent} onChange={(v) => setEnvironment({ macroEvent: v })} />
        <Row label="活动" value={state.environment.activity ?? ''} onChange={(v) => setEnvironment({ activity: v })} />
      </Section>
      <Section title="姿态">
        <Row label="我" value={state.pose.userPose} onChange={(v) => setPose({ userPose: v })} />
        <Row label="对方" value={state.pose.characterPose} onChange={(v) => setPose({ characterPose: v })} />
        <Row label="接触" value={state.pose.contact} onChange={(v) => setPose({ contact: v })} />
      </Section>
      <Section title="衣着">
        <Row label="我" value={state.appearance.userClothing} onChange={(v) => setAppearance({ userClothing: v })} />
        <Row label="对方" value={state.appearance.characterClothing} onChange={(v) => setAppearance({ characterClothing: v })} />
      </Section>
      <Section title="心理">
        <Row label="情绪" value={state.psychology.emotion} onChange={(v) => setPsychology({ emotion: v })} />
        <div className="flex items-center gap-2">
          <span className="w-12 shrink-0 text-xs text-stone-400">态度</span>
          <span className="shrink-0 text-sm text-amber-100/90">
            {affinityToLevel(state.psychology.affinity, attitudeLevels)}
          </span>
          <input
            type="range"
            min={-100}
            max={100}
            value={state.psychology.affinity}
            onChange={(e) => setPsychology({ affinity: clampAffinity(Number(e.target.value)) })}
            className="flex-1 accent-amber-400"
          />
          <span className="w-9 shrink-0 text-right text-xs text-stone-500">
            {state.psychology.affinity > 0 ? '+' : ''}
            {state.psychology.affinity}
          </span>
        </div>
        <Row label="意图" value={state.psychology.intent} onChange={(v) => setPsychology({ intent: v })} />
      </Section>
      <button onClick={reset} className="btn-ghost text-xs">
        重置状态
      </button>
    </div>
  )
}
