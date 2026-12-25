import { lazy, Suspense, useEffect } from 'react'
import { useStore } from '../lib/store'
import { Dialog, Spinner } from '../ui'
import { ErrorBoundary } from './ErrorBoundary'
import { closeSettings, useShell } from './state'
const Settings = lazy(() => import('./Settings'))
/** Settings opens over whatever you were doing and closes back to it. */
export function SettingsWindow() {
  const open = useShell(s => s.settingsOpen)
  // Something inside took you to another place (a vault note, a session): show it.
  useEffect(() => open ? useStore.subscribe((a, b) => { if (a.view !== b.view || a.space !== b.space || a.session?.id !== b.session?.id) closeSettings() }) : undefined, [open])
  return (
    <Dialog open={open} onClose={closeSettings} title="Settings" width={1040}>
      <ErrorBoundary what="Settings"><Suspense fallback={<div className="sh-waiting"><Spinner size={18} label="Opening" /></div>}><Settings /></Suspense></ErrorBoundary>
    </Dialog>
  )
}
