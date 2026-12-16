import { useState } from 'react'
import { Icon } from '../../components/qivo'
import { type ApiCredentialRow, KIND_ICON, KIND_LABEL } from '../../lib/apiAccess'
import { ModalShell } from '../Modals'

export function RevokeWindow({
  name,
  kind,
  prefix,
  credentialKey,
  message,
  revoke,
  onClose,
  onRevoked,
}: {
  name: string
  kind: ApiCredentialRow['table']
  prefix: string | null
  credentialKey?: string
  message: string
  revoke: () => Promise<boolean>
  onClose: () => void
  onRevoked: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const submit = async () => {
    if (busy) return
    setBusy(true)
    setError('')
    const ok = await revoke()
    setBusy(false)
    if (!ok) {
      setError("That didn't go through. Try again.")
      return
    }
    window.showToast?.(`“${name}” revoked`)
    onRevoked()
  }
  return (
    <ModalShell
      icon="warning"
      title={<span className="[overflow-wrap:anywhere]">Revoke {name}?</span>}
      danger
      width={440}
      busy={busy}
      onClose={onClose}
      onSubmit={() => void submit()}
      canSubmit={!busy}
      submitLabel={busy ? 'Revoking…' : 'Revoke'}
      footerLeft={error ? <span className="text-sm text-danger">{error}</span> : undefined}
    >
      <div data-api-access-revoke={credentialKey}>
        <p className="text-base leading-normal text-text-2">{message}</p>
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
