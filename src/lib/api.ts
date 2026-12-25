// SHARED CONTRACT. Every Rust command, in one place. Arg names map 1:1 to camelCase tauri args.
import { invoke, isTauri } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { localCore } from '../core/local'
import type { Commands, Events } from './ipc'
import type * as T from './types'
type Mock = (cmd: string, args: any) => Promise<any>
let mock: Mock | null = null, mockListen: ((ev: string, cb: (p: any) => void) => () => void) | null = null
/** Browser-only dev: src/lib/mock.ts installs itself here so the UI runs without Tauri. */
export const installMock = (m: Mock, l: typeof mockListen) => { mock = m; mockListen = l }
const call = <R>(cmd: string, args: Record<string, unknown> = {}): Promise<R> => (isTauri() || !mock ? invoke<R>(cmd, args) : mock(cmd, args))
const on = <P>(ev: string, cb: (p: P) => void): Promise<UnlistenFn> => (isTauri() || !mockListen ? listen<P>(ev, e => cb(e.payload)) : Promise.resolve(mockListen(ev, cb)))

// ---------- queue, presets and diff: the Rust core, or the TypeScript one ----------
/** Follows the setting `useRustCore`, so nothing else in the app knows which one answers. */
let rust = true
const here = new Map<keyof Events, Set<(p: never) => void>>()
const makeLocal = () => localCore({
  read: name => call<string | null>('core_read', { name }), write: (name, text) => call<void>('core_write', { name, text }), backup: name => call<void>('core_backup', { name }),
  readJson: path => call<string>('json_read', { path }), writeJson: (path, text) => call<void>('json_write', { path, text }),
}, (ev, p) => here.get(ev)?.forEach(cb => cb(p as never)))
let local = makeLocal()
/** Switching over starts the TypeScript core afresh: what it remembers of the queue may be older than what the Rust core wrote since. */
const follow = (s: T.Settings) => { if (rust && !s.useRustCore) local = makeLocal(); rust = s.useRustCore; return s }
const core = <K extends keyof Commands>(cmd: K, args: Commands[K]['args']): Promise<Commands[K]['result']> => (rust ? call(cmd, { ...args }) : local[cmd](args))
const onCore = async <K extends keyof Events>(ev: K, cb: (p: Events[K]) => void): Promise<UnlistenFn> => {
  const off = await on(ev, cb), l = here.get(ev) ?? new Set(); here.set(ev, l); l.add(cb); return () => { l.delete(cb); off() }
}

