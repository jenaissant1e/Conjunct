import { Bot, Eye, FileDiff, Folder, ListTodo, MessagesSquare, Monitor, Shapes, SquareTerminal, Workflow, type LucideIcon } from 'lucide-react'
import * as T from '../code/tabs'
export interface Entry { id: string; label: string; Icon: LucideIcon; keys?: string }
const all: (Entry | 'sep')[] = [
  { id: T.CHANGES, label: 'Changes', Icon: FileDiff, keys: 'Ctrl+Shift+D' }, { id: T.EYE, label: 'Eye', Icon: Eye, keys: 'Ctrl+Shift+B' }, { id: T.FILES, label: 'Files', Icon: Folder, keys: 'Ctrl+Shift+F' }, { id: T.TERMINAL, label: 'Terminal', Icon: SquareTerminal, keys: 'Ctrl+`' }, 'sep',
  { id: T.SIDE, label: 'Side chat', Icon: MessagesSquare, keys: 'Ctrl+;' }, { id: T.RUNNING, label: 'Background tasks', Icon: Workflow }, { id: T.AGENTS, label: 'Agents', Icon: Bot }, 'sep',
  { id: T.BOARD, label: 'Tasks board', Icon: ListTodo }, { id: T.PREVIEW, label: 'Preview', Icon: Monitor }, { id: T.ARTIFACTS, label: 'Artifacts', Icon: Shapes },
]
/** What the "+" menu offers. Without a project folder there is nothing for the file tools to work on. */
export function entries(files: boolean): (Entry | 'sep')[] {
  const l = all.filter(e => e === 'sep' || files || T.inChat(e.id))
  return l.filter((e, i) => e !== 'sep' || (i > 0 && i < l.length - 1 && l[i - 1] !== 'sep'))
}
export const iconOf = (id: string): LucideIcon | null => (all.find(e => e !== 'sep' && e.id === id) as Entry | undefined)?.Icon ?? null
