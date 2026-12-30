import { useId } from 'react'
import { SwitchRow } from '@/components/SwitchRow'
import { Button } from '@/components/ui/button'
import { useText } from '@/i18n/text'
import { Avatar, Icon } from '../../components/qivo'
import { personLabel } from '../../components/usePeople'
import type { captureWeekDates } from '../../lib/weekDrafts'
import { hasPlannableWeek, type LoadItem, loadByProject } from '../../lib/workload'
import { type IssueVM, P } from '../../store/planner'
import { CAPACITY_UNKNOWN, capacityOf, hoursLoading } from '../capacity'
import { roadmapNumber } from './numbers'

// Roadmap owns this session. Only a leaf is planned, since a group's dates
// come from its subtasks. The session names its task by handle, uuid and key,
// with the sub-project it was in when the session began, which the Roadmap's
// read keeps it in past the filter row until the task's model says another.
export type PlanSession = {
  issueId: string
  org: string
  uuid: string
  key: string
  project: string
  autoFit: boolean
  /** whether the first valid load still places an unscheduled task's end */
  fitOnLoad: boolean
  /** whether the last fit found no end, until a fit finds one or auto-fit
      turns off */
  noFit: boolean
  orig: ReturnType<typeof captureWeekDates>
}

/** The planning owner's load as the panel shows it: still loading, the
    owner's work with hours (`items`, null where it is unavailable), and
    whether it counts only the projects the reader can see. */
type PlanLoad = { loading: boolean; items: LoadItem[] | null; ownOnly: boolean }

