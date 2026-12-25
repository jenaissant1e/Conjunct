/** The Conjunct mark without its tile, in the colour of the text around it. Same drawing as public/icon.svg. */
export const Mark = ({ size = 20, className }: { size?: number; className?: string }) => (
  <svg className={className} width={size} height={size} viewBox="82 82 348 348" fill="currentColor" aria-hidden><g transform="rotate(-45 256 256)"><path fillRule="evenodd" d="M64 256a128 128 0 1 1 256 0a128 128 0 1 1-256 0ZM192 256a128 128 0 1 1 256 0a128 128 0 1 1-256 0Z" /><path d="M256 178A102 102 0 0 1 256 334A102 102 0 0 1 256 178Z" /></g></svg>
)
