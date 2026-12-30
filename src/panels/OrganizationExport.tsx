import { ConvexError } from 'convex/values'
import { useEffect, useState } from 'react'
import { SettingsSection } from '@/components/settingsPage'
import { Button } from '@/components/ui/button'
import { billingDate } from '@/lib/billingDisplay'
import { convex } from '@/lib/convex'
import { useKeptLiveView } from '@/lib/liveView'
import {
  autoAttempted,
  chooseExportFile,
  clearExportDelivery,
  type DeliveryState,
  deliverExport,
  deliveryNow,
  deliveryRunning,
  discardChosenFile,
  discardExportFile,
  type ExportFile,
  type ExportWay,
  exportWay,
  heldExportFile,
  heldFileWritable,
  holdExportFile,
  retryExportRecord,
  SECTION_LABELS,
  saveTried,
  stopExportSave,
  useExportDelivery,
} from '@/lib/orgExport'
import { useUpdateBlocker } from '@/lib/updateSafety'
import { api } from '../../convex/_generated/api'
import type { ExportSummary } from '../../convex/orgExport'
import { type TextKey, useCurrentLocale, useText } from '../i18n/text'
import { useOrgRemovalState } from '../lib/orgRemovalState'
import { P } from '../store/planner'

/* Settings › Organization › General › Export data, on the server's export
 * job (convex/orgExport.ts). An admin starts the organization's one export
 * or joins the one being prepared, and may leave the page while the server
 * prepares it; returning shows the same job. The page reads the job's
 * status while it shows (useKeptLiveView, paused while the tab is hidden)
 * and keeps its last answer, marked as refreshing, but acts only on a
 * current one. Each admin who asked gets one automatic download attempt per
 * job, made once its status answers ready on this page, and every admin may
 * download a ready archive by hand. The delivery itself runs in
 * lib/orgExport.ts, which records a save only once the desktop app or the
 * browser confirmed it. */

type StatusAnswer = { latest: ExportSummary | null; ready: ExportSummary | null }

const when = (iso: string, locale: string) =>
  new Date(iso).toLocaleString(locale === 'en' ? undefined : locale, {
    dateStyle: 'medium',
    timeStyle: 'short',
    hourCycle: 'h23',
  })

const megabytes = (bytes: number, locale: string) =>
  (bytes / 1_000_000).toLocaleString(locale, {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
    style: 'unit',
    unit: 'megabyte',
    unitDisplay: 'short',
  })

function availability(
  job: ExportSummary,
  locale: string,
  t: ReturnType<typeof useText<'billing'>>,
) {
  const time = when(job.expires_at ?? '', locale)
  return job.archive_bytes === null
    ? time
    : t('timeAndSize', { time, size: megabytes(job.archive_bytes, locale) })
}

/** Whether `job` is an archive that may still be downloaded at `now`. */
const downloadable = (job: ExportSummary | null, now: number) =>
  job?.state === 'ready' && job.expires_at !== null && Date.parse(job.expires_at) > now

/** The state `data-export-state` names for `job`: a ready job past its
 * four hours, whose expiry has not run yet, counts as expired. */
function stateOf(job: ExportSummary | null, now: number): string {
  if (job === null) return 'none'
  if (job.state === 'ready' && !downloadable(job, now)) return 'expired'
  return job.state
}

const wayLine: Record<ExportWay, TextKey<'billing'>> = {
  desktop: 'desktopSave',
  file: 'browserSave',
  link: 'browserLink',
}

const exportErrors: Record<string, TextKey<'billing'>> = {
  org_deleting: 'orgDeleting',
  no_admin: 'noAdmin',
  too_large: 'tooLarge',
  stalled: 'stalled',
  incomplete: 'incomplete',
  deleted_changing: 'deletedChanging',
}

/** Lets an admin prepare, follow, cancel and save the organization's
 * export, and says what it holds and how a save counts. */
