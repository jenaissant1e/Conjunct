import './rankings.css'
import { useEffect, useState } from 'react'
import { X } from 'lucide-react'
import { api } from '../lib/api'
import { useStore } from '../lib/store'
import { useLook } from '../chat/work'
import { IconButton, Logo } from '../ui'
import { TASK, taskOf, type Tip, tipFor } from './best'

const off = new Set<string>()       // tasks the user waved away, until the app starts again
/** One line above the message box when another of the user's AIs ranks clearly better for what they are typing. */
export function BestTip({ text }: { text: string }) {
  const on = useLook(s => s.suggest), models = useStore(s => s.models), now = useStore(s => s.modelKey), [tip, setTip] = useState<Tip | null>(null)
  useEffect(() => {
    if (!on) return setTip(null)
    let live = true
    const t = setTimeout(() => { const task = taskOf(text); if (!task || off.has(task)) return setTip(null); void api.rankingsGet().then(r => { if (live) setTip(tipFor(task, r, models, now)) }, () => {}) }, 700)
    return () => { live = false; clearTimeout(t) }
  }, [text, on, models, now])
  if (!tip) return null
  return <p className="rk-tip" role="status"><Logo brand={tip.model.brand} size={14} /><span><b>{tip.model.name}</b> ranks {tip.rank === 1 ? 'first' : `number ${tip.rank}`} for {TASK[tip.task]}.</span><button type="button" className="ch-link" onClick={() => { useStore.getState().selectModel(tip.model.key); setTip(null) }}>Use it</button><IconButton size="s" label="Not now" onClick={() => { off.add(tip.task); setTip(null) }}><X size={13} /></IconButton></p>
}
