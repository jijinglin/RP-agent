import { useEffect, useLayoutEffect, useState } from 'react'
import ChatPage from '@/features/chat/ChatPage'
import CharacterPage from '@/features/character/CharacterPage'
import SettingsPage from '@/features/settings/SettingsPage'
import MemoryView from '@/features/memory-view/MemoryView'
import AgentsPage from '@/features/agents/AgentsPage'
import SessionSwitcher from '@/features/sessions/SessionSwitcher'
import { useMemory } from '@/store/useMemory'
import { useSettings } from '@/store/useSettings'

type View = 'chat' | 'memory' | 'character' | 'agents' | 'settings'

function TabButton({
  active,
  onClick,
  icon,
  label,
}: {
  active: boolean
  onClick: () => void
  icon: string
  label: string
}) {
  return (
    <button
      onClick={onClick}
      className={`relative flex min-h-[3.25rem] flex-1 flex-col items-center justify-center gap-0.5 text-[10px] transition ${
        active ? 'text-amber-100' : 'text-stone-500 hover:text-stone-300'
      }`}
    >
      {active && (
        <span className="absolute -top-px h-px w-9 bg-amber-300/80" />
      )}
      <span className={`font-mono text-[13px] leading-none ${active ? 'text-amber-200' : ''}`}>
        {icon}
      </span>
      {label}
    </button>
  )
}

export default function App() {
  const [view, setView] = useState<View>('chat')
  const loadMemory = useMemory((s) => s.load)
  const theme = useSettings((s) => s.settings.theme)
  const setSettings = useSettings((s) => s.setSettings)

  useEffect(() => {
    void loadMemory()
  }, [loadMemory])

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme
    document.documentElement.style.colorScheme = theme
  }, [theme])

  function toggleTheme() {
    setSettings({ theme: theme === 'dark' ? 'light' : 'dark' })
  }

  return (
    <div className="app-shell mx-auto flex h-full max-w-md flex-col border-x">
      <header className="flex items-center justify-between px-4 pb-2 pt-3">
        <div>
          <div className="app-kicker text-[10px] uppercase tracking-[0.28em]">RP Agent</div>
          <SessionSwitcher onSwitched={() => setView('chat')} />
        </div>
        <button
          type="button"
          aria-label={theme === 'dark' ? '切换到明亮主题' : '切换到深色主题'}
          title={theme === 'dark' ? '切换到明亮主题' : '切换到深色主题'}
          className="theme-toggle"
          onClick={toggleTheme}
        >
          <span className={theme === 'dark' ? 'theme-toggle-option active' : 'theme-toggle-option'}>暗</span>
          <span className={theme === 'light' ? 'theme-toggle-option active' : 'theme-toggle-option'}>明</span>
        </button>
      </header>
      <main className="relative flex-1 overflow-hidden">
        <div key={view} className="h-full animate-fade-in">
          {view === 'chat' && <ChatPage />}
          {view === 'memory' && <MemoryView />}
          {view === 'character' && <CharacterPage />}
          {view === 'agents' && <AgentsPage />}
          {view === 'settings' && <SettingsPage />}
        </div>
      </main>
      <nav className="glass-strong flex">
        <TabButton active={view === 'chat'} onClick={() => setView('chat')} icon="对" label="对话" />
        <TabButton active={view === 'memory'} onClick={() => setView('memory')} icon="忆" label="记忆" />
        <TabButton
          active={view === 'character'}
          onClick={() => setView('character')}
          icon="角"
          label="角色"
        />
        <TabButton
          active={view === 'agents'}
          onClick={() => setView('agents')}
          icon="智"
          label="智能体"
        />
        <TabButton
          active={view === 'settings'}
          onClick={() => setView('settings')}
          icon="设"
          label="设置"
        />
      </nav>
    </div>
  )
}
