// Words, drafts and checks for automations. The core checks again before saving. Pure.
import type { Automation, AutomationRun, Trigger } from '../lib/types'

export const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
/** Monday first. */
export const WEEK = [1, 2, 3, 4, 5, 6, 0]
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const two = (n: number) => String(n).padStart(2, '0')
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
export const isActive = (r?: AutomationRun): r is AutomationRun => r?.status === 'running' || r?.status === 'waiting'
export const isTimed = (t: Trigger) => t.type === 'once' || t.type === 'interval' || t.type === 'weekly'

/** 24-hour clock, the same as in the reasons the core writes. */
export const hm = (t: number) => { const d = new Date(t); return `${two(d.getHours())}:${two(d.getMinutes())}` }
const midnight = (t: number) => new Date(t).setHours(0, 0, 0, 0)
export function when(t: number, now = Date.now()) {
  const d = new Date(t), days = Math.round((midnight(t) - midnight(now)) / 86_400_000)
  const day = days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : days === -1 ? 'Yesterday' : `${DAYS[d.getDay()].slice(0, 3)} ${d.getDate()} ${MONTHS[d.getMonth()]}${d.getFullYear() === new Date(now).getFullYear() ? '' : ` ${d.getFullYear()}`}`
  return `${day}, ${hm(t)}`
}
export function took(r: AutomationRun, now = Date.now()) {
  const s = Math.max(0, Math.round(((r.endedAt ?? now) - r.startedAt) / 1000))
  return s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`
}

export type Unit = 'minutes' | 'hours' | 'days'
export const UNIT: Record<Unit, number> = { minutes: 1, hours: 60, days: 1440 }
export const unitOf = (minutes: number): Unit => (minutes > 0 && minutes % 1440 === 0 ? 'days' : minutes > 0 && minutes % 60 === 0 ? 'hours' : 'minutes')
export function dayNames(days: number[]) {
  const l = WEEK.filter(d => days.includes(d)), key = l.join('')
  if (l.length === 7) return 'Every day'
  if (key === '12345') return 'Weekdays'
  if (key === '60') return 'Weekends'
  return l.length === 1 ? `Every ${DAYS[l[0]]}` : l.map(d => DAYS[d].slice(0, 3)).join(', ')
}
export function describe(t: Trigger, now = Date.now()): string {
  switch (t.type) {
    case 'once': return `Once: ${when(t.at, now)}`
    case 'interval': { const u = unitOf(t.everyMinutes), n = t.everyMinutes / UNIT[u]; return n === 1 ? `Every ${u.slice(0, -1)}` : `Every ${n} ${u}` }
    case 'weekly': return `${dayNames(t.days)} at ${t.time}`
    case 'files': return `When ${t.glob} changes`
    case 'startup': return 'When Conjunct opens'
    case 'manual': return 'Only when you press Run'
  }
}

export const STATUS: Record<AutomationRun['status'], string> = { running: 'Running', waiting: 'Needs your approval', done: 'Done', error: 'Failed', cancelled: 'Stopped', skipped: 'Skipped' }

/* ---------- the form ---------- */
/** <input type="datetime-local"> speaks local time without a zone. */
export const toField = (t: number) => { const d = new Date(t); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${hm(t)}` }
export const fromField = (s: string) => { const t = s ? new Date(s).getTime() : NaN; return Number.isFinite(t) ? t : 0 }

