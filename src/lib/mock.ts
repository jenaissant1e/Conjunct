// DEV ONLY. In-memory stand-in for the Rust core so the UI runs in a plain browser (`bun run dev`, then open localhost:1430).
// main.tsx imports it only when import.meta.env.DEV is true and Tauri is absent; it is not part of the production bundle.
// Type "error" in a message to see a failed reply, "long" for a long one.
import { installMock } from './api'
import { localCore, type Files } from '../core/local'
import type * as T from './types'
let apis: T.OwnApi[] = []
let personas: T.Persona[] = [{ id: 'p1', name: 'Planner', description: 'Thinks a change through before anyone builds it', instructions: 'You plan work.', icon: 'map', color: 'blue', access: 'read' }, { id: 'p2', name: 'Reviewer', description: 'Finds real mistakes in code or text', instructions: 'You review work.', icon: 'search', color: 'amber', access: 'read' }, { id: 'p3', name: 'Teacher', description: 'Explains step by step, at your level', instructions: 'You teach.', icon: 'book', color: 'green' }]

const MARK = 'vision-mock-only'   // grep dist/ for this string: it must not be there
const now = Date.now(), MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR
const wait = (ms: number) => new Promise<void>(r => setTimeout(r, ms))
const uid = () => Math.random().toString(36).slice(2, 10)
const clone = <X>(x: X): X => structuredClone(x)
let seed = 7
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)

/* ---------- events ---------- */
const subs = new Map<string, Set<(p: any) => void>>()
const emit = (ev: string, p?: unknown) => subs.get(ev)?.forEach(f => f(clone(p)))
const listen = (ev: string, cb: (p: any) => void) => { if (!subs.has(ev)) subs.set(ev, new Set()); subs.get(ev)!.add(cb); return () => { subs.get(ev)!.delete(cb) } }
const turn = (e: T.TurnEvent) => emit('vc:turn', e)

/* ---------- providers and models ---------- */
const ROOT = 'C:\\Users\\you\\Projects', P1 = `${ROOT}\\garden-planner`, P2 = `${ROOT}\\recipe-box`
const providers: T.ProviderStatus[] = [
  { id: 'antigravity', name: 'Antigravity', state: 'connected', enabled: true, detail: 'Google AI Pro', version: '1.6.2', modelCount: 6 },
  { id: 'opencode', name: 'OpenCode', state: 'connected', enabled: true, detail: 'OpenCode Go', version: '2.6.4', modelCount: 14 },
  { id: 'claude', name: 'Claude Code', state: 'signedOut', enabled: true, detail: 'Signed out. Sign in with your Claude plan to use its models.', version: '2.1.354', modelCount: 0 },
  { id: 'codex', name: 'Codex', state: 'notInstalled', enabled: true, detail: "Needs OpenAI's free Codex program.", modelCount: 0 },
]
const mk = (provider: T.ProviderId, id: string, name: string, brand: T.Brand, company: string, efforts: string[] = [], o: Partial<T.Model> = {}): T.Model => ({ key: `${provider}:${id}`, provider, id, name, brand, company, efforts, defaultEffort: efforts[Math.floor(efforts.length / 2)], context: 256_000, free: false, vision: false, ...o })
const LMH = ['low', 'medium', 'high']
const models: T.Model[] = [
  mk('antigravity', 'gemini-4-hydrogen', 'Gemini 4 Hydrogen', 'gemini', 'Google', LMH, { context: 1_000_000, vision: true }),
  mk('antigravity', 'gemini-3.8-flash', 'Gemini 3.8 Flash', 'gemini', 'Google', LMH, { context: 1_000_000, vision: true }),
  mk('antigravity', 'claude-opus-5-5', 'Claude Opus 5.5', 'claude', 'Anthropic', LMH, { context: 200_000, vision: true }),
  mk('antigravity', 'claude-sonnet-5-5', 'Claude Sonnet 5.5', 'claude', 'Anthropic', LMH, { context: 200_000, vision: true }),
  mk('antigravity', 'gpt-oss-120b', 'GPT-OSS 120B', 'openai', 'OpenAI', LMH, { context: 131_000 }),
  mk('antigravity', 'gemini-3.5-flash-lite', 'Gemini 3.5 Flash Lite', 'gemini', 'Google', [], { vision: true }),
  mk('opencode', 'opencode-go/deepseek-v4.1-flash', 'DeepSeek V4.1 Flash', 'deepseek', 'DeepSeek', ['low', 'high', 'max']),
  mk('opencode', 'opencode-go/kimi-k3', 'Kimi K3', 'kimi', 'Moonshot AI', LMH, { vision: true }),
  mk('opencode', 'opencode-go/qwen3.8-max', 'Qwen3.8 Max', 'qwen', 'Alibaba', LMH),
  mk('opencode', 'opencode-go/glm-5.3', 'GLM 5.3', 'zai', 'Z.ai', ['high', 'max']),
  mk('opencode', 'opencode-go/minimax-m3', 'MiniMax M3', 'minimax', 'MiniMax'),
  mk('opencode', 'opencode-go/mimo-v2-pro', 'MiMo V2 Pro', 'xiaomimimo', 'Xiaomi'),
  mk('opencode', 'opencode-go/grok-code-2', 'Grok Code 2', 'grok', 'xAI', ['low', 'high']),
  mk('opencode', 'opencode-go/hunyuan-3', 'Hunyuan 3', 'hunyuan', 'Tencent'),
  mk('opencode', 'opencode-go/step-4', 'Step 4', 'stepfun', 'StepFun'),
  mk('opencode', 'opencode/big-pickle', 'Big Pickle', 'opencode', 'OpenCode', [], { free: true }),
  mk('opencode', 'opencode/nemotron-3-ultra-free', 'Nemotron 3 Ultra', 'nvidia', 'NVIDIA', [], { free: true }),
  mk('opencode', 'opencode/longcat-2-free', 'LongCat 2', 'longcat', 'Meituan', [], { free: true }),
  mk('opencode', 'opencode/llama-5-free', 'Llama 5', 'meta', 'Meta', [], { free: true }),
  mk('opencode', 'opencode-go/qwen3.8-27b', 'Qwen3.8 27B', 'qwen', 'Alibaba', LMH),
]
const enabledModels = () => models.filter(m => providers.find(p => p.id === m.provider)!.enabled)

let settings: T.Settings = {
  theme: 'midnight', motion: 'full', fontSize: 14, defaultModelChat: 'antigravity:gemini-4-hydrogen', defaultModelCode: 'opencode:opencode-go/deepseek-v4.1-flash',
  defaultAccess: 'ask', permissionRules: [
    { id: 'r1', effect: 'allow', kind: 'command', pattern: 'git status*' }, { id: 'r2', effect: 'deny', kind: 'edit', pattern: '.env*' },
    { id: 'r3', effect: 'ask', kind: 'command', pattern: 'git push*' }, { id: 'r4', effect: 'allow', kind: 'web', pattern: 'developer.mozilla.org' },
  ], favorites: ['antigravity:gemini-4-hydrogen', 'antigravity:claude-opus-5-5', 'opencode:opencode-go/kimi-k3'], disabledProviders: [], memoryEnabled: true,
  customInstructions: 'Answer in plain English. Keep it short unless I ask for detail.', prompts: [{ id: 'p1', name: 'review', text: 'Read the changes and list anything that could break, most serious first.' }, { id: 'p2', name: 'explain', text: 'Explain this file as if I had never seen it: what it does, what calls it, what to be careful with.' }],
  vaultRoot: 'C:\\Users\\you\\AppData\\Local\\Conjunct\\vaults', notifyOnDone: true, limitSwitch: 'ask', controlBrowser: 'eye', keepInTray: true, maxConcurrentRequests: 1, useRustCore: true, sidebarWidth: 264,
  appearance: { accent: 'company', followSystem: false, density: 'comfortable', uiFont: 'geist', codeFont: 'geist-mono', codeFontSize: 13, chatWidth: 'normal', corners: 'soft', depth: true, background: null, backgroundDim: 70 },
  capabilities: { webSearch: true, artifacts: true, skills: true, mcp: true, checkpoints: true, browserControl: false }, profile: { name: 'Jenaissante', handle: 'jenaissante', avatar: null },
}

