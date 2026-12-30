/* Where the account's desktop alerts appear, Most recently active session or All
   enabled sessions (convex/notifications.ts settings and setDelivery).

   It reads the setting live on the visibility gate (lib/liveView.ts
   useLiveView), so its read stops while the tab is hidden; the leader tab's
   own watch of the same query is not a view's and runs on
   (lib/notificationLeader.ts). It keeps its last answer, so on a return it
   shows that value marked as refreshing, with the select disabled, until
   the new answer comes. It shows no choice as saved before the server
   answered, and says so on a failure, with Try again. A choice saves
   through the store (P.setNotificationDelivery); while it runs the select
   is disabled and shows the choice, and once it answers the read owns what
   shows, so a newer choice from another tab wins, and a toast says it
   saved. A refusal returns the select to the read's value and toasts the
   server's sentence, the demo's change limit included.

   It chooses destinations only: it turns no alert on, asks for no
   permission and changes no switch of the desktop app. Its line about this
   browser or app reads lib/notify.ts canNotify and watchCapability, with
   no server read. */
import { useEffect, useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { NativeSelect } from '@/components/ui/native-select'
import { api } from '../../../convex/_generated/api'
import { SettingsField } from '../../components/settingsPage'
import { useText } from '../../i18n/text'
import { useLiveView } from '../../lib/liveView'
import type { Delivery } from '../../lib/notificationLeader'
import { canNotify, watchCapability } from '../../lib/notify'
import { useUpdateBlocker } from '../../lib/updateSafety'
import { P } from '../../store/planner'

/* The sentence of a refused save, as the server words it in a
   ConvexError's data. */
function refusalText(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'data' in error) {
    const { data } = error
    if (typeof data === 'object' && data !== null && 'message' in data) {
      const { message } = data
      if (typeof message === 'string' && message) return message
    }
  }
}

/** The line that says whether this browser or desktop app can show alerts,
    which follows canNotify(). */
function useCapabilityLine(hasSwitch: boolean): string {
  const t = useText('settings')
  const [can, setCan] = useState(canNotify)
  useEffect(() => {
    setCan(canNotify())
    return watchCapability(setCan)
  }, [])
  if (typeof window !== 'undefined' && window.qivoDesktop) {
    if (can) return t('desktopAlerts')
    return hasSwitch ? t('desktopAlertsOff') : t('desktopAlertsUnavailable')
  }
  return can ? t('browserAlerts') : t('browserAlertsUnavailable')
}

/** The Notification delivery field, on the server's setting. */
export function NotificationDeliveryField() {
  const t = useText('settings')
  const id = useId()
  const choices: { value: Delivery; label: string }[] = [
    { value: 'recent', label: t('recentSession') },
    { value: 'all', label: t('allSessions') },
  ]
  const hints: Record<Delivery, string> = {
    recent: t('recentHint'),
    all: t('allHint'),
  }
  const view = useLiveView<{ delivery: Delivery }>(api.notifications.settings, '{}')
  // the last answer, which shows marked as refreshing until the next one
  const [held, setHeld] = useState<Delivery | null>(null)
  const [saving, setSaving] = useState<Delivery | null>(null)
  const desktop = typeof window !== 'undefined' ? window.qivoDesktop : undefined
  const hasSwitch = !!(
    desktop?.isElectron &&
    desktop.settings &&
    desktop.notifications.supported &&
    desktop.notifications.permission !== 'unsupported'
  )
  const capability = useCapabilityLine(hasSwitch)
  useUpdateBlocker(saving !== null)
  const current = view.value?.delivery
  useEffect(() => {
    if (current !== undefined) setHeld(current)
  }, [current])
  const failed = view.error !== undefined && current === undefined
  const shown = saving ?? current ?? held
  const refreshing = current === undefined && held !== null && !failed

  const choose = async (delivery: Delivery) => {
    if (saving !== null || current === undefined || delivery === current) return
    setSaving(delivery)
    try {
      await P.setNotificationDelivery(delivery)
      window.showToast?.(t('deliverySaved'))
    } catch (failure) {
      window.showToast?.(refusalText(failure) ?? t('deliverySaveFailed'), 'error')
    } finally {
      setSaving(null)
    }
  }

  if (failed)
    return (
      <div
        role="alert"
        data-notification-delivery-state="unavailable"
        className="space-y-2 text-sm"
      >
        <p className="text-danger">{t('deliveryFailed')}</p>
        <Button type="button" onClick={view.retry}>
          {t('tryAgain')}
        </Button>
      </div>
    )
  if (shown === null)
    return (
      <p role="status" data-notification-delivery-state="loading" className="text-sm text-text-2">
        {t('loadingDelivery')}
      </p>
    )
  const hintId = `${id}-hint`
  return (
    <div
      data-notification-delivery-state={
        saving !== null ? 'saving' : refreshing ? 'refreshing' : 'ready'
      }
      aria-busy={refreshing || saving !== null || undefined}
    >
      <SettingsField
        label={t('notificationDelivery')}
        width={400}
        hint={
          <span id={hintId}>
            {hints[shown]}
            <br />
            {hasSwitch ? t('enableDesktop') : !desktop ? t('enableBrowser') : t('alertsUnchanged')}
          </span>
        }
      >
        <NativeSelect
          value={shown}
          data-notification-delivery={shown}
          aria-label={t('notificationDelivery')}
          aria-describedby={hintId}
          disabled={saving !== null || refreshing}
          onChange={(e) => {
            const choice = choices.find((c) => c.value === e.target.value)
            if (choice) void choose(choice.value)
          }}
          className="h-control min-w-60 max-w-full bg-surface-1 font-sans text-base"
        >
          {choices.map((choice) => (
            <option key={choice.value} value={choice.value}>
              {choice.label}
            </option>
          ))}
        </NativeSelect>
      </SettingsField>
      <p data-notification-capability className="-mt-3 text-sm text-text-2">
        {capability}
      </p>
    </div>
  )
}
