import { useEffect, useState } from 'react'
import { api, events } from '../lib/api'
import type { Costs } from '../lib/types'
import { Tooltip } from '../ui'
import { money } from './logic/limits'

export function useCosts(session?: string): Costs | null {
  const [c, setC] = useState<{ of?: string; v: Costs } | null>(null)
  useEffect(() => {
    let on = true, off: (() => void) | undefined
    const load = () => void api.costsGet(session).then(v => on && setC({ of: session, v }), () => {})
    load(); events.usage(load).then(f => { if (on) off = f; else f() }, () => {})
    return () => { on = false; off?.() }
  }, [session])
  return c && c.of === session ? c.v : null
}
/** What this chat has cost so far. Only there when the user's own API keys with a price were used. */
export function CostMeter({ sessionId }: { sessionId: string }) {
  const c = useCosts(sessionId)
  return c?.chat == null ? null : <Tooltip label="What this chat has cost with your own API keys, worked out from the tokens and prices. Your service's bill is what counts."><span className="ch-cost ch-num" tabIndex={0}>{money(c.chat)}</span></Tooltip>
}
