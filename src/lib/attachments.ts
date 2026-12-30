import { useEffect } from 'react'
import { currentLocale, messages } from '../i18n/text'

const t = messages('editor')

/** A file size for an attachment row: `512 B`, `12.5 KB`, `3.2 MB`. */
export function fmtSize(bytes: number) {
  const size = (value: number, digits: number) =>
    value.toLocaleString(currentLocale(), {
      useGrouping: false,
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    })
  if (bytes < 1024) return t('bytes', { size: size(bytes, 0) })
  if (bytes < 1048576) return t('kilobytes', { size: size(bytes / 1024, bytes < 102400 ? 1 : 0) })
  return t('megabytes', { size: size(bytes / 1048576, 1) })
}

/* While a drop target is mounted, a drop that misses it must not navigate
   the tab to the dropped file — that would destroy the whole open draft. */
export function useWindowDropGuard() {
  useEffect(() => {
    const swallow = (e: DragEvent) => e.preventDefault()
    window.addEventListener('dragover', swallow)
    window.addEventListener('drop', swallow)
    return () => {
      window.removeEventListener('dragover', swallow)
      window.removeEventListener('drop', swallow)
    }
  }, [])
}
