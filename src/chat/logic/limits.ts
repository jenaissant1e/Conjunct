import type { Model, ProviderStatus } from '../../lib/types'
/** Two AIs share a limit when they come from the same subscription or the same own API. */
const plan = (m: Model) => m.via ?? m.provider
/** Another connected AI to go on with after one reached its limit. `paid: false` leaves out the user's own API keys, as those cost money per message. */
export function nextAi(models: Model[], providers: ProviderStatus[], from: string | undefined, o: { tried?: Iterable<string>; favorites?: string[]; vision?: boolean; paid?: boolean } = {}): Model | null {
  const tried = new Set(o.tried), was = models.find(m => m.key === from), used = new Set(models.filter(m => m.key === from || tried.has(m.key)).map(plan))
  const ok = models.filter(m => m.key !== from && !used.has(plan(m)) && (!o.vision || m.vision) && (o.paid !== false || !m.via) && (m.via || providers.some(p => p.id === m.provider && p.enabled && p.state === 'connected')))
  const points = (m: Model) => (o.favorites?.includes(m.key) ? 4 : 0) + (m.via ? 0 : 2) + (was && m.brand === was.brand ? 1 : 0)
  return [...ok].sort((a, b) => points(b) - points(a))[0] ?? null
}
export const money = (n: number) => (n > 0 && n < .01 ? '<$0.01' : `$${n.toFixed(2)}`)
