import type { FunctionReturnType } from 'convex/server'
import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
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
import { NativeSelect } from '@/components/ui/native-select'
import { useCurrentLocale, useText } from '@/i18n/text'
import {
  afterFree,
  BILLING_STATUS_LABELS,
  billingDate,
  billingError,
  billingMoney,
  billingUserPrice,
  deletionDeadline,
  FREE_PLAN_TERMS,
} from '@/lib/billingDisplay'
import { useClosingWords } from '@/lib/closingWords'
import { convex } from '@/lib/convex'
import { fmtTime } from '@/lib/dates'
import { limitSentence } from '@/lib/fieldLimits'
import { restoreFocus } from '@/lib/focusVisibility'
import { beginUpdateBlock, useUpdateBlocker } from '@/lib/updateSafety'
import { api } from '../../../convex/_generated/api'
import { FREE_PLAN_ID } from '../../../convex/lib/billingAccess'
import type { BillingPlan } from '../../../convex/lib/billingTypes'
import { LIMITS } from '../../../convex/lib/limits'
import { runAction, sendMutation } from '../convex'
import { usePlanLabels } from '../usePlanLabels'

type Translate = ReturnType<typeof useText<'adminOps'>>
type BillingMessage =
  | { key: 'freeEnded'; name: string }
  | { key: 'freeAssigned' | 'planAssigned' | 'granted' }

type Summary = FunctionReturnType<typeof api.adminBilling.orgBilling>

type Assignment = {
  orgId: string
  orgName: string
  plan: Pick<BillingPlan, 'id' | 'name'>
  endFree: boolean
  recovery: boolean
  replacesGrant: boolean
}

function freeAssignmentHint(summary: Summary, connected: boolean, t: Translate) {
  if (summary.deletion) return t('deletionScheduled')
  if (!summary.enabled) return t('enableBilling')
  if (!connected) return t('connectPaid')
  if (summary.billable_users > LIMITS.billingSeats.max) return limitSentence(LIMITS.billingSeats)
  if (!summary.can_assign_plan) return grantHint(summary, t) ?? t('checkPolar')
  return t('endingFree')
}

function grantHint({ grant_block: block, plan }: Summary, t: Translate) {
  if (!block) return plan ? null : t('assignFirst')
  if (block.reason === 'preparing') return t('preparing')
  const expiry = block.expires_at
    ? t('expiry', {
        date: billingDate(block.expires_at),
        time: fmtTime(new Date(block.expires_at)),
      })
    : null
  if (block.reason === 'subscription') {
    const reason = t('subscribed')
    return expiry ? [reason, t('unavailableAfterExpiry'), expiry].join(' ') : reason
  }
  return [expiry ?? t('checkoutPending'), t('confirmCheckout')].join(' ')
}

/* `seatsVersion` changes when the page reloads its people. The summary then
   reloads in place, so the billable counts follow invitations and cancels
   while a plan picked but not yet assigned stays picked. */
