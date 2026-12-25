/** Which button fixes an error, judged from the engine's own words. */
export type Fix = 'connections' | 'switch' | 'usage' | 'new' | null
export function fixFor(error: string): Fix {
  const e = error.toLowerCase()
  if (/sign(ed)? ?(in|out)|log ?in|unauthori[sz]ed|\b401\b|not installed|open connections|credential|turned off/.test(e)) return 'connections'
  if (/quota|limit|\b429\b|resource.?exhausted|too many requests/.test(e) && !/context/.test(e)) return 'usage'
  if (/context (length|window)|too long|maximum context|prompt is too/.test(e)) return 'new'
  if (/model|overloaded|unavailable|\b50[0-4]\b|billing|payment|vision|image/.test(e)) return 'switch'
  return null
}
