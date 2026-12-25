import './styles/base.css'
import './shell/shell.css'
import { createRoot } from 'react-dom/client'
import { isTauri } from '@tauri-apps/api/core'
import { turnHooks, useStore } from './lib/store'
import { ErrorBoundary } from './shell/ErrorBoundary'
import { restoreSide } from './shell/state'
import { restoreLook } from './shell/theme'
import App, { loadWork } from './App'
import { startQueue } from './chat/queue'

restoreLook()
const boot = document.getElementById('boot')
const words = document.getElementById('boot-text')

async function start() {
  if (import.meta.env.DEV && !isTauri()) (await import('./lib/mock')).install()
  void loadWork.chat().catch(() => undefined)          // first screen, fetched alongside the data
  void import('./chat/preview').then(p => { turnHooks.shown = p.previewAfter; p.watchPreviews() })
  await startQueue()                                   // before anything can be sent or restored
  await useStore.getState().init()                     // settings and lists only; the AI engines start afterwards
  await restoreSide()
  createRoot(document.getElementById('root')!, { onUncaughtError: e => console.error(e) }).render(<ErrorBoundary what="Conjunct" whole><App /></ErrorBoundary>)
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (!boot) return
    boot.classList.add('is-done'); setTimeout(() => boot.remove(), 240)
  }))
}
start().catch((e: unknown) => {
  if (!words) return
  words.textContent = `Conjunct could not start: ${e instanceof Error ? e.message : String(e)}`
  const b = document.createElement('button'); b.textContent = 'Try again'; b.onclick = () => location.reload(); words.after(b); boot?.classList.add('is-bad')
})
