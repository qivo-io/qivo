import { ConvexError } from 'convex/values'
import { useRef, useState } from 'react'
import { SettingsSection } from '@/components/settingsPage'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { dateBeforePeriod, deletionDeadline } from '@/lib/billingDisplay'
import { useClosingWords } from '@/lib/closingWords'
import { convex } from '@/lib/convex'
import { restoreFocus } from '@/lib/focusVisibility'
import { useFocusWhenGone } from '@/lib/focusWhenGone'
import { holdUnsaved } from '@/lib/leaveGuard'
import { useOrgRemovalState } from '@/lib/orgRemovalState'
import { useUpdateBlocker } from '@/lib/updateSafety'
import { api } from '../../convex/_generated/api'
import { useText } from '../i18n/text'
import { P } from '../store/planner'

/** Lets an admin delete the organization after its read-only period, or
 * stop a deletion an admin asked for. The question stays mounted when the
 * scheduled deletion arrives: it waits for its own request, and one that
 * waits for nothing closes. Once its button is gone, focus that it or the
 * closed question left goes to the deletion's date, and once Keep
 * organization is gone, to Delete organization when it is back. */
export function OrganizationDeletion({ orgId, orgName }: { orgId: string; orgName: string }) {
  const t = useText('billing')
  const { state, refreshing } = useOrgRemovalState(orgId)
  const [open, setOpen] = useState(false)
  const [confirm, setConfirm] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<{ message: string | null } | null>(null)
  const opener = useRef<HTMLButtonElement>(null)
  const scheduled = useRef<HTMLParagraphElement>(null)
  const question = useRef<HTMLDivElement>(null)
  useUpdateBlocker(busy || open)
  // another admin's deletion, or this one's after a lost answer, while the
  // question waits for nothing: what it typed and its refusal go with it
  if (state?.deletion && open && !busy) {
    setOpen(false)
    setConfirm('')
    setError(null)
  }
  // the deletion or its stop can arrive after the answer, once focus went
  // back to the button it takes away
  useFocusWhenGone(!!state && !state.deletion, () => scheduled.current, question)
  useFocusWhenGone(!!state?.deletion?.keep_available, () => opener.current ?? scheduled.current)
  // Cancel clears the confirmation and the refusal, and a finished deletion
  // clears busy, as the dialog closes. It shows them until it has faded.
  const shown = useClosingWords(open, { confirm, error, busy })
  if (!state) return null

  /** Runs one admin action, closing the dialog on success and handing the
   * refusal to `refused` otherwise. */
  async function run(work: () => Promise<unknown>, refused: (message: string | null) => void) {
    // offline the request would wait without a word
    const paused = P.cannotSaveText()
    if (paused) {
      refused(paused)
      return
    }
    setBusy(true)
    setError(null)
    // closing the page before the answer would leave the request unknown
    const releaseUnsaved = holdUnsaved()
    try {
      await work()
      setOpen(false)
      setConfirm('')
    } catch (cause) {
      const message = cause instanceof ConvexError ? cause.data?.message : null
      refused(typeof message === 'string' ? message : null)
    } finally {
      releaseUnsaved()
      setBusy(false)
    }
  }

  const deletion = state.deletion
  const matches = shown.confirm.trim().toLowerCase() === state.slug
  return (
    <SettingsSection
      title={t('deleteOrganization')}
      description={t('deletionDescription')}
      data-org-deletion=""
      // the state held from before a pause, until its new answer arrives
      aria-busy={refreshing || undefined}
    >
      <AlertDialog
        open={open}
        onOpenChange={(next) => {
          if (busy) return
          setOpen(next)
          // A close and an opening both start over. The closing dialog
          // still shows what it had (useClosingWords), and input that
          // reached its fading field, such as a paste from the browser's
          // Edit menu, does not carry over.
          setConfirm('')
          setError(null)
        }}
      >
        {deletion ? (
          <>
            <p ref={scheduled} tabIndex={-1} data-org-deletion-date className="text-sm text-text-1">
              {t('deletionDeadline', { deadline: deletionDeadline(deletion.delete_after) })}
              {deletion.reason !== 'requested' ? (
                <> {t('subscribeBefore')}</>
              ) : (
                !deletion.keep_available && <> {t('subscribeAgain')}</>
              )}
            </p>
            {deletion.keep_available && (
              <Button
                type="button"
                variant="outline"
                className="mt-2 aria-disabled:cursor-not-allowed aria-disabled:opacity-55"
                aria-disabled={busy || undefined}
                data-org-keep
                onClick={() => {
                  if (busy) return
                  void run(
                    () => convex.mutation(api.orgRemovals.keep, { org_id: orgId }),
                    (message) => window.showToast?.(message ?? t('keepFailed'), 'error'),
                  )
                }}
              >
                {busy ? t('stopping') : t('keepOrganization')}
              </Button>
            )}
          </>
        ) : (
          // the trigger takes focus back once the dialog has closed
          <AlertDialogTrigger asChild>
            <Button ref={opener} type="button" variant="outline" data-org-delete disabled={busy}>
              {t('deleteOrganization')}
            </Button>
          </AlertDialogTrigger>
        )}
        <AlertDialogContent
          ref={question}
          className="max-h-[calc(100dvh-2rem)] overflow-y-auto [overflow-wrap:anywhere]"
          onCloseAutoFocus={(event) => {
            if (opener.current?.isConnected) return
            event.preventDefault()
            restoreFocus(scheduled.current)
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{t('deleteQuestion', { name: orgName })}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('deletionTerms')}{' '}
              {state.last_export_confirmed_at
                ? t('lastExport', { date: dateBeforePeriod(state.last_export_confirmed_at) })
                : t('noExportConfirmed')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="grid gap-1.5">
            <Label htmlFor="org-delete-confirm">{t('typeSlug', { slug: state.slug })}</Label>
            <Input
              id="org-delete-confirm"
              value={shown.confirm}
              autoComplete="off"
              spellCheck={false}
              data-org-delete-confirm-input
              onChange={(event) => setConfirm(event.target.value)}
            />
          </div>
          {shown.error && (
            <p role="alert" className="text-sm text-danger">
              {shown.error.message ?? t('deleteFailed')}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={shown.busy}>{t('cancel')}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={shown.busy || !matches}
              data-org-delete-confirm
              onClick={(event) => {
                event.preventDefault()
                void run(
                  () => convex.action(api.orgRemovals.request, { org_id: orgId, confirm: confirm }),
                  (message) => setError({ message }),
                )
              }}
            >
              {shown.busy ? t('deleting') : t('deleteOrganization')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SettingsSection>
  )
}
