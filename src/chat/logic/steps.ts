// What a reply says about its own work: the to-do list it keeps and the agents it started. Pure.
import type { Helper, Message, ToolCall } from '../../lib/types'

export interface Todo { text: string; state: 'pending' | 'in_progress' | 'completed' }
const read = (t: ToolCall): any => { if (!t.input || t.input[0] !== '{') return null; try { return JSON.parse(t.input) } catch { return null } }

/** The newest to-do list in a reply, from any AI. */
export function todosIn(m: Message | undefined): Todo[] | null {
  if (m?.role !== 'assistant') return null
  for (let i = m.parts.length - 1; i >= 0; i--) {
    const p = m.parts[i]; if (p.type !== 'tool' || !p.tool.input?.includes('"todos"')) continue
    const l = read(p.tool)?.todos; if (!Array.isArray(l)) continue
    const out = l.flatMap((x: any): Todo[] => { const text = String(x?.content ?? x?.text ?? '').trim(); return text ? [{ text, state: x.status === 'completed' ? 'completed' : x.status === 'in_progress' ? 'in_progress' : 'pending' }] : [] })
    if (out.length) return out
  }
  return null
}
export const isTodo = (t: ToolCall) => !!t.input?.includes('"todos"') && Array.isArray(read(t)?.todos)

/** Agents started with a "task" tool (Claude Code, OpenCode). Swarms of Antigravity come from the core instead. */
export function helpersIn(messages: Message[]): Helper[] {
  const out: Helper[] = []
  for (const m of messages.slice(-6)) for (const p of m.parts) {
    if (p.type !== 'tool' || !p.tool.input?.includes('"prompt"')) continue
    const j = read(p.tool); if (!j || typeof j.prompt !== 'string' || !(j.subagent_type || j.description || j.agent)) continue
    const live = p.tool.status === 'running' || p.tool.status === 'pending'
    out.push({ id: `tool:${p.tool.id}`, name: String(j.description || p.tool.title).slice(0, 80), task: String(j.subagent_type ?? j.agent ?? ''), model: '', state: live && m.status === 'streaming' ? 'working' : p.tool.status === 'failed' ? 'failed' : live ? 'stopped' : 'done', step: '', updatedAt: m.createdAt })
  }
  return out
}
/** The reply of such an agent, put together from what its starter knows. */
export function toolHelperLog(messages: Message[], id: string): Message | null {
  for (const m of messages) for (const p of m.parts) if (p.type === 'tool' && `tool:${p.tool.id}` === id) {
    const j = read(p.tool), out = p.tool.output?.replace(/<\/?task_(result|metadata)[^>]*>/g, '').trim()
    return { id, role: 'assistant', createdAt: m.createdAt, status: p.tool.status === 'running' ? 'streaming' : 'done', brand: m.brand, parts: [{ type: 'text', text: `**Its job**\n\n${String(j?.prompt ?? '')}` }, ...(out ? [{ type: 'text' as const, text: `**Its answer**\n\n${out}` }] : [])] }
  }
  return null
}
export const ACTIVE = (h: Helper) => h.state === 'working' || h.state === 'waiting'