/* ---------- sessions ---------- */
const tok = (o: number): T.Tokens => { const input = o * 9 + 1200, thinking = Math.round(o * .6), cached = o * 5; return { input, output: o, thinking, cached, total: input + o + thinking } }
const modelOf = (key?: string) => models.find(m => m.key === key) ?? models[0]
const userMsg = (text: string, at: number, attachments?: T.Attachment[]): T.Message => ({ id: uid(), role: 'user', createdAt: at, parts: [{ type: 'text', text }], attachments, status: 'done' })
const aiMsg = (parts: T.Part[], at: number, key: string, x: Partial<T.Message> = {}): T.Message => { const m = modelOf(key); return { id: uid(), role: 'assistant', createdAt: at, parts, modelKey: key, modelName: m.name, brand: m.brand, effort: m.defaultEffort, status: 'done', durationMs: 8400, usage: { used: 18_400, size: m.context ?? 200_000 }, tokens: tok(420), ...x } }
const OLD_TS = `export function plantingWindow(frost: Date, weeks: number) {\n  const d = new Date(frost)\n  d.setDate(d.getDate() - weeks * 7)\n  return d\n}\n`
const NEW_TS = `export interface Window { from: Date; to: Date }\n\n/** Days to start seeds indoors, counted back from the last frost. */\nexport function plantingWindow(frost: Date, weeks: number, slack = 7): Window {\n  const from = new Date(frost)\n  from.setDate(from.getDate() - weeks * 7)\n  const to = new Date(from)\n  to.setDate(to.getDate() + slack)\n  return { from, to }\n}\n`
const MD = `Start with the crops that need the longest head start and work forward.\n\n## What to sow first\n\n| Crop | Weeks before last frost | Indoors? |\n|---|---:|---|\n| Peppers | 8 to 10 | Yes |\n| Tomatoes | 6 to 8 | Yes |\n| Lettuce | 4 | Either |\n| Beans | 0 | No |\n\n1. Find your **last frost date**. Everything else is counted from it.\n2. Sow peppers first; they germinate slowly below 20 °C.\n3. Move seedlings out gradually over a week.\n\n\`\`\`ts\nconst start = plantingWindow(lastFrost, 8)\nconsole.log(start.from.toDateString())\n\`\`\`\n\n> Beans dislike being moved, so sow those straight into the ground.\n`
const sessions = new Map<string, T.Session>()
const addSession = (space: T.Space, title: string, ago: number, key: string, messages: T.Message[], x: Partial<T.SessionMeta> = {}) => {
  const id = uid(), m = modelOf(key), first = messages[0]?.parts[0]
  sessions.set(id, { id, space, title, createdAt: now - ago - HOUR, updatedAt: now - ago, pinned: false, archived: false, modelKey: key, brand: m.brand, effort: m.defaultEffort, access: 'ask', messageCount: messages.length, preview: first?.type === 'text' ? first.text : '', messages, ...x })
  return id
}
const G = 'antigravity:gemini-4-hydrogen', C = 'antigravity:claude-opus-5-5', D = 'opencode:opencode-go/deepseek-v4.1-flash', K = 'opencode:opencode-go/kimi-k3', Q = 'opencode:opencode-go/qwen3.8-max'
addSession('chat', 'When to start seeds indoors', 12 * MIN, G, [
  userMsg('When should I start seeds indoors? Last frost here is around 20 April.', now - 14 * MIN),
  aiMsg([{ type: 'thinking', text: 'The person gives a last frost date of 20 April. Counting back: peppers 8 to 10 weeks, tomatoes 6 to 8 weeks. A table will be easiest to scan.' }, { type: 'text', text: MD }, { type: 'memory', title: 'Garden basics', path: 'Garden/Garden basics.md' }], now - 13 * MIN, G),
  userMsg('And what about basil?', now - 12.5 * MIN),
  aiMsg([{ type: 'text', text: 'Six weeks before the last frost, so around **9 March**. Keep it warm: basil stalls below 15 °C and dies at the first cold night.' }], now - 12 * MIN, G, { durationMs: 2100 }),
], { pinned: true })
const pairs: [string, number, string][] = [['Rewrite the landlord email', 2 * HOUR, C], ['Lisbon in three days', 5 * HOUR, K], ['Why sourdough goes flat', 26 * HOUR, G], ['Compare two phone plans', 30 * HOUR, Q], ['Explain compound interest', 3 * DAY, D], ['Names for a small bakery', 4 * DAY, 'opencode:opencode-go/glm-5.3'], ['Fix my running form', 5 * DAY, 'antigravity:gpt-oss-120b'], ['Book list for autumn', 12 * DAY, 'opencode:opencode-go/minimax-m3'], ['Trim a CV to one page', 20 * DAY, C], ['How heat pumps work', 34 * DAY, 'opencode:opencode-go/grok-code-2'], ['A toast for a wedding', 48 * DAY, K]]
for (const [t, ago, k] of pairs) addSession('chat', t, ago, k, [userMsg(t + '. Can you help?', now - ago - MIN), aiMsg([{ type: 'text', text: 'Yes. Here is a first version to react to:\n\n- Say what you need in the first line\n- Give one reason\n- End with a date\n\nTell me which part feels wrong and I will change that part only.' }], now - ago, k)])
addSession('chat', 'Old tax questions', 60 * DAY, D, [userMsg('Old tax questions', now - 60 * DAY)], { archived: true })
const codeMain = addSession('code', 'Add a planting window', 25 * MIN, D, [
  userMsg('plantingWindow should return a range, not one day. Update the callers.', now - 30 * MIN),
  aiMsg([
    { type: 'thinking', text: 'I need to find plantingWindow and its callers before changing the return type.' },
    { type: 'tool', tool: { id: 't1', title: 'Search for plantingWindow', kind: 'search', status: 'done', input: 'plantingWindow', output: 'src/frost.ts:1\nsrc/App.tsx:24', paths: [`${P1}\\src`] } },
    { type: 'tool', tool: { id: 't2', title: 'Read src/frost.ts', kind: 'read', status: 'done', output: OLD_TS, paths: [`${P1}\\src\\frost.ts`] } },
    { type: 'tool', tool: { id: 't3', title: 'Edit src/frost.ts', kind: 'edit', status: 'done', paths: [`${P1}\\src\\frost.ts`], diff: { path: `${P1}\\src\\frost.ts`, oldText: OLD_TS, newText: NEW_TS } } },
    { type: 'tool', tool: { id: 't4', title: 'bun test', kind: 'execute', status: 'done', input: 'bun test', output: '14 pass\n0 fail\nRan 14 tests across 3 files. [212ms]', paths: [] } },
    { type: 'text', text: '`plantingWindow` now returns `{ from, to }`, with a week of slack by default. `App.tsx` was the only caller and shows both dates. All 14 tests pass.' },
  ], now - 26 * MIN, D, { durationMs: 41_000 }),
], { project: P1, goal: 'Show planting ranges everywhere' })
addSession('code', 'Print layout for the calendar', 4 * HOUR, C, [userMsg('Make the calendar print on one page', now - 4 * HOUR), aiMsg([{ type: 'text', text: 'Done. The print view now scales to one landscape page.' }], now - 4 * HOUR, C)], { project: P1, worktree: { path: 'C:\\Users\\you\\AppData\\Local\\Conjunct\\worktrees\\garden-planner-a1b2', branch: 'vision/a1b2', base: 'main' } })
const swarm = addSession('code', 'Kestrel landing page', 3 * MIN, 'antigravity:gemini-4-hydrogen', [userMsg('/swarm build a landing page for Kestrel, my trace viewer', now - 4 * MIN), aiMsg([
  { type: 'thinking', text: 'Three builders, one checker. Before they start I need the look and the stack.' },
  { type: 'text', text: 'Four agents are ready. Before they build the page, three quick choices:\n\n```vision-questions\n' + JSON.stringify({ questions: [
    { header: 'Website', question: 'What kind of website should the swarm build?', options: [{ label: 'Product landing page', description: 'One page that explains and sells Kestrel', recommended: true }, { label: 'Portfolio', description: 'Shows several projects' }, { label: 'Documentation', description: 'Guides and a reference' }] },
    { header: 'Stack', question: 'Which stack should it use?', options: [{ label: 'HTML, CSS and JavaScript', description: 'Opens without a build step', recommended: true }, { label: 'Vite and React', description: 'Better if it will grow into an app' }] },
    { header: 'Look', question: 'Which looks do you like?', multiple: true, options: [{ label: 'Dark and technical' }, { label: 'Light and minimal' }, { label: 'Colourful with motion' }] },
  ] }) + '\n```' },
], now - 3 * MIN, 'antigravity:gemini-4-hydrogen')], { project: P2, access: 'full' })
const helpers: T.Helper[] = [
  { id: 'agent-architect', name: 'architect', task: 'Writes the HTML structure and drawings', model: 'gemini-4-hydrogen-high', state: 'done', step: '', updatedAt: now - 2 * MIN },
  { id: 'agent-stylist', name: 'stylist', task: 'Writes the colours, layout and components', model: 'gemini-4-hydrogen-high', state: 'working', step: 'Writes tokens.css', updatedAt: now },
  { id: 'agent-interactivity', name: 'interactivity', task: 'Tabs, price switch and form', model: 'gemini-4-hydrogen-high', state: 'working', step: 'Runs node --check main.js', updatedAt: now },
  { id: 'agent-verifier', name: 'verifier', task: 'Checks the finished page on desktop and phone', model: 'gemini-4-hydrogen-high', state: 'waiting', step: '', updatedAt: now - MIN },
]
const helperParts: T.Part[] = [
  { type: 'thinking', text: 'The architect has fixed the class names, so I can start with the colours and spacing.' },
  { type: 'tool', tool: { id: 'h1', title: 'index.html', kind: 'read', status: 'done', paths: [`${P2}\\index.html`] } },
  { type: 'text', text: 'Dark background, one green accent, 8 px spacing.' },
  { type: 'tool', tool: { id: 'h2', title: 'tokens.css', kind: 'edit', status: 'done', paths: [`${P2}\\styles\\tokens.css`], diff: { path: `${P2}\\styles\\tokens.css`, oldText: null, newText: ':root {\n  --bg: #0c1110;\n  --ink: #e8efe9;\n  --accent: #3ecf8e;\n}\n' } } },
  { type: 'tool', tool: { id: 'h3', title: 'bunx stylelint styles', kind: 'execute', status: 'running', input: 'bunx stylelint styles', paths: [] } },
]
addSession('code', 'Import recipes from a photo', 28 * HOUR, K, [userMsg('Import recipes from a photo', now - 28 * HOUR), aiMsg([], now - 28 * HOUR, K, { status: 'error', error: 'OpenCode stopped answering. Send the message again.' })], { project: P2, access: 'full' })
addSession('code', 'Speed up the search box', 6 * DAY, Q, [userMsg('Speed up the search box', now - 6 * DAY), aiMsg([{ type: 'text', text: 'Search now waits 80 ms after the last key.' }], now - 6 * DAY, Q)], { project: P2 })
const meta = ({ messages, ...m }: T.Session): T.SessionMeta => ({ ...m, messageCount: messages.length })
const need = (id: string) => { const s = sessions.get(id); if (!s) throw 'That session no longer exists.'; return s }

/* ---------- files ---------- */
const files: Record<string, string> = {
  [`${P1}\\README.md`]: '# Garden planner\n\nWorks out when to sow each crop from your last frost date.\n\n```sh\nbun install\nbun run dev\n```\n',
  [`${P1}\\package.json`]: '{\n  "name": "garden-planner",\n  "version": "0.4.0",\n  "scripts": { "dev": "vite", "test": "bun test" }\n}\n',
  [`${P1}\\index.html`]: '<!doctype html>\n<html lang="en">\n  <body><div id="root"></div></body>\n</html>\n',
  [`${P1}\\src\\frost.ts`]: NEW_TS,
  [`${P1}\\src\\App.tsx`]: `import { useState } from 'react'\nimport { plantingWindow } from './frost'\nimport { crops } from './crops'\n\nexport default function App() {\n  const [frost, setFrost] = useState('2027-04-20')\n  return (\n    <main>\n      <label>Last frost <input type="date" value={frost} onChange={e => setFrost(e.target.value)} /></label>\n      <ul>\n        {crops.map(c => {\n          const w = plantingWindow(new Date(frost), c.weeks)\n          return <li key={c.name}>{c.name}: {w.from.toDateString()} to {w.to.toDateString()}</li>\n        })}\n      </ul>\n    </main>\n  )\n}\n`,
  [`${P1}\\src\\crops.ts`]: `export const crops = [\n  { name: 'Peppers', weeks: 9 },\n  { name: 'Tomatoes', weeks: 7 },\n  { name: 'Basil', weeks: 6 },\n]\n`,
  [`${P1}\\src\\styles.css`]: 'main { max-width: 60ch; margin: 4rem auto; }\nli { padding: .5rem 0; }\n',
  [`${P1}\\src\\components\\Calendar.tsx`]: 'export function Calendar() {\n  return <table className="calendar" />\n}\n',
  [`${P1}\\tests\\frost.test.ts`]: `import { expect, test } from 'bun:test'\nimport { plantingWindow } from '../src/frost'\n\ntest('counts back from the frost', () => {\n  expect(plantingWindow(new Date('2027-04-20'), 1).from.getDate()).toBe(13)\n})\n`,
  [`${P1}\\AGENTS.md`]: '# Garden planner\n\nKeep frost dates in ISO `YYYY-MM-DD` format and run `bun test` after changing `src/frost.ts`.\n',
  [`${P1}\\GEMINI.md`]: '# Antigravity notes\n\nUse `Date` helpers from `src/frost.ts` and keep crop lists sorted by sowing lead.\n',
  [`${P1}\\.opencode\\agents\\gardener.md`]: '---\nname: Crop checker\ndescription: Checks frost dates, sowing tables, and crop tests.\n---\n\nVerify every crop window against `tests/frost.test.ts`.\n',
  [`${P1}\\.opencode\\agents\\reviewer.md`]: '---\nname: Careful reviewer\ndescription: Reviews changes for regressions before you commit.\nmodel: anthropic/claude-sonnet-4-5\n---\n\nList mistakes by severity with file and line.\n',
  [`${P2}\\README.md`]: '# Recipe box\n', [`${P2}\\src\\main.py`]: 'def main() -> None:\n    print("recipes")\n\n\nif __name__ == "__main__":\n    main()\n',
  [`${P2}\\CLAUDE.md`]: '# Recipe box\n\nKeep ingredient quantities in metric units.\n',
  [`${P2}\\opencode.json`]: '{\n  "agent": {\n    "chef": { "description": "Checks recipe scaling", },\n  }\n}\n',
}
const dirs = new Set<string>(); const parent = (p: string) => p.slice(0, p.lastIndexOf('\\'))
const addDirs = (p: string) => { for (let d = parent(p); d.length > ROOT.length; d = parent(d)) dirs.add(d) }
Object.keys(files).forEach(addDirs); dirs.add(`${P1}\\node_modules`)
const mtimes: Record<string, number> = {}
const extra = Array.from({ length: 19_900 }, (_, i) => `packages/${['core', 'web', 'api', 'docs'][i % 4]}/src/${['view', 'model', 'util', 'hook', 'test'][i % 5]}/${['calendar', 'crop', 'frost', 'user', 'search', 'print'][i % 6]}-${i}.ts`)
const BIG = location.search.includes('big')   // localhost:1430/?big : 20,000 files in quick open

