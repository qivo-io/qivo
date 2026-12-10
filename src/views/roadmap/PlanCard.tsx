import { Button } from '@/components/ui/button'
import { Avatar, Icon } from '../../components/qivo'
import { personLabel } from '../../components/usePeople'
import type { captureWeekDates } from '../../lib/weekDrafts'
import { hasPlannableWeek, type LoadItem, loadByProject } from '../../lib/workload'
import { type IssueVM, P } from '../../store/planner'
import { CAPACITY_UNKNOWN, capacityOf, hoursLoading } from '../capacity'

/** What the planning panel says under auto-fit while its owner's details,
    and so their weekly hours, are still loading. The first fit waits for
    them. */
export const OWNER_HOURS_LOADING = 'Loading the owner’s hours…'

/** What the planning panel says under auto-fit when its last fit found no
    end (lib/workload.ts autoFitEndWeek) and left the end as it was. */
export const NO_FIT_END = 'Auto-fit found no end within its limits, so the end stays as it is'

/** What the planning panel says under auto-fit for a Done task, whose
    dates auto-fit leaves alone. */
export const DONE_NO_FIT = 'Done, so auto-fit is off'

/* a small on/off switch for the PlanCard's auto-fit control; the off track
   reads the palette's --switch-off, else --surface-3 */
function PlanSwitch({
  on,
  disabled,
  onClick,
}: {
  on: boolean
  disabled: boolean
  onClick: () => void
}) {
  return (
    <Button
      type="button"
      role="switch"
      aria-checked={on}
      disabled={disabled}
      onClick={onClick}
      aria-label="Auto-fit"
      title={on ? 'Auto-fit is on' : 'Auto-fit is off'}
      style={{
        background: on ? 'var(--primary)' : 'var(--switch-off, var(--surface-3))',
        opacity: disabled ? 0.5 : 1,
        cursor: disabled ? 'default' : 'pointer',
      }}
      className="[width:34px] [height:20px] [border-radius:var(--r-pill)] [border:none] [padding:0] [flex-shrink:0] [position:relative] [transition:background-color_var(--dur-fast)_var(--ease-out)]"
      variant="unstyled"
    >
      <span
        style={{ left: on ? 16 : 2 }}
        className="[position:absolute] [top:2px] [width:16px] [height:16px] [border-radius:50%] [background:#fff] [box-shadow:var(--qivo-shadow-card)] [transition:left_var(--dur-fast)_var(--ease-out)]"
      />
    </Button>
  )
}

// Roadmap owns this session. Only a leaf is planned, since a group's dates
// come from its subtasks. The session names its task by handle, uuid and key,
// with the sub-project it was in when the session began, which the Roadmap's
// read keeps it in past the filter row until the task's model says another.
export type PlanSession = {
  issueId: string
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
export type PlanLoad = { loading: boolean; items: LoadItem[] | null; ownOnly: boolean }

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
      className="animate-in fade-in slide-in-from-bottom-2 [position:fixed] [right:20px] [bottom:calc(20px+var(--float-inset-bottom))] [width:344px] [max-width:calc(100vw-40px)] [max-height:calc(100vh-40px-var(--float-inset-y))] [overflow-y:auto] [z-index:60] [background:var(--surface-2)] [border:1px_solid_var(--border)] [border-radius:var(--r-lg)] [box-shadow:var(--qivo-shadow-pop)] [display:flex] [flex-direction:column] [overflow-x:hidden]"
      data-plan-card={issue.id}
    >
      <div className="[display:flex] [align-items:center] [gap:8px] [padding:20px] [border-bottom:1px_solid_var(--border)]">
        <div className="[flex:1] [min-width:0]">
          <div className="[font-size:var(--fs-xs)] !font-mono [color:var(--text-3)]">
            {issue.key}, Plan on roadmap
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
          aria-label="Cancel and restore the dates from before your changes"
          title="Cancel and restore the dates from before your changes"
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
                  {personLabel(owner, 'Unknown person')}
                </span>
              </>
            ) : (
              <span className="[color:var(--text-3)] [font-style:italic]">Unassigned</span>
            )}
          </div>
          <span className="ml-auto whitespace-nowrap !font-mono text-xs text-text-3">
            {scheduled
              ? P.fmtDate(P.weekToDate(issue.start)) +
                ' → ' +
                P.fmtDate(P.weekToDate(issue.end)) +
                ', ' +
                dur +
                'w'
              : '—'}
            {remaining > 0 ? `, ${remaining}h` : ''}
          </span>
        </div>

        <div className="[display:flex] [align-items:center] [gap:8px]">
          <PlanSwitch on={session.autoFit && canFit} disabled={!canFit} onClick={onToggleAutoFit} />
          <div className="[flex:1] [min-width:0]">
            <div
              style={{ color: canFit ? 'var(--text-1)' : 'var(--text-3)' }}
              className="[font-size:var(--fs-sm)] [font-weight:500]"
            >
              Auto-fit end to workload
            </div>
            <div className="[font-size:var(--fs-xs)] [color:var(--text-3)]">
              {done
                ? DONE_NO_FIT
                : !owner
                  ? 'Assign someone to auto-fit'
                  : ownerLoading
                    ? OWNER_HOURS_LOADING
                    : cap === null
                      ? `${CAPACITY_UNKNOWN}, so auto-fit is off`
                      : remaining <= 0
                        ? 'Add remaining hours to auto-fit'
                        : !session.autoFit
                          ? 'Drag the end freely'
                          : loading
                            ? 'Checking available time…'
                            : !load
                              ? 'Workload is unavailable, so auto-fit is paused'
                              : session.noFit
                                ? NO_FIT_END
                                : `On drop, ends in a week ${first} is projected to finish it`}
            </div>
          </div>
        </div>

        {canFit && (
          <div className="[border-top:1px_solid_var(--border)] [padding-top:24px] [display:flex] [flex-direction:column] [gap:8px]">
            <div className="text-md font-semibold text-text-1">{first}’s load in this window</div>
            {loading ? (
              <div className="[font-size:var(--fs-sm)] [color:var(--text-3)]">Loading…</div>
            ) : !load ? (
              <div className="text-sm text-text-3">
                Workload is unavailable. Auto-fit is paused.
              </div>
            ) : buckets.length === 0 ? (
              <div className="[font-size:var(--fs-sm)] [color:var(--text-3)]">
                No other planned work in this window.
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
                  <span className="!font-mono text-text-1">{Math.round(b.hours)}h</span>
                </div>
              ))
            )}
            <div className="[font-size:var(--fs-xs)] [color:var(--text-3)] [margin-top:2px]">
              {loading
                ? 'Checking available time…'
                : !load
                  ? 'Qivo shows it again once it can read the workload.'
                  : bounded
                    ? '~' +
                      Math.round(freePerWk) +
                      'h/wk free of ' +
                      first +
                      '’s ' +
                      Math.round(cap) +
                      'h plannable'
                    : 'No weekly capacity limit for auto-fit'}
            </div>
            {/* a guest or Viewer reads another person's load without the
                projects they cannot see, so the free time may be less */}
            {!loading && load && planLoad?.ownOnly && (
              <div data-plan-own-only className="[font-size:var(--fs-xs)] [color:var(--text-3)]">
                Counts only projects you can see.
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
          Cancel
        </Button>
        <Button
          type="button"
          className="[flex:1] [justify-content:center] [background:var(--primary)] [border-color:var(--primary)] [color:#fff] [font-weight:600]"
          onClick={onConfirm}
        >
          <Icon name="check" size={16} />
          Confirm
        </Button>
      </div>
    </div>
  )
}
