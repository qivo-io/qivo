import { useId, useState } from 'react'
import { createPortal } from 'react-dom'
import { useText } from '../i18n/text'
import { floatSlot } from '../lib/floatStack'
import { asOfText, savePauseWords } from '../lib/noticeText'
import { reloadPage } from '../lib/pageHistory'
import { ORG_DELETING_TEXT, P, type SnapshotTrouble } from '../store/planner'
import { usePlannerVersion } from '../store/usePlannerVersion'
import { NoticeCard } from './NoticeCard'
import { Button } from './ui/button'

/** The floating notice. It shows, first, while the live workspace snapshot
    is stale, because the query failed mid-session, the sign-in ended or
    every seat is gone: it says when the view was last current and that
    editing is paused, and offers Try again, or Reload when only a reload
    can help. Then, while Qivo cannot save (offline, or saving takes too
    long), it says so and counts the changes still waiting. Hide notice
    hides either one while it reports the same trouble or pause, and editing
    stays paused (lib/hiddenNotice). Last, it tells about changes a page that
    closed could not confirm, until dismissed. Mounted once at the root, and
    the floating column places it (lib/floatStack). */
export function SnapshotNotice() {
  const t = useText('ui')
  usePlannerVersion('health')
  const trouble = P.snapshotTrouble()
  // The save pause concerns a loaded workspace, and the store passes its
  // changes on only then (store/planner.ts). Before a workspace loads, as
  // on the demo's start screen, or once the demo disposed it, the notice
  // says nothing about saving, rather than a pause it would not clear.
  const pause = trouble || !P.loaded ? null : P.savePauseNotice()
  const report = trouble || pause ? null : P.unconfirmedReport()
  // Details belong to one failure, so a later one starts with them closed.
  const [detailsFor, setDetailsFor] = useState<number | null>(null)
  const details = trouble !== null && detailsFor === trouble.since
  const detailsId = useId()

  const asOf = (message: string) =>
    trouble?.asOf ? t('snapshotAsOf', { asOf: asOfText(trouble.asOf), message }) : message
  // Each kind's title and line. A lost sign-in or seat does not end by
  // retrying, so those two offer Reload instead of Try again and Details.
  // A part that refused to load says why, which retrying alone may not end.
  const describe = ({ kind, reason, asOf: time }: SnapshotTrouble) => {
    switch (kind) {
      case 'failed':
        return {
          title: t('snapshotFailed'),
          line: asOf(
            reason
              ? t('snapshotReason', { reason })
              : time
                ? t('snapshotPaused')
                : t('workspacePaused'),
          ),
        }
      case 'signed_out':
        return { title: t('signedOut'), line: t('reloadSignIn') }
      case 'no_access':
        return {
          title: reason === ORG_DELETING_TEXT ? t('orgDeleting') : t('noAccess'),
          line: asOf(t('reloadContinue')),
        }
    }
  }
  const words = trouble && describe(trouble)
  const reloadOnly = trouble !== null && trouble.kind !== 'failed'

  // The notice while Qivo cannot save, or else the crash note's report.
  const other = pause
    ? savePauseWords(pause)
    : report
      ? { title: t('unconfirmed'), line: report }
      : null

  // Like the update notice, the live region stays mounted outside the app
  // root, so a screen reader hears the notice even over a modal layer.
  return createPortal(
    <div aria-live="polite">
      {other && (
        <NoticeCard
          kind={pause ? pause.kind : 'unconfirmed'}
          deferred={pause?.deferred}
          onShow={pause?.kind === 'offline' ? P.offlineNoticeShown : undefined}
          onHold={P.offlineNoticeHeld}
          title={other.title}
          line={other.line}
          about={pause ? `pause:${P.savePauseTopic()}` : undefined}
          actions={
            report && (
              <Button variant="outline" onClick={() => P.dismissUnconfirmedReport()}>
                {t('dismiss')}
              </Button>
            )
          }
        />
      )}
      {trouble && words && (
        <NoticeCard
          kind={trouble.kind}
          title={words.title}
          line={words.line}
          about={`${trouble.kind}:${trouble.since}:${trouble.reason ?? ''}`}
          details={
            details &&
            !reloadOnly && (
              <div
                id={detailsId}
                className="mt-2 max-h-[min(160px,25dvh/var(--app-scale,1))] overflow-y-auto rounded-sm bg-surface-3 px-2 py-1.5 font-mono text-xs leading-normal whitespace-pre-wrap text-text-2 [overflow-wrap:anywhere]"
              >
                {trouble.detail}
              </div>
            )
          }
          actions={
            reloadOnly ? (
              <Button variant="outline" onClick={() => reloadPage()}>
                {t('reload')}
              </Button>
            ) : (
              <>
                <Button
                  variant="ghost"
                  aria-expanded={details}
                  aria-controls={details ? detailsId : undefined}
                  onClick={() => setDetailsFor(details ? null : trouble.since)}
                >
                  {details ? t('hideDetails') : t('details')}
                </Button>
                <Button
                  variant="outline"
                  disabled={trouble.retrying}
                  onClick={() => P.retrySnapshot()}
                >
                  {trouble.retrying ? t('tryingAgain') : t('tryAgain')}
                </Button>
              </>
            )
          }
        />
      )}
    </div>,
    floatSlot('snapshot'),
  )
}
