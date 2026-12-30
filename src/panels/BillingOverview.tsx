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
  billingError,
  billingMoney,
  billingUserPrice,
  dateBeforePeriod,
  deletionDeadline,
  FREE_PLAN_TERMS,
} from '@/lib/billingDisplay'
import { useClosingWords } from '@/lib/closingWords'
import { limitSentence } from '@/lib/fieldLimits'
import { restoreFocus } from '@/lib/focusVisibility'
import { useFocusWhenGone } from '@/lib/focusWhenGone'
import type { BillingDetails } from '../../convex/lib/billingTypes'
import { LIMITS } from '../../convex/lib/limits'
import { useCurrentLocale, useText } from '../i18n/text'
import { type AccountListKind, BillingAccountNames } from './BillingAccountNames'

export type CancellationResult = string | { cause: unknown } | null

/** The sentence under the status: what the organization can do now and
 * what happens next. */
function statusExplanation(
  billing: BillingDetails,
  t: ReturnType<typeof useText<'billing'>>,
): string {
  if (billing.deletion) {
    const scheduled = t('readOnlyDeletion', {
      deadline: deletionDeadline(billing.deletion.delete_after),
    })
    const action =
      billing.deletion.reason === 'requested' ? t('stopDeletion') : t('subscribeToKeep')
    return [scheduled, action].join(' ')
  }
  if (!billing.enabled) return t('billingOff')
  if (billing.status === 'complimentary') return t('complimentary')
  if (billing.cancel_at_period_end && billing.writable)
    return t('cancelledPeriod', { date: dateBeforePeriod(billing.current_period_end) })
  // Between the period end and Polar's confirmation that the subscription ended
  if (billing.cancel_at_period_end && billing.status !== 'past_due') return t('endedPeriod')
  if (billing.status === 'past_due') return t('pastDue')
  if (!billing.writable && billing.checkout_due_at)
    return t('readOnlyUntil', { date: dateBeforePeriod(billing.checkout_due_at) })
  if (!billing.writable) return t('readOnly')
  return t('renews')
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
  onCancel: () => Promise<CancellationResult>
  onExport: () => void
}) {
  const t = useText('billing')
  const locale = useCurrentLocale()
  const plan = billing.plan
  // where focus goes once Cancel subscription has closed without its button
  const portal = useRef<HTMLButtonElement>(null)
  const status = useRef<HTMLParagraphElement>(null)
  useFocusWhenGone(billing.status !== 'free', () => status.current)
  if (billing.status === 'free')
    return (
      <SettingsSection
        title={t('plan')}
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
        <FieldHint>{FREE_PLAN_TERMS()}</FieldHint>
        {billing.deletion && <FieldHint>{statusExplanation(billing, t)}</FieldHint>}
      </SettingsSection>
    )
  return (
    <>
      <SettingsSection
        title={t('subscription')}
        data-billing-subscription=""
        aria-busy={refreshing || undefined}
      >
        <SettingsField label={t('plan')} width={550}>
          <p data-billing-plan className="text-base font-semibold">
            {plan?.name ?? t('noPlan')}
          </p>
          {plan && (
            <FieldHint>
              {t('minimumSeats', { price: billingUserPrice(plan), count: plan.minimum_seats })}{' '}
              {billing.plan_assigned ? t('planAssigned') : t('futurePlan')}
            </FieldHint>
          )}
        </SettingsField>
        <SettingsField label={t('status')} width={550} hint={statusExplanation(billing, t)}>
          <p ref={status} tabIndex={-1} data-billing-status className="text-base">
            {billing.enabled ? BILLING_STATUS_LABELS[billing.status] : t('notEnabled')}
          </p>
        </SettingsField>
        {billing.complimentary_until && billing.status === 'complimentary' && (
          <SettingsField label={t('complimentaryEnds')} width={550}>
            <p className="text-base">{billingDate(billing.complimentary_until)}</p>
            <FieldHint>{t('complimentaryTerms')}</FieldHint>
          </SettingsField>
        )}
        {/* An ended subscription renews nothing, and a pending deletion shows its own date. */}
        {billing.current_period_end &&
          !billing.deletion &&
          (billing.status !== 'canceled' || billing.cancel_at_period_end) && (
            <SettingsField
              label={billing.cancel_at_period_end ? t('subscriptionEnds') : t('nextRenewal')}
              width={550}
            >
              <p className="text-base">{billingDate(billing.current_period_end)}</p>
            </SettingsField>
          )}
        {plan && (
          <SettingsGroup legend={t('sharedAllowances')}>
            <p className="text-sm text-text-2">
              {t('allowances', {
                storage: plan.storage_gb_per_seat.toLocaleString(locale),
                count: plan.api_calls_per_seat,
                minimum: plan.minimum_storage_gb.toLocaleString(locale),
              })}
            </p>
            <FieldHint>
              {t('extraCosts', {
                storagePrice: billingMoney(plan.storage_block_price_cents, plan.currency),
                apiPrice: billingMoney(plan.api_block_price_cents, plan.currency),
                count: plan.api_block_size,
              })}
            </FieldHint>
          </SettingsGroup>
        )}
        <SettingsGroup legend={t('paymentInvoices')}>
          <div className="flex flex-wrap items-center gap-2">
            {billing.checkout_available && (
              <Button type="button" data-billing-checkout disabled={busy} onClick={onCheckout}>
                {busy ? t('opening') : t('subscribe')}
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
                {busy ? t('opening') : t('manageBilling')}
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
              ? t('subscribeFrom', { date: dateBeforePeriod(billing.complimentary_until) })
              : !billing.configured
                ? t('paymentUnavailable')
                : t('paymentDetails')}
          </FieldHint>
        </SettingsGroup>
      </SettingsSection>
      <SettingsSection title={t('users')} description={t('usersDescription')} data-billing-users="">
        <SettingsField label={t('billableUsers')} width={550}>
          <p data-seat-count className="text-base font-semibold">
            {t('activeCount', { count: billing.billable_users })}
          </p>
        </SettingsField>
        <SettingsField label={t('inactiveUsers')} width={550}>
          <p data-billing-inactive-count className="text-base font-semibold">
            {t('inactiveCount', { count: billing.inactive_users })}
          </p>
        </SettingsField>
        {billing.invited_users_with_own_billing > 0 && (
          <SettingsField label={t('ownBilling')} width={550}>
            <p data-billing-own-count className="text-base">
              {billing.invited_users_with_own_billing.toLocaleString(locale)}
            </p>
          </SettingsField>
        )}
        {plan && (
          <SettingsField label={t('monthlyCharge')} width={550} hint={t('chargeHint')}>
            <p data-billing-estimate className="text-base">
              {t(billing.next_seats > billing.billable_users ? 'minimumCharge' : 'charge', {
                price: billingMoney(billing.next_seat_amount_cents, plan.currency),
                count: billing.next_seats,
              })}
            </p>
          </SettingsField>
        )}
        {billing.sync_pending && <FieldHint>{t('syncPending')}</FieldHint>}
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
              {t('syncError')}
            </p>
          )
        )}
        <SettingsGroup legend={t('billableAccounts')}>
          <NameList kind="billable" orgId={orgId} refresh={refresh}>
            {t('whoCounts')}
          </NameList>
        </SettingsGroup>
        <SettingsGroup legend={t('nonBillableAccounts')}>
          <NameList kind="non_billable" orgId={orgId} refresh={refresh}>
            {t('whoDoesNotCount')}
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
  onCancel: () => Promise<CancellationResult>
  onExport: () => void
  focusAfter: () => HTMLElement | null
}) {
  const t = useText('billing')
  const [open, setOpen] = useState(false)
  const [error, setError] = useState<CancellationResult>(null)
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
        else setError(null)
      }}
    >
      {/* the trigger takes focus back once the dialog has closed */}
      {available && (
        <AlertDialogTrigger asChild>
          <Button ref={opener} type="button" variant="outline" data-billing-cancel disabled={busy}>
            {t('cancelSubscription')}
          </Button>
        </AlertDialogTrigger>
      )}
      <AlertDialogContent
        ref={question}
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto [overflow-wrap:anywhere]"
        onCloseAutoFocus={(event) => {
          if (opener.current?.isConnected) return
          event.preventDefault()
          restoreFocus(focusAfter())
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{t('cancelQuestion')}</AlertDialogTitle>
          <AlertDialogDescription>
            {/* oxlint-disable-next-line react/purity -- whether the paid period is still ahead when the dialog opens */}
            {endsAt && Date.parse(endsAt) > Date.now()
              ? t('activeUntil', { date: billingDate(endsAt) })
              : t('activeUntilEnd')}{' '}
            {t('cancellationTerms')}{' '}
            {lastExportAt
              ? t('lastExport', { date: dateBeforePeriod(lastExportAt) })
              : t('noExportConfirmed')}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {shown.error && (
          <p role="alert" className="text-sm text-danger">
            {typeof shown.error === 'string' ? shown.error : billingError(shown.error.cause)}
          </p>
        )}
        <AlertDialogFooter className="sm:flex-wrap">
          <AlertDialogCancel disabled={shown.busy}>{t('keepSubscription')}</AlertDialogCancel>
          <Button type="button" variant="outline" disabled={shown.busy} onClick={onExport}>
            {t('exportFirst')}
          </Button>
          <AlertDialogAction
            variant="destructive"
            data-billing-cancel-confirm
            disabled={shown.busy}
            onClick={(event) => {
              event.preventDefault()
              setError(null)
              setCancelling(true)
              void onCancel().then((refusal) => {
                if (refusal === null) return setOpen(false)
                setCancelling(false)
                setError(refusal)
              })
            }}
          >
            {shown.busy ? t('cancelling') : t('cancelSubscription')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
