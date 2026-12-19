import { useRef, useState } from 'react'
import { FieldHint, SettingsField, SettingsGroup, SettingsSection } from '@/components/settingsPage'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import {
  BILLING_STATUS_LABELS,
  billingDate,
  billingMoney,
  billingUserPrice,
  deletionDeadline,
  FREE_PLAN_TERMS,
} from '@/lib/billingDisplay'
import { useClosingWords } from '@/lib/closingWords'
import { limitSentence } from '@/lib/fieldLimits'
import { restoreFocus } from '@/lib/focusVisibility'
import { useFocusWhenGone } from '@/lib/focusWhenGone'
import type { BillingDetails } from '../../convex/lib/billingTypes'
import { LIMITS } from '../../convex/lib/limits'
import { type AccountListKind, BillingAccountNames } from './BillingAccountNames'

/** The sentence under the status: what the organization can do now and
 * what happens next. */
function statusExplanation(billing: BillingDetails): string {
  if (billing.deletion)
    return `Your organization is read-only. Deletion is scheduled for ${deletionDeadline(billing.deletion.delete_after)}. ${
      billing.deletion.reason === 'requested'
        ? 'An organization admin can stop the deletion in Organization settings.'
        : 'Subscribe before then to keep it.'
    }`
  if (!billing.enabled)
    return 'Billing is not enabled. You can continue using your organization and adding users.'
  if (billing.status === 'complimentary')
    return 'Your organization has complimentary access without a payment card.'
  if (billing.cancel_at_period_end && billing.writable)
    return `Your subscription is cancelled and ends on ${billingDate(billing.current_period_end)}. To keep the subscription, choose Uncancel in Manage billing before then. After it ends, the organization becomes read-only and Qivo schedules deletion for 30 days later. Subscribe again to stop deletion.`
  // Between the period end and Polar's confirmation that the subscription ended
  if (billing.cancel_at_period_end && billing.status !== 'past_due')
    return 'Your cancelled subscription has ended. The organization is read-only. Once Polar confirms the cancellation, Qivo schedules deletion for 30 days later. Subscribe again to stop deletion.'
  if (billing.status === 'past_due')
    return 'Update your payment method in the customer portal. Polar retries failed payments automatically.'
  if (!billing.writable && billing.checkout_due_at)
    return `Your organization is read-only until you subscribe. Without a subscription, it is deleted on ${billingDate(billing.checkout_due_at)}.`
  if (!billing.writable)
    return 'Your organization is read-only until you subscribe or restore payment. Your existing work remains available.'
  return 'Your subscription renews automatically with your current number of billable users.'
}

/** The organization's subscription, allowances and payment actions, from
 * its live details (billing.details), and its Users section, whose two name
 * lists read organization `orgId`'s names 25 at a time only while open
 * (BillingAccountNames) and start over when `refresh`, the page's Refresh
 * count, changes. */
