import { useEffect, useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { PageTitle, SettingsSection } from '../../components/settingsPage'
import { useText } from '../../i18n/text'
import { useFocusWhenGone } from '../../lib/focusWhenGone'
import { noteCapabilityChange } from '../../lib/notify'
import { useUpdateBlocker } from '../../lib/updateSafety'
import { SettingsSwitch } from './controls'

function Retry({ busy, onClick }: { busy: boolean; onClick: () => void }) {
  const t = useText('settings')
  return (
    <Button
      type="button"
      className="mt-3 aria-disabled:cursor-default! aria-disabled:opacity-55"
      aria-disabled={busy || undefined}
      onClick={busy ? undefined : onClick}
    >
      {t('retry')}
    </Button>
  )
}

/** Native preferences are local to this installation and save through the shell. */
export function DesktopSettingsPage({
  settings,
}: {
  settings: NonNullable<QivoDesktopBridge['settings']>
}) {
  const t = useText('settings')
  const fields = [
    {
      key: 'startAtLogin',
      label: t('startAtLogin'),
      hint: t('startAtLoginHint'),
    },
    {
      key: 'closeToTray',
      label: t('closeToTray'),
      hint: t('closeToTrayHint'),
    },
    {
      key: 'minimizeToTray',
      label: t('minimizeToTray'),
      hint: t('minimizeToTrayHint'),
    },
    {
      key: 'showNotifications',
      label: t('showNotifications'),
      hint: t('showNotificationsHint'),
    },
  ] satisfies { key: keyof QivoDesktopSettings; label: string; hint: string }[]
  const id = useId()
  const [values, setValues] = useState<QivoDesktopSettingsSnapshot | null>(null)
  const [saving, setSaving] = useState(false)
  const [loadError, setLoadError] = useState(false)
  const [loadAttempt, setLoadAttempt] = useState(0)
  useUpdateBlocker(saving)
  const showLoadRetry = !values && (loadError || loadAttempt > 0)
  const startupSwitch = () => document.getElementById(`${id}-startAtLogin`)
  useFocusWhenGone(showLoadRetry, startupSwitch)
  useFocusWhenGone(!!values?.startAtLoginError, startupSwitch)

  useEffect(() => {
    let active = true
    setValues(null)
    setLoadError(false)
    void settings.get().then(
      (next) => {
        if (active) setValues(next)
      },
      () => {
        if (active) setLoadError(true)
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
      window.showToast?.(t('desktopSaveFailed'), 'error')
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
      <PageTitle>{t('desktopApp')}</PageTitle>
      <SettingsSection title={t('thisComputer')} aria-busy={saving || (!values && !loadError)}>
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
                {t('desktopLoadFailed')}
              </p>
            ) : (
              <p role="status" className="text-sm text-text-2">
                {t('loadingDesktop')}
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
