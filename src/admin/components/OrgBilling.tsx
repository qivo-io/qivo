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

type Summary = FunctionReturnType<typeof api.adminBilling.orgBilling>

type Assignment = {
  orgId: string
  orgName: string
  plan: Pick<BillingPlan, 'id' | 'name'>
  endFree: boolean
  recovery: boolean
  replacesGrant: boolean
}

function freeAssignmentHint(summary: Summary, connected: boolean) {
  if (summary.deletion) return 'This organization is scheduled for deletion.'
  if (!summary.enabled) return 'Billing must be enabled before you can end Free.'
  if (!connected) return 'Connect a paid plan to Polar in Billing plans before ending Free.'
  if (summary.billable_users > LIMITS.billingSeats.max) return limitSentence(LIMITS.billingSeats)
  if (!summary.can_assign_plan)
    return grantHint(summary) ?? 'Check the Polar configuration before ending Free.'
  return 'Assigning a paid plan ends Free and makes the organization read-only until it subscribes.'
}

function grantHint({ grant_block: block, plan }: Summary) {
  if (!block) return plan ? null : 'Assign a plan before granting complimentary access.'
  if (block.reason === 'preparing')
    return 'Checkout is being prepared. Reopen this organization in a moment.'
  const expiry = block.expires_at
    ? `Checkout expiry: ${billingDate(block.expires_at)} at ${fmtTime(new Date(block.expires_at))} (local time).`
    : null
  if (block.reason === 'subscription') {
    const reason = 'This organization has already subscribed through Polar.'
    return expiry
      ? `${reason} Complimentary access stays unavailable even after checkout expires. ${expiry}`
      : reason
  }
  return `${expiry ?? 'Checkout is pending.'} Qivo needs Polar to confirm that checkout ended without a subscription. Reopen this organization to check again. If the button stays disabled, review the checkout in Polar.`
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
  onAssigned?: (name: string) => void
}) {
  const [summary, setSummary] = useState<Summary | null>(null)
  const [plans, setPlans] = useState<BillingPlan[]>([])
  const [planId, setPlanId] = useState('')
  const [assignment, setAssignment] = useState<Assignment | null>(null)
  const question = useClosingWords(!!assignment, assignment)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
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
    void reload().catch((cause: unknown) => setError(billingError(cause)))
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
        if (active) setError(billingError(cause))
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
    setError('')
    setMessage('')
    try {
      await work()
      await reload()
    } catch (cause) {
      setError(billingError(cause))
    } finally {
      activeWrite.current = false
      setBusy(false)
      release()
    }
  }

  const canGrant = summary?.can_grant_complimentary
  const hint = summary && !canGrant && grantHint(summary)
  const free = summary?.status === 'free'
  const assigningFree = planId === FREE_PLAN_ID
  const recovery = !!summary && afterFree(summary)
  const available = plans.filter((plan) =>
    free || recovery
      ? !plan.archived && !!plan.polar_product_id
      : !plan.archived || plan.id === summary?.plan?.id,
  )
  const canAssign = summary?.can_assign_plan && (!free || available.length > 0)
  const selected = assigningFree
    ? { id: FREE_PLAN_ID, name: BILLING_STATUS_LABELS.free }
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
      onAssigned?.(plan.name)
      setMessage(
        endFree
          ? `Free ended. ${plan.name} assigned. No automatic charge.`
          : plan.id === FREE_PLAN_ID
            ? 'Free assigned.'
            : 'Plan assigned. It will be preserved when this organization subscribes.',
      )
    })
  }
  return (
    <SettingsSection title="Billing" className="mb-6" data-org-billing="">
      {error && (
        <div className="mb-3">
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => {
              setError('')
              void reload().catch((cause: unknown) => setError(billingError(cause)))
            }}
          >
            Refresh billing
          </Button>
        </div>
      )}
      {message && (
        <p role="status" className="mb-3 text-sm text-text-2">
          {message}
        </p>
      )}
      {!summary && !error && (
        <p role="status" className="text-sm text-text-2">
          Loading billing…
        </p>
      )}
      {summary && (
        <>
          <SettingsField label="Assigned plan" width={550}>
            <p ref={assignedPlan} tabIndex={-1} className="text-base font-semibold">
              {summary.plan?.name ?? 'No plan assigned'}
              {summary.plan && !summary.plan_assigned ? ' (default; not assigned yet)' : ''}
            </p>
            {free && <FieldHint>{FREE_PLAN_TERMS}</FieldHint>}
            {!free && summary.plan && (
              <FieldHint>
                {billingUserPrice(summary.plan)}, {summary.plan.minimum_seats}-user minimum.
              </FieldHint>
            )}
          </SettingsField>
          <SettingsField label={free ? 'Access' : 'Subscription status'} width={550}>
            {!free && (
              <p className="text-base">
                {summary.enabled ? BILLING_STATUS_LABELS[summary.status] : 'Billing not enabled'}
              </p>
            )}
            <FieldHint>
              {summary.writable ? 'Organization can edit.' : 'Organization is read-only.'}
              {summary.cancel_at_period_end ? ' Cancels at period end.' : ''}
            </FieldHint>
            {recovery && summary.deletion && (
              <FieldHint>
                Deletion is scheduled for {deletionDeadline(summary.deletion.delete_after)}. Admins
                can subscribe to keep the organization or export its data before then.
              </FieldHint>
            )}
          </SettingsField>
          <SettingsField label="Current count" width={550}>
            {free ? (
              <p className="text-base">
                {summary.active_users} active user{summary.active_users === 1 ? '' : 's'}
              </p>
            ) : (
              <p className="text-base">
                {summary.billable_users} billable users · {summary.next_seats} users on the next
                invoice
              </p>
            )}
            {!free && summary.plan && (
              <FieldHint>
                Monthly user charge at this count:{' '}
                {billingMoney(summary.next_seat_amount_cents, summary.plan.currency)} before tax and
                extra usage.
              </FieldHint>
            )}
          </SettingsField>
          {summary.current_period_end && (
            <SettingsField label="Current period ends">
              <p className="text-base">{billingDate(summary.current_period_end)}</p>
            </SettingsField>
          )}
          {summary.complimentary_until && (
            <SettingsField label="Complimentary access ends">
              <p className="text-base">{billingDate(summary.complimentary_until)}</p>
            </SettingsField>
          )}
          {summary.sync_pending && (
            <p className="mb-4 text-sm text-text-2">Seat quantity synchronization is pending.</p>
          )}
          {summary.sync_error && (
            <p role="alert" className="mb-4 text-sm text-danger">
              Latest payment synchronization error: {summary.sync_error}
            </p>
          )}
          <SettingsGroup
            legend="Plan assignment"
            description={
              free
                ? freeAssignmentHint(summary, available.length > 0)
                : assigningFree
                  ? FREE_PLAN_TERMS
                  : 'Assign a plan before the organization starts checkout. Existing subscriptions keep their terms.'
            }
          >
            <div className="flex flex-wrap items-center gap-2">
              <NativeSelect
                aria-label="Organization billing plan"
                value={planId}
                disabled={busy || !canAssign}
                onChange={(event) => setPlanId(event.target.value)}
                className="min-w-0 max-w-full flex-1 bg-surface-1"
              >
                <option value="">Choose a plan</option>
                {available.map((plan) => (
                  <option key={plan.id} value={plan.id}>
                    {plan.name}
                  </option>
                ))}
                <option value={FREE_PLAN_ID}>Free</option>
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
                    Assign plan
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
                          ? `End Free for ${question.orgName}?`
                          : question.plan.id === FREE_PLAN_ID
                            ? 'Assign Free?'
                            : 'Assign this billing plan?'}
                      </AlertDialogTitle>
                      <AlertDialogDescription>
                        {question.endFree
                          ? `Assigning ${question.plan.name} makes the organization read-only for 30 days, starting now. Deletion is scheduled for the end of that period unless an admin subscribes. Admins can export its data before then. There is no automatic charge.`
                          : question.plan.id === FREE_PLAN_ID
                            ? FREE_PLAN_TERMS
                            : 'This sets the terms used when the organization subscribes. Existing subscriptions keep their current terms.'}
                        {question.plan.id === FREE_PLAN_ID && question.replacesGrant
                          ? ' Free replaces the current grant of complimentary access.'
                          : ''}
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    {stale && (
                      <p role="alert" className="text-sm text-danger">
                        Billing details changed. Close this dialog and review the plan again.
                      </p>
                    )}
                    <AlertDialogFooter>
                      <AlertDialogCancel>
                        {question.endFree ? 'Keep Free' : 'Cancel'}
                      </AlertDialogCancel>
                      <AlertDialogAction
                        variant={question.endFree ? 'destructive' : 'default'}
                        disabled={!!stale}
                        onClick={assign}
                      >
                        {question.endFree ? 'End Free' : 'Assign plan'}
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                )}
              </AlertDialog>
            </div>
          </SettingsGroup>
          {!free && !assigningFree && (
            <SettingsGroup
              legend="Complimentary access"
              description="Grant six calendar months without a card. User charges and extra usage are waived during the grant. Admins receive automatic reminders and can subscribe themselves."
            >
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button
                    ref={grantButton}
                    type="button"
                    data-grant-complimentary
                    disabled={busy || !canGrant}
                  >
                    {busy ? 'Saving…' : 'Grant six months of complimentary access'}
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent size="sm" onCloseAutoFocus={giveFocusBack(grantButton)}>
                  <AlertDialogHeader>
                    <AlertDialogTitle>Grant six months of complimentary access?</AlertDialogTitle>
                    <AlertDialogDescription>
                      User charges and extra usage are waived until the grant ends. The assigned
                      plan remains unchanged.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Cancel</AlertDialogCancel>
                    <AlertDialogAction
                      onClick={() =>
                        void write(async () => {
                          await sendMutation(api.adminBilling.grantComplimentary, {
                            org_id: orgId,
                            months: 6,
                          })
                          setMessage(
                            'Six months of complimentary access granted. The assigned plan is unchanged.',
                          )
                        })
                      }
                    >
                      Grant access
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