const git: Record<string, T.GitStatus> = {
  [P1]: { isRepo: true, branch: 'main', ahead: 1, behind: 0, files: ([['src\\frost.ts', 'modified', 9, 4, false], ['src\\App.tsx', 'modified', 3, 2, true], ['src\\components\\Calendar.tsx', 'untracked', 3, 0, false], ['src\\old-calendar.tsx', 'deleted', 0, 41, false]] as const).map(([rel, status, added, removed, staged]) => ({ path: `${P1}\\${rel}`, rel: rel.replaceAll('\\', '/'), status, staged, added, removed })) },
  [P2]: { isRepo: false, branch: '', ahead: 0, behind: 0, files: [] },
}
const gitOf = (p: string) => (git[p] ??= { isRepo: true, branch: 'vision/a1b2', ahead: 0, behind: 0, files: [] })
const branches = ['main', 'print-layout', 'vision/a1b2']
const commits: T.GitCommit[] = ['Show both dates in the list', 'Add basil', 'Count weeks back from the frost', 'Calendar skeleton', 'First version'].map((subject, i) => ({ hash: `${uid()}${uid()}${uid()}`, short: uid().slice(0, 7), subject, author: 'Sam Rivera', time: now - (i + 1) * 19 * HOUR }))
const projects: T.Project[] = [{ path: P1, name: 'garden-planner', lastOpened: now - HOUR, branch: 'main' }, { path: P2, name: 'recipe-box', lastOpened: now - DAY }]

