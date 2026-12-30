import { CopyValue } from '@/components/CopyValue'
import { Button } from '@/components/ui/button'
import { useText } from '@/i18n/text'
import { type UnsentScope, useUnsaved } from '@/lib/leaveGuard'
import { useUpdateBlocker } from '@/lib/updateSafety'

export type Draft = { id: number; kind: 'note' | 'remaining hours'; text: string; sending: boolean }

export function SyncDraft({
  draft,
  scope,
  discard,
}: {
  draft: Draft
  scope: UnsentScope
  discard: () => void
}) {
  const t = useText('sync')
  useUnsaved(true, draft.kind, scope, discard)
  useUpdateBlocker(true)
  const note = draft.kind === 'note'
  return (
    <div
      data-sync-draft={draft.kind}
      className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-border bg-surface-2 px-3 py-2 text-sm text-text-1"
    >
      <div className="min-w-0 flex-1 basis-60">
        <div role="status">
          {draft.sending ? t('sendingNote') : note ? t('unsentNote') : t('unsavedHours')}
        </div>
        <div className="max-h-32 overflow-y-auto px-2">
          <CopyValue value={draft.text} label={note ? t('copyNote') : t('copyHours')} />
        </div>
      </div>
      {!draft.sending && (
        <Button type="button" size="sm" onClick={discard}>
          {t('discard')}
        </Button>
      )}
    </div>
  )
}
