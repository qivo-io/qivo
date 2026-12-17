import { CopyValue } from '@/components/CopyValue'
import { Button } from '@/components/ui/button'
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
          {draft.sending
            ? 'Sending your note…'
            : note
              ? 'Your note wasn’t sent.'
              : 'Your remaining hours weren’t saved.'}
        </div>
        <div className="max-h-32 overflow-y-auto px-2">
          <CopyValue value={draft.text} label={note ? 'Copy note' : 'Copy remaining hours'} />
        </div>
      </div>
      {!draft.sending && (
        <Button type="button" size="sm" onClick={discard}>
          Discard
        </Button>
      )}
    </div>
  )
}
