import type { Helper } from '../lib/types'
import { Spinner } from '../ui'

export const STATE: Record<Helper['state'], string> = { working: 'Working', waiting: 'Waiting for the others', done: 'Finished', failed: 'Failed', stopped: 'Stopped' }
export const Dot = ({ h }: { h: Helper }) => (h.state === 'working' ? <Spinner size={12} /> : <i className={`hp-dot is-${h.state}`} aria-hidden />)
