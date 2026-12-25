// The "/" commands this app answers itself, and how they mix with the ones an AI's own engine reports. Pure.
import type { SlashCommand } from '../../lib/types'
export type CommandId = 'new' | 'resume' | 'model' | 'effort' | 'compact' | 'rewind' | 'diff' | 'review' | 'init' | 'memory' | 'usage' | 'context' | 'mcp' | 'skills' | 'plugin' | 'permissions' | 'export' | 'rename' | 'goal' | 'plan' | 'help' | 'attach' | 'find' | 'copy' | 'compare' | 'artifacts'
/** What must be true for a command to do something. */
export interface CommandState { code: boolean; session: boolean; messages: boolean; answered: boolean; project: boolean; efforts: boolean; checkpoints: boolean; figures: boolean }
export interface Command { id: CommandId; name: string; aliases?: string[]; text: string; hint?: string; when?: (s: CommandState) => boolean; typed?: boolean }
export const COMMANDS: Command[] = [
  { id: 'new', name: 'new', aliases: ['clear'], text: 'Start a new session. This one is kept', when: s => s.session },
  { id: 'resume', name: 'resume', text: 'Find and open an earlier session', hint: 'words to look for' },
  { id: 'model', name: 'model', text: 'Change the AI', hint: 'name' },
  { id: 'effort', name: 'effort', text: 'Change how long the AI thinks', hint: 'level', when: s => s.efforts },
  { id: 'goal', name: 'goal', text: 'Set a goal the AI keeps in mind', hint: 'goal' },
  { id: 'plan', name: 'plan', text: 'Switch to Plan: a plan first, no changes', hint: 'what to plan', when: s => s.code && s.project, typed: true },
  { id: 'compact', name: 'compact', text: 'Shrink this chat to a summary and carry on', hint: 'what to keep', when: s => s.answered },
  { id: 'rewind', name: 'rewind', aliases: ['undo', 'revert'], text: 'Go back to an earlier message', when: s => s.messages },
  { id: 'diff', name: 'diff', text: 'Review the latest changes to your files', when: s => s.code && s.checkpoints },
  { id: 'review', name: 'review', text: 'Ask the AI to check the changes', hint: 'what to look at', when: s => s.code && s.project },
  { id: 'init', name: 'init', text: 'Ask the AI to write an AGENTS.md for this project', when: s => s.code && s.project },
  { id: 'permissions', name: 'permissions', text: 'Choose the permission mode and rules', when: s => s.code },
  { id: 'context', name: 'context', aliases: ['cost'], text: 'See how much this session has used', when: s => s.figures },
  { id: 'usage', name: 'usage', text: 'See usage and plan limits' },
  { id: 'rename', name: 'rename', text: 'Rename this session', hint: 'new name', when: s => s.session },
  { id: 'export', name: 'export', text: 'Save this session as a file', when: s => s.messages },
  { id: 'copy', name: 'copy', text: 'Copy the last answer', when: s => s.answered },
  { id: 'find', name: 'find', text: 'Find words in this chat', when: s => s.messages },
  { id: 'attach', name: 'attach', text: 'Attach files' },
  { id: 'compare', name: 'compare', text: 'Ask up to three AIs the same question' },
  { id: 'artifacts', name: 'artifacts', text: 'Open pages, drawings and documents your AIs made' },
  { id: 'memory', name: 'memory', text: 'Open the vault' },
  { id: 'skills', name: 'skills', text: 'Manage skills in Extensions' },
  { id: 'plugin', name: 'plugin', text: 'Manage plugins in Extensions' },
  { id: 'mcp', name: 'mcp', text: 'Manage connected tools in Extensions' },
  { id: 'help', name: 'help', text: 'See every command', hint: 'words to look for' },
]
/** The app enforces permissions, so these always mean the app's own modes, also when an engine has a command of that name. */
export const RESERVED = ['plan', 'permissions']
const low = (s: string) => s.toLowerCase()
/** "/goal ship it" -> name + args. Paths such as /etc/hosts and text with a later slash are not commands. */
export function parseCommand(text: string): { name: string; args: string } | null {
  const m = /^\/([a-z][\w:.-]*)(?:\s+([\s\S]*))?$/i.exec(text.trim())
  return m ? { name: low(m[1]), args: (m[2] ?? '').trim() } : null
}
/** Ours that work right now, minus every name the engine or a skill already uses. A clash on one name leaves the other names. */
export function ownCommands(state: CommandState, live: Pick<SlashCommand, 'name'>[], skills: string[] = []): Command[] {
  const taken = new Set([...live.map(c => low(c.name)), ...skills.map(low)].filter(n => !RESERVED.includes(n)))
  return COMMANDS.filter(c => !c.when || c.when(state)).flatMap(c => {
    const names = [c.name, ...(c.aliases ?? [])].filter(n => !taken.has(n))
    return names.length ? [{ ...c, name: names[0], aliases: names.slice(1) }] : []
  })
}
export const findCommand = (name: string, own: Command[]) => own.find(c => c.name === low(name) || c.aliases?.includes(low(name))) ?? null
/** One entry per name; the engine sometimes repeats itself. */
export const uniqueLive = (l: SlashCommand[]) => l.filter((c, i) => !RESERVED.includes(low(c.name)) && l.findIndex(x => low(x.name) === low(c.name)) === i)