// Confirm keeps the planned dates; Cancel restores the captured originals.
// Hidden-project workload remains in the anonymous Other projects bucket.
// The load is the owner's, read live from the owner-load cache, so it is
// always the current owner's on the week grid of now.
export function PlanCard({
  issue,
  session,
  load: planLoad,
  onToggleAutoFit,
  onConfirm,
  onCancel,
}: {
  issue: IssueVM
  session: PlanSession
  load: PlanLoad | null
  onToggleAutoFit: () => void
  onConfirm: () => void
  onCancel: () => void
}) {
  const t = useText('roadmap')
  const scheduled = issue.start != null && issue.end != null
  const dur = scheduled ? issue.end - issue.start + 1 : 0
  const owner = issue.owner ? P.person(issue.owner, issue.org) : null
  const remaining = issue.remaining || 0
  // the owner's weekly capacity, null while the store does not know their
  // hours, when auto-fit stays off rather than fit against the default.
  // While a read for the owner is on its way (hoursLoading) the panel says
  // their hours are loading, which the first fit waits for, and once that
  // read failed or left them out it says their capacity is unknown, as the
  // Roadmap then spends the first fit.
  const cap = owner ? capacityOf(owner) : null
  const ownerLoading = hoursLoading(owner)
  const done = P.isDone(issue)
  const canFit = !!owner && cap !== null && remaining > 0 && !done
  const autoFit = session.autoFit && canFit
  const autoFitLabel = useId()
  const autoFitHint = useId()
  const first = owner?.state === 'ok' ? owner.name.split(' ')[0] : ''
  // As the task's hours spread (spreadWindow), weeks before the measurement
  // week cannot dilute load.
  const fitStart =
    scheduled && issue.remainingSet != null
      ? Math.max(issue.start, issue.remainingSet)
      : issue.start
  const fitDur = scheduled ? Math.max(1, issue.end - fitStart + 1) : 0
  const loading = !planLoad || planLoad.loading
  const load = planLoad?.items ?? null
  const buckets =
    !loading && load && scheduled ? loadByProject(load, fitStart, issue.end, issue.uuid) : []
  const committedInWindow = buckets.reduce((s, b) => s + b.hours, 0)
  // Use the same owner for capacity and existing commitments. Agents have
  // no bounded capacity; auto-fit ends in the task's first week
  // (lib/workload.ts autoFitEndWeek).
  const bounded = cap !== null && hasPlannableWeek(cap)
  const freePerWk =
    cap === null ? 0 : scheduled ? Math.max(0, cap - committedInWindow / fitDur) : cap
  return (
    <div
      className="animate-in fade-in slide-in-from-bottom-2 [position:fixed] [right:20px] [bottom:20px] [width:344px] [max-width:calc(100vw-40px)] [max-height:calc(100%-40px)] [overflow-y:auto] [z-index:60] [background:var(--surface-2)] [border:1px_solid_var(--border)] [border-radius:var(--r-lg)] [box-shadow:var(--qivo-shadow-pop)] [display:flex] [flex-direction:column] [overflow-x:hidden]"
      data-plan-card={issue.id}
    >
      <div className="[display:flex] [align-items:center] [gap:8px] [padding:20px] [border-bottom:1px_solid_var(--border)]">
        <div className="[flex:1] [min-width:0]">
          <div className="[font-size:var(--fs-xs)] !font-mono [color:var(--text-3)]">
            {t('planHeading', { task: issue.key })}
          </div>
          <div className="[font-size:var(--fs-md)] [font-weight:600] [overflow:hidden] [text-overflow:ellipsis] [white-space:nowrap]">
            {issue.title}
          </div>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="w-control-sm h-control-sm"
          aria-label={t('cancelRestore')}
          title={t('cancelRestore')}
          onClick={onCancel}
        >
          <Icon name="close" size={16} />
        </Button>
      </div>

      <div className="[padding:20px] [display:flex] [flex-direction:column] [gap:24px]">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-2 text-base">
          <div className="flex min-w-0 items-center gap-2">
            {owner ? (
              <>
                <Avatar id={owner.id} size={28} />
                <span className="min-w-0 break-words font-medium text-text-1">
                  {personLabel(owner, t('unknownPerson'))}
                </span>
              </>
            ) : (
              <span className="[color:var(--text-3)] [font-style:italic]">{t('unassigned')}</span>
            )}
          </div>
          <span className="ml-auto whitespace-normal !font-mono text-xs text-text-3">
            {scheduled
              ? t('duration', {
                  start: P.fmtDate(P.weekToDate(issue.start)),
                  end: P.fmtDate(P.weekToDate(issue.end)),
                  weeks: roadmapNumber(dur),
                })
              : '—'}
            {remaining > 0 ? t('remainingSuffix', { hours: roadmapNumber(remaining) }) : ''}
          </span>
        </div>

        <SwitchRow
          checked={autoFit}
          disabled={!canFit}
          onClick={onToggleAutoFit}
          aria-labelledby={autoFitLabel}
          aria-describedby={autoFitHint}
          title={autoFit ? t('autoFitOn') : t('autoFitOff')}
          className="-mx-2 h-auto! min-h-16 border-0 px-2 py-1 text-left whitespace-normal disabled:text-text-3 disabled:opacity-100 disabled:hover:bg-transparent"
        >
          <span className="min-w-0 flex-1 wrap-anywhere">
            <span id={autoFitLabel} className="block">
              {t('autoFitEnd')}
            </span>
            <span id={autoFitHint} className="block text-xs font-normal text-text-3">
              {done
                ? t('doneNoFit')
                : !owner
                  ? t('assignToFit')
                  : ownerLoading
                    ? t('ownerHoursLoading')
                    : cap === null
                      ? t('capacityUnknown', { capacity: CAPACITY_UNKNOWN() })
                      : remaining <= 0
                        ? t('addHoursToFit')
                        : !session.autoFit
                          ? t('dragEnd')
                          : loading
                            ? t('checkingTime')
                            : !load
                              ? t('loadUnavailable')
                              : session.noFit
                                ? t('noFitEnd')
                                : t('endOnDrop', { name: first })}
            </span>
          </span>
        </SwitchRow>

        {canFit && (
          <div className="[border-top:1px_solid_var(--border)] [padding-top:24px] [display:flex] [flex-direction:column] [gap:8px]">
            <div className="wrap-anywhere text-md font-semibold text-text-1">
              {t('ownerLoad', { name: first })}
            </div>
            {loading ? (
              <div className="[font-size:var(--fs-sm)] [color:var(--text-3)]">{t('loading')}</div>
            ) : !load ? (
              <div className="text-sm text-text-3">{t('loadPaused')}</div>
            ) : buckets.length === 0 ? (
              <div className="[font-size:var(--fs-sm)] [color:var(--text-3)]">
                {t('noOtherWork')}
              </div>
            ) : (
              buckets.map((b) => (
                <div
                  // one bucket per project id; the "Other projects" bucket is the
                  // only one without an id, and there is never more than one
                  key={b.projectId ?? 'other'}
                  className="[display:flex] [align-items:center] [gap:8px] [font-size:var(--fs-sm)]"
                >
                  <span className="[width:8px] [height:8px] [border-radius:var(--r-2xs)] [flex-shrink:0] [background:var(--text-3)]" />
                  <span
                    style={{
                      color: b.other ? 'var(--text-2)' : 'var(--text-1)',
                      fontStyle: b.other ? 'italic' : 'normal',
                    }}
                    className="[flex:1] [min-width:0] [overflow:hidden] [text-overflow:ellipsis] [white-space:nowrap]"
                  >
                    {b.name}
                  </span>
                  <span className="!font-mono text-text-1">
                    {t('hours', { hours: roadmapNumber(Math.round(b.hours)) })}
                  </span>
                </div>
              ))
            )}
            <div className="[font-size:var(--fs-xs)] [color:var(--text-3)] [margin-top:2px]">
              {loading
                ? t('checkingTime')
                : !load
                  ? t('loadReturns')
                  : bounded
                    ? t('freeCapacity', {
                        free: roadmapNumber(Math.round(freePerWk)),
                        name: first,
                        capacity: roadmapNumber(Math.round(cap)),
                      })
                    : t('noCapacityLimit')}
            </div>
            {!loading && load && planLoad?.ownOnly && (
              <div data-plan-own-only className="[font-size:var(--fs-xs)] [color:var(--text-3)]">
                {t('visibleOnly')}
              </div>
            )}
          </div>
        )}
      </div>

      <div className="[display:flex] [gap:8px] [padding:16px_20px] [border-top:1px_solid_var(--border)]">
        <Button
          type="button"
          variant="ghost"
          className="[flex:1] [justify-content:center]"
          onClick={onCancel}
        >
          {t('cancel')}
        </Button>
        <Button
          type="button"
          className="[flex:1] [justify-content:center] [background:var(--primary)] [border-color:var(--primary)] [color:#fff] [font-weight:600]"
          onClick={onConfirm}
        >
          <Icon name="check" size={16} />
          {t('confirm')}
        </Button>
      </div>
    </div>
  )
}
