// The user's own agents: loading them, how they look, and starting a chat with one.
import { create } from 'zustand'
import { BookOpenText, Bot, Bug, Code, Compass, FlaskConical, Languages, Lightbulb, Map as MapIcon, Palette, PenLine, Rocket, Scale, Search, ShieldCheck, type LucideIcon } from 'lucide-react'
import { api } from '../lib/api'
import { useStore } from '../lib/store'
import type { Persona, Space } from '../lib/types'
import { useLocal } from '../chat/local'

export const ICONS: Record<string, LucideIcon> = { bot: Bot, map: MapIcon, search: Search, bug: Bug, pen: PenLine, book: BookOpenText, code: Code, bulb: Lightbulb, shield: ShieldCheck, flask: FlaskConical, compass: Compass, palette: Palette, rocket: Rocket, languages: Languages, scale: Scale }
export const COLORS = ['blue', 'violet', 'pink', 'red', 'amber', 'green', 'teal', 'grey']
export const blankPersona = (): Persona => ({ id: '', name: '', description: '', instructions: '', icon: 'bot', color: 'blue' })

export const usePersonas = create<{ list: Persona[] | null }>(() => ({ list: null }))
export const loadPersonas = async () => { await useStore.getState().guard(async () => usePersonas.setState({ list: await api.personasList() })) }
let asked = false
export const needPersonas = () => { if (!asked) { asked = true; void loadPersonas() } }

/** Makes `p` the agent of the open chat, of the next new one, or of the second AI. `null` goes back to none. Its AI is only taken when it is connected. */
export async function usePersonaFor(p: Persona | null, target: 'main' | 'duo' = 'main') {
  const st = useStore.getState(), ai = p?.modelKey && st.models.some(m => m.key === p.modelKey) ? p.modelKey : null
  if (target === 'duo') {
    const other = ai && ai !== st.modelKey ? ai : null
    if (st.duo) { const m = await st.guard(() => api.sessionUpdate(st.duo!.id, { persona: p?.id ?? null })); if (!m) return; useStore.setState(s => ({ duo: s.duo?.id === m.id ? { ...s.duo, persona: m.persona } : s.duo })) }
    useStore.setState({ duoPersona: p?.id ?? null })
    if (other) await useStore.getState().setDuo(other, p?.effort)
    return
  }
  const s = st.session, access = p?.access
  if (s) {
    const m = await st.guard(() => api.sessionUpdate(s.id, { persona: p?.id ?? null, ...(access && s.space === 'code' ? { access } : {}) })); if (!m) return
    const apply = <T extends { id: string }>(x: T): T => (x.id === m.id ? { ...x, persona: m.persona, access: m.access } : x)
    useStore.setState(x => ({ session: x.session && apply(x.session), sessions: x.sessions.map(apply) }))
  } else useLocal.setState({ newPersona: p?.id ?? null, ...(access && st.space === 'code' ? { newAccess: access } : {}) })
  if (ai) useStore.getState().selectModel(ai, p?.effort)
}
export async function chatWith(p: Persona, space: Space) { const st = useStore.getState(); if (st.space !== space) st.setSpace(space); st.newSession(space); await usePersonaFor(p) }
