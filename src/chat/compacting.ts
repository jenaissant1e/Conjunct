import { create } from 'zustand'
import type { Brand } from '../lib/types'
export interface Run { since: number; name: string; brand?: Brand }
/** Chats being compacted now. */
export const useCompacting = create<{ runs: Record<string, Run> }>(() => ({ runs: {} }))
export const dropRun = (id: string) => useCompacting.setState(s => { const { [id]: _r, ...runs } = s.runs; return { runs } })
