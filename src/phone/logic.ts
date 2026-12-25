// What a phone may see and do. Only plain data leaves here: no file contents, no keys, no paths beyond a folder's name.
import type { Message, Model, PermissionRequest, SessionMeta } from '../lib/types'
import { claudeLine } from '../chat/logic/flavor'
import { effortLabel, groupModels } from '../chat/logic/models'
import { segments } from '../chat/logic/parts'
import { questionsIn, type Question } from '../chat/logic/questions'

export type Ask = { op: 'list' } | { op: 'chat'; id: string } | { op: 'send'; id: string; text: string } | { op: 'stop' | 'models'; id: string } | { op: 'model'; id: string; key: string; effort?: string } | { op: 'allow' | 'deny'; id: string; request: string }
const str = (x: unknown, most: number): x is string => typeof x === 'string' && x.length > 0 && x.length <= most
/** Null for anything that is not exactly one of the few things a phone can ask. */
export function askIn(q: unknown): Ask | null {
  const a = q as Record<string, unknown> | null; if (!a || typeof a !== 'object') return null
  if (a.op === 'list') return { op: 'list' }
  if (!str(a.id, 100)) return null
  if (a.op === 'model') return str(a.key, 300) && (a.effort === undefined || str(a.effort, 40)) ? { op: 'model', id: a.id, key: a.key, ...(a.effort === undefined ? {} : { effort: a.effort as string }) } : null
  if (a.op === 'chat' || a.op === 'stop' || a.op === 'models') return { op: a.op, id: a.id }
  if (a.op === 'send') return str(a.text, 20_000) && a.text.trim() ? { op: 'send', id: a.id, text: a.text } : null
  return (a.op === 'allow' || a.op === 'deny') && str(a.request, 200) ? { op: a.op, id: a.id, request: a.request } : null
}
/** Without "full control" a phone can't start anything that changes files without a question on the PC. */
export function mayWrite(s: Pick<SessionMeta, 'space' | 'access'>, control: boolean): string | null {
  return control || s.space === 'chat' || s.access === 'read' || s.access === 'ask' ? null : 'This chat may change files without asking, so your phone can only read it. You can allow more in Conjunct: Settings > Phone.'
}
export interface Line { who: 'me' | 'ai'; name?: string; brand?: string; at: number; live: boolean; error?: string; parts: { t: 'text' | 'step'; v: string }[] }
const MOST = 40, LONG = 12_000
export function lineOf(m: Message): Line {
  const parts = segments(m.parts).flatMap((s): Line['parts'] => (s.type === 'text' ? [{ t: 'text', v: s.text.length > LONG ? `${s.text.slice(0, LONG)}\n\n(The rest is on your PC.)` : s.text }] : s.type === 'thinking' ? [{ t: 'step', v: 'Thought about it' }] : s.type === 'tools' ? [{ t: 'step', v: claudeLine(s.tools) }] : []))
  return { who: m.role === 'user' ? 'me' : 'ai', name: m.modelName, brand: m.brand, at: m.createdAt, live: m.status === 'streaming', error: m.error?.slice(0, 500), parts }
}
export interface Choice { key: string; name: string; brand: string; free: boolean; levels: { id: string; name: string }[]; level: string | null }
export interface Choices { now: string | null; level: string | null; groups: { name: string; models: Choice[] }[] }
/** The level in use: the one chosen if this AI has it, else its own usual one. */
export const levelOf = (m: Model | undefined, effort?: string | null): string | null => (!m?.efforts.length ? null : effort && m.efforts.includes(effort) ? effort : m.defaultEffort ?? m.efforts[0])
export function choicesOf(models: Model[], favorites: string[], now: string | null, effort?: string | null): Choices {
  return { now, level: levelOf(models.find(m => m.key === now), effort), groups: groupModels(models, favorites, '').map(g => ({ name: g.label, models: g.models.map(m => ({ key: m.key, name: m.name, brand: m.brand, free: m.free, levels: m.efforts.map(e => ({ id: e, name: effortLabel(e) })), level: levelOf(m) })) })) }
}
export interface ChatPage { id: string; title: string; ai: { name: string; brand: string; level: string } | null; brand: string; busy: boolean; lines: Line[]; questions: Question[] | null; permission: { id: string; what: string; may: boolean } | null; locked: string | null }
export function pageOf(s: SessionMeta, messages: Message[], busy: boolean, ask: PermissionRequest | undefined, control: boolean, model?: Model, effort?: string | null): ChatPage {
  const last = messages[messages.length - 1], level = levelOf(model, effort)
  return { id: s.id, title: s.title || 'New session', brand: s.brand ?? 'api', ai: model ? { name: model.name, brand: model.brand, level: level ? effortLabel(level) : '' } : null, busy, lines: messages.slice(-MOST).map(lineOf), questions: busy ? null : questionsIn(last), locked: mayWrite(s, control),
    permission: ask ? { id: ask.requestId, what: (ask.tool.title || ask.tool.input || ask.tool.kind).slice(0, 600), may: control } : null }
}