export function OrganizationExport({ orgId }: { orgId: string }) {
  const t = useText('billing')
  const locale = useCurrentLocale()
  const way = exportWay()
  const status = useKeptLiveView<StatusAnswer>(
    api.orgExport.status,
    JSON.stringify({ org_id: orgId }),
  )
  const removal = useOrgRemovalState(orgId).state
  const { delivery, running } = useExportDelivery()
  // the job whose Cancel export question is open, so it never carries over
  // to a later job
  const [confirmCancel, setConfirmCancel] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // the time the page judges expiry by, moved on each minute
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => window.clearInterval(timer)
  }, [])

  const current = status.state === 'ok'
  const latest = status.value?.latest ?? null
  const older = status.value?.ready ?? null
  const latestId = latest?.id ?? null
  const latestState = stateOf(latest, now)
  const slug = P.org?.slug || removal?.slug || orgId
  // A reload loses the chosen file, and the export's save then falls back to
  // a download nothing confirms, leaving the chosen file empty. The wait ends
  // once a save was tried, also when another device's attempt means none
  // comes here.
  const fileWaits =
    latest !== null &&
    heldExportFile(latest.id) !== null &&
    !saveTried(latest.id) &&
    (latestState === 'collecting' ||
      (latestState === 'ready' && (latest.auto_download_at === null || running)))
  useUpdateBlocker(busy || fileWaits)

  // the automatic attempt, once a current answer shows the job this admin
  // asked for ready: by the page's way, or in a browser that chooses files
  // but holds none for this job (a reload, another tab), by the link
  useEffect(() => {
    if (!current || latest === null || latestState !== 'ready') return
    if (!latest.requested || latest.auto_download_at !== null) return
    if (autoAttempted(latest.id) || deliveryRunning() || latest.archive_bytes === null) return
    const job = latest
    const bytes = latest.archive_bytes
    let cancelled = false
    void (async () => {
      const file = heldExportFile(job.id)
      const via = way === 'file' && !(file && (await heldFileWritable(job.id))) ? 'link' : way
      if (cancelled) return
      await deliverExport({
        orgId,
        exportId: job.id,
        archiveBytes: bytes,
        automatic: true,
        file: via === 'file' ? file : null,
        via,
      })
      // another tab or device took the attempt: a file chosen for it goes
      if (deliveryNow()?.state === 'claimed') void discardExportFile(job.id)
    })()
    return () => {
      cancelled = true
    }
    // every answer, and each minute, may bring the attempt a refused save
    // held back; only a current answer acts
  }, [status.value, current, latestId, latestState, now])

  // a chosen file whose job ended without a save goes again, while empty
  useEffect(() => {
    if (latestId === null || !current) return
    if (latestState === 'failed' || latestState === 'cancelled' || latestState === 'expired')
      void discardExportFile(latestId)
  }, [current, latestId, latestState])

  /* Asks for the file first in a browser that chooses files, then starts
     or joins the export whatever the picker answered. */
  async function start() {
    const paused = P.cannotSaveText()
    if (paused) {
      failed(paused)
      return
    }
    const chosen = way === 'file' ? chooseExportFile(slug) : null
    setBusy(true)
    let file: ExportFile | null = null
    try {
      file = chosen ? (await chosen).file : null
      const asked = await convex.mutation(api.orgExport.request, { org_id: orgId })
      if (file) holdExportFile(asked.export_id, file)
      // the line of an earlier save goes with the new export
      clearExportDelivery()
      if (asked.joined) window.showToast?.(t('joined'), 'info')
    } catch (cause) {
      // no export holds the file the picker made, so it goes while empty
      if (file) void discardChosenFile(file)
      failed(refusal(cause, t('startFailed')))
    } finally {
      setBusy(false)
    }
  }

  async function cancel(exportId: string) {
    const paused = P.cannotSaveText()
    if (paused) {
      failed(paused)
      return
    }
    setBusy(true)
    try {
      await convex.mutation(api.orgExport.cancel, { org_id: orgId, export_id: exportId })
      setConfirmCancel(null)
    } catch (cause) {
      failed(refusal(cause, t('cancelFailed')))
    } finally {
      setBusy(false)
    }
  }

  /* Downloads `job` by hand: in a browser that chooses files, into the
     file this page holds for it or one the picker asks for in this click. */
  async function download(job: ExportSummary) {
    if (job.archive_bytes === null) return
    const paused = P.cannotSaveText()
    if (paused) {
      failed(paused)
      return
    }
    let file = way === 'file' ? heldExportFile(job.id) : null
    if (way === 'file' && file === null) {
      const chosen = await chooseExportFile(slug)
      if (chosen.file === null) {
        if (chosen.reason) failed(chosen.reason)
        return
      }
      file = chosen.file
      holdExportFile(job.id, file)
    }
    await deliverExport({
      orgId,
      exportId: job.id,
      archiveBytes: job.archive_bytes,
      automatic: false,
      file,
    })
  }

  const canAct = current && !busy && !running
  const shownDelivery =
    delivery !== null && shows(delivery, orgId, running, [latestId, older?.id]) ? delivery : null

  return (
    <SettingsSection
      title={t('exportOrganization')}
      description={t('exportContents')}
      data-org-export=""
      data-export-state={status.state === 'loading' ? 'unknown' : latestState}
      data-export-id={latestId ?? undefined}
      data-export-delivery={way}
      aria-busy={status.state === 'refreshing' || undefined}
    >
      <div className="space-y-2 text-sm leading-relaxed text-text-2">
        <p data-export-leaves-out="">{t('excluded')}</p>
        <p data-export-warning="">{t('liveWarning')}</p>
        <p>{t('cannotRestore')}</p>
      </div>

      <div className="mt-3 space-y-2 text-sm" aria-live="polite">
        {status.state === 'loading' && <p className="text-text-2">{t('loadingExport')}</p>}
        {status.state === 'failed' && (
          <div role="alert" className="flex flex-wrap items-center gap-2 text-danger">
            {status.value ? t('refreshFailed') : t('loadFailed')}
            <Button type="button" variant="outline" size="xs" onClick={status.retry}>
              {t('tryAgain')}
            </Button>
          </div>
        )}
        {status.state === 'refreshing' && <p className="text-text-2">{t('refreshing')}</p>}
        {status.value !== null && (
          <JobLines
            job={latest}
            state={latestState}
            way={way}
            heldFile={latestId !== null && heldExportFile(latestId) !== null}
            delivery={shownDelivery}
            onDownload={download}
            canAct={canAct}
          />
        )}
        {older !== null && downloadable(older, now) && (
          <div data-export-older="" className="flex flex-wrap items-center gap-2">
            <span>{t('olderReady', { until: availability(older, locale, t) })}</span>
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={!canAct}
              onClick={() => void download(older)}
              data-export-download="older"
            >
              {way === 'file' ? t('saveExport') : t('download')}
            </Button>
          </div>
        )}
        {shownDelivery !== null && <DeliveryLine delivery={shownDelivery} />}
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        {status.value !== null && latestState !== 'collecting' && (
          <Button type="button" onClick={() => void start()} disabled={!canAct} data-export-start>
            {way === 'file' ? t('exportDataFile') : t('exportData')}
          </Button>
        )}
        {latest !== null && latestState === 'collecting' && !latest.requested && (
          <Button type="button" onClick={() => void start()} disabled={!canAct} data-export-join>
            {way === 'file' ? t('joinFile') : t('join')}
          </Button>
        )}
        {latest !== null && latestState === 'collecting' && confirmCancel !== latest.id && (
          <Button
            type="button"
            variant="outline"
            onClick={() => setConfirmCancel(latest.id)}
            disabled={!canAct}
            data-export-cancel
          >
            {t('cancelExport')}
          </Button>
        )}
      </div>
      {latest !== null && latestState === 'collecting' && confirmCancel === latest.id && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-sm" data-export-cancel-ask="">
          {t('confirmCancel')}
          <Button
            type="button"
            variant="destructive"
            size="xs"
            onClick={() => void cancel(latest.id)}
            disabled={!canAct}
            data-export-cancel-confirm
          >
            {t('cancelExport')}
          </Button>
          <Button type="button" variant="outline" size="xs" onClick={() => setConfirmCancel(null)}>
            {t('keepExporting')}
          </Button>
        </div>
      )}
      {way === 'file' && (latest === null || latestState !== 'collecting') && (
        <p className="mt-2 text-sm text-text-2">{t('fileWaits')}</p>
      )}

      {removal && (
        <p data-org-last-export className="mt-3 text-sm text-text-2">
          {removal.last_export_confirmed_at
            ? t('confirmed', { date: billingDate(removal.last_export_confirmed_at) })
            : t('noExportConfirmed')}{' '}
          {t(wayLine[way])} {t('reminders')}
        </p>
      )}
    </SettingsSection>
  )
}

