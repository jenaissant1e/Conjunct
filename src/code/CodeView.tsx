import { lazy, Suspense, useEffect } from 'react'
import { useStore } from '../lib/store'
import { Spinner } from '../ui'
import { usePanel } from '../panel/state'
import './code.css'
import * as L from './lib'
import { ProjectHome, useFolderDrop } from './Projects'
import StatusBar from './StatusBar'
import { useLook } from '../chat/work'
import { setRoot } from './tree'
import { refreshGit, saved, useRoot, useWs, watch } from './ws'

const Conversation = lazy(() => import('../chat/Conversation'))
// Folders dropped on the side panel open as a project; everything dropped on the conversation is attached to the message.
const onPanel = (x: number, y: number) => !useStore.getState().project || !!document.elementFromPoint(x, y)?.closest('.cd-files')

/** The conversation in a project. Files, changes, terminals and the rest are tabs of the side panel. */
export default function CodeView() {
  const bar = useLook(x => x.statusBar)
  const root = useRoot(), project = useStore(s => s.project), over = useFolderDrop(onPanel)
  useEffect(watch, [])
  useEffect(() => { usePanel.setState({ dropping: over && !!project }) }, [over, !project])
  useEffect(() => { void setRoot(root); useWs.setState({ git: null, gitError: null }); if (root) void refreshGit() }, [root])
  // Unsaved edits kept from the last time this folder was open come back as tabs, marked as not saved.
  useEffect(() => {
    if (!root) return
    const mine = saved<{ path: string; root: string }[]>('unsaved', []).filter(d => L.norm(d.root) === L.norm(root) && !useWs.getState().flags[L.norm(d.path)]?.dirty); if (!mine.length) return
    useStore.setState(s => ({ openFiles: [...s.openFiles, ...mine.map(d => d.path).filter(p => !s.openFiles.some(f => L.norm(f) === L.norm(p)))], activeFile: s.activeFile ?? mine[0].path }))
    void import('./docs').then(d => mine.forEach(m => void d.load(m.path)))
    useStore.getState().toast(mine.length === 1 ? `Your unsaved edits in ${L.base(mine[0].path)} are back.` : `Your unsaved edits in ${mine.length} files are back.`)
  }, [root])
  if (!project || !root) return <ProjectHome over={over} />
  return (
    <div className="cd-root">
      <section className="cd-talk" aria-label="Conversation"><Suspense fallback={<div className="cd-center cd-late"><Spinner label="Loading" /></div>}><Conversation /></Suspense></section>
      {bar && <StatusBar />}
    </div>
  )
}
