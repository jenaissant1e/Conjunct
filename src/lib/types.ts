// SHARED CONTRACT. Mirrors the Rust structs (serde camelCase). Change only with the lead's approval.
export type ProviderId = 'opencode' | 'antigravity' | 'claude' | 'codex'
export type Space = 'chat' | 'code'
/** Permission mode, enforced by the engine. Shown as: Plan, Ask, Accept edits, Full access.
 *  read: looks and plans, changes nothing. ask: every edit and command asks. edits: edits inside the project run, all else asks. full: runs everything a deny/ask rule does not catch. */
export type Access = 'read' | 'ask' | 'edits' | 'full'
/** Order: deny, then ask, then allow, then the mode. Plan ('read') and Chat always win over an allow rule. `pattern`: a command with `*` ("npm run *"), a project-relative glob, a site, or a tool name. */
export interface PermissionRule { id: string; effect: 'allow' | 'ask' | 'deny'; kind: 'command' | 'edit' | 'web' | 'tool'; pattern: string; project?: string }
/** Company that MADE the model; also the logo file name in /logos/<brand>.svg */
export type Brand = 'openai' | 'claude' | 'gemini' | 'grok' | 'deepseek' | 'kimi' | 'qwen' | 'zai' | 'minimax' | 'xiaomimimo' | 'meta' | 'nvidia' | 'stepfun' | 'hunyuan' | 'longcat' | 'opencode' | 'antigravity' | 'codex' | 'api'

export interface ProviderStatus {
  id: ProviderId; name: string
  state: 'connected' | 'signedOut' | 'notInstalled' | 'error' | 'checking'
  enabled: boolean
  detail: string        // plan name or error text, human readable
  version?: string
  modelCount: number
}
export interface Model {
  key: string           // `${provider}:${id}`
  provider: ProviderId
  id: string            // value sent to the engine
  name: string          // clean display name, no provider prefix
  brand: Brand
  company: string       // "OpenAI", "Anthropic", "Google", "xAI" ...
  efforts: string[]     // [] when not adjustable
  defaultEffort?: string
  context?: number
  /** Name of the user's own API it comes from. */
  via?: string
  free: boolean
  vision: boolean
}
export type ApiKind = 'openai' | 'responses' | 'anthropic' | 'google'
/** Dollars per million tokens. */
export interface Price { input: number; output: number; cached?: number }
export interface ApiModel { id: string; name: string; price?: Price }
export interface OwnApi { id: string; name: string; kind: ApiKind; baseUrl: string; models: ApiModel[]; hasKey: boolean; cap?: number }
export interface ApiDraft { id?: string; name: string; kind: ApiKind; baseUrl: string; key?: string; models: ApiModel[]; /** Most dollars per calendar month. */ cap?: number }
export interface Costs { /** This chat, in dollars; null when nothing in it has a price. */ chat: number | null; /** This month per own API. */ apis: Record<string, number> }
/** One of the user's own agents. */
export interface Persona { id: string; name: string; description: string; instructions: string; icon: string; color: string; modelKey?: string; effort?: string; access?: Access }
export interface Attachment { path: string; name: string; kind: 'image' | 'text'; size: number }
export interface ToolCall {
  id: string; title: string
  kind: 'read' | 'edit' | 'delete' | 'move' | 'search' | 'execute' | 'think' | 'fetch' | 'other'
  status: 'pending' | 'running' | 'done' | 'failed'
  input?: string; output?: string; paths: string[]
  diff?: { path: string; oldText: string | null; newText: string }
}
export type Part =
  | { type: 'text'; text: string }
  | { type: 'thinking'; text: string }
  | { type: 'tool'; tool: ToolCall }
  | { type: 'memory'; title: string; path: string }   // a note the AI saved into the vault
