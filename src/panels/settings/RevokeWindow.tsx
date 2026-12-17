import { useState } from 'react'
import { Icon } from '../../components/qivo'
import {
  type ApiCredentialRow,
  KIND_ICON,
  KIND_LABEL,
  SUBSCRIPTION_WARNING,
} from '../../lib/apiAccess'
import { useFocusAfterRender } from '../../lib/focusWhenGone'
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
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const focusAfterRender = useFocusAfterRender()
  const submit = async () => {
    if (busy) return
    const focused = document.activeElement
    setBusy(true)
    setFailed(false)
    const ok = await revoke()
    setBusy(false)
    if (!ok) {
      setFailed(true)
      if (focused instanceof HTMLButtonElement) focusAfterRender(() => focused)
      return
    }
    window.showToast?.(`“${name}” revoked`)
    onClose(true)
  }
  return (
    <ModalShell
      icon="warning"
      title={<span className="[overflow-wrap:anywhere]">Revoke {name}?</span>}
      danger
      width={440}
      busy={busy}
      onClose={() => onClose(failed)}
      focusAfterClose={focusAfterClose}
      onSubmit={() => void submit()}
      canSubmit={!busy}
      submitLabel={busy ? 'Revoking…' : 'Revoke'}
      footerLeft={
        failed ? (
          <span className="text-sm text-danger">That didn't go through. Try again.</span>
        ) : null
      }
    >
      <div data-api-access-revoke={credentialKey}>
        <p className="text-base leading-normal wrap-anywhere text-text-2">
          {message} {SUBSCRIPTION_WARNING}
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
