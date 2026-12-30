import { messages } from '../i18n/text'
import { fmtDateYear, fmtTime } from './dates'
import type { SavePause } from './syncStatus'

const t = messages('helpers')

/* The words of the floating notices (components/SnapshotNotice and
   components/SavePauseNotice) and of a view waiting for the connection
   (components/ViewBoundary), kept apart from the components so a change to
   either side keeps Fast Refresh. */

/** When the view was last current. Today it is the time, on an earlier day
    the date and time ("16 Oct, 14:32"), in the organization's day and month
    order. */
export function asOfText(asOf: string, now = new Date()): string {
  const at = new Date(asOf)
  const sameDay = at.toDateString() === now.toDateString()
  return sameDay ? fmtTime(at) : t('asOf', { date: fmtDateYear(at, now), time: fmtTime(at) })
}

export function pauseSentence(kind: SavePause['kind']): string {
  return t(kind === 'offline' ? 'offlinePause' : 'slowPause')
}

export const RETRY_ACTION = () => t('retryAction')

/** A form or bulk result can outlive the outage that refused the action. */
export function pauseRefusalText(kind: SavePause['kind']): string {
  return kind === 'offline' ? RETRY_ACTION() : pauseSentence(kind)
}

/** The title and line of a view whose code waits for the connection
    (components/ViewBoundary). It opens once the connection is back. */
export function viewOfflineWords(): { title: string; line: string } {
  return { title: t('offlineTitle'), line: t('viewOffline') }
}

/** The title and line of the notice while Qivo cannot save. The line
    counts the changes sent before the pause that still wait. */
export function savePauseWords({ kind, waiting }: SavePause): { title: string; line: string } {
  const offline = kind === 'offline'
  return {
    title: t(offline ? 'offlineTitle' : 'slowTitle'),
    line: waiting
      ? t(offline ? 'offlineWaiting' : 'slowWaiting', { count: waiting })
      : t(offline ? 'offlineEditing' : 'slowEditing'),
  }
}
