// Generated from core/vision-core/schema/ipc.json by `cargo run --bin gen_ipc`. Do not edit.
export type DiffSide = 'accept' | 'revert'
export type QueueStatus = 'queued' | 'sending' | 'sent' | 'failed'
export interface DiffResult { clean: boolean; hunks: Hunk[] }
export interface Hunk { new_lines: string[]; new_start: number; old_lines: string[]; old_start: number }
export interface Preset { body: string; builtin: boolean; created_at: string; id: string; tags: string[]; title: string; updated_at: string }
export interface PresetDraft { body: string; id?: string; tags: string[]; title: string }
export interface PresetError { index: number; message: string; title: string }
export interface PresetImport { added: number; errors: PresetError[]; presets: Preset[]; skipped: number }
export interface QueueUpdate { conversation_id: string; items: QueuedMessage[] }
export interface QueuedMessage { attachments: import('./types').Attachment[]; conversation_id: string; created_at: string; error?: string; id: string; status: QueueStatus; text: string }
export interface Commands {
  diff_apply: { args: { hunk: Hunk; side: DiffSide; text: string }; result: string }
  diff_compute: { args: { newText: string; oldText: string }; result: DiffResult }
  preset_delete: { args: { id: string }; result: Preset[] }
  preset_duplicate: { args: { id: string }; result: Preset[] }
  preset_export: { args: { path: string }; result: void }
  preset_import: { args: { path: string }; result: PresetImport }
  preset_list: { args: Record<string, never>; result: Preset[] }
  preset_save: { args: { draft: PresetDraft }; result: Preset[] }
  queue_clear: { args: { conversationId: string }; result: QueuedMessage[] }
  queue_edit: { args: { id: string; text: string }; result: QueuedMessage[] }
  queue_flush: { args: { conversationId: string }; result: QueuedMessage[] }
  queue_list: { args: { conversationId: string }; result: QueuedMessage[] }
  queue_promote: { args: { id: string }; result: QueuedMessage[] }
  queue_push: { args: { attachments: import('./types').Attachment[]; conversationId: string; text: string }; result: QueuedMessage[] }
  queue_remove: { args: { id: string }; result: QueuedMessage[] }
  queue_reorder: { args: { conversationId: string; ids: string[] }; result: QueuedMessage[] }
  queue_settle: { args: { conversationId: string }; result: QueuedMessage[] }
  queue_status: { args: { error?: string; id: string; status: QueueStatus }; result: QueuedMessage[] }
}
export interface Events {
  'vc:presets': Preset[]
  'vc:queue': QueueUpdate
}
