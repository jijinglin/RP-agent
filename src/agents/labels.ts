import type { AgentRole } from '@/types'

export const AGENT_LABELS: Record<AgentRole, string> = {
  action: '润色',
  planner: '导演',
  recall: '记忆压缩',
  inner: '内心',
  actor: '表面',
  state: '状态',
  memory: '记忆整理',
  transition: '场景转换',
}
