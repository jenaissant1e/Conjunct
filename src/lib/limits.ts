// Every cap on what the app keeps in memory or in the browser's storage, in one place.
/** Accepted versions of reviewed files, in characters over all files. The oldest go first; their changes then show up for review again. */
export const BASELINE_CHARS = 1_500_000
/** Messages kept on the page above and below what is visible. */
export const WINDOW_EXTRA = 10
/** Messages with a match that Find builds outside the visible part, newest first. */
export const FIND_MESSAGES = 300
/** How long thoughts took, and painted dots of the effects. */
export const THOUGHTS = 500, DOTS = 64
/** Decoded pictures shown as attachments: count and bytes. */
export const THUMBS = 60, THUMB_BYTES = 24 * 1024 * 1024
/** Drafts of unsent messages, one per chat. */
export const DRAFTS = 200
/** Small per-chat or per-project lists that are cheap to read again. */
export const SMALL_LISTS = 20
/** File lists for quick open can be 20,000 names long, so only the last projects stay. */
export const FILE_LISTS = 2
/** Results of background runs and artifacts kept for the side panel. */
export const SIDE_RUNS = 50, ARTIFACTS = 100
/** Answers that remember which second opinions were asked for. */
export const SECOND_OPINIONS = 300
/** Icons of websites visited in Eye. */
export const SITE_ICONS = 300