export function BillingOverview({
  billing,
  orgId,
  refresh,
  busy,
  onCheckout,
  onManage,
  onCancel,
  onExport,
  refreshing = false,
}: {
  billing: BillingDetails
  orgId: string
  refresh: number
  busy: boolean
  /** whether `billing` is the details held from before a pause, which the
      subscription section marks busy until the new answer arrives */
  refreshing?: boolean
  onCheckout: () => void
  onManage: () => void
  onCancel: () => Promise<string | null>
  onExport: () => void
}) {
  const plan = billing.plan
  // where focus goes once Cancel subscription has closed without its button
  const portal = useRef<HTMLButtonElement>(null)
  const status = useRef<HTMLParagraphElement>(null)
  useFocusWhenGone(billing.status !== 'free', () => status.current)
  if (billing.status === 'free')
    return (
      <SettingsSection
        title="Plan"
        data-billing-subscription=""
        aria-busy={refreshing || undefined}
      >
        <p
          ref={status}
          tabIndex={-1}
          data-billing-plan
          data-billing-status
          className="text-base font-semibold"
        >
          {BILLING_STATUS_LABELS[billing.status]}
        </p>
        <FieldHint>{FREE_PLAN_TERMS}</FieldHint>
        {billing.deletion && <FieldHint>{statusExplanation(billing)}</FieldHint>}
      </SettingsSection>
    )
  return (
    <>
      <SettingsSection
        title="Subscription"
        data-billing-subscription=""
        aria-busy={refreshing || undefined}
      >
        <SettingsField label="Plan" width={550}>
          <p data-billing-plan className="text-base font-semibold">
            {plan?.name ?? 'No plan assigned'}
          </p>
          {plan && (
            <FieldHint>
              {billingUserPrice(plan)}, with a {plan.minimum_seats}-user minimum.{' '}
              {billing.plan_assigned
                ? 'Your organization keeps these plan terms when new customer pricing changes.'
                : 'The available plan will be assigned when your subscription is set up.'}
            </FieldHint>
          )}
        </SettingsField>
        <SettingsField label="Status" width={550} hint={statusExplanation(billing)}>
          <p ref={status} tabIndex={-1} data-billing-status className="text-base">
            {billing.enabled ? BILLING_STATUS_LABELS[billing.status] : 'Billing not enabled'}
          </p>
        </SettingsField>
        {billing.complimentary_until && billing.status === 'complimentary' && (
          <SettingsField label="Complimentary access ends" width={550}>
            <p className="text-base">{billingDate(billing.complimentary_until)}</p>
            <FieldHint>
              No card is required during complimentary access. Subscribe when it ends to continue
              editing. Usage during complimentary access will not be charged later.
            </FieldHint>
          </SettingsField>
        )}
        {/* An ended subscription renews nothing, and a pending deletion shows its own date. */}
        {billing.current_period_end &&
          !billing.deletion &&
          (billing.status !== 'canceled' || billing.cancel_at_period_end) && (
            <SettingsField
              label={billing.cancel_at_period_end ? 'Subscription ends' : 'Next renewal'}
              width={550}
            >
              <p className="text-base">{billingDate(billing.current_period_end)}</p>
            </SettingsField>
          )}
        {plan && (
          <SettingsGroup legend="Shared usage allowances">
            <p className="text-sm text-text-2">
              {plan.storage_gb_per_seat} GB of storage and{' '}
              {plan.api_calls_per_seat.toLocaleString()} API calls per billed user, pooled across
              your organization, with at least {plan.minimum_storage_gb} GB of storage.
            </p>
            <FieldHint>
              Extra storage costs {billingMoney(plan.storage_block_price_cents, plan.currency)} per
              started GB. Extra API calls cost{' '}
              {billingMoney(plan.api_block_price_cents, plan.currency)} per started{' '}
              {plan.api_block_size.toLocaleString()} calls.
            </FieldHint>
          </SettingsGroup>
        )}
        <SettingsGroup legend="Payment and invoices">
          <div className="flex flex-wrap items-center gap-2">
            {billing.checkout_available && (
              <Button type="button" data-billing-checkout disabled={busy} onClick={onCheckout}>
                {busy ? 'Opening…' : 'Subscribe'}
              </Button>
            )}
            {billing.portal_available && (
              <Button
                ref={portal}
                type="button"
                data-billing-portal
                disabled={busy}
                onClick={onManage}
              >
                {busy ? 'Opening…' : 'Manage billing'}
              </Button>
            )}
            {/* mounted also once cancelling is no longer available, so a
                refresh that takes its button away lets the dialog fade */}
            <CancelSubscription
              available={billing.cancel_available}
              endsAt={billing.current_period_end}
              lastExportAt={billing.last_export_confirmed_at}
              busy={busy}
              onCancel={onCancel}
              onExport={onExport}
              focusAfter={() => portal.current ?? status.current}
            />
          </div>
          <FieldHint>
            {billing.status === 'complimentary'
              ? `Subscribe from ${billingDate(billing.complimentary_until)}. Your organization admins will receive reminders before complimentary access ends.`
              : !billing.configured
                ? 'Payment setup is not available yet.'
                : 'Pay by card through Polar. Manage payment details and invoices in the customer portal. Applicable taxes are shown at checkout.'}
          </FieldHint>
        </SettingsGroup>
      </SettingsSection>
      <SettingsSection
        title="Users"
        description="Active people and organization agents count, including Viewers and pending invitations. Guests with an active home membership are exempt. Personal agents share their owner’s seat."
        data-billing-users=""
      >
        <SettingsField label="Current billable users" width={550}>
          <p data-seat-count className="text-base font-semibold">
            {billing.billable_users} active user{billing.billable_users === 1 ? '' : 's'}
          </p>
        </SettingsField>
        <SettingsField label="Inactive users" width={550}>
          <p data-billing-inactive-count className="text-base font-semibold">
            {billing.inactive_users} inactive user{billing.inactive_users === 1 ? '' : 's'}
          </p>
        </SettingsField>
        {billing.invited_users_with_own_billing > 0 && (
          <SettingsField label="Invited users with their own billing" width={550}>
            <p data-billing-own-count className="text-base">
              {billing.invited_users_with_own_billing}
            </p>
          </SettingsField>
        )}
        {plan && (
          <SettingsField
            label="Monthly user charge at this count"
            width={550}
            hint="The current active count at renewal sets the next month’s charge. Adding or deactivating users during the month does not create prorated charges or credits. Taxes and extra usage are separate."
          >
            <p data-billing-estimate className="text-base">
              {billingMoney(billing.next_seat_amount_cents, plan.currency)} for {billing.next_seats}{' '}
              users
              {billing.next_seats > billing.billable_users ? ' (plan minimum)' : ''}
            </p>
          </SettingsField>
        )}
        {billing.sync_pending && (
          <FieldHint>Your next renewal quantity is being updated.</FieldHint>
        )}
        {/* past the online billing ceiling a retry cannot succeed, so the
            registry's sentence says what to do instead */}
        {billing.sync_error === LIMITS.billingSeats.refusal ||
        billing.billable_users > LIMITS.billingSeats.max ? (
          <p role="status" data-billing-seat-ceiling className="mt-2 text-sm text-danger">
            {limitSentence(LIMITS.billingSeats)}
          </p>
        ) : (
          billing.sync_error && (
            <p role="status" className="mt-2 text-sm text-text-2">
              Your next renewal quantity has not been confirmed yet. The update will be retried
              automatically.
            </p>
          )
        )}
        <SettingsGroup legend="Billable accounts">
          <NameList kind="billable" orgId={orgId} refresh={refresh}>
            Who counts toward your bill
          </NameList>
        </SettingsGroup>
        <SettingsGroup legend="Non-billable accounts">
          <NameList kind="non_billable" orgId={orgId} refresh={refresh}>
            Who does not count toward your bill
          </NameList>
        </SettingsGroup>
      </SettingsSection>
    </>
  )
}

