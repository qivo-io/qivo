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
  BILLING_STATUS_LABELS,
  billingDate,
  billingError,
  billingMoney,
  billingUserPrice,
  FREE_PLAN_TERMS,
} from '@/lib/billingDisplay'
import { convex } from '@/lib/convex'
import { fmtTime } from '@/lib/dates'
import { restoreFocus } from '@/lib/focusVisibility'
import { beginUpdateBlock, useUpdateBlocker } from '@/lib/updateSafety'
import { api } from '../../../convex/_generated/api'
import { type BillingPlan, FREE_PLAN_ID } from '../../../convex/lib/billingTypes'
import { sendMutation } from '../convex'

type Summary = FunctionReturnType<typeof api.adminBilling.orgBilling>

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
  seatsVersion = 0,
  onAssigned,
}: {
  orgId: string
  seatsVersion?: number
  onAssigned?: (name: string) => void
}) {
  const [summary, setSummary] = useState<Summary | null>(null)
  const [plans, setPlans] = useState<BillingPlan[]>([])
  const [planId, setPlanId] = useState('')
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

  const canAssign = summary?.can_assign_plan
  const canGrant = summary?.can_grant_complimentary
  const hint = summary && !canGrant && grantHint(summary)
  const free = summary?.status === 'free'
  const assigningFree = planId === FREE_PLAN_ID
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
                ? undefined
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
                {plans
                  .filter((plan) => !plan.archived || plan.id === summary.plan?.id)
                  .map((plan) => (
                    <option key={plan.id} value={plan.id}>
                      {plan.name}
                    </option>
                  ))}
                <option value={FREE_PLAN_ID}>Free</option>
              </NativeSelect>
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button
                    ref={assignButton}
                    type="button"
                    disabled={
                      busy ||
                      !canAssign ||
                      !planId ||
                      (summary.plan_assigned && planId === summary.plan?.id)
                    }
                  >
                    Assign plan
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent size="sm" onCloseAutoFocus={giveFocusBack(assignButton)}>
                  <AlertDialogHeader>
                    <AlertDialogTitle>
                      {assigningFree ? 'Assign Free?' : 'Assign this billing plan?'}
                    </AlertDialogTitle>
                    <AlertDialogDescription>
                      {assigningFree
                        ? FREE_PLAN_TERMS
                        : 'This sets the terms used when the organization subscribes. Existing subscriptions keep their current terms.'}
                      {assigningFree && summary.complimentary_until
                        ? ' Free replaces the current grant of complimentary access.'
                        : ''}
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Cancel</AlertDialogCancel>
                    <AlertDialogAction
                      onClick={() =>
                        void write(async () => {
                          await sendMutation(api.adminBilling.assignPlan, {
                            org_id: orgId,
                            plan_id: planId,
                          })
                          const name = assigningFree
                            ? BILLING_STATUS_LABELS.free
                            : plans.find((plan) => plan.id === planId)?.name
                          if (name) onAssigned?.(name)
                          setMessage(
                            assigningFree
                              ? 'Free assigned.'
                              : 'Plan assigned. It will be preserved when this organization subscribes.',
                          )
                        })
                      }
                    >
                      Assign plan
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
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
