import { Activity, lazy, Suspense, useEffect, useState, type ComponentType, type LazyExoticComponent } from 'react'
import { MotionConfig } from 'motion/react'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { isTauri } from '@tauri-apps/api/core'
import { events } from './lib/api'
import { useStore, type View } from './lib/store'
import { cx, Spinner, UiHost } from './ui'
import { PanelDock } from './panel/PanelDock'
import { startPanel } from './panel/state'
import { ErrorBoundary } from './shell/ErrorBoundary'
import { Palette } from './shell/Palette'
import { Sidebar } from './shell/Sidebar'
import { TitleBar, VIEW_NAME } from './shell/TitleBar'
import { Toasts } from './shell/Toasts'
import { UpdateNotice } from './shell/UpdateNotice'
import { Christmas } from './shell/Christmas'
import { Welcome } from './shell/Welcome'
import { FriendsWindow } from './friends/Friends'
import { watchFriends } from './friends/state'
import { watchCrew } from './crew/state'
import { watchPhone } from './phone/state'
import { ShareChat } from './share/ShareChat'
import { chime } from './shell/chime'
import { SettingsWindow } from './shell/SettingsWindow'
import { useShortcuts } from './shell/shortcuts'
import { isWork, useShell } from './shell/state'
import { appearanceOf, setLook } from './shell/theme'

export const loadWork = { chat: () => import('./chat/ChatView'), code: () => import('./code/CodeView') }
const ChatView = lazy(loadWork.chat), CodeView = lazy(loadWork.code)
startPanel()
// Its folder may still be missing while it is being built; the error boundary then says so instead of breaking the build.
const automations = import.meta.glob<{ default: ComponentType }>('./automations/AutomationsView.tsx')
const PAGES: Record<Exclude<View, 'home' | 'session'>, LazyExoticComponent<ComponentType>> = {
  vault: lazy(() => import('./vault/VaultView')), compare: lazy(() => import('./chat/CompareView')), artifacts: lazy(() => import('./chat/ArtifactsView')),
  browser: lazy(() => import('./tools/BrowserView')), extensions: lazy(() => import('./tools/ExtensionsView')), transfer: lazy(() => import('./tools/TransferView')), usage: lazy(() => import('./tools/UsageView')),
  agents: lazy(() => import('./agents/AgentsView')), presets: lazy(() => import('./presets/PresetsView')),
  automations: lazy(() => Object.values(automations)[0]?.() ?? Promise.reject(new Error('Automations are not part of this build yet.'))),
  connections: lazy(() => import('./shell/Connections')), rankings: lazy(() => import('./rankings/RankingsView')), board: lazy(() => import('./crew/BoardView')),
}
/** Memory overlay; the installed app does not contain it. */
const Diagnostics = import.meta.env.DEV ? lazy(() => import('./shell/Diagnostics')) : null
/** Appears only when a screen really takes a while. */
const Waiting = () => <div className="sh-waiting"><Spinner size={18} label="Opening" /></div>
/** Native web views are placed from DOM rects, so tell them once the entrance has settled. */
const settled = (e: React.AnimationEvent) => { if (e.target === e.currentTarget) window.dispatchEvent(new Event('resize')) }

function Main() {
  const view = useStore(s => s.view), space = useStore(s => s.space)
  const work = isWork(view), [seen, setSeen] = useState({ chat: false, code: false })
  if (work && !seen[space]) setSeen({ ...seen, [space]: true })
  const Page = work ? null : PAGES[view as keyof typeof PAGES]
  // Chat and Code stay alive in the background: drafts, scroll position, open files and unsaved edits survive a visit to another screen.
  return (
    <main className="sh-main"><PanelDock><div className="sh-screens">
      {(['chat', 'code'] as const).map(k => seen[k] && (
        <Activity key={k} mode={work && space === k ? 'visible' : 'hidden'}>
          <div className="sh-view" onAnimationEnd={settled}><ErrorBoundary what={k === 'chat' ? 'Chat' : 'Code'}><Suspense fallback={<Waiting />}>{k === 'chat' ? <ChatView /> : <CodeView />}</Suspense></ErrorBoundary></div>
        </Activity>
      ))}
      {Page && <div key={view} className="sh-view" onAnimationEnd={settled}><ErrorBoundary what={VIEW_NAME[view] ?? 'This screen'}><Suspense fallback={<Waiting />}><Page /></Suspense></ErrorBoundary></div>}
    </div></PanelDock></main>
  )
}

export default function App() {
  const theme = useStore(s => s.settings?.theme), motion = useStore(s => s.settings?.motion), fontSize = useStore(s => s.settings?.fontSize), appearance = useStore(s => s.settings?.appearance), brand = useStore(s => s.models.find(m => m.key === s.modelKey)?.brand)
  const open = useStore(s => s.sidebarOpen), width = useShell(s => s.sidebarWidth)
  useShortcuts()
  useEffect(watchFriends, [])
  useEffect(watchCrew, [])
  useEffect(watchPhone, [])
  useEffect(() => { if (theme && motion && fontSize) setLook({ theme, motion, fontSize, a: appearanceOf(useStore.getState().settings) }) }, [theme, motion, fontSize, appearance])
  useEffect(() => { if (brand) setLook({ brand }) }, [brand])
  useEffect(() => {
    const off = events.turn(e => {
      if (e.type !== 'end' && e.type !== 'permission' || document.hasFocus() || !useStore.getState().settings?.notifyOnDone) return
      if (e.type === 'end' && e.message.status === 'cancelled') return
      chime(); if (isTauri()) void getCurrentWindow().requestUserAttention(2).catch(() => undefined)
    })
    return () => { void off.then(f => f()) }
  }, [])
  return (
    <MotionConfig reducedMotion={motion === 'reduced' ? 'always' : 'user'}>
      {appearance?.background && <div className="sh-bg" aria-hidden style={{ backgroundImage: `url("${appearance.background}")` }} />}
      <div className="sh-app">
        <TitleBar />
        <div className={cx('sh-body', !open && 'is-wide')} style={{ '--side-w': `${width}px` } as React.CSSProperties}><Sidebar /><Main /></div>
      </div>
      <SettingsWindow /><Palette /><Christmas /><FriendsWindow /><ShareChat /><Welcome /><UpdateNotice /><Toasts /><UiHost />{Diagnostics && <Suspense><Diagnostics /></Suspense>}
    </MotionConfig>
  )
}
