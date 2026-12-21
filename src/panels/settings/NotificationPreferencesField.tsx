import type { FunctionReturnType } from 'convex/server'
import { useId, useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { api } from '../../../convex/_generated/api'
import { SettingsField } from '../../components/settingsPage'
import { DEMO_MODE } from '../../lib/demoMode'
import { useKeptLiveView } from '../../lib/liveView'
import { P } from '../../store/planner'

type Preferences = FunctionReturnType<typeof api.notifications.preferences>

const reasons = [
  ['mention', 'Mentions in comments and descriptions'],
  ['assignment', 'Tasks assigned by others or handed back to you'],
  ['own_agent_assignment', 'Tasks assigned to you by your agents'],
  ['review', 'Ready for your review'],
  ['comment', 'Comments from others on tasks you follow'],
  ['own_agent_comment', 'Comments from your agents on tasks you follow'],
  ['status', 'Status changes on tasks you follow'],
  ['other', 'Other changes on tasks you follow'],
] as const
const channels = [
  ['inbox', 'Inbox'],
  ['email', 'Email'],
] as const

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
  const id = useId()
  const [pending, setPending] = useState<boolean | null>(null)
  const disabled = refreshing || (DEMO_MODE && channel === 'email')
  const save = async (on: boolean) => {
    if (disabled || pending !== null || on === enabled) return
    setPending(on)
    if (await P.setNotificationPreference({ channel, category, enabled: on }))
      window.showToast?.('Notification preference saved.')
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
        <p className="text-danger">Notification preferences couldn't be loaded.</p>
        <Button type="button" onClick={view.retry}>
          Try again
        </Button>
      </div>
    )
  if (!preferences)
    return (
      <p role="status" className="mb-6 text-sm text-text-2">
        Loading notification preferences…
      </p>
    )

  const refreshing = view.state === 'refreshing'
  return (
    <SettingsField
      label="Choose which updates to receive across all your organizations and devices."
      width={520}
      hint={
        DEMO_MODE
          ? 'Email notifications are unavailable in the demo.'
          : 'Qivo emails you five minutes after the latest update on a task. It groups updates and skips any you’ve read in your Inbox.'
      }
    >
      <table
        ref={table}
        aria-label="Task notifications"
        aria-busy={refreshing}
        className="w-full table-fixed text-sm"
      >
        <thead>
          <tr className="text-text-2">
            <th scope="col" className="py-2 text-left font-normal">
              Activity
            </th>
            {channels.map(([channel, label]) => (
              <th key={channel} scope="col" className="w-14 text-center font-normal sm:w-20">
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
                    label={`${label} for ${reason}`}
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