/* The states of a finished attempt that failed or says to wait. */
const FAILED_STATES: ReadonlySet<DeliveryState['state']> = new Set([
  'busy',
  'stopped',
  'unwritable',
  'unconfirmed',
  'refused',
])

/** Whether the panel of organization `orgId` shows `delivery`. It never
 * shows one of another organization, and always one of an export the
 * status answers. One whose export left the answer, such as an older
 * archive a newer one ended, shows while it runs, while its saved file's
 * record is pending, failed or refused, and once it failed or says to
 * wait, until another save or a new export replaces it (Save export…,
 * Download, the automatic attempt or Export data). */
function shows(
  delivery: DeliveryState,
  orgId: string,
  running: boolean,
  answered: readonly (string | null | undefined)[],
): boolean {
  if (delivery.orgId !== orgId) return false
  if (answered.includes(delivery.exportId) || running) return true
  if (delivery.state === 'saved') return delivery.record !== 'recorded'
  return FAILED_STATES.has(delivery.state)
}

const failed = (sentence: string) => window.showToast?.(sentence, 'error')

/** What the server's refusal says, or `fallback`. */
function refusal(cause: unknown, fallback: string): string {
  const message =
    cause instanceof ConvexError ? (cause.data as { message?: unknown } | null)?.message : null
  return typeof message === 'string' ? message : fallback
}

