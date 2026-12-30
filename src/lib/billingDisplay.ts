import { ConvexError } from 'convex/values'
import type {
  BillingDetails,
  BillingPeriodHead,
  BillingPlan,
  BillingUsageFigures,
  StorageProjectRow,
} from '../../convex/lib/billingTypes'
import { currentLocale, messages } from '../i18n/text'
import { displayBytes } from './displayBytes'

const t = messages('helpers')
const planner = messages('planner')

export const BILLING_STATUS_LABELS: Record<BillingDetails['status'], string> = {
  get unconfigured() {
    return t('billingUnconfigured')
  },
  get pending() {
    return t('billingPending')
  },
  get free() {
    return t('billingFree')
  },
  get complimentary() {
    return t('billingComplimentary')
  },
  get active() {
    return t('billingActive')
  },
  get trialing() {
    return t('billingTrialing')
  },
  get past_due() {
    return t('billingPastDue')
  },
  get canceled() {
    return t('billingCanceled')
  },
  get unpaid() {
    return t('billingUnpaid')
  },
  get paused() {
    return t('billingPaused')
  },
}

export const FREE_PLAN_TERMS = () => t('freePlanTerms')

export function afterFree(
  billing: Pick<BillingDetails, 'status' | 'deletion' | 'complimentary_until'>,
) {
  return (
    billing.status === 'pending' &&
    billing.deletion?.reason === 'service_ended' &&
    !billing.complimentary_until
  )
}

/** What Billing and the workspace's banner say after a finished checkout,
    until the subscription is active. */
export const PAYMENT_WAITING = () => t('paymentWaiting')

export function billingError(cause: unknown): string {
  if (cause instanceof ConvexError) {
    const data = cause.data
    if (typeof data === 'string') return data
    if (data && typeof data === 'object' && typeof data.message === 'string') return data.message
  }
  return cause instanceof Error ? cause.message : t('billingFailed')
}

export function formatMoney(
  amount: number,
  currency: string,
  digits?: Pick<Intl.NumberFormatOptions, 'minimumFractionDigits' | 'maximumFractionDigits'>,
): string {
  const usd = currency.toUpperCase() === 'USD'
  const language = currentLocale()
  const price = new Intl.NumberFormat(language, {
    style: 'currency',
    currency,
    ...(usd && language !== 'en' && Number.isInteger(amount) ? { minimumFractionDigits: 0 } : {}),
    ...digits,
  }).format(amount)
  return usd && language === 'en' ? price.replace(/\.00$/, '') : price
}

export function billingMoney(cents: number, currency: string): string {
  return formatMoney(cents / 100, currency)
}

export function billingUserPrice(plan: Pick<BillingPlan, 'seat_price_cents' | 'currency'>): string {
  return t('userPrice', { price: billingMoney(plan.seat_price_cents, plan.currency) })
}

/** A short local date such as "1 Oct 2026". Pass `'UTC'` for dates that name
 * a UTC day, such as the bounds of a calendar-month usage period. */
export function billingDate(value: string | number | null | undefined, timeZone?: string): string {
  if (value == null) return '—'
  return new Date(value).toLocaleDateString(currentLocale(), {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone,
  })
}

export function dateBeforePeriod(...args: Parameters<typeof billingDate>): string {
  return billingDate(...args).replace(/([гр])\.$/, '$1')
}

export function deletionDeadline(deleteAfter: string): string {
  const locale = currentLocale()
  const time = new Date(deleteAfter).toLocaleTimeString(locale === 'en' ? 'en-GB' : locale, {
    hourCycle: 'h23',
    timeZoneName: 'shortOffset',
  })
  return t('deadline', { date: billingDate(deleteAfter), time })
}

export function readOnlyRefusal(data?: {
  code?: string
  state?: string
  leave_only?: boolean
  reason?: string
  delete_after?: string
}) {
  if (
    !data ||
    currentLocale() === 'en' ||
    (data.code !== 'forbidden' &&
      data.state !== 'refused' &&
      !(data.state === 'ok' && data.leave_only))
  )
    return null
  if (data.reason === 'billing_required') return planner('billingRequired')
  if (data.reason !== 'deletion_scheduled' || typeof data.delete_after !== 'string') return null
  const at = Date.parse(data.delete_after)
  if (!Number.isFinite(at)) return null
  const deadline = t('deadline', {
    date: billingDate(at, 'UTC'),
    time: `${new Date(at).toISOString().slice(11, 19)} UTC`,
  })
  return t('deletionReadOnly', { deadline })
}

