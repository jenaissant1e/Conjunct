import { useEffect, useState } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import { ArrowRight, Check, ChevronDown, Folder, FolderOpen, GitBranch, X } from 'lucide-react'
import { api } from '../lib/api'
import { useStore } from '../lib/store'
import type { Project } from '../lib/types'
import { Button, cx, IconButton, Popover } from '../ui'
import { chooseFolder } from './folder'
import * as L from './lib'
import { guard } from './ws'
export { chooseFolder }

const forget = async (p: Project) => { if (await guard(async () => { await api.projectRemove(p.path); return true })) useStore.setState(s => ({ projects: s.projects.filter(x => x.path !== p.path) })) }

/** Folder dragged from File Explorer. `zone` limits where a drop counts, so files still go to the conversation. */
export function useFolderDrop(zone: (x: number, y: number) => boolean): boolean {
  const [over, setOver] = useState(false)
  useEffect(() => {
    if (!isTauri()) return
    let on = true, off: (() => void) | undefined
    void import('@tauri-apps/api/webview').then(async ({ getCurrentWebview }) => {
      const u = await getCurrentWebview().onDragDropEvent(({ payload: p }) => {
        if (p.type === 'leave') return setOver(false)
        const inZone = zone(p.position.x / devicePixelRatio, p.position.y / devicePixelRatio)
        if (p.type !== 'drop') return setOver(inZone)
        setOver(false); if (!inZone || !p.paths.length) return
        const path = p.paths[0], st = useStore.getState()
        if (st.project && L.inside(st.project.path, path)) return st.openFile(path)
        void guard(async () => {
          const got = await api.projectOpen(path).catch(() => null)
          if (!got) throw `${L.base(path)} is not a folder. Drop a project folder here, or drop files on the conversation.`
          await st.openProject(got.path)
        })
      })
      if (on) off = u; else u()
    })
    return () => { on = false; off?.() }
  }, [])
  return over
}

export function ProjectHome({ over }: { over: boolean }) {
  const projects = useStore(s => s.projects), open = useStore(s => s.openProject)
  return (
    <div className={cx('cd-home', over && 'is-over')}>
      <div className="cd-homebox">
        <span className="cd-homeicon"><FolderOpen size={24} /></span>
        <h1>{over ? 'Drop the folder to open it' : 'Open a project folder'}</h1>
        <p>The AI reads and edits files inside the folder you choose. You can also drag a folder onto this window.</p>
        <Button variant="primary" icon={<Folder size={15} />} onClick={() => void chooseFolder()}>Choose a folder</Button>
        {projects.length > 0 && <div className="cd-recent"><h2>Recent</h2>{projects.slice(0, 8).map(p => (
          <div key={p.path} className="cd-recentrow"><button type="button" onClick={() => void open(p.path)}><Folder size={16} /><span className="cd-two"><span className="cd-name">{p.name}</span><span className="cd-dir">{p.path}</span></span>{p.branch && <span className="cd-dir"><GitBranch size={11} /> {p.branch}</span>}<ArrowRight size={14} className="cd-go" /></button>
            <IconButton label={`Remove ${p.name} from this list (the folder stays)`} size="s" onClick={() => void forget(p)}><X size={13} /></IconButton></div>
        ))}</div>}
      </div>
    </div>
  )
}
export function ProjectSwitch({ side, compact }: { side?: 'top' | 'bottom'; compact?: boolean }) {
  const project = useStore(s => s.project)!, projects = useStore(s => s.projects), [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen} side={side} label="Projects" className="cd-projects" trigger={
      <button type="button" className={compact ? 'cd-stbtn' : 'cd-project'} title={project.path}>{compact && <Folder size={13} />}<span className="cd-name">{project.name}</span><ChevronDown size={13} /></button>}>
      <div className="cd-poplist">{projects.slice(0, 12).map(p => (
        <div key={p.path} className="cd-recentrow"><button type="button" className="ui-item" onClick={() => { setOpen(false); if (p.path !== project.path) void useStore.getState().openProject(p.path) }}><Folder size={14} /><span className="ui-item-label">{p.name}<small>{p.path}</small></span>{p.path === project.path && <Check size={14} />}</button>
          {p.path !== project.path && <IconButton label="Remove from this list (the folder stays)" size="s" onClick={() => void forget(p)}><X size={12} /></IconButton>}</div>
      ))}</div>
      <button type="button" className="ui-item cd-popfoot" onClick={() => { setOpen(false); void chooseFolder() }}><FolderOpen size={14} /><span className="ui-item-label">Choose a folder</span></button>
    </Popover>
  )
}