/* ---------- vault: about 40 linked notes ---------- */
const NOTES: [string, string[], string[]][] = [
  ['Garden/Garden basics', ['Last frost date', 'Seed starting', 'Soil'], ['garden']], ['Garden/Last frost date', ['Planting window', 'Weather sources'], ['garden', 'dates']], ['Garden/Seed starting', ['Peppers', 'Tomatoes', 'Basil', 'Grow lights'], ['garden']],
  ['Garden/Peppers', ['Seed starting', 'Hardening off'], ['crop']], ['Garden/Tomatoes', ['Hardening off', 'Pruning'], ['crop']], ['Garden/Basil', ['Tomatoes'], ['crop']], ['Garden/Beans', ['Soil'], ['crop']], ['Garden/Soil', ['Compost'], ['garden']], ['Garden/Compost', [], ['garden']], ['Garden/Hardening off', ['Last frost date'], ['garden']], ['Garden/Grow lights', [], ['kit']], ['Garden/Pruning', [], ['garden']],
  ['Decisions/Use a date range', ['Planting window', 'App structure'], ['decision']], ['Decisions/Keep data on this PC', ['App structure', 'Backups'], ['decision']], ['Decisions/No accounts', ['Keep data on this PC'], ['decision']], ['Decisions/Vite over Next', ['App structure'], ['decision']], ['Decisions/Print on one page', ['Calendar view'], ['decision']],
  ['Code/App structure', ['Planting window', 'Calendar view', 'Crop list'], ['code']], ['Code/Planting window', ['Last frost date', 'Tests'], ['code']], ['Code/Calendar view', ['Print styles', 'Crop list'], ['code']], ['Code/Crop list', ['Peppers', 'Tomatoes', 'Basil', 'Beans'], ['code']], ['Code/Tests', [], ['code']], ['Code/Print styles', ['Print on one page'], ['code']], ['Code/Weather sources', ['Ideas'], ['code']], ['Code/Backups', [], ['code']], ['Code/Known bugs', ['Calendar view', 'Leap years'], ['bug']], ['Code/Leap years', ['Planting window'], ['bug']],
  ['People/Neighbours', ['Seed swap'], ['people']], ['People/Seed swap', ['Peppers', 'Beans'], ['people']], ['People/Allotment rules', [], ['people']],
  ['Journal/2026-12-18', ['Use a date range', 'Known bugs'], ['journal']], ['Journal/2026-12-19', ['Calendar view'], ['journal']], ['Journal/2026-12-20', ['Print styles', 'Ideas'], ['journal']], ['Journal/2026-12-21', ['Planting window', 'Tests'], ['journal']],
  ['Ideas', ['Phone reminders', 'Weather sources', 'Seed swap'], ['idea']], ['Ideas/Moon calendar', ['Ideas'], ['idea']], ['Ideas/Watering log', ['Soil', 'Ideas'], ['idea']], ['Ideas/Share a plan', ['Neighbours', 'Ideas', 'No accounts'], ['idea']], ['Reading/Books', ['Soil', 'Compost'], ['reading']], ['Reading/Websites', ['Weather sources'], ['reading']],
]
type N = { id: string; text: string; tags: string[]; pinned: boolean; mtime: number; author: 'you' | 'ai' }
const title = (id: string) => id.split('/').pop()!.replace(/\.md$/, '')
const makeVault = (l: typeof NOTES): N[] => l.map(([p, links, tags], i) => ({ id: `${p}.md`, tags, pinned: i === 0, mtime: now - i * 7 * HOUR, author: i % 3 === 1 ? 'ai' : 'you', text: `# ${title(p)}\n\n${links.length ? `Related: ${links.map(l => `[[${l}]]`).join(', ')}.` : 'Nothing linked yet.'}\n\nWhat we know so far about ${title(p).toLowerCase()}. Keep this short and current.\n\n- [x] Write it down\n- [ ] Check it again next season\n\n${tags.map(t => `#${t}`).join(' ')}\n` }))
const vaults: Record<string, N[]> = { [P1]: makeVault(NOTES), [P2]: [], '': makeVault(NOTES.slice(27, 34)) }
const vault = (p: string) => (vaults[p] ??= [])
const linksOf = (t: string) => [...t.matchAll(/\[\[([^\]|#]+)[^\]]*\]\]/g)].map(m => m[1].trim())
const tagsOf = (t: string) => [...new Set([...t.matchAll(/(?:^|\s)#([\p{L}][\p{L}\d_/-]*)/gu)].map(m => m[1]))]
const noteMeta = (n: N): T.NoteMeta => ({ id: n.id, title: title(n.id), folder: n.id.includes('/') ? n.id.slice(0, n.id.lastIndexOf('/')) : '', tags: tagsOf(n.text), links: linksOf(n.text), pinned: n.pinned, mtime: n.mtime, author: n.author, excerpt: n.text.replace(/^#.*\n+/, '').replace(/[[\]]/g, '').slice(0, 140) })
const findNote = (p: string, id: string) => { const n = vault(p).find(x => x.id === id); if (!n) throw 'That note no longer exists.'; return n }
const tasks: Record<string, T.Task[]> = { [P1]: [{ id: 'a', text: 'Show both dates in the calendar', status: 'doing', createdAt: now - DAY }, { id: 'b', text: 'Check leap years', status: 'todo', createdAt: now - 2 * DAY }, { id: 'c', text: 'Add basil', status: 'done', createdAt: now - 3 * DAY }] }

/* ---------- usage ---------- */
const row = (turns: number): T.UsageRow => { const t = tok(turns * 610); return { ...t, turns, avgMs: turns ? 6200 + Math.round(rnd() * 5000) : 0 } }
const local = (t: number) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
const history = Array.from({ length: 366 }, (_, i) => { const back = 365 - i, wd = new Date(now - back * DAY).getDay(), quiet = back > 8 && rnd() < (wd % 6 ? .22 : .55); return { ...row(quiet ? 0 : 1 + Math.floor(rnd() * rnd() * 46)), date: local(now - back * DAY), topModel: quiet ? undefined : models[Math.floor(rnd() * 8)].name } })
const sum = (l: T.UsageRow[]): T.UsageRow => { const r = { input: 0, output: 0, thinking: 0, cached: 0, total: 0, turns: 0, avgMs: 0 }; let ms = 0; for (const x of l) { r.input += x.input; r.output += x.output; r.thinking += x.thinking; r.cached += x.cached; r.total += x.total; r.turns += x.turns; ms += x.avgMs * x.turns } r.avgMs = r.turns ? Math.round(ms / r.turns) : 0; return r }
const share = (r: T.UsageRow, f: number): T.UsageRow => ({ input: Math.round(r.input * f), output: Math.round(r.output * f), thinking: Math.round(r.thinking * f), cached: Math.round(r.cached * f), total: Math.round(r.total * f), turns: Math.round(r.turns * f), avgMs: Math.round(r.avgMs * (.7 + f)) })
const stats = (days: number): T.UsageStats => {
  const d = history.slice(-Math.min(days, history.length)), total = sum(d), w = [.31, .22, .15, .11, .08, .06, .04, .03]
  let streak = 0, best = 0, run = 0
  for (const x of history) { run = x.turns ? run + 1 : 0; best = Math.max(best, run) } streak = run
  return { longestMs: 14 * 60_000 + 20_000, days: d, total, today: sum(history.slice(-1)), byModel: w.map((f, i) => ({ ...share(total, f), modelKey: models[[0, 6, 2, 7, 8, 4, 9, 12][i]].key, name: models[[0, 6, 2, 7, 8, 4, 9, 12][i]].name, brand: models[[0, 6, 2, 7, 8, 4, 9, 12][i]].brand, provider: models[[0, 6, 2, 7, 8, 4, 9, 12][i]].provider })), byProvider: [{ ...share(total, .54), provider: 'antigravity' }, { ...share(total, .46), provider: 'opencode' }], bySpace: [{ ...share(total, .38), space: 'chat' }, { ...share(total, .62), space: 'code' }], totalSessions: sessions.size, streak, longestStreak: best }
}
const quota: T.Quota[] = [
  { provider: 'antigravity', group: 'Gemini models', window: '5h', label: '5-hour limit', usedPercent: 34, resetsAt: now + 2.4 * HOUR }, { provider: 'antigravity', group: 'Gemini models', window: 'week', label: 'Weekly limit', usedPercent: 58, resetsAt: now + 3.2 * DAY },
  { provider: 'antigravity', group: 'Claude and GPT models', window: '5h', label: '5-hour limit', usedPercent: 91, resetsAt: now + 48 * MIN }, { provider: 'antigravity', group: 'Claude and GPT models', window: 'week', label: 'Weekly limit', usedPercent: 76, resetsAt: now + 3.2 * DAY },
  { provider: 'claude', group: 'Claude', window: '5h', label: '5-hour limit', usedPercent: 12, resetsAt: now + 4.1 * HOUR }, { provider: 'claude', group: 'Claude', window: 'week', label: 'Weekly limit', usedPercent: 41, resetsAt: now + 5 * DAY },
]

/* ---------- artifacts, skills, plugins, MCP, transfer ---------- */
const HTML = `<!doctype html><html><head><title>Frost countdown</title><style>body{font:16px system-ui;display:grid;place-items:center;height:100vh;margin:0;background:#10231a;color:#e7f3ea}b{font-size:72px;display:block}</style></head><body><div><b id="n"></b>days until the last frost</div><script>n.textContent=Math.max(0,Math.ceil((new Date("2027-04-20")-Date.now())/864e5))</script></body></html>`
const someSession = [...sessions.keys()][0]
const art = (t: string, kind: T.Artifact['kind'], content: string, ago: number, brand: T.Brand, x: Partial<T.Artifact> = {}): T.Artifact => ({ id: uid(), sessionId: someSession, messageId: need(someSession).messages[1].id, title: t, kind, content, version: 1, createdAt: now - ago, updatedAt: now - ago, brand, pinned: false, ...x })
let artifacts: T.Artifact[] = [
  art('Frost countdown', 'html', HTML, HOUR, 'gemini', { pinned: true, version: 2 }), art('Sowing flow', 'mermaid', 'graph TD\n  A[Last frost date] --> B{Needs warmth?}\n  B -->|Yes| C[Start indoors]\n  B -->|No| D[Sow outside]\n  C --> E[Harden off]\n  E --> D', 5 * HOUR, 'claude'),
  art('Leaf mark', 'svg', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><path d="M50 90C20 70 15 30 50 10c35 20 30 60 0 80z" fill="#4fae72"/><path d="M50 88V30" stroke="#1d5a36" stroke-width="3"/></svg>', DAY, 'kimi'),
  art('Season plan', 'markdown', MD, 2 * DAY, 'deepseek'), art('plantingWindow', 'code', NEW_TS, 3 * DAY, 'qwen', { language: 'ts' }),
]
let skills: T.Skill[] = [
  { id: 'sk1', name: 'write-release-notes', command: 'write-release-notes', description: 'Turns a list of changes into release notes people can read.', source: 'yours', path: 'C:\\Users\\you\\skills\\write-release-notes\\SKILL.md', enabled: true }, { id: 'sk2', name: 'check-accessibility', command: 'check-accessibility', description: 'Checks a page for contrast, labels and keyboard use.', source: 'project', path: `${P1}\\.claude\\skills\\check-accessibility\\SKILL.md`, enabled: true },
  { id: 'sk3', name: 'brand-voice', command: 'brand-voice', description: 'Keeps writing in the house style.', source: 'plugin', path: 'C:\\plugins\\writer\\skills\\brand-voice\\SKILL.md', enabled: false, plugin: 'writer' }, { id: 'sk4', name: 'pdf', command: 'pdf', description: 'Reads, fills and combines PDF files.', source: 'claude', path: 'C:\\Users\\you\\.claude\\skills\\pdf\\SKILL.md', enabled: true },
  ...['memory', 'theme'].map((name): T.Skill => ({ id: `antigravity:${name}`, name, command: name === 'memory' ? 'antigravity-memory' : name, description: 'Comes with Antigravity.', source: 'antigravity', path: `C:\\Users\\you\\.gemini\\antigravity-cli\\builtin\\skills\\${name}\\SKILL.md`, enabled: true })),
]
const skillText: Record<string, string> = {}
let plugins: T.Plugin[] = [{ id: 'pl1', name: 'writer', description: 'House style, headlines and proofreading.', version: '1.2.0', path: 'C:\\plugins\\writer', enabled: true, skills: 1, mcpServers: 0, prompts: 3 }, { id: 'pl2', name: 'database-tools', description: 'Reads your local databases.', version: '0.3.1', path: 'C:\\plugins\\database-tools', enabled: false, skills: 2, mcpServers: 1, prompts: 0 }]
let mcp: T.McpServer[] = [{ id: 'm1', name: 'files', transport: 'stdio', command: 'bunx', args: ['@modelcontextprotocol/server-filesystem', 'C:\\Users\\you\\Documents'], env: {}, headers: {}, enabled: true, source: 'yours' }, { id: 'm2', name: 'weather', transport: 'http', url: 'https://weather.example/mcp', args: [], env: {}, headers: {}, enabled: false, source: 'yours' }]
const external: Record<T.TransferApp, T.ExternalSession[]> = {
  opencode: ['Refactor the parser', 'Docker help', 'Regex for dates'].map((t, i) => ({ id: `o${i}`, title: t, project: i ? undefined : P2, updatedAt: now - i * 3 * DAY, messageCount: 12 + i * 7, imported: i === 2 })),
  antigravity: ['Landing page draft', 'Shader notes'].map((t, i) => ({ id: `g${i}`, title: t, updatedAt: now - i * 5 * DAY, messageCount: 8, imported: false })),
  claude: Array.from({ length: 9 }, (_, i) => ({ id: `c${i}`, title: ['Set up the build', 'Explain the vault', 'Write tests', 'Fix the installer', 'Rename a module'][i % 5], project: P1, updatedAt: now - i * 2 * DAY, messageCount: 20 + i, imported: false })),
}
const OLD_APP = (files[`${P1}\\src\\App.tsx`] ?? '').replace('main>', 'div>'), before = (rel: string): string | null => (rel.endsWith('frost.ts') ? OLD_TS : rel.endsWith('App.tsx') ? OLD_APP : null)
let checkpoints: T.Checkpoint[] = [{ id: 'k1', sessionId: codeMain, messageId: need(codeMain).messages[1].id, createdAt: now - 27 * MIN, label: 'Before: plantingWindow should return a range', filesChanged: 2 }]
let phone: T.PhoneLink = { on: false, url: null, connected: false }
// Made-up models and numbers.
const rank = (l: [string, number][], open = false): T.RankRow[] => l.map(([name, score], i) => ({ name, org: '', open: open || /GLM|Kimi|DeepSeek|Qwen|Llama/.test(name), score, votes: 9000 - i * 700 }))
const RANKS: T.Rankings = { at: Date.now(), date: '2026-12-24',
  overall: rank([['Sample GPT A (Max)', 1547], ['Sample Gemini B (High)', 1539], ['Sample Claude C (High)', 1531], ['Sample GLM D', 1498], ['Sample Kimi E', 1487], ['Sample Grok F', 1480], ['Sample DeepSeek G', 1466], ['Sample Qwen H', 1451]]),
  reasoning: rank([['Sample Claude C (High)', 1571], ['Sample GPT A (Max)', 1566], ['Sample Gemini B (High)', 1549], ['Sample Kimi E', 1502]]), coding: rank([['Sample Claude C (High)', 1590], ['Sample GPT A (Max)', 1577], ['Sample GLM D', 1525], ['Sample Gemini B (High)', 1519]]),
  web: rank([['Sample GPT A (Max)', 1938], ['Sample Claude C (High)', 1852], ['Sample GLM D', 1720]]), agent: rank([['Sample Claude C (High)', 34.9], ['Sample GPT A (Max)', 29.5]]), image: rank([['Sample Painter 1', 1301], ['Sample Painter 2', 1288]]), video: rank([['Sample Film 1', 1240]]),
  models: [{ name: 'OpenAI: Sample GPT A', context: 1_050_000, input: 5, output: 30, created: 1_797_000_000 }, { name: 'Google: Sample Gemini B', context: 2_000_000, input: 2, output: 12, created: 1_796_000_000 }, { name: 'Anthropic: Sample Claude C', context: 1_000_000, input: 4, output: 20, created: 1_797_900_000 }, { name: 'Z.ai: Sample GLM D', context: 262_144, input: .6, output: 2.2, created: 1_790_000_000 }] }
const FRIENDS: T.Friend[] = [
  { id: 'f1', handle: 'mika', name: 'Mika', avatar: null, state: 'friend', online: true, mood: 'online', note: 'shipping tonight', kind: 'code', ai: 'Claude Opus 5.5', project: 'pixel-garden', since: new Date(Date.now() - 41 * 60_000).toISOString() },
  { id: 'f2', handle: 'noor.k', name: 'Noor', avatar: null, state: 'friend', online: true, mood: 'busy', note: '', kind: null, ai: null, project: null, since: null },
  { id: 'f3', handle: 'tomas', name: 'Tomas', avatar: null, state: 'friend', online: false, mood: null, note: null, kind: null, ai: null, project: null, since: null },
  { id: 'f4', handle: 'juno_7', name: 'Juno', avatar: null, state: 'asks', online: false, mood: null, note: null, kind: null, ai: null, project: null, since: null },
]
let circle: T.Circle = { me: { handle: 'jenaissante', name: 'Jenaissante' }, list: FRIENDS }
let app: T.AppInfo = { version: '1.6.0', builtAt: now - 9 * HOUR, sourceDir: null, sourceNewer: false, dataDir: 'C:\\Users\\you\\AppData\\Local\\Conjunct' }

/* ---------- automations ---------- */
const at = (h: number, m: number, addDays = 0) => { const d = new Date(); d.setHours(h, m, 0, 0); d.setDate(d.getDate() + addDays); return d.getTime() }
const nextRuns = (t: T.Trigger): number[] => {
  if (t.type === 'once') return t.at > Date.now() ? [t.at] : []
  if (t.type === 'interval') return Array.from({ length: 5 }, (_, i) => Date.now() + (i + 1) * t.everyMinutes * MIN)
  if (t.type !== 'weekly') return []
  const [h, m] = t.time.split(':').map(Number), out: number[] = []
  for (let i = 0; i < 36 && out.length < 5; i++) { const x = at(h, m, i); if (x > Date.now() && t.days.includes(new Date(x).getDay())) out.push(x) }
  return out
}
const auto = (x: Partial<T.Automation> & Pick<T.Automation, 'name' | 'prompt' | 'trigger'>): T.Automation => ({ id: uid(), enabled: true, space: 'code', project: P1, modelKey: G, access: 'read', worktree: true, sameSession: false, catchUp: true, maxMinutes: 15, createdAt: now - 9 * DAY, nextRunAt: nextRuns(x.trigger)[0], ...x })
let automations: T.Automation[] = [
  auto({ name: 'Morning summary', prompt: 'Read yesterday’s changes and list what is unfinished, most important first.', trigger: { type: 'weekly', days: [1, 2, 3, 4, 5], time: '08:30' } }),
  auto({ name: 'Run the tests after edits', prompt: 'Run the tests. If one fails, explain why in two sentences.', trigger: { type: 'files', glob: 'src/**/*.ts' }, access: 'ask', modelKey: D, sameSession: true, maxMinutes: 10 }),
  auto({ name: 'Weekly garden tips', prompt: 'What should I do in the garden this week? Three points.', trigger: { type: 'weekly', days: [0], time: '18:00' }, space: 'chat', project: undefined, enabled: false, nextRunAt: undefined, worktree: false }),
]
const run = (a: T.Automation, ago: number, status: T.AutomationRun['status'], reason: string, detail?: string): T.AutomationRun => ({ id: uid(), automationId: a.id, sessionId: status === 'skipped' ? undefined : a.space === 'code' ? codeMain : someSession, startedAt: now - ago, endedAt: now - ago + 74_000, status, reason, detail })
let runs: T.AutomationRun[] = [run(automations[1], 40 * MIN, 'done', 'src/frost.ts changed', 'All 14 tests pass.'), run(automations[0], 8 * HOUR, 'done', 'Scheduled for 08:30', 'Two things are unfinished: the calendar and leap years.'), run(automations[1], 20 * HOUR, 'error', 'src/crops.ts changed', 'The AI stopped after 10 minutes, the limit for this automation.'), run(automations[0], 32 * HOUR, 'skipped', 'Scheduled for 08:30', 'The last run was still going.')]
const withLast = (a: T.Automation): T.Automation => ({ ...a, nextRunAt: a.enabled ? nextRuns(a.trigger)[0] : undefined, lastRun: runs.find(r => r.automationId === a.id) })
const tellRun = (id: string, p: Partial<T.AutomationRun>) => { runs = runs.map(r => (r.id === id && r.status === 'running' ? { ...r, ...p } : r)); emit('vc:automation') }

/* ---------- a scripted reply ---------- */
const cancelled = new Set<string>(), waiting = new Map<string, (o: string) => void>()
const hits = (pattern: string, text: string) => new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*+/g, '.*')}$`).test(text)
/** Deny, ask, allow, then the mode. Plan changes nothing, whatever the rules say. */
const decide = (s: T.Session, kind: T.PermissionRule['kind'], what: string, byMode: boolean): 'allow' | 'ask' | 'deny' => {
  if (s.access === 'read') return 'deny'
  const l = settings.permissionRules.filter(r => r.kind === kind && (!r.project || r.project === s.project) && hits(r.pattern, what))
  return (['deny', 'ask', 'allow'] as const).find(e => l.some(r => r.effect === e)) ?? (byMode ? 'allow' : 'ask')
}
async function stream(sid: string, msg: T.Message, text: string) {
  const s = need(sid), base = { sessionId: sid, messageId: msg.id }, t0 = Date.now(), stop = () => cancelled.has(sid)
  const say = async (type: 'text' | 'thinking', full: string, ms = 26) => {
    msg.parts.push({ type, text: '' }); const part = msg.parts[msg.parts.length - 1] as { text: string }
    for (const w of full.match(/\S+\s*|\s+/g) ?? []) { if (stop()) return; part.text += w; turn({ ...base, type, delta: w }); await wait(ms) }
  }
  const tool = async (t: Omit<T.ToolCall, 'status'>, ms = 700, out?: Partial<T.ToolCall>) => {
    const p = { type: 'tool' as const, tool: { ...t, status: 'running' as T.ToolCall['status'] } as T.ToolCall }; msg.parts.push(p); turn({ ...base, type: 'tool', tool: p.tool }); await wait(ms)
    p.tool = { ...p.tool, status: 'done', ...out }; turn({ ...base, type: 'tool', tool: p.tool })
  }
  const end = (x: Partial<T.Message>) => {
    const out = Math.round(JSON.stringify(msg.parts).length / 4)
    Object.assign(msg, { status: 'done', durationMs: Date.now() - t0, tokens: tok(out) }, x)
    for (const p of msg.parts) if (p.type === 'tool' && (p.tool.status === 'running' || p.tool.status === 'pending')) p.tool.status = 'failed'
    s.updatedAt = Date.now(); turn({ ...base, type: 'end', message: msg }); const h = history[history.length - 1]; Object.assign(h, sum([h, { ...tok(out), turns: 1, avgMs: Date.now() - t0 }])); emit('vc:usage')
  }
  await wait(500)
  if (/\berror\b/i.test(text)) return end({ status: 'error', error: 'Antigravity reached its 5-hour limit. It resets in 48 minutes; choose another AI to carry on now.' })
  await say('thinking', 'The question is short, so the answer should be too. I will check what is already known, then give the direct answer first and the reasons after it.')
  if (s.space === 'code' && !stop()) {
    await say('text', 'I will look at the code first.\n\n')
    await tool({ id: uid(), title: 'Read src/frost.ts', kind: 'read', paths: [`${P1}\\src\\frost.ts`] }, 500, { output: NEW_TS })
    const asked = async (t: T.ToolCall, rule: T.PermissionRequest['suggestedRule']) => {
      const requestId = uid(); turn({ ...base, type: 'permission', request: { requestId, sessionId: sid, messageId: msg.id, tool: t, suggestedRule: rule, options: [{ id: 'once', name: 'Allow once', kind: 'allow_once' }, { id: 'always', name: 'Always allow', kind: 'allow_always' }, { id: 'no', name: 'Reject', kind: 'reject_once' }] } })
      const choice = await new Promise<string>(r => waiting.set(requestId, r)); waiting.delete(requestId); turn({ ...base, type: 'permissionClosed', requestId })
      if (choice === 'vc:always' && rule) settings = { ...settings, permissionRules: [...settings.permissionRules, { ...rule, id: uid() }] }
      return choice !== 'no'
    }
    const step = async (t: T.ToolCall, kind: 'command' | 'edit', what: string, byMode: boolean, output: string) => {
      const part = { type: 'tool' as const, tool: t }; msg.parts.push(part); turn({ ...base, type: 'tool', tool: t })
      const d = decide(s, kind, what, byMode), ok = d === 'allow' || (d === 'ask' && (await asked(t, { effect: 'allow', kind, pattern: what, project: s.project })))
      if (stop()) return
      if (ok) { part.tool = { ...t, status: 'running' }; turn({ ...base, type: 'tool', tool: part.tool }); await wait(900) }
      part.tool = ok ? { ...t, status: 'done', output } : { ...t, status: 'failed', output: d === 'deny' ? 'A rule or the mode blocks this.' : 'You rejected this.' }; turn({ ...base, type: 'tool', tool: part.tool })
    }
    if (s.access === 'read') {
      if (!stop()) await say('text', '1. Add lettuce to `src/crops.ts` with a 4 week lead.\n2. Run the tests.\n\nNo open questions.')
    } else {
      const anti = msg.modelKey?.startsWith('antigravity'), crops = `${P1}\\src\\crops.ts`, command = /\blongcommand\b/.test(text) ? Array.from({ length: 40 }, (_, i) => `echo "step ${i + 1}"`).join('\n') : 'bun test'
      const plan = (n: number) => { const todos = ['Add lettuce to the crop list', 'Run the tests', 'Show the page'].map((content, i) => ({ content, status: i < n ? 'completed' : i === n ? 'in_progress' : 'pending' })), t: T.ToolCall = { id: 'plan', title: 'Plan', kind: 'think', status: n > 2 ? 'done' : 'running', paths: [], input: JSON.stringify({ todos }) }, at = msg.parts.findIndex(p => p.type === 'tool' && p.tool.id === 'plan'); if (at < 0) msg.parts.push({ type: 'tool', tool: t }); else msg.parts[at] = { type: 'tool', tool: t }; turn({ ...base, type: 'tool', tool: t }) }
      if (!stop()) plan(0)
      if (!stop()) await step({ id: uid(), title: 'Edit src/crops.ts', kind: 'edit', status: 'pending', paths: [crops], diff: { path: crops, oldText: files[crops], newText: files[crops].replace(']\n', "  { name: 'Lettuce', weeks: 4 },\n]\n") } }, 'edit', 'src/crops.ts', s.access !== 'ask' || !!anti, '')
      if (!stop()) plan(1)
      if (!stop()) await step({ id: uid(), title: 'bun test', kind: 'execute', status: 'pending', input: command, paths: [] }, 'command', command, s.access === 'full', '15 pass\n0 fail\nRan 15 tests across 3 files. [231ms]')
      if (!stop()) plan(3)
      if (!stop()) await say('text', 'Lettuce is in the crop list with a 4 week lead, and the tests cover it.\n\n```vision-preview\nindex.html\n```')
    }
  } else await say('text', /\blong\b/i.test(text) ? Array(6).fill(MD).join('\n') : MD, 22)
  if (stop()) { cancelled.delete(sid); return end({ status: 'cancelled' }) }
  if (settings.memoryEnabled) { const p = { type: 'memory' as const, title: 'Garden basics', path: 'Garden/Garden basics.md' }; msg.parts.push(p); turn({ ...base, ...p }) }
  turn({ ...base, type: 'usage', used: 21_300, size: 256_000 }); msg.usage = { used: 21_300, size: 256_000 }
  end({})
}

/* ---------- queue, presets and diff: the TypeScript core on files in memory ---------- */
const disk = new Map<string, string>()
const inMemory: Files = {
  read: async n => disk.get(n) ?? null, write: async (n, t) => { disk.set(n, t) }, backup: async () => {},
  readJson: async p => { const t = disk.get(p); if (t === undefined) throw 'That file no longer exists.'; return t }, writeJson: async (p, t) => { disk.set(p, t) },
}
const core = localCore(inMemory, (e, p) => emit(e, p))

/* ---------- commands ---------- */
const slow = async <X>(ms: number, x: X) => { await wait(ms); return x }
const rel = (project: string, p: string) => p.slice(project.length + 1).replaceAll('\\', '/')
const dropSession = (id: string) => { cancelled.add(id); sessions.delete(id) }
/* Eye, the built-in browser: no real pages here, only its own screens. */
const EYE_TAB: T.BrowserState = { id: '', url: '', title: '', loading: false, canBack: false, canForward: false, audio: false, muted: false, private: false, asleep: false, fullscreen: false, zoom: 1, security: 'none', noDownloads: false }
let eyeTabs: T.BrowserState[] = [], eyeRules: T.EyeRule[] = [{ origin: 'https://example.com', kind: 'camera', allow: false }]
let eyeSeen: T.EyeVisit[] = [['https://react.dev/learn', 'Quick Start – React', 14], ['https://github.com/', 'GitHub', 9], ['https://developer.mozilla.org/en-US/docs/Web/CSS', 'CSS: Cascading Style Sheets', 6], ['http://localhost:5173/', 'Garden planner', 4], ['https://tauri.app/', 'Tauri 2.0', 2]].map(([url, title, count], i) => ({ id: i + 1, url, title, count, at: Date.now() - i * 9 * 3600_000 }) as T.EyeVisit)
let eyeMarks: T.EyeBookmark[] = [{ id: 1, title: 'MDN', url: 'https://developer.mozilla.org/' }, { id: 2, title: 'Work' }, { id: 3, parent: 2, title: 'GitHub', url: 'https://github.com/' }]
let eyeFiles: T.EyeDownload[] = [{ id: 'd1', tab: 'x', url: 'https://example.com/report.pdf', name: 'report.pdf', path: 'C:\\Users\\you\\Downloads\\report.pdf', received: 4_200_000, total: 9_000_000, state: 'active', risky: false, private: false, at: Date.now(), missing: false, held: false }, { id: 'd2', tab: 'x', url: 'https://example.com/photo.jpg', name: 'photo.jpg', path: 'C:\\Users\\you\\Downloads\\photo.jpg', received: 830_000, total: 830_000, state: 'done', risky: false, private: false, at: Date.now() - 9e6, missing: false, held: false }]
const cmds: Record<string, (a: any) => unknown> = {
  ...core, core_read: ({ name }) => inMemory.read(name), core_write: ({ name, text }) => inMemory.write(name, text), core_backup: ({ name }) => inMemory.backup(name), json_read: ({ path }) => inMemory.readJson(path), json_write: ({ path, text }) => inMemory.writeJson(path, text),
  providers_status: ({ refresh }) => slow(refresh ? 900 : 700, providers), provider_set_enabled: ({ id, enabled }) => { const p = providers.find(x => x.id === id)!; p.enabled = enabled; settings.disabledProviders = providers.filter(x => !x.enabled).map(x => x.id); emit('vc:providers', providers); emit('vc:models', enabledModels()) },
  personas_list: () => [...personas], persona_save: ({ persona }) => { const p = { ...persona, id: persona.id || uid() }; personas = personas.some(x => x.id === p.id) ? personas.map(x => (x.id === p.id ? p : x)) : [...personas, p]; return p }, persona_delete: ({ id }) => (personas = personas.filter(p => p.id !== id)),
  control_browsers: () => ['chrome', 'edge'],
  costs_get: ({ session }) => ({ chat: session ? 0.0423 : null, apis: Object.fromEntries(apis.map(a => [a.id, 1.27])) }),
  apis_list: () => slow(300, apis),
  api_models: async ({ draft }) => { await wait(700); if (draft.key === 'bad') throw 'The service refused the key. Check that you copied all of it and that it is still active.'; return [{ id: 'gpt-oss-120b', name: 'gpt-oss-120b' }, { id: 'meta-llama/llama-4', name: 'Llama 4' }, { id: 'qwen3-coder', name: 'Qwen3 Coder' }] },
  api_save: async ({ draft }) => { await wait(400); const id = draft.id ?? `vc-${Date.now()}`, { key, ...rest } = draft; apis = [...apis.filter(a => a.id !== id), { ...rest, id, hasKey: !!key }]; return apis },
  api_remove: ({ id }) => (apis = apis.filter(a => a.id !== id)),
  provider_login: async ({ id }) => { await wait(1500); const p = providers.find(x => x.id === id)!; Object.assign(p, { state: 'connected', detail: id === 'antigravity' ? 'Google AI Pro' : id === 'claude' ? 'Claude Pro' : 'OpenCode Go' }); emit('vc:providers', providers) }, models_list: () => slow(900, enabledModels()),
  sessions_list: () => [...sessions.values()].filter(s => !s.partnerOf).map(meta).sort((a, b) => b.updatedAt - a.updatedAt), session_get: ({ id }) => need(id),
  session_create: ({ space, project, worktree, agent }) => {
    const id = uid(), t = Date.now(), a = typeof agent === 'string' ? agent.trim() : ''
    const s: T.Session = { id, space, title: '', project, createdAt: t, updatedAt: t, pinned: false, archived: false, access: settings.defaultAccess, ...(a ? { agent: a } : {}), messageCount: 0, preview: '', messages: [], ...(worktree ? { worktree: { path: `${app.dataDir}\\worktrees\\garden-planner-${id.slice(0, 4)}`, branch: `vision/${id.slice(0, 4)}`, base: 'main' } } : {}) }
    sessions.set(id, s); return s
  },
  session_update: ({ id, patch }) => {
    const s = need(id), p = patch ?? {}, { agent, ...rest } = p
    Object.assign(s, rest)
    if ('agent' in p) { const a = typeof agent === 'string' ? agent.trim() : ''; if (a) s.agent = a; else delete s.agent }
    if (p.modelKey) s.brand = modelOf(p.modelKey).brand
    return meta(s)
  }, session_delete: ({ id }) => dropSession(id),
  session_revert: ({ id, messageId, files }) => { const s = need(id), i = s.messages.findIndex(m => m.id === messageId); if (i >= 0) s.reverted = { messages: [...s.messages.splice(i), ...(s.reverted?.messages ?? [])], files: s.reverted?.files ?? files }; return { ...s, messages: [...s.messages] } },
  session_unrevert: ({ id }) => { const s = need(id); s.messages.push(...(s.reverted?.messages ?? [])); delete s.reverted; return { ...s, messages: [...s.messages] } },
  session_compact: ({ id, summary, before }) => { const s = need(id); s.messages.push({ id: uid(), role: 'assistant', createdAt: Date.now(), parts: [{ type: 'text', text: summary }], status: 'done', compacted: { before } }); return { ...s, messages: [...s.messages] } },
  session_truncate: ({ id, messageId }) => { const s = need(id), i = s.messages.findIndex(m => m.id === messageId); if (i >= 0) s.messages.splice(i); return s },
  session_partner: ({ id, modelKey }) => { const s = need(id); if (s.partner) return need(s.partner); const n: T.Session = { ...clone(s), id: uid(), partnerOf: id, modelKey, access: s.space === 'code' ? 'read' : s.access }; n.messages = n.messages.map(m => ({ ...m, id: uid() })); sessions.set(n.id, n); s.partner = n.id; return clone(n) },
  session_part: ({ id }) => { const s = need(id), p = need(s.partner!); delete s.partner; delete p.partnerOf; p.title = `${s.title} (second AI)`; return meta(p) },
  session_fork: ({ id, messageId }) => { const s = need(id), i = s.messages.findIndex(m => m.id === messageId), n: T.Session = { ...clone(s), id: uid(), title: `${s.title} (copy)`, updatedAt: Date.now(), pinned: false }; n.messages = n.messages.slice(0, i + 1); sessions.set(n.id, n); return n },
  sessions_search: ({ query }) => { const q = query.toLowerCase(), out = []; for (const s of sessions.values()) for (const m of s.messages) { const t = m.parts.map(p => (p.type === 'text' ? p.text : '')).join(' '), i = t.toLowerCase().indexOf(q); if (i >= 0) { out.push({ sessionId: s.id, messageId: m.id, snippet: t.slice(Math.max(0, i - 30), i + 70) }); break } } return slow(60, out) },
  session_export: () => undefined,
  turn_start: ({ sessionId, text, attachments, modelKey, effort }) => {
    const s = need(sessionId), m = modelOf(modelKey), user = userMsg(text, Date.now(), attachments), assistant = aiMsg([], Date.now() + 1, modelKey, { status: 'streaming', effort, durationMs: undefined, tokens: undefined, usage: undefined })
    cancelled.delete(sessionId); s.messages.push(user, assistant); Object.assign(s, { modelKey, brand: m.brand, effort, updatedAt: Date.now(), preview: text.slice(0, 120) })
    if (!s.title) { s.title = text.slice(0, 48); setTimeout(() => turn({ sessionId, messageId: assistant.id, type: 'title', title: s.title }), 1200) }
    setTimeout(() => void stream(sessionId, assistant, text)); return { user, assistant }
  },
  turn_cancel: ({ sessionId }) => { cancelled.add(sessionId); waiting.forEach(r => r('no')) }, permission_reply: ({ requestId, optionId }) => waiting.get(requestId)?.(optionId),
  settings_get: () => settings, settings_set: ({ patch }) => (settings = { ...settings, ...patch }),
  projects_list: () => projects, project_open: ({ path }) => { let p = projects.find(x => x.path === path); if (!p) projects.push((p = { path, name: path.split('\\').pop() || path, lastOpened: 0 })); p.lastOpened = Date.now(); return p }, project_remove: ({ path }) => { const i = projects.findIndex(x => x.path === path); if (i >= 0) projects.splice(i, 1) },
  fs_list: ({ path }) => { const d = [...dirs].filter(x => parent(x) === path).map(p => ({ name: p.split('\\').pop()!, path: p, dir: true, size: 0, ignored: p.endsWith('node_modules') })), f = Object.keys(files).filter(x => parent(x) === path).map(p => ({ name: p.split('\\').pop()!, path: p, dir: false, size: files[p].length, ignored: false })); const by = (a: T.FsEntry, b: T.FsEntry) => a.name.localeCompare(b.name); return [...d.sort(by), ...f.sort(by)] },
  fs_read: ({ path }) => { if (!(path in files)) throw 'That file no longer exists.'; return { path, text: files[path], truncated: false, binary: false, mtime: mtimes[path] ?? now } },
  fs_write: ({ path, text }) => { files[path] = text; addDirs(path); mtimes[path] = Date.now(); const project = projects.find(p => path.startsWith(p.path))?.path; if (project) setTimeout(() => emit('vc:fs', { project, paths: [path] }), 200); return { mtime: mtimes[path] } },
  fs_create: ({ path, dir }) => { if (path in files || dirs.has(path)) throw 'Something with that name is already there.'; if (dir) dirs.add(path); else files[path] = ''; addDirs(path); emit('vc:fs', { project: P1, paths: [path] }) },
  fs_rename: ({ from, to }) => { for (const k of Object.keys(files)) if (k === from || k.startsWith(from + '\\')) { files[to + k.slice(from.length)] = files[k]; delete files[k] } for (const d of [...dirs]) if (d === from || d.startsWith(from + '\\')) { dirs.delete(d); dirs.add(to + d.slice(from.length)) } emit('vc:fs', { project: P1, paths: [from, to] }) },
  fs_trash: ({ path }) => { for (const k of Object.keys(files)) if (k === path || k.startsWith(path + '\\')) delete files[k]; for (const d of [...dirs]) if (d === path || d.startsWith(path + '\\')) dirs.delete(d); emit('vc:fs', { project: P1, paths: [path] }) },
  fs_files: ({ project }) => [...Object.keys(files).filter(f => f.startsWith(project + '\\')).map(f => rel(project, f)), ...(BIG ? extra : [])],
  fs_search: ({ project, query, opts }) => { let re: RegExp; try { re = new RegExp(opts.regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), opts.matchCase ? '' : 'i') } catch { throw 'That pattern is not valid. Check the brackets.' } const out: T.SearchHit[] = []; for (const f of Object.keys(files)) if (f.startsWith(project + '\\')) files[f].split('\n').forEach((t, i) => { const m = re.exec(t); if (m) out.push({ path: f, rel: rel(project, f), line: i + 1, text: t, start: m.index, end: m.index + m[0].length }) }); return slow(120, out) },
  attachments_inspect: ({ paths }) => paths.map((path: string) => ({ path, name: path.split('\\').pop(), kind: /\.(png|jpe?g|webp|gif)$/i.test(path) ? 'image' : 'text', size: 24_000 })), attachment_paste: ({ name, base64 }) => ({ path: `${app.dataDir}\\pasted\\${name}`, name, kind: /\.(png|jpe?g|webp|gif)$/i.test(name) ? 'image' : 'text', size: Math.round(base64.length * .75) }),
  git_status: ({ project }) => gitOf(project), git_diff: ({ rel: r }) => r.endsWith('frost.ts') ? { oldText: OLD_TS, newText: NEW_TS, binary: false } : { oldText: r.includes('Calendar') ? '' : "const a = 1\nconst b = 2\n", newText: r.includes('old-') ? '' : "const a = 1\nconst b = 3\nconst c = 4\n", binary: false },
  git_stage: ({ project, rels }) => { gitOf(project).files.forEach(f => { if (rels.includes(f.rel)) f.staged = true }) }, git_unstage: ({ project, rels }) => { gitOf(project).files.forEach(f => { if (rels.includes(f.rel)) f.staged = false }) }, git_discard: ({ project, rels }) => { const g = gitOf(project); g.files = g.files.filter(f => !rels.includes(f.rel)) },
  git_commit: ({ project, message }) => { const g = gitOf(project); g.files = g.files.filter(f => !f.staged); g.ahead++; commits.unshift({ hash: uid() + uid(), short: uid().slice(0, 7), subject: message.split('\n')[0], author: 'Sam Rivera', time: Date.now() }) }, git_branches: () => branches, git_checkout: ({ project, branch, create }) => { if (create) branches.push(branch); gitOf(project).branch = branch }, git_log: ({ limit }) => commits.slice(0, limit), git_init: ({ project }) => { git[project] = { isRepo: true, branch: 'main', ahead: 0, behind: 0, files: [] } },
  pty_open: ({ cwd }) => { const id = uid(); setTimeout(() => emit('vc:pty', { id, data: `Windows PowerShell\r\n\r\nPS ${cwd}> ` }), 120); return id }, pty_write: ({ id, data }) => { emit('vc:pty', { id, data: data.replaceAll('\r', '\r\nThis is a preview terminal.\r\nPS> ').replaceAll('\x7f', '\b \b') }) }, pty_resize: () => undefined, pty_close: ({ id }) => emit('vc:pty', { id, exit: 0 }),
  vault_info: ({ project }) => ({ path: `${settings.vaultRoot}\\${project ? project.split('\\').pop() : 'personal'}`, name: project ? project.split('\\').pop() : 'Personal', noteCount: vault(project).length }), vault_list: ({ project }) => vault(project).map(noteMeta),
  vault_read: ({ project, id }) => { const n = findNote(project, id), t = title(id); return { ...noteMeta(n), text: n.text, backlinks: vault(project).filter(x => linksOf(x.text).includes(t)).map(x => ({ id: x.id, title: title(x.id), context: x.text.split('\n').find(l => l.includes(`[[${t}`)) ?? '' })) } },
  vault_write: ({ project, id, text }) => { const n = findNote(project, id); Object.assign(n, { text, mtime: Date.now() }); emit('vc:vault', { project }); return noteMeta(n) }, vault_create: ({ project, title: t, folder, text }) => { const n: N = { id: `${folder ? folder + '/' : ''}${t}.md`, text, tags: [], pinned: false, mtime: Date.now(), author: 'you' }; if (vault(project).some(x => x.id === n.id)) throw `A note named "${t}" is already in this folder.`; vault(project).unshift(n); emit('vc:vault', { project }); return noteMeta(n) },
  vault_rename: ({ project, id, title: t }) => { const n = findNote(project, id), old = title(id); n.id = `${id.includes('/') ? id.slice(0, id.lastIndexOf('/') + 1) : ''}${t}.md`; vault(project).forEach(x => { x.text = x.text.replaceAll(`[[${old}]]`, `[[${t}]]`) }); emit('vc:vault', { project }); return noteMeta(n) },
  vault_delete: ({ project, id }) => { vaults[project] = vault(project).filter(n => n.id !== id); emit('vc:vault', { project }) }, vault_pin: ({ project, id, pinned }) => { findNote(project, id).pinned = pinned; emit('vc:vault', { project }) }, vault_search: ({ project, query }) => vault(project).filter(n => (n.id + n.text).toLowerCase().includes(query.toLowerCase())).map(noteMeta),
  vault_graph: ({ project }) => {
    const nodes = new Map<string, T.VaultGraph['nodes'][0]>(), links: T.VaultGraph['links'] = [], by = new Map(vault(project).map(n => [title(n.id), n]))
    for (const n of vault(project)) nodes.set(n.id, { id: n.id, title: title(n.id), kind: 'note', folder: noteMeta(n).folder, degree: 0, author: n.author })
    const link = (a: string, b: string) => { links.push({ source: a, target: b }); nodes.get(a)!.degree++; nodes.get(b)!.degree++ }
    for (const n of vault(project)) { for (const l of linksOf(n.text)) { const id = by.get(l)?.id ?? `missing:${l}`; if (!nodes.has(id)) nodes.set(id, { id, title: l, kind: 'missing', folder: '', degree: 0, author: 'you' }); link(n.id, id) } for (const t of tagsOf(n.text)) { const id = `tag:${t}`; if (!nodes.has(id)) nodes.set(id, { id, title: `#${t}`, kind: 'tag', folder: '', degree: 0, author: 'you' }); link(n.id, id) } }
    return { nodes: [...nodes.values()], links }
  },
  tasks_get: ({ project }) => tasks[project] ?? [], tasks_set: ({ project, tasks: t }) => { tasks[project] = t },
  checkpoint_list: ({ sessionId }) => checkpoints.filter(c => c.sessionId === sessionId), checkpoint_changes: () => gitOf(P1).files.slice(0, 2).filter(f => files[f.path] !== before(f.rel)), checkpoint_diff: ({ rel: r }) => { const path = `${P1}\\${r.replaceAll('/', '\\')}`; return { oldText: before(r) ?? files[path] ?? '', newText: files[path] ?? '', binary: false, mtime: mtimes[path] ?? now } }, checkpoint_restore_files: ({ id, rels }) => { const c = checkpoints.find(x => x.id === id)!, n = { ...c, id: uid(), createdAt: Date.now(), label: 'Before undoing files' }; for (const r of rels as string[]) { const old = before(r), path = `${P1}\\${r.replaceAll('/', '\\')}`; if (old !== null) { files[path] = old; mtimes[path] = Date.now() } } checkpoints = [n, ...checkpoints]; return slow(300, n) },
  checkpoint_restore: ({ id }) => { const c = checkpoints.find(x => x.id === id)!, n = { ...c, id: uid(), createdAt: Date.now(), label: 'Before going back' }; checkpoints = [n, ...checkpoints]; return slow(400, n) },
  commands_list: ({ provider }) => (provider === 'opencode' ? [['init', 'Create or update AGENTS.md'], ['review', 'Review changes', 'commit, branch or pr'], ['compact', 'Shorten this session']] : [['plan', 'Plan before changing anything'], ['usage', 'Show your plan limits']]).map(([name, description, hint]) => ({ name, description, hint, provider })),
  rules_list: ({ project, provider }: { project: string; provider: T.ProviderId }): T.RulesReport => {
    const low = project.toLowerCase()
    if (low.includes('recipe-box')) {
      const ruleFiles: T.ProjectRuleFile[] = [`${P2}\\CLAUDE.md`].filter(p => p in files).map(p => ({ path: p, rel: 'CLAUDE.md', source: 'CLAUDE.md', loadedByAi: provider === 'opencode', injectedByApp: provider !== 'opencode' }))
      const warnings: T.ConfigWarning[] = `${P2}\\opencode.json` in files ? [{ path: `${P2}\\opencode.json`, rel: 'opencode.json', message: 'Could not read opencode.json: trailing comma on line 3.' }] : []
      return { files: ruleFiles, warnings }
    }
    if (low.includes('garden-planner')) {
      const ruleFiles: T.ProjectRuleFile[] = []
      if (`${P1}\\AGENTS.md` in files) ruleFiles.push({ path: `${P1}\\AGENTS.md`, rel: 'AGENTS.md', source: 'AGENTS.md', loadedByAi: provider === 'opencode', injectedByApp: provider !== 'opencode' })
      if (provider === 'antigravity' && `${P1}\\GEMINI.md` in files) ruleFiles.push({ path: `${P1}\\GEMINI.md`, rel: 'GEMINI.md', source: 'GEMINI.md', loadedByAi: true, injectedByApp: false })
      return { files: ruleFiles, warnings: [] }
    }
    return { files: [], warnings: [] }
  },
  agents_list: ({ project }: { project: string }): T.AgentsReport => {
    const low = project.toLowerCase()
    const agents: T.OpenCodeAgent[] = [
      { id: 'build', name: 'Build', description: 'Reads, edits files, and runs commands for your task.', scope: 'builtin' },
      { id: 'plan', name: 'Plan', description: 'Explores the project and plans changes without editing files.', scope: 'builtin' },
    ]
    if (low.includes('garden-planner')) {
      if (`${P1}\\.opencode\\agents\\gardener.md` in files) agents.push({ id: 'gardener', name: 'Crop checker', description: 'Checks frost dates, sowing tables, and crop tests.', scope: 'project', path: `${P1}\\.opencode\\agents\\gardener.md` })
      if (`${P1}\\.opencode\\agents\\reviewer.md` in files) agents.push({ id: 'reviewer', name: 'Careful reviewer', description: 'Reviews changes for regressions before you commit.', scope: 'project', model: 'anthropic/claude-sonnet-4-5', path: `${P1}\\.opencode\\agents\\reviewer.md` })
    }
    agents.push({ id: 'plain-english', name: 'Plain English', description: 'Explains changes simply without jargon.', scope: 'global', path: 'C:\\Users\\you\\.config\\opencode\\agents\\plain-english.md' })
    const warnings: T.ConfigWarning[] = low.includes('recipe-box') && `${P2}\\opencode.json` in files ? [{ path: `${P2}\\opencode.json`, rel: 'opencode.json', message: 'Could not read opencode.json: trailing comma on line 3.' }] : []
    return { agents, warnings }
  },
  automations_list: () => automations.map(withLast), automation_save: ({ automation }) => { const a = { ...automation, id: automation.id || uid(), createdAt: automation.createdAt || Date.now() }; automations = automations.some(x => x.id === a.id) ? automations.map(x => (x.id === a.id ? a : x)) : [a, ...automations]; emit('vc:automation'); return withLast(a) },
  automation_delete: ({ id }) => { automations = automations.filter(a => a.id !== id); runs = runs.filter(r => r.automationId !== id); emit('vc:automation') }, automation_history: ({ id }) => runs.filter(r => !id || r.automationId === id), automation_preview: ({ trigger }) => nextRuns(trigger),
  automation_run: ({ id }) => { const a = automations.find(x => x.id === id); if (!a) throw 'That automation no longer exists.'; const r: T.AutomationRun = { ...run(a, 0, 'running', 'You started it'), startedAt: Date.now(), endedAt: undefined }; runs = [r, ...runs]; emit('vc:automation'); setTimeout(() => tellRun(r.id, { status: 'done', endedAt: Date.now(), detail: 'Finished with nothing to report.' }), 5000); return r },
  automation_stop: ({ runId }) => tellRun(runId, { status: 'cancelled', endedAt: Date.now() }),
  profile_card_save: () => undefined, usage_stats: ({ days }) => slow(120, stats(days)), quota_get: () => slow(600, quota), engine_warm: () => undefined, quick_ask: () => slow(1200, 'Return a planting range instead of one day'),
  transfer_scan: ({ source }) => slow(700, external[source as T.TransferApp]), transfer_import: async ({ source, ids }) => { await wait(900); const imported = external[source as T.TransferApp].filter(x => ids.includes(x.id)).map(x => { x.imported = true; return meta(need(addSession(x.project ? 'code' : 'chat', x.title, Date.now() - x.updatedAt, C, [userMsg(x.title, x.updatedAt)], { project: x.project }))) }); return { imported, skipped: [] } }, transfer_import_file: async () => { await wait(600); return { imported: [], skipped: [{ id: 'x', title: 'conversation.json', reason: 'The file has no messages in it.' }] } }, transfer_export: ({ target }) => slow(500, { detail: `Saved for ${target}.` }),
  worktree_list: () => [{ path: P1, branch: 'main', main: true, dirty: 4 }, { path: `${app.dataDir}\\worktrees\\garden-planner-a1b2`, branch: 'vision/a1b2', main: false, dirty: 1, sessionId: [...sessions.values()].find(s => s.worktree)?.id }], worktree_merge: () => slow(600, { detail: 'Merged vision/a1b2 into main.', conflicts: [] }), worktree_remove: () => undefined,
  artifacts_list: ({ sessionId }) => artifacts.filter(a => !sessionId || a.sessionId === sessionId), artifact_versions: ({ id }) => { const a = artifacts.find(x => x.id === id)!; return Array.from({ length: a.version }, (_, i) => ({ ...a, version: i + 1, content: i + 1 === a.version ? a.content : a.content.replace('#10231a', '#222') })) }, artifact_update: ({ id, patch }) => { const a = artifacts.find(x => x.id === id)!; if (patch.content && patch.content !== a.content) a.version++; Object.assign(a, patch, { updatedAt: Date.now() }); emit('vc:artifact', a); return a }, artifact_delete: ({ id }) => { artifacts = artifacts.filter(a => a.id !== id) }, artifact_save: () => undefined,
  skills_list: () => skills, skill_read: ({ id }) => skillText[id] ?? `---\nname: ${skills.find(s => s.id === id)?.name}\ndescription: ${skills.find(s => s.id === id)?.description}\n---\n\n# Steps\n\n1. Read the input.\n2. Do the work.\n`, skill_save: ({ id, text }) => { const name = /name:\s*(.+)/.exec(text)?.[1] ?? 'untitled', description = /description:\s*(.+)/.exec(text)?.[1] ?? ''; let s = skills.find(x => x.id === id); if (!s) skills = [...skills, (s = { id: uid(), name, command: name, description, source: 'yours', path: `C:\\Users\\you\\skills\\${name}\\SKILL.md`, enabled: true })]; Object.assign(s, { name, command: name, description }); skillText[s.id] = text; return s }, skill_delete: ({ id }) => { skills = skills.filter(s => s.id !== id) }, skill_set_enabled: ({ id, enabled }) => { skills.find(s => s.id === id)!.enabled = enabled },
  plugins_list: () => plugins, plugin_install: ({ path }) => { const p: T.Plugin = { id: uid(), name: path.split('\\').pop(), description: 'Installed from a folder.', version: '1.0.0', path, enabled: false, skills: 1, mcpServers: 0, prompts: 0 }; plugins = [...plugins, p]; return p }, plugin_set_enabled: ({ id, enabled }) => { plugins.find(p => p.id === id)!.enabled = enabled }, plugin_remove: ({ id }) => { plugins = plugins.filter(p => p.id !== id) },
  mcp_list: () => mcp, mcp_save: ({ server }) => { const s = { ...server, id: server.id || uid() }; mcp = mcp.some(m => m.id === s.id) ? mcp.map(m => (m.id === s.id ? s : m)) : [...mcp, s]; return s }, mcp_delete: ({ id }) => { mcp = mcp.filter(m => m.id !== id) }, mcp_test: ({ server }) => slow(1100, server.transport === 'stdio' ? { ok: true, detail: 'Connected in 0.8 s', tools: [{ name: 'read_file', description: 'Read a file' }, { name: 'list_directory', description: 'List a folder' }] } : { ok: false, detail: 'The server did not answer. Check the address.', tools: [] }),
  local_sites: () => [5173],
  browser_state: () => ({ tabs: eyeTabs, asks: [], downloads: eyeFiles }), browser_open: ({ url, private: p }) => { const id = uid(), t = { ...EYE_TAB, id, url, private: !!p }; eyeTabs.push(t); emit('vc:browser', { ...t, loading: true }); setTimeout(() => emit('vc:browser', { ...t, title: 'Example Domain', security: url.startsWith('https:') ? 'secure' : url.includes('localhost') ? 'local' : 'insecure' }), 500); return id }, browser_navigate: ({ id, url }) => emit('vc:browser', { ...EYE_TAB, id, url, title: url, canBack: true, security: 'secure' }),
  browser_action: () => undefined, browser_bounds: () => undefined, browser_app_focus: () => undefined, browser_fullscreen: () => undefined, browser_zoom: () => undefined, browser_device: () => undefined, browser_dark: () => undefined, browser_ai_stop: ({ id }) => emit('vc:browser', { ...eyeTabs.find(t => t.id === id)!, title: 'Example Domain' }), browser_answer: () => undefined, browser_shot_save: () => undefined, browser_pdf: () => undefined, browser_site_clear: () => slow(300, undefined), browser_clear: ({ what }) => { if (what.history) eyeSeen = []; if (what.downloads) eyeFiles = [] },
  browser_find: ({ id, query }) => emit('vc:eye', { type: 'find', id, index: query ? 1 : 0, count: query ? 3 : 0 }), browser_shot: () => 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', browser_text: () => ({ url: 'https://example.com', title: 'Example Domain', text: 'This domain is for use in documents.' }), browser_close: ({ id }) => { eyeTabs = eyeTabs.filter(t => t.id !== id) },
  browser_site: ({ id }) => ({ origin: new URL(eyeTabs.find(t => t.id === id)?.url ?? 'https://example.com').origin, security: 'secure', cert: { subject: 'example.com', issuer: 'Example CA', protocol: 'TLS 1.3', validTo: 1830000000 }, rules: eyeRules }), browser_rules: () => eyeRules, browser_rule_set: ({ origin, kind, allow }) => { eyeRules = eyeRules.filter(r => r.origin !== origin || r.kind !== kind); if (allow !== null) eyeRules.push({ origin, kind, allow }) },
  browser_history: ({ query, limit }) => eyeSeen.filter(v => (v.title + v.url).toLowerCase().includes(query.toLowerCase())).slice(0, limit), browser_history_delete: ({ ids }) => { eyeSeen = eyeSeen.filter(v => !ids.includes(v.id)) }, browser_icons: () => ({}), browser_bookmarks: () => eyeMarks, browser_bookmark_save: ({ bookmark: b }) => { const n = { ...b, id: b.id || Date.now() }; eyeMarks = eyeMarks.some(x => x.id === n.id) ? eyeMarks.map(x => (x.id === n.id ? n : x)) : [...eyeMarks, n]; return n }, browser_bookmark_delete: ({ id }) => { eyeMarks = eyeMarks.filter(b => b.id !== id && b.parent !== id) }, browser_bookmarks_import: () => 0, browser_download: ({ id, action }) => { if (action === 'remove') eyeFiles = eyeFiles.filter(d => d.id !== id) },
  app_info: () => app, app_update: async () => { await wait(1500); app = { ...app, builtAt: Date.now(), sourceNewer: false } }, reveal_path: () => undefined,
  helpers_list: ({ sessionId }) => (sessionId === swarm ? helpers : []), helper_log: ({ helperId }) => { const h = helpers.find(x => x.id === helperId)!; return { id: h.id, role: 'assistant', createdAt: now - 3 * MIN, status: h.state === 'working' ? 'streaming' : 'done', parts: h.state === 'waiting' ? helperParts.slice(0, 1) : helperParts } },
  site_show: ({ target }) => ({ url: /^https?:/.test(target) ? target : `http://127.0.0.1:43210/${target}`, local: true }),
  phone_set: ({ on }) => (phone = { on, url: on ? 'http://192.168.1.20:47610/#k=sample-key-for-the-preview-only' : null, connected: false }), phone_link: () => phone, phone_answer: () => {}, rankings_get: () => slow(500, RANKS), friends_get: () => slow(200, circle), friends_join: ({ handle, name }) => slow(500, (circle = { ...circle, me: { handle: handle.replace(/^@/, '').toLowerCase(), name }, list: circle.list.length ? circle.list : FRIENDS })), friends_status: () => slow(100, undefined), friends_leave: () => { circle = { me: null, list: [] } },
  friends_ask: ({ handle }) => { if (!/^@?[\w.-]{3,24}$/.test(handle)) throw 'Nobody was found with that username. Check the spelling.'; circle = { ...circle, list: [...circle.list, { ...FRIENDS[3], id: uid(), handle: handle.replace(/^@/, ''), name: handle.replace(/^@/, ''), state: 'asked' }] }; return slow(400, circle) },
  friends_accept: ({ id }) => { circle = { ...circle, list: circle.list.map(f => (f.id === id ? { ...f, state: 'friend' as const } : f)) }; return slow(300, circle) }, friends_remove: ({ id }) => { circle = { ...circle, list: circle.list.filter(f => f.id !== id) }; return slow(300, circle) },
  github_on_this_pc: () => slow(400, { login: 'jenaissante', name: 'Jenaissante', repos: 12, followers: 34, verified: true, avatar: null }), github_can_sign_in: () => true, github_sign_in: () => slow(500, { userCode: 'WDJB-MJHT', url: 'https://github.com/login/device' }), github_sign_in_stop: () => {}, github_sign_in_wait: () => slow(6000, { login: 'jenaissante', name: 'Jenaissante', repos: 12, followers: 34, verified: true, avatar: null }),
  github_find: ({ name }: { name: string }) => slow(500, { login: name.replace(/^.*\//, '').replace(/^@/, ''), name: 'Jenaissante', repos: 12, followers: 34, avatar: null }),
  release_check: () => slow(500, { version: '1.7.0', notes: 'New: voice assistant.\nFixed: small things.', size: 17_300_000 }), release_install: async () => { for (let i = 1; i <= 20; i++) { await wait(150); emit('vc:update', { progress: i / 20 }) } throw 'This is a preview, so nothing is installed.' },
}
export function install() {
  installMock(async (cmd, args) => { await wait(8); const f = cmds[cmd]; if (!f) throw `The preview has no "${cmd}" command.`; return clone(await f(clone(args))) }, listen)
  // Test hooks for UI states: __mock.provider('antigravity', { state: 'signedOut' }), __mock.emit(event, payload)
  Object.assign(window, { __mock: { emit, provider: (id: string, p: Partial<T.ProviderStatus>) => { Object.assign(providers.find(x => x.id === id)!, p); emit('vc:providers', providers) } } })
  console.info(`${MARK}: running without the Rust core`)
}
