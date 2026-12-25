import { FolderGit2, GitBranch, PanelTop, TerminalSquare } from 'lucide-react'
import { useStore } from '../lib/store'
import { MODE_ICON, useAccess } from '../chat/access'
import { setAccess } from '../chat/commands'
import { MODES, modeOf } from '../chat/logic/access'
import { cx, Menu } from '../ui'
import { BranchMenu } from './ChangesPanel'
import { toggleTab } from '../panel/state'
import * as L from './lib'
import { ProjectSwitch } from './Projects'
import { openTab, useCopy, useWs } from './ws'

export default function StatusBar() {
  const git = useWs(s => s.git), cursor = useWs(s => s.cursor), language = useWs(s => s.language), main = useWs(s => s.mainFolder), copy = useCopy()
  const terminal = useStore(s => s.terminalOpen), session = useStore(s => s.session), { access, note } = useAccess(), Mode = MODE_ICON[access]
  const n = git?.isRepo ? L.changedCount(git.files) : 0
  const about = `${session ? 'Permission mode of this session' : 'Permission mode of the next session'}: ${modeOf(access).label}. ${modeOf(access).text}${note && ` ${note}`}`
  return (
    <footer className="cd-status" aria-label="Status">
      <ProjectSwitch side="top" compact />
      {git?.isRepo && <BranchMenu side="top" trigger={<button type="button" className="cd-stbtn" title="Switch branch"><GitBranch size={13} /><span className="cd-name">{git.branch || 'No branch'}</span></button>} />}
      {git?.isRepo && <button type="button" className="cd-stbtn" onClick={() => openTab(L.CHANGES)}>{n ? `${n} changed` : 'No changes'}</button>}
      {copy && <Menu side="top" label="Which folder to show" trigger={<button type="button" className="cd-stbtn" title={main ? 'You are looking at the project folder. This session works in its own copy.' : `This session works in its own copy:\n${copy.path}`}><FolderGit2 size={13} /><span className="cd-name">{main ? 'Project folder' : "Session's own copy"}</span></button>}
        items={[{ label: "Show the session's own copy", disabled: !main, onSelect: () => useWs.setState({ mainFolder: false }) }, { label: 'Show the project folder', disabled: main, onSelect: () => useWs.setState({ mainFolder: true }) }]} />}
      <span className="cd-grow" />
      {cursor && <span className="cd-stat-text">Line {cursor.line}, column {cursor.col}{cursor.selected > 0 && ` (${cursor.selected} selected)`}</span>}
      {language && <span className="cd-stat-text cd-lang">{language}</span>}
      <Menu side="top" align="end" label="Permission mode" trigger={<button type="button" className={cx('cd-stbtn', access === 'full' && 'is-warn')} title={about}><Mode size={13} /><span>{modeOf(access).label}</span></button>}
        items={MODES.map(m => { const I = MODE_ICON[m.id]; return { label: m.label, icon: <I size={13} />, disabled: m.id === access, onSelect: () => void setAccess(m.id) } })} />
      <button type="button" className="cd-stbtn" aria-label="Preview" title="Preview a page running on this PC" onClick={() => openTab(L.PREVIEW)}><PanelTop size={13} /><span className="cd-roomy">Preview</span></button>
      <button type="button" className={cx('cd-stbtn', terminal && 'is-on')} aria-pressed={terminal} aria-label="Terminal" title="Terminal (Ctrl+`)" onClick={() => toggleTab(L.TERMINAL)}><TerminalSquare size={13} /><span className="cd-roomy">Terminal</span></button>
    </footer>
  )
}
