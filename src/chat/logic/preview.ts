export const PREVIEW_LANG = 'vision-preview'
/** What the last finished block of a reply names. */
export function previewIn(text: string): string | null {
  let last: string | null = null
  for (const m of text.matchAll(/^[ \t]*(`{3,}|~{3,})[ \t]*vision-preview[ \t]*\r?\n([\s\S]*?)\r?\n?[ \t]*\1[ \t]*$/gm)) { const line = m[2].split('\n').map(l => l.trim()).find(Boolean); if (line && line.length < 1000) last = line }
  return last
}
