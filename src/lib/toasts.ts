import { messages } from '../i18n/text'
import type { Politeness } from './announce'

const t = messages('helpers')

export const TOAST_CLASS =
  'animate-in fade-in slide-in-from-bottom-2 [display:flex] [align-items:center] [gap:8px] [padding:8px] [background:var(--surface-2)] [border:1px_solid_var(--border)] [border-radius:var(--r-lg)] [box-shadow:var(--qivo-shadow-pop)] [font-size:var(--fs-base)] [color:var(--text-1)]'

export type ToastTone = 'success' | 'error' | 'info'

/* The Icon name, its colour and how a screen reader hears each tone (see
   announce). An error interrupts; successes and notices wait for a pause. */
const LOOKS: Record<ToastTone, { icon: string; color: string; politeness: Politeness }> = {
  success: { icon: 'check', color: 'var(--success)', politeness: 'polite' },
  error: { icon: 'alert', color: 'var(--danger)', politeness: 'assertive' },
  info: { icon: 'info', color: 'var(--text-2)', politeness: 'polite' },
}

/** How a toast of this tone looks. A toast without a tone is a success. */
export function toastLook(tone: ToastTone = 'success') {
  return LOOKS[tone]
}

/** One toast on screen. A sticky one stays until the person closes it and
    no newer toast pushes it out; `key` names one the store shows again with
    new text. */
export type Toast = {
  id: number
  text: string
  getText?: () => string
  tone?: ToastTone
  sticky?: boolean
  key?: string
  /** Runs when the person closes the toast. */
  onDismiss?: () => void
  /** How many earlier errors folded into this one no longer show their own
      line (mergeErrors). */
  earlier?: number
}

/** The most lines an error toast that holds earlier errors shows. */
const ERROR_LINES = 3

/* An error toast's own lines, without the line that counts earlier ones. */
const linesOf = (t: Toast) => (t.earlier ? t.text.split('\n').slice(1) : t.text.split('\n'))

/* `b` with `a`'s text before its own: a repeated line shows once, at its
   latest place, and past ERROR_LINES the oldest give way to a line that
   counts them, so nothing goes without a word and the toast stays short. */
function mergeErrors(a: Toast, b: Toast): Toast {
  const seen = new Set<string>()
  const lines = [...linesOf(a), ...linesOf(b)]
    .reverse()
    .filter((line) => !seen.has(line) && seen.add(line))
    .reverse()
  const shown = lines.slice(-ERROR_LINES)
  const earlier = (a.earlier ?? 0) + (b.earlier ?? 0) + lines.length - shown.length
  const head = earlier ? [t('earlierIssues', { count: earlier })] : []
  return { ...b, text: [...head, ...shown].join('\n'), earlier: earlier || undefined }
}

const separate = (t: Toast) => t.sticky || (t.key !== undefined && t.tone === 'error')

/** How many toasts show at once, space for separate errors permitting. */
export const TOASTS_SHOWN = 3

/** A matching key replaces the text in place. Otherwise the new toast
    goes last. Sticky toasts and keyed errors stay separate so withdrawing
    one never takes another error with it. To make room, drop successes
    and notices first, then combine errors, oldest first. */
export function withToast(list: readonly Toast[], toast: Toast): Toast[] {
  const at = toast.key === undefined ? -1 : list.findIndex((t) => t.key === toast.key)
  if (at >= 0) {
    const { text, getText, tone, onDismiss } = toast
    return list.map((t, i) => (i === at ? { ...t, text, getText, tone, onDismiss } : t))
  }
  const stuck = list.filter(separate)
  const passing = list.filter((t) => !separate(t))
  const room = Math.max(0, TOASTS_SHOWN - 1 - stuck.length)
  let last = toast
  while (passing.length > room) {
    const quiet = passing.findIndex((t) => t.tone !== 'error')
    if (quiet >= 0) {
      passing.splice(quiet, 1)
      continue
    }
    const [oldest, next] = passing
    if (next !== undefined) passing.splice(0, 2, mergeErrors(oldest, next))
    else if (last.tone === 'error' && last.key === undefined) {
      passing.shift()
      last = mergeErrors(oldest, last)
    } else break
  }
  const kept = new Map(passing.map((t) => [t.id, t]))
  const shown = list.flatMap((t) => {
    const now = separate(t) ? t : kept.get(t.id)
    return now ? [now] : []
  })
  return [...shown, last]
}
