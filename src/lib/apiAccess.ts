/* What the API access page (panels/settings/ApiAccessSettings.tsx) shows for
   the server's answers (convex/apiAccess.ts): labels, the count line and the
   revoke window's sentence. Dates
   follow the organization's date format (lib/dates.ts). */
import type { FunctionReturnType } from 'convex/server'
import type { api } from '../../convex/_generated/api'
import { clientLabel } from '../../convex/lib/clientLabel'
import { currentLocale, messages } from '../i18n/text'
import { formatMoney } from './billingDisplay'
import { fmtDateYear } from './dates'
import { lastDay, upcomingExpiry } from './tokenExpiry'

const t = messages('access')

export type ApiAccessSummaryAnswer = FunctionReturnType<typeof api.apiAccess.summary>
export type ApiAccessFigures = Extract<ApiAccessSummaryAnswer, { state: 'ready' }>
export type ApiUsagePeriod = ApiAccessSummaryAnswer['periods'][number]
export type ApiAccessPageAnswer = FunctionReturnType<typeof api.apiAccess.page>
type ApiAccessPageRows = Extract<ApiAccessPageAnswer, { state: 'ready' }>
export type ApiCredentialRow = ApiAccessPageRows['rows'][number]
type ApiCredentialKind = ApiCredentialRow['table']

/** What Billing's View credentials hands to API access: the organization,
    the account and the usage period of the report it showed. */
export type ApiAccessEntry = { org_id: string; profile_id: string; period_key: string }

export const KIND_LABEL: Record<ApiCredentialKind, string> = {
  get mcp_tokens() {
    return t('personalToken')
  },
  get oauth_connections() {
    return t('connectedApp')
  },
  get agent_keys() {
    return t('agentKey')
  },
}

/* The kind's icon, as the token list and the Users page draw them. */
export const KIND_ICON: Record<ApiCredentialKind, string> = {
  mcp_tokens: 'command',
  oauth_connections: 'plug',
  agent_keys: 'zap',
}

export const ACCESS_LABEL = {
  get read() {
    return t('readOnly')
  },
  get write() {
    return t('canChange')
  },
} as const

export const PERSONAL_AGENT_STATUS = {
  get inactive() {
    return t('inactive')
  },
  get retired() {
    return t('retired')
  },
  get unavailable() {
    return t('unavailable')
  },
} as const

/** The page's filters as the server applies them. `person` is the chosen
    profile, with its name once known, or null for everyone; `search` is the
    text sent, trimmed. */
export type ApiAccessFilters = {
  kind: 'all' | ApiCredentialKind
  state: 'active' | 'all'
  person: { id: string; name?: string; removed?: boolean } | null
  search: string
}

/** Whether a credential no longer works by itself: revoked, expired or
    deleted. Such a row is dimmed and offers no Revoke. */
export const credentialEnded = (row: ApiCredentialRow): boolean =>
  row.state === 'revoked' || row.state === 'expired' || row.state === 'deleted'

/* A day the server names in UTC (a calendar-month bucket), read as that
   calendar day wherever the viewer is. */
const utcDay = (iso: string): Date => {
  const d = new Date(iso)
  return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())
}

/** The period select's label: "1 Oct to 31 Oct" for a calendar month (a UTC
    month) or a paid period, "From 2 Jul" when the end is unknown. The year
    shows only when it is not this year. */
export function periodLabel(period: ApiUsagePeriod, now: Date): string {
  const day = (iso: string) => {
    const d = period.kind === 'month' ? utcDay(iso) : new Date(iso)
    return Number.isNaN(d.getTime()) ? iso : fmtDateYear(d, now)
  }
  return period.end === null
    ? t('fromDate', { start: day(period.start) })
    : t('dateRange', { start: day(period.start), end: day(period.end) })
}

/** The line under the summary bar: the plan's allowance per seat, then the
    price of calls above it, or why the period's calls are not charged. Null
    without a plan, when the page shows only the count. */
export function planLine(
  summary: ApiAccessFigures['summary'],
  period: ApiUsagePeriod,
): string | null {
  const plan = summary.plan
  if (!plan) return null
  const shared = t('allowance', { number: plan.api_calls_per_seat.toLocaleString(currentLocale()) })
  if (period.kind === 'month') return `${shared} ${t('noPaidPeriod')}`
  if (summary.waived) return `${shared} ${t('waived')}`
  const cents = plan.api_block_price_cents
  const price = formatMoney(cents / 100, plan.currency, {
    minimumFractionDigits: cents % 100 === 0 ? 0 : 2,
  })
  return `${shared} ${t('overage', { number: plan.api_block_size.toLocaleString(currentLocale()), price })}`
}

/** When a credential was last used: "Just now", "12 min ago", "1 h ago",
    "Yesterday", "3 days ago", then the date. */
