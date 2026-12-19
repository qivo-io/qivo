import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { afterFree, billingDate, deletionDeadline, PAYMENT_WAITING } from '@/lib/billingDisplay'
import {
  endCheckoutReturn,
  returnedFromCheckout,
  useWaitingForPayment,
} from '@/lib/checkoutLanding'
import { DEMO_MODE } from '@/lib/demoMode'
import { watchLive } from '@/lib/liveView'
import { api } from '../../convex/_generated/api'
import type { BillingDetails } from '../../convex/lib/billingTypes'

type BillingStatus = Pick<
  BillingDetails,
  'enabled' | 'writable' | 'status' | 'complimentary_until' | 'checkout_due_at' | 'deletion'
>

/** The banner that explains why an organization is read-only and shows
 * any scheduled deletion deadline. After a finished checkout of the organization
 * with address `orgSlug` it says that the payment awaits confirmation. A
 * toast says when the subscription turns active while the banner is
 * mounted, also while `hidden` keeps it off the screen, and once after a
 * checkout that finished with it already active. */
export function BillingNotice({
  orgId,
  orgSlug,
  orgName,
  admin,
  hidden = false,
  onBilling,
  onExport,
}: {
  orgId: string
  orgSlug: string
  orgName: string
  admin: boolean
  hidden?: boolean
  onBilling: () => void
  onExport: () => void
}) {
  const [status, setStatus] = useState<BillingStatus | null>(null)
  const [refresh, setRefresh] = useState(0)
  useEffect(() => {
    if (DEMO_MODE || !orgId) return
    return watchLive<BillingStatus>(
      api.billing.status,
      { org_id: orgId },
      (result) => setStatus('value' in result ? result.value : null),
      undefined,
      { fresh: refresh > 0 },
    )
  }, [orgId, refresh])

  // the subscription status the banner last heard while billing was on
  const heard = useRef<string | null>(null)
  useEffect(() => {
    if (!status?.enabled) return
    const was = heard.current
    heard.current = status.status
    if (status.status !== 'active') return
    const returned = returnedFromCheckout(orgSlug)
    if (!returned && (was === null || was === 'active')) return
    if (returned) endCheckoutReturn()
    window.showToast?.('Your subscription is active.')
  }, [status, orgSlug])

  // Entitlement expiry is a date, so it need not produce a changed database
  // row. Refresh at that date even if this browser has been left open.
  useEffect(() => {
    if (!status?.complimentary_until || !status.writable) return
    const remaining = new Date(status.complimentary_until).getTime() - Date.now()
    if (remaining <= 0) return
    const nextChange = remaining > 14 * 86_400_000 ? remaining - 14 * 86_400_000 : remaining
    const timer = window.setTimeout(
      () => setRefresh((value) => value + 1),
      Math.min(nextChange + 1000, 2_147_483_647),
    )
    return () => window.clearTimeout(timer)
  }, [status?.complimentary_until, status?.writable, refresh])

  const waiting = useWaitingForPayment(orgSlug, status?.status)

  if (hidden) return null
  if (status?.deletion)
    return (
      <DeletionNotice
        orgName={orgName}
        admin={admin}
        waiting={waiting}
        onBilling={admin && status.enabled && !waiting && afterFree(status) ? onBilling : undefined}
        onExport={onExport}
        deleteAfter={status.deletion.delete_after}
      />
    )
  if (!status?.enabled) return null
  const daysLeft = status.complimentary_until
    ? // oxlint-disable-next-line react/purity -- the days of complimentary access left today
      (new Date(status.complimentary_until).getTime() - Date.now()) / 86_400_000
    : null
  const freeEnding = daysLeft !== null && daysLeft > 0 && daysLeft <= 14
  const freeExpired = daysLeft !== null && daysLeft <= 0 && status.status === 'pending'
  if (status.writable && !freeExpired && status.status !== 'past_due' && !freeEnding) return null
  const saysWaiting = waiting && !freeEnding
  return (
    <div
      role="status"
      data-billing-notice
      className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-surface-2 px-4 py-3"
    >
      <p className="min-w-0 text-sm text-text-1">
        {freeEnding
          ? `Complimentary access for ${orgName} ends ${billingDate(status.complimentary_until)}. Subscribe when it ends to continue editing.`
          : status.status === 'past_due'
            ? `Payment for ${orgName} needs attention. Update the payment method in Billing.`
            : saysWaiting
              ? PAYMENT_WAITING
              : status.status === 'pending' && status.checkout_due_at
                ? `Editing in ${orgName} is paused until a subscription is active. Without one, the organization is deleted on ${billingDate(status.checkout_due_at)}.`
                : `Editing in ${orgName} is paused until a subscription is active. Existing work remains available.`}
        {!admin && !saysWaiting && ' Contact an organization admin.'}
      </p>
      {admin && (
        <Button type="button" size="sm" onClick={onBilling}>
          Open billing
        </Button>
      )}
    </div>
  )
}

/** A read-only organization waiting for deletion. Members learn the date;
 * admins get the export, which still works until then. While a finished
 * checkout waits for Polar (`waiting`) it says so first, since the date
 * holds until the subscription is active. */
function DeletionNotice({
  orgName,
  admin,
  waiting,
  onBilling,
  deleteAfter,
  onExport,
}: {
  orgName: string
  admin: boolean
  waiting: boolean
  onBilling?: () => void
  deleteAfter: string
  onExport: () => void
}) {
  return (
    <div
      role="status"
      data-deletion-notice
      className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-surface-2 px-4 py-3"
    >
      <p className="min-w-0 text-sm text-text-1">
        {waiting && `${PAYMENT_WAITING} `}
        {`${orgName} is read-only. Deletion is scheduled for ${deletionDeadline(deleteAfter)}.`}
        {onBilling
          ? ' Subscribe to keep it or export its data before then.'
          : admin
            ? ' Export its data before then.'
            : ' Contact an organization admin for a copy.'}
      </p>
      {admin && (
        <div className="flex flex-wrap gap-2">
          {onBilling && (
            <Button type="button" size="sm" onClick={onBilling}>
              Open billing
            </Button>
          )}
          <Button type="button" size="sm" onClick={onExport}>
            Export data
          </Button>
        </div>
      )}
    </div>
  )
}