/* The latest job's lines and its download button. */
function JobLines(props: {
  job: ExportSummary | null
  state: string
  way: ExportWay
  heldFile: boolean
  delivery: DeliveryState | null
  onDownload: (job: ExportSummary) => Promise<void>
  canAct: boolean
}) {
  const t = useText('billing')
  const locale = useCurrentLocale()
  const { job, state, way } = props
  if (job === null) return <p className="text-text-2">{t('noExport')}</p>
  const starter = job.requested_by ?? t('admin')
  if (state === 'collecting') {
    const progress = job.progress
    const reading =
      progress.section === ''
        ? t('finishing')
        : t('reading', {
            section: SECTION_LABELS[progress.section] ?? progress.section,
            index: Math.min(progress.sections_done + 1, progress.sections_total),
            total: progress.sections_total,
            count: progress.records,
          })
    return (
      <div data-export-progress="">
        <p>{reading}</p>
        <p className="text-text-2">
          {job.requested
            ? t('requested', { starter, time: when(job.started_at, locale) })
            : t('started', { starter, time: when(job.started_at, locale) })}
          {job.requested && way === 'file' && props.heldFile ? <> {t('keepOpen')}</> : ''}
        </p>
      </div>
    )
  }
  if (state === 'ready') {
    const automatic =
      job.auto_download_at !== null && !autoAttempted(job.id)
        ? t('automatic', { time: when(job.auto_download_at, locale) })
        : null
    return (
      <div className="space-y-1" data-export-bytes={job.archive_bytes ?? undefined}>
        <div className="flex flex-wrap items-center gap-2">
          <span>{t('ready', { until: availability(job, locale, t) })}</span>
          <Button
            type="button"
            size="xs"
            disabled={!props.canAct}
            onClick={() => void props.onDownload(job)}
            data-export-download="latest"
          >
            {way === 'file' ? t('saveExport') : t('download')}
          </Button>
        </div>
        {job.skipped_tasks > 0 && (
          <p className="text-text-2" data-export-skipped="">
            {t('skipped', { count: job.skipped_tasks })}
          </p>
        )}
        {job.served_at !== null && (
          <p className="text-text-2" data-export-served="">
            {t('sent', { time: when(job.served_at, locale) })}
          </p>
        )}
        {automatic && <p className="text-text-2">{automatic}</p>}
      </div>
    )
  }
  if (state === 'failed') {
    const key =
      job.error && Object.hasOwn(exportErrors, job.error.code) ? exportErrors[job.error.code] : null
    return (
      <p className="text-danger" data-export-error={job.error?.code ?? ''}>
        {key ? t(key) : (job.error?.message ?? t('exportFailed'))}
      </p>
    )
  }
  if (state === 'cancelled')
    return <p>{job.cancelled_by ? t('cancelledBy', { name: job.cancelled_by }) : t('cancelled')}</p>
  return (
    <p>{t('expired', { time: when(job.ended_at ?? job.expires_at ?? job.started_at, locale) })}</p>
  )
}