export const blank = (p: { project?: string; modelKey?: string | null; effort?: string | null }): Automation => ({
  id: '', name: '', prompt: '', trigger: { type: 'weekly', days: [1, 2, 3, 4, 5], time: '08:30' }, enabled: true, space: p.project ? 'code' : 'chat', project: p.project,
  modelKey: p.modelKey ?? '', effort: p.effort ?? undefined, access: 'read', worktree: true, sameSession: false, catchUp: true, maxMinutes: 15, createdAt: 0,
})
export const freshTrigger = (type: Trigger['type'], now = Date.now()): Trigger => {
  switch (type) {
    case 'once': return { type, at: Math.ceil((now + 10 * 60_000) / 3_600_000) * 3_600_000 }
    case 'interval': return { type, everyMinutes: 120 }
    case 'weekly': return { type, days: [1, 2, 3, 4, 5], time: '08:30' }
    case 'files': return { type, glob: 'src/**/*' }
    default: return { type }
  }
}
export type Field = 'name' | 'prompt' | 'project' | 'model' | 'trigger' | 'limit'
export function problems(a: Automation, now = Date.now()): Partial<Record<Field, string>> {
  const p: Partial<Record<Field, string>> = {}, t = a.trigger
  if (!a.name.trim()) p.name = 'Give it a name.'
  if (!a.prompt.trim()) p.prompt = 'Write what the AI should do.'
  if (a.space === 'code' && !a.project) p.project = 'Choose a project folder.'
  if (!a.modelKey) p.model = 'Choose an AI.'
  if (t.type === 'once' && t.at <= now && a.enabled) p.trigger = t.at ? 'That time has already passed. Pick a later one.' : 'Pick a day and time.'
  if (t.type === 'interval' && !(Number.isInteger(t.everyMinutes) && t.everyMinutes >= 5 && t.everyMinutes <= 43_200)) p.trigger = 'Use at least 5 minutes and at most 30 days.'
  if (t.type === 'weekly') { if (!t.days.length) p.trigger = 'Choose at least one day.'; else if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(t.time)) p.trigger = 'Enter a time.' }
  if (t.type === 'files') { if (a.space === 'chat') p.trigger = 'Chat can’t see files. Switch to Code, or choose another start.'; else if (!t.glob.trim()) p.trigger = 'Enter which files to watch, such as src/**/*.ts.' }
  if (!(Number.isInteger(a.maxMinutes) && a.maxMinutes >= 1 && a.maxMinutes <= 240)) p.limit = 'Use 1 to 240 minutes.'
  return p
}

/** Every example only reads, or works in a separate copy. */
export const EXAMPLES: (Pick<Automation, 'name' | 'prompt' | 'trigger' | 'space'> & Partial<Automation> & { about: string })[] = [
  { name: 'Morning overview', about: 'What is unfinished in your project, every weekday', space: 'code', access: 'read', trigger: { type: 'weekly', days: [1, 2, 3, 4, 5], time: '08:30' }, prompt: 'Look through this project and list what is unfinished: TODO and FIXME notes, half-built parts and anything that looks broken. Put the most important first, at most eight points, each with its file. End with the one thing you would do first today.' },
  { name: 'Look over my edits', about: 'A second pair of eyes, shortly after you save', space: 'code', access: 'read', sameSession: true, catchUp: false, trigger: { type: 'files', glob: 'src/**/*' }, prompt: 'I just changed files in this project. Read the parts that look most recent and tell me about real mistakes only: what breaks, when it happens and the fix. If you find none, say so in one sentence.' },
  { name: 'Weekly tidy-up', about: 'Small clean-ups in a separate copy you can merge', space: 'code', access: 'edits', worktree: true, trigger: { type: 'weekly', days: [5], time: '16:00' }, prompt: 'Find one small clean-up in this project that is clearly safe, such as unused code, a confusing name or a missing comment. Make only that change and explain it in two sentences.' },
  { name: 'Learn something new', about: 'A short daily lesson in Chat', space: 'chat', sameSession: true, trigger: { type: 'weekly', days: [0, 1, 2, 3, 4, 5, 6], time: '18:00' }, prompt: 'Teach me one useful thing about building software that I can use tomorrow. Plain language, one example, under 150 words. Pick something you have not covered in this chat.' },
]
export const example = (e: (typeof EXAMPLES)[number], base: Automation): Automation => {
  const { about: _, ...rest } = e
  return { ...base, ...rest, project: rest.space === 'code' ? base.project : undefined }
}
export const copyOf = (a: Automation): Automation => ({ ...a, id: '', name: `${a.name} (copy)`.slice(0, 80), createdAt: 0, nextRunAt: undefined, lastRun: undefined, enabled: !(a.trigger.type === 'once' && a.trigger.at <= Date.now()) })
