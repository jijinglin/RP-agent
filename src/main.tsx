import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import './index.css'
import { setUsageReporter } from '@/llm/provider'
import { useUsage } from '@/store/useUsage'
import { getActiveSessionId } from '@/storage/sessionScope'

// 用量按会话归属：后台/detached 回合带 sessionId，记到对应会话；缺省记到当前 active
setUsageReporter((u) => useUsage.getState().addFor(u.sessionId ?? getActiveSessionId(), u))

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)
