import { messages } from '../i18n/text'
import { type BadgeSummary, inboxBadgeFor } from './inboxBadgeRule'

export { type BadgeSummary, NO_COUNT } from './inboxBadgeRule'

const t = messages('inbox')

export function inboxBadge(summary: BadgeSummary) {
  return inboxBadgeFor(summary, t)
}
