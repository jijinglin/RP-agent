import { useCast } from '@/store/useCast'

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-sm text-stone-300">{label}</span>
      {children}
    </label>
  )
}

export default function CharacterPage() {
  const { cast, setCharacter, setUser } = useCast()
  return (
    <div className="h-full overflow-y-auto px-4 pb-6 pt-2">
      <div className="space-y-4">
        <section className="card space-y-3">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-md border border-stone-700 bg-stone-900 text-base font-semibold text-amber-100">
              {cast.character.name.slice(0, 1)}
            </div>
            <h2 className="text-sm font-semibold text-stone-200">AI 角色（对手戏）</h2>
          </div>
          <Field label="名字">
            <input
              className="input-field"
              value={cast.character.name}
              onChange={(e) => setCharacter({ name: e.target.value })}
            />
          </Field>
          <Field label="人设 / 性格 / 背景">
            <textarea
              className="input-field leading-relaxed"
              rows={6}
              value={cast.character.profile}
              onChange={(e) => setCharacter({ profile: e.target.value })}
            />
          </Field>
        </section>

        <section className="card space-y-3">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-md border border-stone-700 bg-stone-900 text-base font-semibold text-stone-100">
              {cast.user.name.slice(0, 1)}
            </div>
            <h2 className="text-sm font-semibold text-stone-200">我（你扮演的角色）</h2>
          </div>
          <Field label="名字">
            <input
              className="input-field"
              value={cast.user.name}
              onChange={(e) => setUser({ name: e.target.value })}
            />
          </Field>
          <Field label="设定">
            <textarea
              className="input-field leading-relaxed"
              rows={3}
              value={cast.user.profile}
              onChange={(e) => setUser({ profile: e.target.value })}
            />
          </Field>
        </section>

        <p className="px-1 text-xs text-stone-500">改动会自动保存到本机。</p>
      </div>
    </div>
  )
}
