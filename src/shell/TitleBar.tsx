import { useEffect, useState } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { ChevronLeft, ChevronRight, ArrowDownToLine, Code2, GitBranch, MessagesSquare, PanelLeft, Search } from 'lucide-react'
import { useStore, type View } from '../lib/store'
import { IconButton, Menu, Segmented, type MenuItem } from '../ui'
import { chooseFolder } from '../code/folder'
import { Mark } from '../ui/Mark'
import { ActivePreset } from '../presets/ActivePreset'
import { installUpdate, useUpdate, watchUpdates } from './update'
import { canGo, go, startTrail, useTrail } from './history'
import { actions } from './shortcuts'
import { isWork, openPalette, openSettings, useShell } from './state'
import './title.css'

export const VIEW_NAME: Partial<Record<View, string>> = { agents: 'Agents', presets: 'Prompt library', vault: 'Vault', connections: 'Connections', compare: 'Compare', usage: 'Usage', transfer: 'Transfer', artifacts: 'Artifacts', browser: 'Eye', extensions: 'Plugins', automations: 'Automations', rankings: 'AI leaderboard', board: 'Agents board' }
const win = () => (isTauri() ? getCurrentWindow() : null)
const act = (fn: 'minimize' | 'toggleMaximize' | 'close') => void useStore.getState().guard(async () => { await win()?.[fn]() })

const mainMenu = (): MenuItem[] => {
  const st = useStore.getState()
  return [
    { label: 'New chat', onSelect: () => st.newSession('chat') }, { label: 'New code session', onSelect: () => st.newSession('code') },
    { label: 'Open project folder', onSelect: () => void chooseFolder() }, 'sep',
    { label: 'Search everything', shortcut: 'Ctrl K', onSelect: () => openPalette('all') }, { label: 'Compare AIs', onSelect: () => st.setView('compare') }, { label: 'Usage and limits', onSelect: () => st.setView('usage') }, 'sep',
    { label: 'Settings', shortcut: 'Ctrl ,', onSelect: () => openSettings() }, { label: 'Close Conjunct', onSelect: () => act('close') },
  ]
}

function Title() {
  const view = useStore(s => s.view), title = useStore(s => s.session?.title), branch = useStore(s => s.session?.worktree?.branch), space = useStore(s => s.space), project = useStore(s => s.project?.name)
  const main = isWork(view) ? (view === 'session' ? title || 'New session' : '') : VIEW_NAME[view] ?? ''
  const sub = isWork(view) && space === 'code' ? project : ''
  useEffect(() => { document.title = main ? `${main} · Conjunct` : 'Conjunct' }, [main])
  return (
    <div className="sh-title" data-tauri-drag-region>
      {sub && <span className="sh-title-sub" data-tauri-drag-region>{sub}</span>}
      {sub && main && <span className="sh-title-sep" aria-hidden data-tauri-drag-region>/</span>}
      {main && <span key={main} className="sh-title-main" data-tauri-drag-region>{main}</span>}
      {view === 'session' && branch && <span className="sh-title-branch" title={`Works in its own copy, on ${branch}`}><GitBranch size={12} />{branch}</span>}
      {isWork(view) && <ActivePreset />}
    </div>
  )
}

/** Only there when a newer version is out. */
function UpdateButton() {
  const { found, state, progress } = useUpdate()
  useEffect(watchUpdates, [])
  if (!found) return null
  const text = state === 'loading' ? `${Math.round(progress * 100)}%` : 'Update'
  return <button type="button" className="sh-update" disabled={state === 'loading'} title={`Conjunct ${found.version} is out`} aria-label={state === 'loading' ? `Downloading the update, ${text}` : `Update to Conjunct ${found.version}`} onClick={() => void installUpdate()}><ArrowDownToLine size={14} aria-hidden /><span>{text}</span></button>
}

export function TitleBar() {
  const space = useStore(s => s.space), open = useStore(s => s.sidebarOpen), width = useShell(s => s.sidebarWidth), back = useTrail(t => canGo(t, 'back')), forward = useTrail(t => canGo(t, 'forward')), [max, setMax] = useState(false)
  useEffect(() => {
    const w = win(); if (!w) return
    const read = () => void w.isMaximized().then(setMax, () => undefined)
    read(); const off = w.onResized(read)
    return () => { void off.then(f => f()) }
  }, [])
  useEffect(() => {
    const off = startTrail()
    // Alt+arrows move the cursor by word in some fields and step through changes in the editor, so those keep them.
    const key = (e: KeyboardEvent) => { if (e.altKey && !e.ctrlKey && !e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !(e.target as HTMLElement).closest?.('.cm-editor, .xterm')) { e.preventDefault(); void go(e.key === 'ArrowLeft' ? 'back' : 'forward') } }
    const mouse = (e: MouseEvent) => { if (e.button === 3 || e.button === 4) { e.preventDefault(); void go(e.button === 3 ? 'back' : 'forward') } }
    addEventListener('keydown', key); addEventListener('mouseup', mouse)
    return () => { off(); removeEventListener('keydown', key); removeEventListener('mouseup', mouse) }
  }, [])
  return (
    <header className="sh-bar" data-tauri-drag-region>
      <div className="sh-topnav" style={open ? { width } : undefined} data-tauri-drag-region>
        <Menu label="Main menu" trigger={<IconButton label="Menu"><Mark size={18} /></IconButton>} items={mainMenu()} />
        <IconButton label={open ? 'Hide sidebar (Ctrl+B)' : 'Show sidebar (Ctrl+B)'} onClick={actions.sidebar}><PanelLeft size={17} /></IconButton>
        <IconButton label="Back (Alt+Left)" disabled={!back} onClick={() => void go('back')}><ChevronLeft size={18} /></IconButton>
        <IconButton label="Forward (Alt+Right)" disabled={!forward} onClick={() => void go('forward')}><ChevronRight size={18} /></IconButton>
        <span className="sh-topnav-gap" data-tauri-drag-region />
        <Segmented iconOnly label="Space" value={space} onChange={actions.space} options={[{ value: 'chat', label: 'Chat (Ctrl+1)', icon: <MessagesSquare size={16} /> }, { value: 'code', label: 'Code (Ctrl+2)', icon: <Code2 size={16} /> }]} />
      </div>
      <Title />
      <UpdateButton />
      <button type="button" className="sh-find" onClick={() => openPalette('all')} aria-label="Search everything (Ctrl+K)"><Search size={14} /><span>Search</span><kbd>Ctrl K</kbd></button>
      <div className="sh-win">
        <button type="button" aria-label="Minimise" onClick={() => act('minimize')}><svg viewBox="0 0 10 10"><path d="M0 5.5h10" /></svg></button>
        <button type="button" aria-label={max ? 'Restore' : 'Maximise'} onClick={() => act('toggleMaximize')}><svg viewBox="0 0 10 10">{max ? <path d="M2.5 2.5v-2h7v7h-2M.5 2.5h7v7h-7z" /> : <path d="M.5.5h9v9h-9z" />}</svg></button>
        <button type="button" aria-label="Close" className="is-close" onClick={() => act('close')}><svg viewBox="0 0 10 10"><path d="m0 0 10 10M10 0 0 10" /></svg></button>
      </div>
    </header>
  )
}