export function billingBytes(bytes: number): string {
  return displayBytes(bytes, 1000)
}

/** What the storage lines read of Billing's usage figures about the paid
 * period's storage basis. */
type StorageBasis = Pick<BillingUsageFigures, 'storage_basis' | 'storage_average'>

/** The hints under the Billing page's API calls and storage figures: why
 * the current bucket is not charged, or what it has recorded so far. A
 * period charged on its daily average (`storage_basis` 'daily') says so
 * while it is open, and once it is recorded names its charge, or none when
 * no measurement was available. `currency` is the plan's; a charged period
 * always has one. */
export function usageHints(
  usage: Pick<
    BillingPeriodHead,
    'period_kind' | 'waived' | 'api_overage_cents' | 'storage_overage_cents'
  > &
    StorageBasis,
  currency: string | undefined,
): { api: string; storage: string } {
  if (usage.period_kind === 'month')
    return {
      api: t('apiWithoutPeriod'),
      storage: t('storageWithoutPeriod'),
    }
  // recordApiCall never charges an interval whose renewal is unconfirmed,
  // and the new period's storage is measured once the renewal is confirmed.
  if (usage.period_kind === 'pending')
    return {
      api: t('apiPending'),
      storage: t('storagePending'),
    }
  if (usage.waived) {
    // Usage is waived from the moment billing is off or access is granted,
    // which can come after a charge of the same period was recorded.
    return {
      api:
        usage.api_overage_cents > 0 && currency !== undefined
          ? t('apiWaivedRecorded', { charge: billingMoney(usage.api_overage_cents, currency) })
          : t('apiWaived'),
      storage:
        usage.storage_overage_cents > 0 && currency !== undefined
          ? t('storageWaivedRecorded', {
              charge: billingMoney(usage.storage_overage_cents, currency),
            })
          : t('storageWaived'),
    }
  }
  if (currency === undefined)
    return {
      api: t('apiNoPrice'),
      storage: t('storageNoPrice'),
    }
  const api = t('apiCharge', { charge: billingMoney(usage.api_overage_cents, currency) })
  const charge = billingMoney(usage.storage_overage_cents, currency)
  if (usage.storage_basis !== 'daily')
    return {
      api,
      storage: t('storageCharge', { charge }),
    }
  const average = usage.storage_average
  if (!average?.final)
    return {
      api,
      storage: t('storageDaily'),
    }
  if (average.bytes === null)
    return {
      api,
      storage: t('storageNoCharge'),
    }
  return {
    api,
    storage: t('storageAverageCharge', { charge }),
  }
}

/** The most rows Billing's Storage by project gathers with Load more, 80
    batches; past it, a search narrows the list. It is above the 1,500
    projects with files the design size allows (500 live and 1,000 archived
    sub-projects), so every project inside it is reachable without
    searching. Tests lower it. */
export const STORAGE_LIST = { most: 2000 }

/** The most rows Billing's API calls by account gathers with Load more, 80
    batches; past it, a search narrows the list. A bucket's accounts are at most
    the 1,000 people and agents the design size allows, with the removed
    accounts whose calls still count, so every account inside it is reachable
    without searching. Design specification row 431 bounds Billing's lists
    together: with Storage by project and the two name lists the page holds at
    most 8,000 rows, about 1 MB, and drops them when Billing is left. Tests
    lower it. */
export const ACCOUNT_LIST = { most: 2000 }

/** The most names each of Billing's Who counts toward your bill and Who
    does not count toward your bill gathers with Load more; past it, a
    search narrows the list. The two lists together name the
    organization's people and agents, at most 1,000 at the design size, so
    every name is reachable without searching, and a closed list holds
    none. Tests lower it. */
export const NAME_LIST = { most: 2000 }

/** A Storage by project row's id: its project id and number, which name
    one totals row, since a project id can come back under another number. */
export const storageRowId = (row: StorageProjectRow) => `${row.project_id}:${row.num ?? ''}`

