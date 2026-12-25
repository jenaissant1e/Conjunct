import { AnimatePresence, motion } from 'motion/react'
import { CircleAlert, CircleCheck, Info, X } from 'lucide-react'
import { useStore } from '../lib/store'
import { IconButton } from '../ui'
const ICON = { info: Info, ok: CircleCheck, error: CircleAlert }
export function Toasts() {
  const toasts = useStore(s => s.toasts), dismiss = useStore(s => s.dismissToast)
  return (
    <div className="sh-toasts" role="region" aria-label="Notifications">
      <AnimatePresence initial={false} mode="popLayout">
        {toasts.map(t => {
          const I = ICON[t.kind]
          return (
            <motion.div key={t.id} layout="position" className={`sh-toast is-${t.kind}`} role={t.kind === 'error' ? 'alert' : 'status'} initial={{ opacity: 0, y: 16, scale: .96 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, x: 24, transition: { duration: .15 } }} transition={{ type: 'spring', stiffness: 480, damping: 36 }}>
              <I size={16} aria-hidden /><span className="selectable">{t.text}</span><IconButton label="Dismiss" size="s" tip="left" onClick={() => dismiss(t.id)}><X size={14} /></IconButton>
            </motion.div>
          )
        })}
      </AnimatePresence>
    </div>
  )
}
