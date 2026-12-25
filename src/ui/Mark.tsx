import { useSeason } from '../chat/work'

/** The Conjunct prompt without its tile, in the colour of the text around it. Same drawing as public/icon.svg. */
export const Mark = ({ size = 20, className }: { size?: number; className?: string }) => (
  <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden><rect x="2" y="3.5" width="20" height="17" rx="5.5" strokeWidth="1.8" /><path d="M7 9l3.6 3L7 15" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" /><path d="M12.6 15.6h4.4" strokeWidth="2" strokeLinecap="round" /></svg>
)
/** The whole logo, dressed for Christmas while that theme is on. */
export function AppIcon({ size = 40, className }: { size?: number; className?: string }) {
  return <img className={className} src={useSeason() === 'christmas' ? '/icon-christmas.svg' : '/icon-plain.svg'} width={size} height={size} alt="" draggable={false} />
}
