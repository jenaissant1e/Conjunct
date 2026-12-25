import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useStore } from '../../lib/store'
import type { Capabilities, Settings } from '../../lib/types'
import { cx } from '../../ui'
import { appearanceOf } from '../theme'
import type { SettingsTab } from '../state'
const st = () => useStore.getState()
/** Shows the change at once, saves it, and puts the old value back if saving fails (the store reports why). */
export async function change(p: Partial<Settings>): Promise<boolean> {
  const before = st().settings; if (!before) return false
  const next = { ...before, ...p }; useStore.setState({ settings: next })
  await st().patchSettings(p)
  const now = st().settings
  if (now !== next) return true                     // replaced by what the core stored (or by a newer change)
  const back = Object.fromEntries(Object.keys(p).map(k => [k, before[k as keyof Settings]]))
  useStore.setState({ settings: { ...now, ...back } }); return false
}
/** For sliders: visible immediately, written once the hand rests. Writes what is on screen by then, so a change made in between is never undone. */
let timer = 0, base: Settings | null = null, moved = new Set<keyof Settings>()
export function changeSoon(p: Partial<Settings>) {
  const cur = st().settings; if (!cur) return
  base ??= cur; for (const k of Object.keys(p)) moved.add(k as keyof Settings)
  useStore.setState({ settings: { ...cur, ...p } }); clearTimeout(timer)
  timer = window.setTimeout(async () => {
    const old = base!, now = st().settings!, only = (s: Settings) => Object.fromEntries(keys.map(k => [k, s[k]])), keys = [...moved]; base = null; moved = new Set()
    if (!(await change(only(now)))) useStore.setState(s => ({ settings: { ...s.settings!, ...only(old) } }))
  }, 220)
}
export const setAppearance = (p: Partial<Settings['appearance']>, soon = false) => (soon ? changeSoon : change)({ appearance: { ...appearanceOf(st().settings), ...p } })
export const DEFAULT_CAPS: Capabilities = { webSearch: true, artifacts: true, skills: true, mcp: true, checkpoints: true, browserControl: false }
export const capsOf = (s: Settings | null): Capabilities => ({ ...DEFAULT_CAPS, ...s?.capabilities })

export function Field({ title, note, children, stack }: { title: string; note?: ReactNode; children: ReactNode; stack?: boolean }) {
  return <div className={cx('sh-set', stack && 'is-stack')} data-set={title}><div className="sh-set-text"><h3>{title}</h3>{note && <p>{note}</p>}</div><div className="sh-set-ctl">{children}</div></div>
}
/** Text that saves itself: shortly after typing stops, on blur, and when the screen closes. */
export function useAutosave(saved: string, write: (v: string) => void) {
  const [v, setV] = useState(saved), r = useRef({ v, saved, write }); r.current = { v, saved, write }
  const flush = () => { const c = r.current; if (c.v !== c.saved) c.write(c.v) }
  useEffect(() => { const t = setTimeout(flush, 700); return () => clearTimeout(t) }, [v])
  useEffect(() => flush, [])
  return { value: v, onChange: (e: { target: { value: string } }) => setV(e.target.value), onBlur: flush }
}
export const TAB_NAME: Record<SettingsTab, string> = { phone: 'Phone', profile: 'Profile', connections: 'Connections', usage: 'Usage', appearance: 'Appearance', defaults: 'Your AIs', permissions: 'Permissions', capabilities: 'Capabilities', memory: 'Memory', prompts: 'Saved prompts', plugins: 'Plugins', code: 'Code', shortcuts: 'Shortcuts', updates: 'Desktop app' }
/** Everything the settings search and the command palette can jump to: screen, exact title on it, other words people use. */
export const INDEX: [SettingsTab, string, string][] = [
  ['profile', 'Your profile', 'name username handle picture avatar photo who'], ['profile', 'Your numbers', 'lifetime tokens streak peak longest'], ['profile', 'Token activity', 'heatmap graph days'], ['profile', 'Most used AIs', 'favourite models'],
  ['appearance', 'Theme', 'dark light midnight graphite daylight'], ['appearance', 'Follow Windows', 'system dark light auto'], ['appearance', 'Accent colour', 'color highlight'], ['appearance', 'Density', 'compact comfortable spacing'], ['appearance', 'Text size', 'font zoom'], ['appearance', 'App font', 'typeface geist segoe'], ['appearance', 'Code font', 'monospace cascadia consolas'], ['appearance', 'Code size', 'font editor terminal'], ['appearance', 'Seasonal theme', 'christmas xmas snow lights festive holiday new year fireworks'], ['phone', 'Phone companion', 'mobile iphone android remote wifi qr code'], ['appearance', 'Reply style', 'claude chatgpt antigravity opencode look native font'], ['appearance', 'Suggest the best AI', 'leaderboard ranking recommend model'], ['appearance', 'AI activity', 'thinking thoughts commands output terminal opencode show hide steps'], ['appearance', 'Bar at the bottom', 'status bar branch terminal hide show'], ['appearance', 'Chat width', 'column wide narrow'], ['appearance', 'Corners', 'round sharp radius'], ['appearance', 'Depth', 'shadow flat'], ['appearance', 'Motion', 'animation reduced'], ['appearance', 'Background picture', 'wallpaper image'],
  ['defaults', 'AI for new chats', 'default model'], ['code', 'AI for new code sessions', 'default model'], ['permissions', 'Mode for new code sessions', 'access permission approve plan ask accept edits what ais may do in a project'], ['permissions', 'Rules', 'allow ask deny command file site tool permission'], ['defaults', 'Instructions for every AI', 'custom system prompt'], ['defaults', 'Sound when a reply finishes', 'notification alert'],
  ['capabilities', 'Memory', 'vault notes'], ['capabilities', 'Web search', 'internet browse'], ['capabilities', 'Artifacts', 'pages diagrams'], ['capabilities', 'Skills', 'abilities'], ['capabilities', 'MCP servers', 'tools connectors'], ['capabilities', 'Checkpoints', 'undo review changes snapshot'], ['capabilities', 'Browser control', 'web automation click'],
  ['connections', 'Connections', 'sign in account opencode antigravity claude codex chatgpt openai'], ['usage', 'Usage and limits', 'tokens weekly five hour'], ['code', 'Personal instructions', 'custom system prompt'], ['code', 'Permission mode and rules', 'access approve'], ['code', 'Code theme and font', 'editor'], ['code', 'Review and undo changes', 'checkpoints'], ['code', 'Bring in sessions from other apps', 'import transfer claude opencode antigravity'], ['code', 'Project memory', 'vault notes'],
  ['memory', 'Where notes are kept', 'vault folder'], ['plugins', 'Skills, plugins and MCP servers', 'extensions install'], ['prompts', 'Saved prompts', 'snippets templates'], ['shortcuts', 'Shortcuts', 'keyboard keys'], ['updates', 'Updates', 'version build'], ['updates', 'Your data', 'folder files backup'], ['updates', 'Rust core', 'use_rust_core engine fallback'], ['defaults', 'Replies at the same time', 'max concurrent requests queue parallel'],
]
