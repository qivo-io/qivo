import { useState } from 'react'
import { useText } from '@/i18n/text'
import { Icon } from '../../components/qivo'
import { type ApiCredentialRow, KIND_ICON, KIND_LABEL } from '../../lib/apiAccess'
import { useFocusAfterRender } from '../../lib/focusWhenGone'
import { P } from '../../store/planner'
import { ModalShell } from '../Modals'

export function RevokeWindow({
  name,
  kind,
  prefix,
  credentialKey,
  message,
  revoke,
  onClose,
  focusAfterClose,
}: {
  name: string
  kind: ApiCredentialRow['table']
  prefix: string | null
  credentialKey?: string
  message: string
  revoke: () => Promise<boolean>
  onClose: (attempted: boolean) => void
  focusAfterClose?: () => HTMLElement | null
}) {
  const t = useText('access')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<'failed' | { reason: unknown } | null>(null)
  const error =
    failure === 'failed' ? t('revokeFailed') : failure ? P.refusalSentence(failure.reason) : ''
  const focusAfterRender = useFocusAfterRender()
  const submit = async () => {
    if (busy) return
    const focused = document.activeElement
    setBusy(true)
    setFailure(null)
    let problem: typeof failure = null
    try {
      if (!(await revoke())) problem = 'failed'
    } catch (e) {
      problem = { reason: e }
    }
    setBusy(false)
    if (problem) {
      setFailure(problem)
      if (focused instanceof HTMLButtonElement) focusAfterRender(() => focused)
      return
    }
    window.showToast?.(t('revokedToast', { name }))
    onClose(true)
  }
  return (
    <ModalShell
      icon="warning"
      title={<span className="[overflow-wrap:anywhere]">{t('revokeTitle', { name })}</span>}
      danger
      width={440}
      busy={busy}
      onClose={() => onClose(!!error)}
      focusAfterClose={focusAfterClose}
      onSubmit={() => void submit()}
      canSubmit={!busy}
      submitLabel={busy ? t('revoking') : t('revoke')}
      footerLeft={error ? <span className="text-sm text-danger wrap-anywhere">{error}</span> : null}
    >
      <div data-api-access-revoke={credentialKey} data-revoke-credential={kind}>
        <p className="text-base leading-normal wrap-anywhere text-text-2">
          {message} {t('subscriptionsEnd')}
        </p>
        <div className="mt-3 flex items-center gap-2.5 rounded-md border border-border px-3 py-2">
          <Icon name={KIND_ICON[kind]} size={16} color="var(--text-2)" />
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-semibold text-text-1">{name}</div>
            <div className="truncate text-xs text-text-2">
              {KIND_LABEL[kind]}
              {prefix && (
                <>
                  , <span className="font-mono">{prefix}</span>
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    </ModalShell>
  )
}
