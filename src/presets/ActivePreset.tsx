import { useEffect } from 'react'
import { LibraryBig, X } from 'lucide-react'
import { applyPreset, needPresets, showPreset, useActivePreset } from './library'
/** In the header of a chat: which preset is its system prompt, and the way to take it off. */
export function ActivePreset() {
  const p = useActivePreset()
  useEffect(needPresets, [])
  return p && (
    <span className="sh-title-preset"><button type="button" title="System prompt of this chat. Open it in the library" onClick={() => showPreset(p.id)}><LibraryBig size={12} aria-hidden /><span>{p.title}</span></button><button type="button" aria-label={`Detach ${p.title}`} title="Detach" onClick={() => void applyPreset(null)}><X size={12} aria-hidden /></button></span>
  )
}