export function lastUsedLabel(iso: string | null, now: Date, phrase = false): string {
  const used = (date: string) => (phrase ? t('usedOn', { date }) : date)
  if (iso === null) return t(phrase ? 'neverUsed' : 'never')
  const at = new Date(iso)
  const minutes = Math.floor((now.getTime() - at.getTime()) / 60_000)
  if (minutes < 1) return t(phrase ? 'usedNow' : 'justNow')
  if (minutes < 60) return used(t('minutesAgo', { minutes }))
  if (minutes < 24 * 60) return used(t('hoursAgo', { hours: Math.floor(minutes / 60) }))
  const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const days = Math.round((midnight(now) - midnight(at)) / 86_400_000)
  if (days <= 1) return t(phrase ? 'usedYesterday' : 'yesterday')
  if (days < 7) return used(t('daysAgo', { count: days }))
  return used(fmtDateYear(at, now))
}

/** The mono line under a credential's name: a token's prefix, an agent key's
    fingerprint, or a connected app's OAuth client id, shortened. A deleted
    credential has none. */
export function credentialPrefix(row: ApiCredentialRow): string | null {
  if (row.prefix === null) return null
  return row.table === 'oauth_connections' ? clientLabel(row.prefix) : row.prefix
}

export function stateTag(row: ApiCredentialRow, now: Date): string | null {
  const day = (iso: string) => fmtDateYear(new Date(iso), now)
  switch (row.state) {
    case 'revoked':
      return row.revoked_at ? t('revokedOn', { date: day(row.revoked_at) }) : t('revoked')
    case 'expired': {
      // the last day it worked, as its owner's token list names it
      const last = row.expires_at ? lastDay(row.expires_at) : null
      return last ? t('expiredOn', { date: fmtDateYear(last, now) }) : t('expired')
    }
    case 'inactive':
      return row.personal_agent_state
        ? PERSONAL_AGENT_STATUS[row.personal_agent_state]
        : PERSONAL_AGENT_STATUS.inactive
    case 'deleted':
      return t('deleted')
    default:
      return null
  }
}

/** The expiry under a working token's access, as its owner's token list
    shows it: the last day it works ("expires 18 Nov"), or "expires today",
    "expires tomorrow" or "expires in 6 days" when that is close. A token
    stores the instant after its last day (lib/tokenExpiry.ts). */
export function expiryNote(row: ApiCredentialRow, now: Date): string | null {
  if (row.expires_at === null || credentialEnded(row)) return null
  return upcomingExpiry(row.expires_at, now)
}

/** The count line: the rows on screen as positions in the list, "26–50",
    or "26" for one row. Convex keeps no count, so there is no total. Null
    for no rows. `first` is how many rows the pages before this one held. */
export function rangeLabel(first: number, count: number): string | null {
  if (count <= 0) return null
  const position = (n: number) => n.toLocaleString(currentLocale(), { useGrouping: false })
  return count === 1 ? position(first + 1) : `${position(first + 1)}–${position(first + count)}`
}

export function organizationKeyRevoke(agent: string, active: boolean) {
  return t(active ? 'agentKeyStops' : 'agentKeyRevoked', { agent })
}

/** The revoke window's sentence, which says what stops and what the owner
    can do next. */
export function revokeSentence(row: ApiCredentialRow, me: string): string {
  const mine = row.profile_id === me
  const person = row.removed ? t('removedUser') : row.person
  const first = person.split(/\s+/)[0] || person
  const inactive = row.state === 'inactive'
  const agentState = row.personal_agent_state
  switch (row.table) {
    case 'mcp_tokens':
      return mine
        ? t(inactive ? 'ownTokenRevoked' : 'ownTokenStops')
        : t(inactive ? 'tokenRevoked' : 'tokenStops', { person, first })
    case 'oauth_connections': {
      const app = row.name
      const effect = mine
        ? t(inactive ? 'ownAppRevoked' : 'ownAppStops', { app })
        : t(inactive ? 'appRevoked' : 'appStops', { app, person })
      const next = agentState
        ? t(agentState === 'retired' ? 'appAgentRetired' : 'appAgentUnavailable')
        : mine
          ? t(inactive ? 'ownReconnectLater' : 'ownReconnect')
          : t(inactive ? 'reconnectLater' : 'reconnect', { first })
      return `${effect} ${next}`
    }
    case 'agent_keys': {
      if (row.agent) return organizationKeyRevoke(person, !inactive)
      const effect = mine
        ? t(inactive ? 'ownKeyRevoked' : 'ownKeyStops')
        : t(inactive ? 'keyRevoked' : 'keyStops', { person })
      const next = agentState
        ? t(agentState === 'retired' ? 'keyAgentRetired' : 'keyAgentUnavailable')
        : mine
          ? t(inactive ? 'ownReplaceLater' : 'ownReplace')
          : t(inactive ? 'replaceLater' : 'replaceKey', { first })
      return `${effect} ${next}`
    }
  }
}
