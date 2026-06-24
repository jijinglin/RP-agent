import { useSettings } from '@/store/useSettings'
import { defaultPrompts } from '@/agents/prompts'
import ModelPicker from '@/features/settings/ModelPicker'
import type { AgentOverride, AgentRole } from '@/types'

const AGENTS: { role: AgentRole; label: string; icon: string; desc: string }[] = [
  { role: 'action', label: '润色 Agent', icon: '✍️', desc: '润色我方输入：角色言行或旁白叙事，不超出本意' },
  { role: 'planner', label: '导演 Agent', icon: '🎬', desc: '剧情停滞时给出场景推进的软指引（按需触发）' },
  { role: 'recall', label: '记忆压缩 Agent', icon: '📚', desc: '累积到阈值时把较早剧情批量压成长期记忆事件' },
  { role: 'inner', label: '内心 Agent', icon: '💭', desc: '生成角色此刻的内心活动，作为表面表演的依据（折叠隐藏）' },
  { role: 'actor', label: '表面 Agent', icon: '🎭', desc: '把内心活动外化为可见的神态/动作/台词（流式）' },
  { role: 'transition', label: '场景转换 Agent', icon: '🌀', desc: '判断是否切换场景，并决定转场后由谁先开口' },
  { role: 'state', label: '状态 Agent', icon: '🧭', desc: '更新环境/姿态/心理，防止穿帮' },
  { role: 'memory', label: '记忆 Agent', icon: '🧠', desc: '旧数据兼容：手动整理/合并长期记忆事件' },
]

function Labeled({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs text-stone-400">{label}</span>
      {children}
    </label>
  )
}

function PromptStatus({ prompt, customized }: { prompt?: string; customized: boolean }) {
  const count = prompt?.trim().length ?? 0
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px]">
      <span
        className={`rounded border px-1.5 py-0.5 ${
          customized
            ? 'border-amber-300/20 bg-amber-300/10 text-amber-100/70'
            : 'border-stone-700/70 bg-stone-900/50 text-stone-500'
        }`}
      >
        {customized ? '提示词：自定义已保存' : '提示词：继承默认'}
      </span>
      <span className="text-stone-500">
        {customized ? `${count} 字 · 下一次调用生效` : '输入内容后立即保存'}
      </span>
    </div>
  )
}

function AgentCard({
  role,
  label,
  icon,
  desc,
}: {
  role: AgentRole
  label: string
  icon: string
  desc: string
}) {
  const { settings, setAgentOverride, resolveConfig, applyProfileToAgent } = useSettings()
  const shared = settings.shared
  const ov = settings.perAgent[role] ?? {}
  const def = defaultPrompts[role]
  const set = (patch: Partial<AgentOverride>) => setAgentOverride(role, patch)
  const hasOverride = Object.keys(ov).length > 0
  const hasPromptOverride = Boolean(ov.prompt?.trim())

  return (
    <section className="card space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <span className="text-xl">{icon}</span>
          <div>
            <h2 className="text-sm font-semibold text-stone-100">{label}</h2>
            <p className="text-xs text-stone-500">{desc}</p>
          </div>
        </div>
        {hasOverride && (
          <span className="shrink-0 rounded border border-amber-300/20 bg-amber-300/10 px-1.5 py-0.5 text-[10px] text-amber-100/70">
            已自定义
          </span>
        )}
      </div>

      {settings.providerProfiles.length > 0 && (
        <Labeled label="应用提供商预设">
          <select
            className="input-field"
            value=""
            onChange={(e) => {
              if (e.target.value) applyProfileToAgent(role, e.target.value)
            }}
          >
            <option value="">选择预设套用到此智能体…</option>
            {settings.providerProfiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </Labeled>
      )}
      <Labeled label="服务类型">
        <select
          className="input-field"
          value={ov.providerKind ?? ''}
          onChange={(e) => {
            const v = e.target.value
            set({ providerKind: v === 'openai' || v === 'anthropic' ? v : undefined })
          }}
        >
          <option value="">
            继承全局（{shared.providerKind === 'anthropic' ? 'Anthropic' : 'OpenAI 兼容'}）
          </option>
          <option value="openai">OpenAI 兼容</option>
          <option value="anthropic">Anthropic</option>
        </select>
      </Labeled>
      <Labeled label="模型">
        <ModelPicker
          value={ov.model ?? ''}
          onChange={(m) => set({ model: m })}
          config={resolveConfig(role)}
          proxyUrl={settings.useProxy ? settings.proxyUrl : undefined}
          placeholder={shared.model || '继承全局'}
        />
      </Labeled>
      <div className="grid grid-cols-2 gap-2">
        <Labeled label="温度">
          <input
            type="number"
            min={0}
            max={2}
            step={0.05}
            className="input-field"
            value={ov.temperature ?? ''}
            placeholder={`继承 ${shared.temperature}`}
            onChange={(e) =>
              set({ temperature: e.target.value === '' ? undefined : Number(e.target.value) })
            }
          />
        </Labeled>
        <Labeled label="最大输出 Tokens">
          <input
            type="number"
            min={100}
            max={8000}
            step={100}
            className="input-field"
            value={ov.maxTokens ?? ''}
            placeholder="继承默认"
            onChange={(e) =>
              set({ maxTokens: e.target.value === '' ? undefined : Number(e.target.value) })
            }
          />
        </Labeled>
      </div>

      <Labeled label="Base URL">
        <input
          className="input-field"
          value={ov.baseUrl ?? ''}
          placeholder={shared.baseUrl || '继承全局'}
          onChange={(e) => set({ baseUrl: e.target.value })}
        />
      </Labeled>

      <Labeled label="API Key">
        <input
          type="password"
          className="input-field"
          value={ov.apiKey ?? ''}
          placeholder="继承全局"
          onChange={(e) => set({ apiKey: e.target.value })}
        />
      </Labeled>

      <Labeled label="提示词（留空＝继承默认指令）">
        <textarea
          className="input-field font-mono text-xs leading-relaxed"
          rows={6}
          value={ov.prompt ?? ''}
          placeholder="（当前继承默认指令，点下方“载入默认”可编辑）"
          onChange={(e) => set({ prompt: e.target.value })}
        />
        <PromptStatus prompt={ov.prompt} customized={hasPromptOverride} />
        <div className="mt-1.5 flex gap-3">
          <button onClick={() => set({ prompt: def })} className="text-xs text-amber-100/70 hover:text-amber-100">
            载入默认以编辑
          </button>
          {ov.prompt !== undefined && (
            <button onClick={() => set({ prompt: undefined })} className="text-xs text-stone-500 hover:text-stone-300">
              恢复继承
            </button>
          )}
        </div>
      </Labeled>

      {hasOverride && (
        <button
          onClick={() =>
            set({
              providerKind: undefined,
              model: undefined,
              temperature: undefined,
              baseUrl: undefined,
              apiKey: undefined,
              prompt: undefined,
              maxTokens: undefined,
            })
          }
          className="text-xs text-stone-500 transition hover:text-stone-300"
        >
          重置该智能体为全局默认
        </button>
      )}
    </section>
  )
}

export default function AgentsPage() {
  return (
    <div className="h-full overflow-y-auto px-4 pb-6 pt-2">
      <p className="mb-3 text-xs leading-relaxed text-stone-500">
        每个智能体可单独配置；留空的项继承「设置」里的全局连接。便于逐个调试提示词、模型与接入地址。
      </p>
      <div className="space-y-4">
        {AGENTS.map((a) => (
          <AgentCard key={a.role} role={a.role} label={a.label} icon={a.icon} desc={a.desc} />
        ))}
      </div>
    </div>
  )
}
