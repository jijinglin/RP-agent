import { useUsage } from '@/store/useUsage'

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-md border border-stone-700/70 bg-stone-950/40 px-3 py-2">
      <div className="text-xs text-stone-500">{label}</div>
      <div className="text-lg font-semibold text-stone-100">{value.toLocaleString()}</div>
    </div>
  )
}

export default function UsageSection() {
  const { calls, promptTokens, completionTokens, reset } = useUsage()
  const total = promptTokens + completionTokens
  return (
    <section className="card space-y-3">
      <h2 className="section-title">用量统计（本机累计）</h2>
      <div className="grid grid-cols-2 gap-2">
        <Stat label="调用次数" value={calls} />
        <Stat label="总 tokens" value={total} />
        <Stat label="输入" value={promptTokens} />
        <Stat label="输出" value={completionTokens} />
      </div>
      <button onClick={reset} className="btn-ghost text-xs">
        重置统计
      </button>
      <p className="text-xs text-stone-500">
        仅本机粗略统计，供成本参考；不同模型单价不同，准确账单以服务商为准。
      </p>
    </section>
  )
}