export interface Message {
  id: string; role: 'user' | 'assistant'; createdAt: number
  parts: Part[]
  attachments?: Attachment[]
  modelKey?: string; modelName?: string; brand?: Brand; effort?: string
  status?: 'streaming' | 'done' | 'error' | 'cancelled'
  error?: string; durationMs?: number; usage?: { used: number; size: number }  // usage = context window fill
  tokens?: Tokens
  cost?: number                // dollars, own API keys only
  /** A summary that stands in for everything before it. `before`: tokens in use until then, 0 when unknown. */
  compacted?: { before: number }
}
export interface SessionMeta {
  id: string; space: Space; title: string; project?: string // absolute folder
  createdAt: number; updatedAt: number; pinned: boolean; archived: boolean
  modelKey?: string; brand?: Brand; effort?: string; access: Access; agent?: string; goal?: string
  worktree?: { path: string; branch: string; base: string }   // when set the AI works here, not in `project`
  partner?: string            // chat of a second AI that gets every message too
  partnerOf?: string          // set on that second chat; it is not listed
  persona?: string            // one of the user's own agents
  preset?: string             // the preset whose text is the system prompt here
  messageCount: number; preview: string
}
export interface ProjectRuleFile { path: string; rel: string; source: string; loadedByAi: boolean; injectedByApp: boolean; /** Not inside the open folder. */ outside?: boolean }
export interface ConfigWarning { path: string; rel: string; message: string }
export interface RulesReport { files: ProjectRuleFile[]; warnings: ConfigWarning[] }
export interface OpenCodeAgent { id: string; name: string; description: string; scope: 'builtin' | 'project' | 'global'; model?: string; path?: string; /** Works for other agents; can't lead a chat. */ helper?: boolean }
export interface AgentsReport { agents: OpenCodeAgent[]; /** What the folder's own settings start with. */ defaultAgent?: string; warnings: ConfigWarning[] }
export interface Session extends SessionMeta {
  messages: Message[]
  /** Taken out by a revert; can come back until something new is sent. `files`: the restore point with the files as they were then. */
  reverted?: { messages: Message[]; files?: string }
}
export interface PermissionRequest {
  /** Offered as "Always allow"; reply with option id 'vc:always' to save it. Absent when a safe rule cannot be made. */
  suggestedRule?: Omit<PermissionRule, 'id'>
  requestId: string; sessionId: string; messageId: string; tool: ToolCall
  options: { id: string; name: string; kind: 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always' }[]
}
/** Payload of the `vc:turn` event. Text deltas are batched (~30ms) by Rust. */
export type TurnEvent = { sessionId: string; messageId: string } & (
  | { type: 'text'; delta: string }
  | { type: 'thinking'; delta: string }
  | { type: 'tool'; tool: ToolCall }             // upsert by tool.id
  | { type: 'memory'; title: string; path: string }
  | { type: 'usage'; used: number; size: number }
  | { type: 'permission'; request: PermissionRequest }
  | { type: 'permissionClosed'; requestId: string }
  | { type: 'title'; title: string }
  | { type: 'end'; message: Message }            // authoritative final message
)
export interface Project { path: string; name: string; lastOpened: number; branch?: string }
export interface Prompt { id: string; name: string; text: string }
export interface Settings {
  theme: 'midnight' | 'graphite' | 'daylight'
  motion: 'full' | 'reduced'
  fontSize: number            // 13..18
  defaultModelChat?: string; defaultModelCode?: string
  defaultAccess: Access
  permissionRules: PermissionRule[]
  favorites: string[]         // model keys
  disabledProviders: ProviderId[]
  memoryEnabled: boolean      // AIs read + write the project vault
  customInstructions: string
  prompts: Prompt[]
  vaultRoot: string
  notifyOnDone: boolean
  controlBrowser: 'eye' | 'chrome' | 'brave' | 'edge'   // the browser AIs may use
  limitSwitch: 'ask' | 'auto' | 'off'   // when an AI has reached its limit
  keepInTray: boolean         // closing the window hides it while an automation is on
  maxConcurrentRequests: number // replies one chat may write at once, 1..4
  useRustCore: boolean        // queue, presets and diff: the Rust core, or the TypeScript one
  sidebarWidth: number        // 220..480
  appearance: Appearance
  capabilities: Capabilities
  profile: Profile
}
export interface FsEntry { name: string; path: string; dir: boolean; size: number; ignored: boolean }
export interface FileContent { path: string; text: string; truncated: boolean; binary: boolean; mtime: number }
export interface SearchHit { path: string; rel: string; line: number; text: string; start: number; end: number }
export interface GitFile { path: string; rel: string; status: 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked' | 'conflicted'; staged: boolean; added: number; removed: number }
export interface GitStatus { isRepo: boolean; branch: string; ahead: number; behind: number; files: GitFile[] }
export interface GitCommit { hash: string; short: string; subject: string; author: string; time: number }
/** Note ids are paths relative to the vault root with forward slashes, e.g. "Decisions/Use Rust.md" */
export interface NoteMeta { id: string; title: string; folder: string; tags: string[]; links: string[]; pinned: boolean; mtime: number; excerpt: string; author: 'you' | 'ai' }
export interface Note extends NoteMeta { text: string; backlinks: { id: string; title: string; context: string }[] }
export interface VaultInfo { path: string; name: string; noteCount: number }
export interface VaultGraph { nodes: { id: string; title: string; kind: 'note' | 'tag' | 'missing'; folder: string; degree: number; author: 'you' | 'ai' }[]; links: { source: string; target: string }[] }
/** An agent an AI started for itself. */
export interface Helper { id: string; name: string; task: string; model: string; state: 'working' | 'waiting' | 'done' | 'failed' | 'stopped'; step: string; updatedAt: number }
export interface Release { version: string; notes: string; size: number }
export interface AppInfo { version: string; builtAt: number; sourceDir: string | null; sourceNewer: boolean; dataDir: string }
export interface Task { id: string; text: string; status: 'todo' | 'doing' | 'done'; createdAt: number }
export interface Checkpoint { id: string; sessionId: string; messageId: string; createdAt: number; label: string; filesChanged: number }
/** Real counts reported by each AI. `estimated` marks rows where an AI gave no breakdown. */
export interface Tokens { input: number; output: number; thinking: number; cached: number; total: number }
export interface UsageRow extends Tokens { turns: number; avgMs: number }
export interface UsageStats {
  days: (UsageRow & { date: string; topModel?: string })[]    // local dates YYYY-MM-DD, every day in range, oldest first
  byModel: (UsageRow & { modelKey: string; name: string; brand: Brand; provider: ProviderId })[]
  byProvider: (UsageRow & { provider: ProviderId })[]
  bySpace: (UsageRow & { space: Space })[]
  total: UsageRow; today: UsageRow
  totalSessions: number; streak: number; longestStreak: number; longestMs: number   // longestMs = longest single reply
}
/** Plan limits as reported by the AI itself; [] when it does not expose any. */
export interface Quota { provider: ProviderId; group: string; window: '5h' | 'week' | 'month' | 'other'; label: string; usedPercent: number; resetsAt?: number }
export interface PhoneLink { on: boolean; url: string | null; connected: boolean }
export interface RankRow { name: string; org: string; open: boolean; score: number; votes: number }
export interface RankModel { name: string; context: number; input: number; output: number; created: number }
export interface Rankings { at: number; date: string; overall: RankRow[]; reasoning: RankRow[]; coding: RankRow[]; web: RankRow[]; agent: RankRow[]; image: RankRow[]; video: RankRow[]; models: RankModel[] }
export interface Friend { id: string; handle: string; name: string; avatar: string | null; state: 'friend' | 'asked' | 'asks'; online: boolean; mood: 'online' | 'idle' | 'busy' | null; note: string | null; kind: 'chat' | 'code' | null; ai: string | null; project: string | null; since: string | null }
export interface Circle { me: { handle: string; name: string } | null; list: Friend[] }
export interface FriendStatus { mood: 'online' | 'idle' | 'busy'; note: string; kind: 'chat' | 'code' | null; ai: string | null; project: string | null; since: string }
export interface GithubProfile { login: string; name: string; repos: number; followers: number; verified?: boolean }
export interface Profile { name: string; handle?: string; avatar: string | null; github?: GithubProfile | null }  // avatar = data: URL, 256px square
export type TransferApp = 'opencode' | 'antigravity' | 'claude'
export type TransferTarget = 'opencode' | 'claude' | 'markdown' | 'json'
export interface ExternalSession { id: string; title: string; project?: string; updatedAt: number; messageCount?: number; imported: boolean }
export interface TransferResult { imported: SessionMeta[]; skipped: { id: string; title: string; reason: string }[] }

/** Things an AI made: complete HTML pages, SVG, Mermaid, Markdown docs, or long code. Extracted by Rust from finished replies. */
export interface Artifact { id: string; sessionId: string; messageId: string; title: string; kind: 'html' | 'svg' | 'mermaid' | 'markdown' | 'code'; language?: string; content: string; version: number; createdAt: number; updatedAt: number; brand?: Brand; pinned: boolean }
/** A folder with SKILL.md (YAML frontmatter name + description). */
/** `command` is what to type after "/"; Rust picks a short one that is free. */
export interface Skill { id: string; name: string; command: string; description: string; source: 'yours' | 'project' | 'plugin' | 'claude' | 'antigravity' | 'opencode'; path: string; enabled: boolean; plugin?: string }
export interface McpServer { id: string; name: string; transport: 'stdio' | 'http' | 'sse'; command?: string; args: string[]; env: Record<string, string>; url?: string; headers: Record<string, string>; enabled: boolean; source: 'yours' | 'plugin'; plugin?: string }
export interface McpTest { ok: boolean; detail: string; tools: { name: string; description: string }[] }
export interface Plugin { id: string; name: string; description: string; version: string; path: string; enabled: boolean; skills: number; mcpServers: number; prompts: number }
export interface Worktree { path: string; branch: string; main: boolean; sessionId?: string; dirty: number }
/** One live tab of Eye, the built-in browser. `crashed`: 'browser' = every tab stopped. `ai` = what an AI is doing in it. */
export interface BrowserState {
  id: string; url: string; title: string; loading: boolean; canBack: boolean; canForward: boolean
  icon?: string; audio: boolean; muted: boolean; private: boolean; asleep: boolean; fullscreen: boolean; zoom: number
  security: 'none' | 'local' | 'secure' | 'insecure' | 'broken'; crashed?: 'page' | 'stuck' | 'browser'; ai?: string; noDownloads: boolean
}
/** A page waits for an answer; no answer means no. `what` is set for permissions. */
export interface EyeAsk { id: number; tab: string; kind: 'permission' | 'alert' | 'confirm' | 'prompt' | 'leave'; origin: string; what: string; message: string; text: string; repeated: boolean }
export interface EyeDownload { id: string; tab: string; url: string; name: string; path: string; received: number; total: number; state: 'ask' | 'active' | 'done' | 'cancelled' | 'failed'; risky: boolean; private: boolean; error?: string; at: number; missing: boolean; held: boolean }
export interface EyeVisit { id: number; url: string; title: string; at: number; count: number }
/** No `url` = a folder. No `parent` = on the bookmarks bar. */
export interface EyeBookmark { id: number; parent?: number; title: string; url?: string }
export interface EyeRule { origin: string; kind: string; allow: boolean }
export interface EyeSite { origin: string; security: BrowserState['security']; cert?: { subject: string; issuer: string; protocol: string; validTo: number }; rules: EyeRule[] }
export type EyeEvent =
  | { type: 'opened'; tab: BrowserState; opener?: string; active: boolean } | { type: 'closed'; id: string } | { type: 'activate'; id: string }
  | { type: 'want'; url: string; private: boolean; background: boolean; opener?: string }
  | { type: 'popup'; id: string; url: string; origin: string } | { type: 'notice'; id: string; text: string } | { type: 'key'; id: string; key: string }
  | { type: 'find'; id: string; index: number; count: number } | { type: 'selection'; id: string }
  | { type: 'ask'; ask: EyeAsk } | { type: 'askClosed'; id: number } | { type: 'download'; download: EyeDownload }
/** A command the AI's own app offers, as reported live by it (ACP available_commands_update). `name` has no slash. */
export interface SlashCommand { name: string; description: string; hint?: string; provider: ProviderId }
/** Each switch is enforced by the engine, not only hidden in the UI. Memory uses settings.memoryEnabled. */
export interface Capabilities {
  webSearch: boolean      // AIs may search the web and fetch pages
  artifacts: boolean      // finished pages, diagrams and documents are collected as artifacts
  skills: boolean         // enabled skills are offered to the AIs
  mcp: boolean            // enabled MCP servers are given to the AIs
  checkpoints: boolean    // snapshot before each Code turn (Undo / Review changes)
  browserControl: boolean // AIs may drive a browser, still approved per chat
}
export interface Appearance {
  accent: 'company' | string            // 'company' = follows the selected AI, else a hex colour
  followSystem: boolean                 // light/dark from Windows: daylight or `settings.theme`
  density: 'comfortable' | 'compact'
  uiFont: 'geist' | 'system'; codeFont: 'geist-mono' | 'cascadia' | 'consolas'; codeFontSize: number   // 11..20
  chatWidth: 'narrow' | 'normal' | 'wide'
  corners: 'sharp' | 'soft' | 'round'
  depth: boolean                        // raised surfaces, shadows and the light behind the composer
  background: string | null             // data: URL, dimmed behind the app
  backgroundDim: number                 // 0..95
}
/** `local` times are this PC's clock. */
export type Trigger =
  | { type: 'once'; at: number }
  | { type: 'interval'; everyMinutes: number }                       // >= 5
  | { type: 'weekly'; days: number[]; time: string }                 // 0 = Sunday, "HH:MM"
  | { type: 'files'; glob: string }                                  // a matching project file changed; 30 s debounce, ignores the automation's own edits
  | { type: 'startup' } | { type: 'manual' }
export interface Automation {
  id: string; name: string; prompt: string; trigger: Trigger; enabled: boolean
  space: Space; project?: string; modelKey: string; effort?: string
  access: Access                        // unattended 'ask' runs wait for the user's approval
  worktree: boolean                     // Code runs edit an isolated copy (default true)
  sameSession: boolean                  // continue one session or start a new one per run
  catchUp: boolean                      // run once on launch if a scheduled time was missed
  maxMinutes: number                    // stops the run after this long
  createdAt: number; nextRunAt?: number; lastRun?: AutomationRun
}
export interface AutomationRun { id: string; automationId: string; sessionId?: string; startedAt: number; endedAt?: number; status: 'running' | 'waiting' | 'done' | 'error' | 'cancelled' | 'skipped'; reason: string; detail?: string }
/** Working set in bytes: the app's own process, and with its web view and other child processes. */
export interface MemoryUse { app: number; total: number }