/* What the page's latest save of an archive says. */
function DeliveryLine({ delivery }: { delivery: DeliveryState }) {
  const t = useText('billing')
  const locale = useCurrentLocale()
  switch (delivery.state) {
    case 'claiming':
      return <p className="text-text-2">{t('startingDownload')}</p>
    case 'saving':
      return (
        <div className="flex flex-wrap items-center gap-2" data-export-saving="">
          {t('saving', {
            written: megabytes(delivery.written, locale),
            total: megabytes(delivery.total, locale),
          })}
          <Button type="button" variant="outline" size="xs" onClick={stopExportSave}>
            {t('stop')}
          </Button>
        </div>
      )
    case 'downloading':
      return <p data-export-saving="">{t('downloading')}</p>
    case 'saved':
      return (
        <div data-export-saved="" className="space-y-1">
          <p>{delivery.file ? t('savedAs', { file: delivery.file }) : t('saved')}</p>
          {delivery.record === 'recorded' && (
            <p className="text-text-2" data-export-recorded="true">
              {t('recorded')}
            </p>
          )}
          {delivery.record === 'refused' && (
            <p role="alert" data-export-recorded="refused" className="text-danger">
              {t('notRecorded')} {delivery.message}
            </p>
          )}
          {delivery.record === 'failed' && (
            <div
              role="alert"
              data-export-recorded="false"
              className="flex flex-wrap items-center gap-2 text-danger"
            >
              {t('notRecorded')}
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => void retryExportRecord()}
              >
                {t('tryAgain')}
              </Button>
            </div>
          )}
        </div>
      )
    case 'sent':
      return delivery.way === 'desktop' ? (
        <p data-export-sent="">{t('desktopFallback')}</p>
      ) : delivery.way === 'file' ? (
        // the automatic attempt of a page that holds no file for the job,
        // after a reload or in another tab
        <p data-export-sent="">{t('browserFallback')}</p>
      ) : (
        <p data-export-sent="">{t('browserDownload')}</p>
      )
    case 'busy':
      return (
        <p role="alert" className="text-danger" data-export-busy={delivery.by}>
          {delivery.by === 'desktop'
            ? t('desktopBusy')
            : delivery.retryAfter === null
              ? t('serverBusy')
              : t('retryAfter', { count: delivery.retryAfter })}
        </p>
      )
    case 'stopped':
      return (
        <p role="alert" className="text-danger" data-export-stopped="">
          {t('stopped')}
          {delivery.removed ? <> {t('emptyRemoved')}</> : ''}
        </p>
      )
    case 'unwritable':
      return (
        <p role="alert" className="text-danger" data-export-unwritable="">
          {t('unwritable')}
        </p>
      )
    case 'unconfirmed':
      return (
        <p role="alert" className="text-danger" data-export-unconfirmed="">
          {t('notSaved')}
          {delivery.leftover ? <> {t('leftover', { file: delivery.leftover })}</> : ''}
        </p>
      )
    case 'claimed':
      return null
    case 'refused':
      return (
        <p role="alert" className="text-danger">
          {delivery.message}
        </p>
      )
  }
}
