import type { Message } from '../lib/types'
import { textOf } from '../chat/logic/parts'

/** Things that look like passwords and keys, and addresses of people. A picture can't be taken back. */
const RISKS: [RegExp, string][] = [
  [/\b(sk|pk|rk|ghp|gho|ghu|ghs|github_pat|glpat|xox[abps]|hf|AKIA|AIza|sb_secret)[-_A-Za-z0-9]{12,}/, 'something that looks like a key'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'a private key'], [/\beyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{5,}/, 'a sign-in token'],
  [/\b(password|passwort|secret|api[_-]?key|token)\b\s*[:=]\s*["']?[^\s"']{6,}/i, 'something that looks like a password'],
  [/[\w.+-]+@[\w-]+\.[a-z]{2,}/i, 'an email address'], [/\b[A-Z]:\\Users\\[^\\\s]+/i, 'your Windows user name'],
]
export const risks = (l: Message[]): string[] => { const t = l.map(textOf).join('\n'); return RISKS.filter(([r]) => r.test(t)).map(x => x[1]) }
export type Part = 'last' | 'all'
/** Only finished messages with text. `last` is the newest answer with its question. */
export function chosen(l: Message[], part: Part): Message[] {
  const said = l.filter(m => m.status !== 'streaming' && textOf(m)); if (part === 'all') return said
  const i = said.map(m => m.role).lastIndexOf('assistant'), q = said.slice(0, Math.max(i, 0)).map(m => m.role).lastIndexOf('user')
  return i < 0 ? said.slice(-1) : q < 0 ? [said[i]] : [said[q], said[i]]
}