/** One of the Users section's names-only lists, collapsed under its
 * summary `children`. Its names mount while it is open, so a closed list
 * reads nothing and closing one drops what it read. */
function NameList({
  kind,
  orgId,
  refresh,
  children,
}: {
  kind: AccountListKind
  orgId: string
  refresh: number
  children: React.ReactNode
}) {
  const [open, setOpen] = useState(false)
  return (
    <details data-billing-names-toggle={kind} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="cursor-pointer text-sm text-text-1">{children}</summary>
      {open && <BillingAccountNames orgId={orgId} kind={kind} refresh={refresh} />}
    </details>
  )
}

/** Cancelling stops renewal. The subscription ends with its paid period,
 * without a refund, and the read-only period before deletion starts then, so
 * the dialog says so and offers the export first. Its button shows while
 * cancelling is `available`. A refresh that takes it away leaves an open
 * question open while it cancels or shows a refusal, and closes one that
 * waits for nothing.
 * Once its button is gone, focus that it or the closed dialog left goes to
 * `focusAfter`. */
function CancelSubscription({
  available,
  endsAt,
  lastExportAt,
  busy,
  onCancel,
  onExport,
  focusAfter,
}: {
  available: boolean
  endsAt: string | null
  lastExportAt: string | null
  busy: boolean
  onCancel: () => Promise<string | null>
  onExport: () => void
  focusAfter: () => HTMLElement | null
}) {
  const [open, setOpen] = useState(false)
  const [error, setError] = useState('')
  // from the press until a refusal, or the next opening after the
  // cancellation, so the busy words never wait on the page's busy
  const [cancelling, setCancelling] = useState(false)
  const opener = useRef<HTMLButtonElement>(null)
  const question = useRef<HTMLDivElement>(null)
  // cancelled elsewhere while the question waits for nothing and shows no
  // refusal
  if (!available && open && !busy && !cancelling && !error) setOpen(false)
  // the refresh can arrive after the answer, once focus went back to the
  // button it takes away
  useFocusWhenGone(available, focusAfter, question)
  // Keep subscription clears the refusal as the dialog closes. It shows it,
  // and a finished cancellation's busy words, until it has faded.
  const shown = useClosingWords(open, { error, busy: busy || cancelling })
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (busy) return
        setOpen(next)
        if (next) setCancelling(false)
        else setError('')
      }}
    >
      {/* the trigger takes focus back once the dialog has closed */}
      {available && (
        <AlertDialogTrigger asChild>
          <Button ref={opener} type="button" variant="outline" data-billing-cancel disabled={busy}>
            Cancel subscription
          </Button>
        </AlertDialogTrigger>
      )}
      <AlertDialogContent
        ref={question}
        onCloseAutoFocus={(event) => {
          if (opener.current?.isConnected) return
          event.preventDefault()
          restoreFocus(focusAfter())
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>Cancel subscription?</AlertDialogTitle>
          <AlertDialogDescription>
            {/* oxlint-disable-next-line react/purity -- whether the paid period is still ahead when the dialog opens */}
            {endsAt && Date.parse(endsAt) > Date.now()
              ? `The subscription stays active until ${billingDate(endsAt)} and does not renew.`
              : 'The subscription stays active until the paid period ends and does not renew.'}{' '}
            Nothing is refunded. The organization then becomes read-only and Qivo schedules deletion
            for 30 days later. Admins can export its data during that time.{' '}
            {lastExportAt
              ? `The last saved export was confirmed on ${billingDate(lastExportAt)}.`
              : 'No saved export has been confirmed yet.'}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {shown.error && (
          <p role="alert" className="text-sm text-danger">
            {shown.error}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={shown.busy}>Keep subscription</AlertDialogCancel>
          <Button type="button" variant="outline" disabled={shown.busy} onClick={onExport}>
            Export data first
          </Button>
          <AlertDialogAction
            variant="destructive"
            data-billing-cancel-confirm
            disabled={shown.busy}
            onClick={(event) => {
              event.preventDefault()
              setError('')
              setCancelling(true)
              void onCancel().then((refusal) => {
                if (refusal === null) return setOpen(false)
                setCancelling(false)
                setError(refusal)
              })
            }}
          >
            {shown.busy ? 'Cancelling…' : 'Cancel subscription'}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
