// Pure visibility, fallback and label helpers for the composer's rules and agent controls. No React or Tauri imports.
import { inside, norm } from '../../code/tabs'
import type { OpenCodeAgent, ProjectRuleFile, ProviderId, RulesReport } from '../../lib/types'
import { SOURCE } from './models'

export function showRulesButton(p: { code: boolean; home?: boolean; root: string | null; report: RulesReport | null }): boolean {
  return Boolean(p.code && !p.home && p.root && p.report && (p.report.files.length > 0 || p.report.warnings.length > 0))
}

export function showAgentSelector(p: { code: boolean; home?: boolean; root: string | null; provider?: ProviderId }): boolean {
  return Boolean(p.code && !p.home && p.root && p.provider === 'opencode')
}

export function resolveSelectedAgent(selectedId: string | null | undefined, agents: OpenCodeAgent[]): { selected: OpenCodeAgent | null; missingId: string | null } {
  const id = selectedId?.trim()
  if (!id) return { selected: null, missingId: null }
  const selected = agents.find(a => a.id === id && !a.helper) ?? null
  return selected ? { selected, missingId: null } : { selected: null, missingId: id }
}

export function ruleStatusText(file: ProjectRuleFile, provider: ProviderId): string {
  const ai = SOURCE[provider]
  if (file.loadedByAi) return `Loaded by ${ai}`
  if (file.injectedByApp) return `Sent as project rules (${ai} skips this file)`
  return 'Not loaded by AI'
}

export function agentModelNote(agent: Pick<OpenCodeAgent, 'model'>): string | null {
  const model = agent.model?.trim()
  return model ? `Keeps your picked AI (ignores ${model})` : null
}

/** True when a filesystem event touches the open project/worktree or any known rule/agent/config file. */
export function fsTouchesRoot(e: { project: string; paths: string[] }, root: string, knownPaths: readonly string[] = []): boolean {
  if (!root) return false
  if (e.project && norm(e.project) === norm(root)) return true
  const known = new Set(knownPaths.filter(Boolean).map(norm))
  return e.paths.some(p => inside(root, p) || known.has(norm(p)))
}

/** Helpers are listed apart: another agent calls them, so they can't be picked. */
export function groupAgents(agents: OpenCodeAgent[]): { builtin: OpenCodeAgent[]; project: OpenCodeAgent[]; global: OpenCodeAgent[]; helpers: OpenCodeAgent[] } {
  const lead = agents.filter(a => !a.helper)
  return {
    builtin: lead.filter(a => a.scope === 'builtin'),
    project: lead.filter(a => a.scope === 'project'),
    global: lead.filter(a => a.scope === 'global'),
    helpers: agents.filter(a => a.helper),
  }
}

/** Every word typed must appear somewhere in the agent's name, folder or description. */
export function findAgents(agents: OpenCodeAgent[], query: string): OpenCodeAgent[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  return words.length ? agents.filter(a => { const t = `${a.name} ${a.id} ${a.description}`.toLowerCase(); return words.every(w => t.includes(w)) }) : agents
}

export function groupRules(files: ProjectRuleFile[]): { here: ProjectRuleFile[]; outside: ProjectRuleFile[] } {
  return { here: files.filter(f => !f.outside), outside: files.filter(f => f.outside) }
}

export const isWebRule = (path: string) => /^https?:\/\//i.test(path)
