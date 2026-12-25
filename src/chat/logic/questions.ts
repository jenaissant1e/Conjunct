// Questions an AI asks before it goes on, from its reply to the message that answers them. Pure.
import type { Message, Part } from '../../lib/types'

export const QUESTIONS_LANG = 'vision-questions'
export interface Option { label: string; description: string; recommended: boolean }
export interface Question { header: string; question: string; multiple: boolean; options: Option[] }
const words = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '')

function option(v: unknown): Option | null {
  const o = typeof v === 'string' ? { label: v } : (v as Record<string, unknown> | null)
  const raw = words(o?.label ?? o?.name ?? o?.title, 160), hint = /\s*\(recommended\)\s*/i
  const label = raw.replace(hint, ' ').trim()
  return label ? { label, description: words(o?.description, 240), recommended: o?.recommended === true || hint.test(raw) } : null
}
/** Accepts our own form and that of the AIs' own question tools. Null when nothing can be asked with it. */
export function parseQuestions(text: string): Question[] | null {
  let j: any; try { j = JSON.parse(text) } catch { return null }
  const list: unknown[] = Array.isArray(j) ? j : Array.isArray(j?.questions) ? j.questions : j?.question ? [j] : []
  const out = list.slice(0, 6).flatMap((q: any): Question[] => {
    const question = words(q?.question ?? q?.text, 400), seen = new Set<string>()
    const options = (Array.isArray(q?.options) ? q.options : []).map(option).filter((o: Option | null): o is Option => !!o && !seen.has(o.label) && !!seen.add(o.label)).slice(0, 8)
    return question ? [{ question, header: words(q?.header, 24), multiple: !!(q?.multiple ?? q?.multiSelect ?? q?.is_multi_select), options }] : []
  })
  return out.length ? out : null
}
/** What a finished reply asks: its last block, or the question tool that could not reach the user. */
export function questionsIn(m: Pick<Message, 'role' | 'status' | 'parts'> | undefined): Question[] | null {
  if (m?.role !== 'assistant' || m.status !== 'done') return null
  const text = m.parts.flatMap((p: Part) => (p.type === 'text' ? [p.text] : [])).join('\n\n')
  let found: Question[] | null = null
  for (const b of text.matchAll(/^[ \t]*(`{3,}|~{3,})[ \t]*vision-questions[ \t]*\r?\n([\s\S]*?)\r?\n?[ \t]*\1[ \t]*$/gm)) found = parseQuestions(b[2]) ?? found
  if (found) return found
  for (const p of [...m.parts].reverse()) if (p.type === 'tool' && p.tool.status === 'failed' && /question/i.test(p.tool.title) && p.tool.input) return parseQuestions(p.tool.input)
  return null
}
export interface Answer { picked: string[]; own: string }
export const isAnswered = (a: Answer | undefined) => !!a && (a.picked.length > 0 || !!a.own.trim())
/** The message that goes back. A question left open is the AI's to decide. */
export function answerText(q: Question[], a: (Answer | undefined)[]): string {
  const one = (x: Answer | undefined) => (isAnswered(x) ? [...x!.picked, x!.own.trim()].filter(Boolean).join(', ') : 'You decide')
  if (q.length === 1) return one(a[0])
  return q.map((x, i) => `${x.header || x.question}: ${one(a[i])}`).join('\n')
}