export interface Rect { x: number; y: number; width: number; height: number }
export const api = {
  // engine.rs / providers.rs / store.rs
  providersStatus: (refresh = false) => call<T.ProviderStatus[]>('providers_status', { refresh }),
  providerSetEnabled: (id: T.ProviderId, enabled: boolean) => call<void>('provider_set_enabled', { id, enabled }),
  providerLogin: (id: T.ProviderId) => call<void>('provider_login', { id }),
  apisList: () => call<T.OwnApi[]>('apis_list'),
  apiModels: (draft: T.ApiDraft) => call<T.ApiModel[]>('api_models', { draft }),
  apiSave: (draft: T.ApiDraft) => call<T.OwnApi[]>('api_save', { draft }),
  controlBrowsers: () => call<T.Settings['controlBrowser'][]>('control_browsers'),
  costsGet: (session?: string) => call<T.Costs>('costs_get', { session }),
  personasList: () => call<T.Persona[]>('personas_list'),
  personaSave: (persona: T.Persona) => call<T.Persona>('persona_save', { persona }),
  personaDelete: (id: string) => call<T.Persona[]>('persona_delete', { id }),
  apiRemove: (id: string) => call<T.OwnApi[]>('api_remove', { id }),
  providerInstall: (id: T.ProviderId) => call<void>('provider_install', { id }),
  modelsList: (refresh = false) => call<T.Model[]>('models_list', { refresh }),
  sessionsList: () => call<T.SessionMeta[]>('sessions_list'),
  sessionGet: (id: string) => call<T.Session>('session_get', { id }),
  sessionCreate: (space: T.Space, project?: string, worktree = false) => call<T.Session>('session_create', { space, project, worktree }),
  sessionUpdate: (id: string, patch: Partial<Pick<T.SessionMeta, 'title' | 'pinned' | 'archived' | 'modelKey' | 'effort' | 'access' | 'goal' | 'project'>> & { agent?: string | null; persona?: string | null; preset?: string | null }) => call<T.SessionMeta>('session_update', { id, patch }),
  sessionDelete: (id: string) => call<void>('session_delete', { id }),
  /** Removes messageId and everything after it (edit & resend, regenerate). */
  sessionRevert: (id: string, messageId: string, files?: string) => call<T.Session>('session_revert', { id, messageId, files }),
  sessionUnrevert: (id: string) => call<T.Session>('session_unrevert', { id }),
  sessionCompact: (id: string, lastId: string, summary: string, modelKey: string, before: number, durationMs: number) => call<T.Session>('session_compact', { id, lastId, summary, modelKey, before, durationMs }),
  sessionTruncate: (id: string, messageId: string) => call<T.Session>('session_truncate', { id, messageId }),
  /** The second AI's chat next to this one; made when there is none yet. */
  sessionPartner: (id: string, modelKey: string) => call<T.Session>('session_partner', { id, modelKey }),
  /** Ends the pair; the second chat stays as one of its own. */
  sessionPart: (id: string) => call<T.SessionMeta>('session_part', { id }),
  sessionFork: (id: string, messageId: string) => call<T.Session>('session_fork', { id, messageId }),
  sessionsSearch: (query: string) => call<{ sessionId: string; messageId: string; snippet: string }[]>('sessions_search', { query }),
  sessionExport: (id: string, path: string) => call<void>('session_export', { id, path }),
  // Messages waiting for their turn. Each call returns the chat's queue; `events.queue` tells everyone else.
  queueList: (conversationId: string) => core('queue_list', { conversationId }),
  queuePush: (conversationId: string, text: string, attachments: T.Attachment[]) => core('queue_push', { conversationId, text, attachments }),
  queueEdit: (id: string, text: string) => core('queue_edit', { id, text }),
  queueRemove: (id: string) => core('queue_remove', { id }),
  queueReorder: (conversationId: string, ids: string[]) => core('queue_reorder', { conversationId, ids }),
  queuePromote: (id: string) => core('queue_promote', { id }),
  queueStatus: (id: string, status: Commands['queue_status']['args']['status'], error?: string) => core('queue_status', { id, status, error }),
  queueFlush: (conversationId: string) => core('queue_flush', { conversationId }),
  queueSettle: (conversationId: string) => core('queue_settle', { conversationId }),
  queueClear: (conversationId: string) => core('queue_clear', { conversationId }),
  presetList: () => core('preset_list', {}),
  presetSave: (draft: Commands['preset_save']['args']['draft']) => core('preset_save', { draft }),
  presetDuplicate: (id: string) => core('preset_duplicate', { id }),
  presetDelete: (id: string) => core('preset_delete', { id }),
  presetImport: (path: string) => core('preset_import', { path }),
  presetExport: (path: string) => core('preset_export', { path }),
  diffCompute: (oldText: string, newText: string) => core('diff_compute', { oldText, newText }),
  diffApply: (text: string, hunk: Commands['diff_apply']['args']['hunk'], side: Commands['diff_apply']['args']['side']) => core('diff_apply', { text, hunk, side }),
  turnStart: (a: { sessionId: string; text: string; attachments: T.Attachment[]; modelKey: string; effort?: string }) => call<{ user: T.Message; assistant: T.Message }>('turn_start', a),
  turnCancel: (sessionId: string) => call<void>('turn_cancel', { sessionId }),
  permissionReply: (requestId: string, optionId: string) => call<void>('permission_reply', { requestId, optionId }),
  /** Development builds only. */
  memoryUse: () => call<T.MemoryUse>('memory_use'),
  settingsGet: () => call<T.Settings>('settings_get').then(follow),
  settingsSet: (patch: Partial<T.Settings>) => call<T.Settings>('settings_set', { patch }).then(follow),
  // workspace.rs (+ git.rs, pty.rs)
  projectsList: () => call<T.Project[]>('projects_list'),
  projectOpen: (path: string) => call<T.Project>('project_open', { path }),
  projectRemove: (path: string) => call<void>('project_remove', { path }),
  fsList: (path: string) => call<T.FsEntry[]>('fs_list', { path }),
  fsRead: (path: string) => call<T.FileContent>('fs_read', { path }),
  /** Follows the file's own line endings, unless `exact`. */
  fsWrite: (path: string, text: string, expectedMtime?: number, exact?: boolean) => call<{ mtime: number }>('fs_write', { path, text, expectedMtime, exact }),
  fsCreate: (path: string, dir: boolean) => call<void>('fs_create', { path, dir }),
  fsRename: (from: string, to: string) => call<void>('fs_rename', { from, to }),
  fsTrash: (path: string) => call<void>('fs_trash', { path }),
  /** Relative paths for quick-open and @mentions, gitignore-aware, max 20000. */
  fsFiles: (project: string) => call<string[]>('fs_files', { project }),
  fsSearch: (project: string, query: string, opts: { regex: boolean; matchCase: boolean; include?: string }) => call<T.SearchHit[]>('fs_search', { project, query, opts }),
  /** Stat files the user picked/dropped/pasted; works outside projects, metadata only. */
  attachmentsInspect: (paths: string[]) => call<T.Attachment[]>('attachments_inspect', { paths }),
  attachmentPaste: (name: string, base64: string) => call<T.Attachment>('attachment_paste', { name, base64 }),
  gitStatus: (project: string) => call<T.GitStatus>('git_status', { project }),
  gitDiff: (project: string, rel: string, staged: boolean) => call<{ oldText: string; newText: string; binary: boolean }>('git_diff', { project, rel, staged }),
  gitStage: (project: string, rels: string[]) => call<void>('git_stage', { project, rels }),
  gitUnstage: (project: string, rels: string[]) => call<void>('git_unstage', { project, rels }),
  gitDiscard: (project: string, rels: string[]) => call<void>('git_discard', { project, rels }),
  gitCommit: (project: string, message: string) => call<void>('git_commit', { project, message }),
  gitBranches: (project: string) => call<string[]>('git_branches', { project }),
  gitCheckout: (project: string, branch: string, create: boolean) => call<void>('git_checkout', { project, branch, create }),
  gitLog: (project: string, limit: number) => call<T.GitCommit[]>('git_log', { project, limit }),
  gitInit: (project: string) => call<void>('git_init', { project }),
  ptyOpen: (cwd: string, cols: number, rows: number) => call<string>('pty_open', { cwd, cols, rows }),
  ptyWrite: (id: string, data: string) => call<void>('pty_write', { id, data }),
  ptyResize: (id: string, cols: number, rows: number) => call<void>('pty_resize', { id, cols, rows }),
  ptyClose: (id: string) => call<void>('pty_close', { id }),
  // vault.rs  (project = absolute project folder, or '' for the personal vault used by plain chats)
  vaultInfo: (project: string) => call<T.VaultInfo>('vault_info', { project }),
  vaultList: (project: string) => call<T.NoteMeta[]>('vault_list', { project }),
  vaultRead: (project: string, id: string) => call<T.Note>('vault_read', { project, id }),
  vaultWrite: (project: string, id: string, text: string) => call<T.NoteMeta>('vault_write', { project, id, text }),
  vaultCreate: (project: string, title: string, folder: string, text: string) => call<T.NoteMeta>('vault_create', { project, title, folder, text }),
  /** Renames and rewrites [[links]] to it. */
  vaultRename: (project: string, id: string, title: string) => call<T.NoteMeta>('vault_rename', { project, id, title }),
  vaultDelete: (project: string, id: string) => call<void>('vault_delete', { project, id }),
  vaultPin: (project: string, id: string, pinned: boolean) => call<void>('vault_pin', { project, id, pinned }),
  vaultSearch: (project: string, query: string) => call<T.NoteMeta[]>('vault_search', { project, query }),
  vaultGraph: (project: string) => call<T.VaultGraph>('vault_graph', { project }),
  tasksGet: (project: string) => call<T.Task[]>('tasks_get', { project }),
  tasksSet: (project: string, tasks: T.Task[]) => call<void>('tasks_set', { project, tasks }),
  // checkpoint.rs  (shadow snapshots, never touches the user's own .git)
  checkpointList: (sessionId: string) => call<T.Checkpoint[]>('checkpoint_list', { sessionId }),
  checkpointChanges: (id: string) => call<T.GitFile[]>('checkpoint_changes', { id }),
  /** Puts project files back to how they were before that turn. Takes a safety checkpoint first and returns it. */
  checkpointRestore: (id: string) => call<T.Checkpoint>('checkpoint_restore', { id }),
  /** One file: before that turn vs on disk now. Empty text = file absent on that side. */
  checkpointDiff: (id: string, rel: string) => call<{ oldText: string; newText: string; binary: boolean; mtime: number }>('checkpoint_diff', { id, rel }),
  /** Puts back only these files. Safety checkpoint first, returned. */
  checkpointRestoreFiles: (id: string, rels: string[]) => call<T.Checkpoint>('checkpoint_restore_files', { id, rels }),
  phoneSet: (on: boolean, fresh = false) => call<T.PhoneLink>('phone_set', { on, fresh }), phoneLink: () => call<T.PhoneLink>('phone_link'), phoneAnswer: (id: number, answer: unknown) => call<void>('phone_answer', { id, answer }),
  rankingsGet: (fresh = false) => call<T.Rankings>('rankings_get', { fresh }),
  friendsGet: () => call<T.Circle>('friends_get'), friendsJoin: (handle: string, name: string, avatar: string | null) => call<T.Circle>('friends_join', { handle, name, avatar }),
  friendsAsk: (handle: string) => call<T.Circle>('friends_ask', { handle }), friendsAccept: (id: string) => call<T.Circle>('friends_accept', { id }), friendsRemove: (id: string, block = false) => call<T.Circle>('friends_remove', { id, block }),
  friendsStatus: (status: T.FriendStatus | null) => call<void>('friends_status', { status }), friendsLeave: () => call<void>('friends_leave'),
  githubOnThisPc: () => call<(T.GithubProfile & { avatar: string | null }) | null>('github_on_this_pc'),
  githubCanSignIn: () => call<boolean>('github_can_sign_in'), githubSignIn: () => call<{ userCode: string; url: string }>('github_sign_in'), githubSignInStop: () => call<void>('github_sign_in_stop'), githubSignInWait: () => call<T.GithubProfile & { avatar: string | null }>('github_sign_in_wait'),
  githubFind: (name: string) => call<T.GithubProfile & { avatar: string | null }>('github_find', { name }),
  profileVideoSave: async (path: string, video: Blob) => {
    const name = new TextEncoder().encode(path), film = new Uint8Array(await video.arrayBuffer()), body = new Uint8Array(4 + name.length + film.length)
    new DataView(body.buffer).setUint32(0, name.length, true); body.set(name, 4); body.set(film, 4 + name.length)
    if (isTauri()) await invoke<void>('profile_video_save', body)
  },
  profileCardSave: (path: string, png: number[]) => call<void>('profile_card_save', { path, png }),
  usageStats: (days: number) => call<T.UsageStats>('usage_stats', { days }),
  /** Send one by starting the turn text with `/name args`. */
  commandsList: (provider: T.ProviderId, project?: string) => call<T.SlashCommand[]>('commands_list', { provider, project }),
  rulesList: (project: string, provider: T.ProviderId) => call<T.RulesReport>('rules_list', { project, provider }),
  agentsList: (project: string) => call<T.AgentsReport>('agents_list', { project }),
  quotaGet: () => call<T.Quota[]>('quota_get'),
  engineWarm: (provider: T.ProviderId, space: T.Space) => call<void>('engine_warm', { provider, space }),
  /** One-shot helper (commit messages, titles): no session, no tools. */
  quickAsk: (modelKey: string, prompt: string) => call<string>('quick_ask', { modelKey, prompt }),
  // transfer.rs
  transferScan: (source: T.TransferApp) => call<T.ExternalSession[]>('transfer_scan', { source }),
  transferImport: (source: T.TransferApp, ids: string[]) => call<T.TransferResult>('transfer_import', { source, ids }),
  transferImportFile: (path: string) => call<T.TransferResult>('transfer_import_file', { path }),
  transferExport: (sessionId: string, target: T.TransferTarget, path?: string) => call<{ detail: string }>('transfer_export', { sessionId, target, path }),
  // git.rs
  worktreeList: (project: string) => call<T.Worktree[]>('worktree_list', { project }),
  /** Merges the session's worktree branch into its base branch in the main folder. */
  worktreeMerge: (sessionId: string) => call<{ detail: string; conflicts: string[] }>('worktree_merge', { sessionId }),
  worktreeRemove: (project: string, path: string, force: boolean) => call<void>('worktree_remove', { project, path, force }),
  // artifacts.rs
  artifactsList: (sessionId?: string) => call<T.Artifact[]>('artifacts_list', { sessionId }),
  artifactVersions: (id: string) => call<T.Artifact[]>('artifact_versions', { id }),
  artifactUpdate: (id: string, patch: { title?: string; content?: string; pinned?: boolean }) => call<T.Artifact>('artifact_update', { id, patch }),
  artifactDelete: (id: string) => call<void>('artifact_delete', { id }),
  artifactSave: (id: string, path: string) => call<void>('artifact_save', { id, path }),
  // extend.rs
  skillsList: (project?: string) => call<T.Skill[]>('skills_list', { project }),
  skillRead: (id: string) => call<string>('skill_read', { id }),
  skillSave: (id: string | null, text: string) => call<T.Skill>('skill_save', { id, text }),
  skillDelete: (id: string) => call<void>('skill_delete', { id }),
  skillSetEnabled: (id: string, enabled: boolean) => call<void>('skill_set_enabled', { id, enabled }),
  pluginsList: () => call<T.Plugin[]>('plugins_list'),
  /** Copies a plugin folder in, DISABLED until the user turns it on. */
  pluginInstall: (path: string) => call<T.Plugin>('plugin_install', { path }),
  pluginSetEnabled: (id: string, enabled: boolean) => call<void>('plugin_set_enabled', { id, enabled }),
  pluginRemove: (id: string) => call<void>('plugin_remove', { id }),
  mcpList: () => call<T.McpServer[]>('mcp_list'),
  mcpSave: (server: T.McpServer) => call<T.McpServer>('mcp_save', { server }),
  mcpDelete: (id: string) => call<void>('mcp_delete', { id }),
  mcpTest: (server: T.McpServer) => call<T.McpTest>('mcp_test', { server }),
  // browser.rs  (native child webviews laid over a DOM rect; logical px)
  browserState: () => call<{ tabs: T.BrowserState[]; asks: T.EyeAsk[]; downloads: T.EyeDownload[] }>('browser_state'),
  browserOpen: (url: string, rect: Rect, o: { private?: boolean; background?: boolean } = {}) => call<string>('browser_open', { url, rect, ...o }),
  browserNavigate: (id: string, url: string) => call<void>('browser_navigate', { id, url }),
  browserAction: (id: string, action: 'back' | 'forward' | 'reload' | 'hardReload' | 'stop' | 'print' | 'devTools' | 'mute' | 'unmute' | 'focus') => call<void>('browser_action', { id, action }),
  /** `seq` only grows, so a late placement can't undo a newer one. */
  browserBounds: (id: string, rect: Rect, visible: boolean, seq?: number) => call<void>('browser_bounds', { id, rect, visible, seq }),
  browserText: (id: string, selection = false) => call<{ url: string; title: string; text: string }>('browser_text', { id, selection }),
  browserAppFocus: () => call<void>('browser_app_focus'),
  browserFullscreen: (on: boolean) => call<void>('browser_fullscreen', { on }),
  browserZoom: (id: string, zoom: number) => call<void>('browser_zoom', { id, zoom }),
  /** query null = stop. Counts arrive as an EyeEvent. */
  browserFind: (id: string, query: string | null, again?: 'next' | 'previous') => call<void>('browser_find', { id, query, again }),
  /** base64 PNG, or a small JPEG when quick */
  browserShot: (id: string, full: boolean, quick = false) => call<string>('browser_shot', { id, full, quick }),
  browserShotSave: (path: string, base64: string) => call<void>('browser_shot_save', { path, base64 }),
  browserPdf: (id: string, path: string) => call<void>('browser_pdf', { id, path }),
  browserDark: (id: string, on: boolean) => call<void>('browser_dark', { id, on }),
  browserDevice: (id: string, device: 'off' | 'phone' | 'tablet') => call<void>('browser_device', { id, device }),
  browserAiStop: (id: string) => call<void>('browser_ai_stop', { id }),
  browserAnswer: (id: number, answer: { allow: boolean; remember?: boolean; text?: string; mute?: boolean }) => call<void>('browser_answer', { id, answer }),
  browserSite: (id: string) => call<T.EyeSite>('browser_site', { id }),
  browserRules: () => call<T.EyeRule[]>('browser_rules'),
  browserRuleSet: (origin: string, kind: string, allow: boolean | null) => call<void>('browser_rule_set', { origin, kind, allow }),
  browserSiteClear: (id: string) => call<void>('browser_site_clear', { id }),
  browserClear: (what: { history: boolean; cookies: boolean; cache: boolean; downloads: boolean }, since: number) => call<void>('browser_clear', { what, since }),
  browserHistory: (query: string, limit: number, o: { before?: number; top?: boolean } = {}) => call<T.EyeVisit[]>('browser_history', { query, limit, ...o }),
  browserHistoryDelete: (ids: number[]) => call<void>('browser_history_delete', { ids }),
  browserIcons: (hosts: string[]) => call<Record<string, string>>('browser_icons', { hosts }),
  browserBookmarks: () => call<T.EyeBookmark[]>('browser_bookmarks'),
  browserBookmarkSave: (bookmark: T.EyeBookmark) => call<T.EyeBookmark>('browser_bookmark_save', { bookmark }),
  browserBookmarkDelete: (id: number) => call<void>('browser_bookmark_delete', { id }),
  browserBookmarksImport: (path: string) => call<number>('browser_bookmarks_import', { path }),
  browserDownload: (id: string, action: 'keep' | 'discard' | 'cancel' | 'review' | 'open' | 'folder' | 'remove') => call<void>('browser_download', { id, action }),
  /** Which of these ports on this PC answer. Checked in Rust, so the window itself needs no access to local services. */
  localSites: (ports: number[]) => call<number[]>('local_sites', { ports }),
  browserClose: (id: string) => call<void>('browser_close', { id }),
  // automation.rs  (runs while Conjunct is open or in the tray)
  automationsList: () => call<T.Automation[]>('automations_list'),
  automationSave: (automation: T.Automation) => call<T.Automation>('automation_save', { automation }),
  automationDelete: (id: string) => call<void>('automation_delete', { id }),
  automationRun: (id: string) => call<T.AutomationRun>('automation_run', { id }),
  automationStop: (runId: string) => call<void>('automation_stop', { runId }),
  automationHistory: (id?: string) => call<T.AutomationRun[]>('automation_history', { id }),
  /** Next 5 run times for a trigger, for the editor's preview. */
  automationPreview: (trigger: T.Trigger) => call<number[]>('automation_preview', { trigger }),
  // updater.rs
  appInfo: () => call<T.AppInfo>('app_info'),
  appUpdate: () => call<void>('app_update'),
  /** Agents the AI of this chat started itself. */
  helpersList: (sessionId: string) => call<T.Helper[]>('helpers_list', { sessionId }),
  helperLog: (sessionId: string, helperId: string) => call<T.Message>('helper_log', { sessionId, helperId }),
  /** Where Eye finds a page of the chat's project. `local`: on this PC. */
  siteShow: (sessionId: string, target: string) => call<{ url: string; local: boolean }>('site_show', { sessionId, target }),
  /** The newest published version, or null when this is it. */
  releaseCheck: () => call<T.Release | null>('release_check'),
  /** Downloads it, starts its setup and closes the app. */
  releaseInstall: () => call<void>('release_install'),
  revealPath: (path: string) => call<void>('reveal_path', { path }),
}
export const events = {
  preview: (cb: (e: { sessionId: string; target: string }) => void) => on('vc:preview', cb),
  update: (cb: (e: { progress: number }) => void) => on('vc:update', cb),
  phone: (cb: (e: { id: number; q: unknown }) => void) => on('vc:phone', cb),
  turn: (cb: (e: T.TurnEvent) => void) => on('vc:turn', cb),
  queue: (cb: (e: Events['vc:queue']) => void) => onCore('vc:queue', cb),
  presets: (cb: (e: Events['vc:presets']) => void) => onCore('vc:presets', cb),
  pty: (cb: (e: { id: string; data?: string; exit?: number }) => void) => on('vc:pty', cb),
  /** Debounced 200ms. Files changed in an open project. */
  fs: (cb: (e: { project: string; paths: string[] }) => void) => on('vc:fs', cb),
  vault: (cb: (e: { project: string }) => void) => on('vc:vault', cb),
  providers: (cb: (e: T.ProviderStatus[]) => void) => on('vc:providers', cb),
  /** Fired whenever a turn records tokens, so usage screens update live. */
  usage: (cb: () => void) => on('vc:usage', cb),
  browser: (cb: (e: T.BrowserState) => void) => on('vc:browser', cb),
  eye: (cb: (e: T.EyeEvent) => void) => on('vc:eye', cb),
  artifacts: (cb: (e: T.Artifact) => void) => on('vc:artifact', cb),
  automations: (cb: () => void) => on('vc:automation', cb),
  models: (cb: (e: T.Model[]) => void) => on('vc:models', cb),
}