/** What Billing's current storage counts, under its figure. */
export const STORAGE_COUNTS = () => t('storageCounts')

/** What Billing shows while the organization's stored-byte totals are
    being counted, in place of a figure, never 0. */
export const STORAGE_COUNTING = () => t('storageCounting')

/** What Billing shows while the bucket's API calls are being counted
    (billing.usageFigures answers null), in place of a figure, never 0. */
export const CALLS_COUNTING = () => t('callsCounting')

/** How long after its period's start a sample still reads as measured at
    the start. A sample normally finishes within a second of the renewal. */
export const SAMPLE_AT_START_MS = 24 * 60 * 60_000

/** The line under current storage that names the storage the paid
    period's sample measured, which the period's storage charge uses. The
    sample reads the same stored-byte totals as current storage, files in
    Deleted items included (convex/billingSync.ts storageStep), so the two
    differ only by what changed since it was taken, normally at the start
    of the period. A sample that waited, as while the totals were counted
    again, or that was started again later measures storage when it runs,
    so when that was SAMPLE_AT_START_MS or more after the start the line
    names its date. A sample without a time measured the start.
    The words name no files, so they stay true of a sample an earlier
    backend took from the attachment rows of live tasks. Null outside a
    paid period, for a trial, which never gets a sample
    (convex/billingSync.ts apply records a period only for an active or
    past-due subscription), and for a period charged on its daily average,
    which storageAverageLine describes instead. `status` is the details'. */
export function storageSampleLine(
  usage: Pick<
    BillingUsageFigures,
    'period_kind' | 'period_start' | 'sampled_storage_bytes' | 'sampled_storage_at'
  > &
    StorageBasis,
  status: BillingDetails['status'] | undefined,
): string | null {
  if (usage.period_kind !== 'paid' || status === 'trialing' || usage.storage_basis === 'daily')
    return null
  const bytes = usage.sampled_storage_bytes
  if (bytes === null) return t('notMeasured')
  const at = usage.sampled_storage_at
  return at === null || Date.parse(at) - Date.parse(usage.period_start) < SAMPLE_AT_START_MS
    ? t('storageStart', { size: billingBytes(bytes) })
    : t('storageDate', { size: billingBytes(bytes), date: dateBeforePeriod(at) })
}

/* The sentence on a daily average's estimated days, those that copied the
   next measured day's reading and, at the cutoff, those that copied the
   most recent one before them, or nothing without any. */
function estimatedDays(average: NonNullable<BillingUsageFigures['storage_average']>): string {
  const { estimated, estimated_earlier: earlier } = average
  const next = estimated - earlier
  if (estimated === 0) return ''
  const estimate =
    earlier === 0
      ? t('estimateNext', { estimated })
      : next === 0
        ? t('estimatePrevious', { estimated })
        : t('estimateBoth', { estimated, next, earlier })
  return ['zh-Hans', 'zh-Hant', 'ja'].includes(currentLocale()) ? estimate : ` ${estimate}`
}

/** The line under current storage for a paid period charged on the
    average of its daily storage measurements (`storage_basis` 'daily',
    convex/billingSync.ts finalizeStorage), in place of the sample line.
    Once the period is recorded it names the average its storage charge
    uses over the period's days, how many days were estimated and from
    which measured day, or that no measurement was available, so it has no
    storage charge. While it is open it names the average so far and how
    many of the period's days it covers, of them how many were estimated,
    since a day without a later measurement yet is left out, never 0. Null
    for every other period and bucket and for a trial. `status` is the
    details'. */
export function storageAverageLine(
  usage: Pick<BillingUsageFigures, 'period_kind'> & StorageBasis,
  status: BillingDetails['status'] | undefined,
): string | null {
  if (usage.period_kind !== 'paid' || status === 'trialing' || usage.storage_basis !== 'daily')
    return null
  const average = usage.storage_average
  if (!average) return t('notMeasured')
  if (average.bytes === null) return t(average.final ? 'noMeasurement' : 'notMeasured')
  const size = billingBytes(average.bytes)
  const count = average.days
  const line = average.final
    ? t('averageFinal', { size, count })
    : t('averageCurrent', { size, count, covered: average.measured + average.estimated })
  return line + estimatedDays(average)
}
