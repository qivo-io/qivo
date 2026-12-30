import { DEMO_FILE_BYTES, MIB } from '../../convex/lib/limits'
import { currentLocale, messages } from '../i18n/text'

const t = messages('helpers')

// A presentation flag only. Convex independently verifies its deployment mode
// and the caller's owned, unexpired demo before granting any access.
export const DEMO_MODE = import.meta.env.VITE_APP_MODE === 'demo'
export const DEMO_ENDED_EVENT = 'qivo:demo-ended'

export function workspaceSignupUrl() {
  const language = currentLocale()
  const url = new URL('https://qivo.io/app#signup')
  if (language !== 'en') url.searchParams.set('lang', language)
  return url.href
}

/** Ends the loaded demo. `cause` is the refusal that ended it, from which
 * DemoGate shows the ending lib/demoSession.ts demoEnding reads, and the
 * expired screen for any other cause. */
export function notifyDemoEnded(cause?: unknown) {
  if (DEMO_MODE) window.dispatchEvent(new CustomEvent(DEMO_ENDED_EVENT, { detail: cause }))
}

/** The size limit the demo app shows for a file, in MiB, or undefined
 * outside the demo. */
export const DEMO_FILE_MIB = DEMO_MODE ? DEMO_FILE_BYTES / MIB : undefined

/** Refuses a file over the demo's per-file limit before it is uploaded, so a
 * large pick never reaches the demo backend, which refuses such a declared
 * size before any bytes are sent (convex/model/demoUploads.ts
 * reserveDemoUpload). */
export function assertDemoFileSize(size: number, demo = DEMO_MODE): void {
  if (demo && size > DEMO_FILE_BYTES)
    throw new Error(t('demoFileSize', { max: DEMO_FILE_BYTES / MIB }))
}

/** The sentence for a file over `limit`, the attachment cap the app applies
 * (store/planner.ts attachmentLimit). It names the demo's limit when
 * that is the one that refused the file, else the organization's. */
export function attachmentTooLarge(name: string, limit: number, demo = DEMO_MODE): string {
  return t(demo && limit === DEMO_FILE_BYTES ? 'demoLimit' : 'orgLimit', {
    name,
    max: Math.round(limit / MIB),
  })
}
