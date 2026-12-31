import type { FunctionReturnType } from 'convex/server'
import { useId, useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { api } from '../../../convex/_generated/api'
import { SettingsField } from '../../components/settingsPage'
import { useText } from '../../i18n/text'
import { DEMO_MODE } from '../../lib/demoMode'
import { useKeptLiveView } from '../../lib/liveView'
import { P } from '../../store/planner'

type Preferences = FunctionReturnType<typeof api.notifications.preferences>

function PreferenceCheckbox({
  category,
  channel,
  label,
  enabled,
  refreshing,
}: {
  category: Preferences['inbox'][number]
  channel: keyof Preferences
  label: string
  enabled: boolean
  refreshing: boolean
}) {
  const t = useText('settings')
  const id = useId()
  const [pending, setPending] = useState<boolean | null>(null)
  const disabled = refreshing || (DEMO_MODE && channel === 'email')
  const save = async (on: boolean) => {
    if (disabled || pending !== null || on === enabled) return
    setPending(on)
    if (await P.setNotificationPreference({ channel, category, enabled: on }))
      window.showToast?.(t('notificationSaved'))
    setPending(null)
  }
  return (
    <label
      htmlFor={id}
      className="flex min-h-11 cursor-pointer items-center justify-center rounded-md not-has-aria-disabled:hover:bg-hover has-disabled:cursor-not-allowed"
    >
      <Checkbox
        id={id}
        aria-label={label}
        checked={pending ?? enabled}
        aria-busy={pending !== null}
        aria-disabled={pending !== null || disabled}
        disabled={disabled}
        className="aria-busy:opacity-60"
        onCheckedChange={(on) => void save(on === true)}
      />
    </label>
  )
}

export function NotificationPreferencesField({ linked }: { linked: boolean }) {
  const t = useText('settings')
  const reasons = [
    ['mention', t('mentions')],
    ['assignment', t('assigned')],
    ['own_agent_assignment', t('agentAssigned')],
    ['review', t('review')],
    ['comment', t('comments')],
    ['own_agent_comment', t('agentComments')],
    ['done', t('markedDone', { done: P.statusOf('done')!.name })],
    ['status', t('status')],
    ['other', t('otherChanges')],
  ] as const
  const channels = [
    ['inbox', t('inbox')],
    ['email', t('email')],
  ] as const
  const view = useKeptLiveView<Preferences>(api.notifications.preferences, '{}')
  const preferences = view.value
  const table = useRef<HTMLTableElement>(null)
  const loaded = preferences !== null
  useLayoutEffect(() => {
    if (linked && loaded) table.current?.closest('fieldset')?.scrollIntoView?.({ block: 'start' })
  }, [linked, loaded])

  if (view.state === 'failed')
    return (
      <div role="alert" className="mb-6 space-y-2 text-sm">
        <p className="text-danger">{t('notificationFailed')}</p>
        <Button type="button" onClick={view.retry}>
          {t('tryAgain')}
        </Button>
      </div>
    )
  if (!preferences)
    return (
      <p role="status" className="mb-6 text-sm text-text-2">
        {t('loadingNotifications')}
      </p>
    )

  const refreshing = view.state === 'refreshing'
  return (
    <SettingsField
      label={t('chooseUpdates')}
      width={520}
      hint={DEMO_MODE ? t('demoEmail') : t('emailHint')}
    >
      <table
        ref={table}
        aria-label={t('taskNotifications')}
        aria-busy={refreshing}
        className="w-full table-fixed text-sm"
      >
        <thead>
          <tr className="text-text-2">
            <th scope="col" className="py-2 text-left font-normal">
              {t('activity')}
            </th>
            {channels.map(([channel, label]) => (
              <th
                key={channel}
                scope="col"
                className="w-14 wrap-anywhere text-center font-normal sm:w-20"
              >
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {reasons.map(([category, reason]) => (
            <tr key={category} className="border-t border-border">
              <th scope="row" className="py-2 pr-2 text-left font-normal">
                {reason}
              </th>
              {channels.map(([channel, label]) => (
                <td key={channel}>
                  <PreferenceCheckbox
                    category={category}
                    channel={channel}
                    label={t('notificationLabel', { channel: label, reason })}
                    enabled={preferences[channel].includes(category)}
                    refreshing={refreshing}
                  />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </SettingsField>
  )
}