export function OrgBilling({
  orgId,
  orgName,
  seatsVersion = 0,
  onAssigned,
}: {
  orgId: string
  orgName: string
  seatsVersion?: number
  onAssigned?: (name: string, free: boolean) => void
}) {
  const t = useText('adminOps')
  const locale = useCurrentLocale()
  const [summary, setSummary] = useState<Summary | null>(null)
  const [plans, setPlans] = useState<BillingPlan[]>([])
  const [planId, setPlanId] = useState('')
  const [assignment, setAssignment] = useState<Assignment | null>(null)
  const question = useClosingWords(!!assignment, assignment)
  const [error, setError] = useState<{ cause: unknown } | null>(null)
  const [message, setMessage] = useState<BillingMessage | null>(null)
  const [busy, setBusy] = useState(false)
  const activeWrite = useRef(false)
  useUpdateBlocker(busy || (!!summary && !!planId && planId !== summary.plan?.id))
  const assignButton = useRef<HTMLButtonElement>(null)
  const grantButton = useRef<HTMLButtonElement>(null)
  const assignedPlan = useRef<HTMLParagraphElement>(null)
  // The button of the question that closed last. A question closes as its
  // write starts, and the write disables its button until it ends, so focus
  // goes back once no write runs: to the button, or to the assigned plan
  // line while the button stays disabled, as after an assignment.
  const [askedBy, setAskedBy] = useState<HTMLButtonElement | null>(null)
  useLayoutEffect(() => {
    if (!askedBy || busy) return
    setAskedBy(null)
    // focus that has moved on meanwhile stays where it is
    const active = document.activeElement
    if (active && active !== document.body && active.isConnected) return
    restoreFocus(askedBy.disabled ? assignedPlan.current : askedBy)
  }, [askedBy, busy])
  const giveFocusBack = (button: RefObject<HTMLButtonElement | null>) => (event: Event) => {
    event.preventDefault()
    setAskedBy(button.current)
  }

  const reload = useCallback(async () => {
    const [billing, catalogue] = await Promise.all([
      convex.query(api.adminBilling.orgBilling, { org_id: orgId }),
      convex.query(api.adminBilling.listPlans, {}),
    ])
    setSummary(billing)
    setPlans(catalogue.plans)
    setPlanId(billing.plan?.id ?? '')
  }, [orgId])
  useEffect(() => {
    void reload().catch((cause: unknown) => setError({ cause }))
  }, [reload])
  const countedVersion = useRef(seatsVersion)
  useEffect(() => {
    if (seatsVersion === countedVersion.current) return
    countedVersion.current = seatsVersion
    let active = true
    convex
      .query(api.adminBilling.orgBilling, { org_id: orgId })
      .then((billing) => {
        if (active) setSummary(billing)
      })
      .catch((cause: unknown) => {
        if (active) setError({ cause })
      })
    return () => {
      active = false
    }
  }, [orgId, seatsVersion])

  async function write(work: () => Promise<void>) {
    if (activeWrite.current) return
    activeWrite.current = true
    const release = beginUpdateBlock()
    setBusy(true)
    setError(null)
    setMessage(null)
    try {
      await work()
      await reload()
    } catch (cause) {
      setError({ cause })
    } finally {
      activeWrite.current = false
      setBusy(false)
      release()
    }
  }

  const canGrant = summary?.can_grant_complimentary
  const hint = summary && !canGrant && grantHint(summary, t)
  const free = summary?.status === 'free'
  const assigningFree = planId === FREE_PLAN_ID
  const recovery = !!summary && afterFree(summary)
  const available = plans.filter((plan) =>
    free || recovery
      ? !plan.archived && !!plan.polar_product_id
      : !plan.archived || plan.id === summary?.plan?.id,
  )
  const labels = usePlanLabels(available.map((plan) => plan.name))
  const canAssign = summary?.can_assign_plan && (!free || available.length > 0)
  const selected = assigningFree
    ? { id: FREE_PLAN_ID, name: labels.free }
    : available.find((plan) => plan.id === planId)
  const canSubmit =
    !busy && canAssign && !!selected && !(summary?.plan_assigned && planId === summary.plan?.id)
  const stale =
    assignment &&
    (!canSubmit ||
      assignment.orgId !== orgId ||
      assignment.plan.id !== planId ||
      assignment.endFree !== free ||
      assignment.recovery !== recovery)

  function assign() {
    if (!assignment || stale) return
    const { plan, endFree } = assignment
    void write(async () => {
      const args = { org_id: assignment.orgId, plan_id: plan.id }
      if (plan.id !== FREE_PLAN_ID && (endFree || assignment.recovery)) {
        await runAction(api.billingActions.assignRecoveryPlan, {
          ...args,
          confirm_end_free: endFree,
        })
      } else {
        await sendMutation(api.adminBilling.assignPlan, args)
      }
      onAssigned?.(plan.name, plan.id === FREE_PLAN_ID)
      setMessage(
        endFree
          ? { key: 'freeEnded', name: plan.name }
          : plan.id === FREE_PLAN_ID
            ? { key: 'freeAssigned' }
            : { key: 'planAssigned' },
      )
    })
  }
  return (
    <SettingsSection title={t('billing')} className="mb-6" data-org-billing="">
      {error && (
        <div className="mb-3">
          <p role="alert" className="text-sm text-danger">
            {billingError(error.cause)}
          </p>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => {
              setError(null)
              void reload().catch((cause: unknown) => setError({ cause }))
            }}
          >
            {t('refreshBilling')}
          </Button>
        </div>
      )}
      {message && (
        <p role="status" className="mb-3 text-sm text-text-2">
          {message.key === 'freeEnded'
            ? t(message.key, { name: labels.paid(message.name) })
            : t(message.key)}
        </p>
      )}
      {!summary && !error && (
        <p role="status" className="text-sm text-text-2">
          {t('loadingBilling')}
        </p>
      )}
      {summary && (
        <>
          <SettingsField label={t('assignedPlan')} width={550}>
            <p ref={assignedPlan} tabIndex={-1} className="text-base font-semibold">
              {!summary.plan
                ? t('noPlan')
                : free
                  ? labels.free
                  : !summary.plan_assigned
                    ? t('unassignedDefault', { name: labels.paid(summary.plan.name) })
                    : labels.paid(summary.plan.name)}
            </p>
            {free && <FieldHint>{FREE_PLAN_TERMS()}</FieldHint>}
            {!free && summary.plan && (
              <FieldHint>
                {t('assignedMinimum', {
                  price: billingUserPrice(summary.plan),
                  minimum: summary.plan.minimum_seats.toLocaleString(locale),
                })}
              </FieldHint>
            )}
          </SettingsField>
          <SettingsField label={free ? t('access') : t('subscriptionStatus')} width={550}>
            {!free && (
              <p className="text-base">
                {summary.enabled ? BILLING_STATUS_LABELS[summary.status] : t('billingDisabled')}
              </p>
            )}
            <FieldHint>
              {summary.writable ? t('canEdit') : t('readOnly')}
              {summary.cancel_at_period_end ? ` ${t('cancels')}` : ''}
            </FieldHint>
            {recovery && summary.deletion && (
              <FieldHint>
                {t('scheduledDeletion', {
                  deadline: deletionDeadline(summary.deletion.delete_after),
                })}
              </FieldHint>
            )}
          </SettingsField>
          <SettingsField label={t('currentCount')} width={550}>
            {free ? (
              <p className="text-base">{t('activeUsers', { count: summary.active_users })}</p>
            ) : (
              <p className="text-base">
                {t('billableUsers', { count: summary.billable_users })} ·{' '}
                {t('invoiceUsers', { count: summary.next_seats })}
              </p>
            )}
            {!free && summary.plan && (
              <FieldHint>
                {t('monthlyCharge', {
                  amount: billingMoney(summary.next_seat_amount_cents, summary.plan.currency),
                })}
              </FieldHint>
            )}
          </SettingsField>
          {summary.current_period_end && (
            <SettingsField label={t('periodEnds')}>
              <p className="text-base">{billingDate(summary.current_period_end)}</p>
            </SettingsField>
          )}
          {summary.complimentary_until && (
            <SettingsField label={t('complimentaryEnds')}>
              <p className="text-base">{billingDate(summary.complimentary_until)}</p>
            </SettingsField>
          )}
          {summary.sync_pending && <p className="mb-4 text-sm text-text-2">{t('syncPending')}</p>}
          {summary.sync_error && (
            <p role="alert" className="mb-4 text-sm text-danger">
              {t('syncError', { error: summary.sync_error })}
            </p>
          )}
          <SettingsGroup
            legend={t('planAssignment')}
            description={
              free
                ? freeAssignmentHint(summary, available.length > 0, t)
                : assigningFree
                  ? FREE_PLAN_TERMS()
                  : t('assignDescription')
            }
          >
            <div className="flex flex-wrap items-center gap-2">
              <NativeSelect
                data-org-billing-plan
                aria-label={t('orgPlan')}
                value={planId}
                disabled={busy || !canAssign}
                onChange={(event) => setPlanId(event.target.value)}
                className="min-w-0 max-w-full flex-auto bg-surface-1"
              >
                <option value="">{t('choosePlan')}</option>
                {available.map((plan) => (
                  <option key={plan.id} value={plan.id}>
                    {labels.paid(plan.name)}
                  </option>
                ))}
                <option value={FREE_PLAN_ID}>{labels.free}</option>
              </NativeSelect>
              <AlertDialog
                open={!!assignment}
                onOpenChange={(open) =>
                  setAssignment(
                    open && canSubmit && selected
                      ? {
                          orgId,
                          orgName,
                          plan: selected,
                          endFree: free,
                          recovery,
                          replacesGrant: !!summary.complimentary_until,
                        }
                      : null,
                  )
                }
              >
                <AlertDialogTrigger asChild>
                  <Button ref={assignButton} type="button" disabled={!canSubmit}>
                    {t('assignPlan')}
                  </Button>
                </AlertDialogTrigger>
                {question && (
                  <AlertDialogContent
                    size={question.endFree ? 'default' : 'sm'}
                    className="max-h-[calc(100dvh-2rem)] overflow-y-auto [overflow-wrap:anywhere]"
                    onCloseAutoFocus={giveFocusBack(assignButton)}
                  >
                    <AlertDialogHeader>
                      <AlertDialogTitle>
                        {question.endFree
                          ? t('endFreeQuestion', { name: question.orgName })
                          : question.plan.id === FREE_PLAN_ID
                            ? t('assignFreeQuestion')
                            : t('assignQuestion', { name: labels.paid(question.plan.name) })}
                      </AlertDialogTitle>
                      <AlertDialogDescription>
                        {question.endFree
                          ? t('endFreeExplanation', { name: labels.paid(question.plan.name) })
                          : question.plan.id === FREE_PLAN_ID
                            ? FREE_PLAN_TERMS()
                            : t('assignExplanation')}
                        {question.plan.id === FREE_PLAN_ID && question.replacesGrant
                          ? ` ${t('replaceGrant')}`
                          : ''}
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    {stale && (
                      <p role="alert" className="text-sm text-danger">
                        {t('billingChanged')}
                      </p>
                    )}
                    <AlertDialogFooter>
                      <AlertDialogCancel>
                        {question.endFree ? t('keepFree') : t('cancel')}
                      </AlertDialogCancel>
                      <AlertDialogAction
                        variant={question.endFree ? 'destructive' : 'default'}
                        disabled={!!stale}
                        onClick={assign}
                      >
                        {question.endFree ? t('endFree') : t('assignPlan')}
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                )}
              </AlertDialog>
            </div>
          </SettingsGroup>
          {!free && !assigningFree && (
            <SettingsGroup legend={t('complimentary')} description={t('grantDescription')}>
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button
                    ref={grantButton}
                    type="button"
                    className="h-auto! min-h-control max-w-full whitespace-normal"
                    data-grant-complimentary
                    disabled={busy || !canGrant}
                  >
                    {busy ? t('saving') : t('grantSixMonths')}
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent size="sm" onCloseAutoFocus={giveFocusBack(grantButton)}>
                  <AlertDialogHeader>
                    <AlertDialogTitle>{t('grantQuestion')}</AlertDialogTitle>
                    <AlertDialogDescription>{t('grantExplanation')}</AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
                    <AlertDialogAction
                      onClick={() =>
                        void write(async () => {
                          await sendMutation(api.adminBilling.grantComplimentary, {
                            org_id: orgId,
                            months: 6,
                          })
                          setMessage({ key: 'granted' })
                        })
                      }
                    >
                      {t('grantAccess')}
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
              {hint && <FieldHint>{hint}</FieldHint>}
            </SettingsGroup>
          )}
        </>
      )}
    </SettingsSection>
  )
}
