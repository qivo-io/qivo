import { useEffect, useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { PageTitle, SettingsSection } from '../../components/settingsPage'
import { useFocusWhenGone } from '../../lib/focusWhenGone'
import { noteCapabilityChange } from '../../lib/notify'
import { useUpdateBlocker } from '../../lib/updateSafety'
import { SettingsSwitch } from './controls'

const fields = [
  {
    key: 'startAtLogin',
    label: 'Start Qivo at logon',
    hint: 'Start in the system tray when you sign in to your computer.',
  },
  {
    key: 'closeToTray',
    label: 'Close to tray',
    hint: 'Keep Qivo running in the system tray when you close the window.',
  },
  {
    key: 'minimizeToTray',
    label: 'Minimize to tray',
    hint: 'Hide Qivo in the system tray when you minimize the window.',
  },
  {
    key: 'showNotifications',
    label: 'Show notifications',
    hint: 'Show desktop alerts for Inbox messages and app updates.',
  },
] satisfies { key: keyof QivoDesktopSettings; label: string; hint: string }[]

function Retry({ busy, onClick }: { busy: boolean; onClick: () => void }) {
  return (
    <Button
      type="button"
      className="mt-3 aria-disabled:cursor-default! aria-disabled:opacity-55"
      aria-disabled={busy || undefined}
      onClick={busy ? undefined : onClick}
    >
      Retry
    </Button>
  )
}

/** Native preferences are local to this installation and save through the shell. */
export function DesktopSettingsPage({
  settings,
}: {
  settings: NonNullable<QivoDesktopBridge['settings']>
}) {
  const id = useId()
  const [values, setValues] = useState<QivoDesktopSettingsSnapshot | null>(null)
  const [saving, setSaving] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loadAttempt, setLoadAttempt] = useState(0)
  useUpdateBlocker(saving)
  const showLoadRetry = !values && (loadError !== null || loadAttempt > 0)
  const startupSwitch = () => document.getElementById(`${id}-startAtLogin`)
  useFocusWhenGone(showLoadRetry, startupSwitch)
  useFocusWhenGone(!!values?.startAtLoginError, startupSwitch)

  useEffect(() => {
    let active = true
    setValues(null)
    setLoadError(null)
    void settings.get().then(
      (next) => {
        if (active) setValues(next)
      },
      () => {
        if (active) setLoadError("Couldn't load desktop settings.")
      },
    )
    return () => {
      active = false
    }
  }, [settings, loadAttempt])

  const save = async (patch: Partial<QivoDesktopSettings>) => {
    if (!values || saving) return
    setSaving(true)
    try {
      const saved = await settings.update(patch)
      setValues(saved)
      // Show notifications decides whether this app can show alerts, which
      // the notification leader reports to the server at once
      noteCapabilityChange(saved)
    } catch {
      window.showToast?.("Couldn't save desktop settings. Try again.", 'error')
      try {
        // A rejected startup change can add a warning without changing the saved values.
        setValues(await settings.get())
      } catch {
        // Keep the confirmed values when the snapshot is unavailable.
      }
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <PageTitle>Desktop app</PageTitle>
      <SettingsSection title="This computer" aria-busy={saving || (!values && !loadError)}>
        {values ? (
          <div className="space-y-6">
            {fields.map((field) => {
              const controlId = `${id}-${field.key}`
              const errorId = `${controlId}-error`
              const startupError =
                field.key === 'startAtLogin' ? values.startAtLoginError : undefined
              return (
                <div key={field.key}>
                  <SettingsSwitch
                    id={controlId}
                    label={field.label}
                    hint={field.hint}
                    errorId={startupError ? errorId : undefined}
                    checked={values[field.key]}
                    saving={saving}
                    onClick={() => void save({ [field.key]: !values[field.key] })}
                  />
                  {startupError && (
                    <div className="mt-2">
                      <p id={errorId} role="alert" className="text-sm leading-normal text-danger">
                        {startupError}
                      </p>
                      <Retry
                        busy={saving}
                        onClick={() => void save({ startAtLogin: values.startAtLogin })}
                      />
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        ) : (
          <div>
            {loadError ? (
              <p role="alert" className="text-sm text-danger">
                {loadError}
              </p>
            ) : (
              <p role="status" className="text-sm text-text-2">
                Loading desktop settings…
              </p>
            )}
            {showLoadRetry && (
              <Retry busy={!loadError} onClick={() => setLoadAttempt((n) => n + 1)} />
            )}
          </div>
        )}
      </SettingsSection>
    </>
  )
}
