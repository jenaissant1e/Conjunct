import { useEffect } from 'react'
import { useStore } from '../lib/store'
import { layersOpen } from '../ui'
import { api } from '../lib/api'
import * as T from '../code/tabs'
import { toggleTab } from '../panel/state'
import { goWork, isWork, openPalette, openSettings, useShell } from './state'
export const SHORTCUTS: [keys: string, what: string][] = [
  ['Ctrl+K', 'Search everything'], ['Ctrl+P', 'Open a file in the project'], ['Ctrl+N', 'New session'], ['Ctrl+M', 'Choose the AI'], ['Shift+Tab', 'Change the permission mode (in the Code message box)'], ['Ctrl+1', 'Go to Chat'], ['Ctrl+2', 'Go to Code'],
  ['Ctrl+B', 'Show or hide the sidebar'], ['Ctrl+Shift+D', 'Changes in the side panel (Code)'], ['Ctrl+Shift+B', 'Eye in the side panel'], ['Ctrl+Shift+F', 'Files in the side panel, ready to search (Code)'], ['Ctrl+`', 'Terminal in the side panel (Code)'], ['Ctrl+;', 'Side chat'], ['Ctrl+,', 'Settings'], ['Esc', 'Stop the reply, or close what is open'],
]
export const actions = {
  newSession: () => useStore.getState().newSession(),
  space: (s: 'chat' | 'code') => { const st = useStore.getState(); if (st.space === s) goWork(); else st.setSpace(s) },
  pickModel: () => { const s = useStore.getState(); if (!isWork(s.view)) goWork(); useStore.setState({ modelPickerOpen: !s.modelPickerOpen }) },
  sidebar: () => useStore.setState(s => ({ sidebarOpen: !s.sidebarOpen })),
  terminal: () => toggleTab(T.TERMINAL), searchProject: () => toggleTab(T.FILES), changes: () => toggleTab(T.CHANGES), eye: () => toggleTab(T.EYE), sideChat: () => toggleTab(T.SIDE),
}
export function useShortcuts() {
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.isComposing) return
      // The Settings window covers the app, so shortcuts for what is behind it wait until it closes.
      const hit = (fn: () => void, always = false) => { e.preventDefault(); e.stopPropagation(); if (!e.repeat && (always || !useShell.getState().settingsOpen)) fn() }
      if (e.key === 'Escape') {
        const s = useStore.getState(), el = e.target as HTMLElement
        if (el.closest?.('.pn-sidechat')) { if (!e.defaultPrevented && !layersOpen() && s.side && s.busy[s.side.id]) hit(() => void s.guard(() => api.turnCancel(s.side!.id))); return }
        if (e.defaultPrevented || layersOpen() || !s.session || !(s.busy[s.session.id] || (s.duo && s.busy[s.duo.id])) || !isWork(s.view) || el.closest?.('.xterm, .cm-editor')) return
        return hit(() => void s.stop())
      }
      if (!import.meta.env.DEV && (e.key === 'F5' || (e.ctrlKey && e.code === 'KeyR'))) return e.preventDefault()  // a reload would drop the open screen
      if (!e.ctrlKey || e.altKey || e.metaKey) return
      if (e.shiftKey) { const fn = ({ KeyF: actions.searchProject, KeyD: actions.changes, KeyB: actions.eye } as Record<string, () => void>)[e.code]; if (fn) hit(fn); return }
      const st = useStore.getState()
      switch (e.code) {
        case 'KeyK': return hit(() => (st.paletteOpen ? useStore.setState({ paletteOpen: false }) : openPalette('all')), true)
        case 'KeyP': if (useStore.getState().view === 'browser' || (e.target as Element | null)?.closest?.('.ey')) return; return hit(() => openPalette('files'))
        case 'KeyN': return hit(actions.newSession)
        case 'KeyM': return hit(actions.pickModel)
        case 'KeyB': return hit(actions.sidebar)
        case 'Backquote': return hit(actions.terminal)
        case 'Comma': return hit(() => openSettings(), true)
        case 'Digit1': return hit(() => actions.space('chat'))
        case 'Digit2': return hit(() => actions.space('code'))
      }
      if (e.key === '`') hit(actions.terminal); else if (e.key === ';' || e.code === 'Semicolon') hit(actions.sideChat)   // by character too: these keys move between keyboards
    }
    // The browser's own menu (Back, Reload, Print) makes no sense in an app; keep it for text.
    const menu = (e: MouseEvent) => { if (!import.meta.env.DEV && !(e.target as HTMLElement).closest('input, textarea, [contenteditable]') && !getSelection()?.toString()) e.preventDefault() }
    addEventListener('keydown', key, true); addEventListener('contextmenu', menu)
    return () => { removeEventListener('keydown', key, true); removeEventListener('contextmenu', menu) }
  }, [])
}
