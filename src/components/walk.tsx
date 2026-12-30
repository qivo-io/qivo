/* The pieces of Team sync's person-by-person walk (src/views/TeamSync.tsx,
   deviation #316). Their data hooks read `data-sync-*`, which
   scripts/smoke.mjs, scripts/phone-layout-smoke.mjs and the tests select. */
import { useLayoutEffect, useRef } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { DropdownChevron } from '@/components/ui/select'
import { useCurrentLocale, useText } from '@/i18n/text'
import { restoreFocus } from '@/lib/focusVisibility'
import { useFieldUnsaved } from '@/lib/leaveGuard'
import { remainingPatchFromInput, remainingValue } from '@/lib/remaining'
import type { SyncUser } from '@/lib/teamSync'
import { cn } from '@/lib/utils'
import { type IssueVM, P } from '@/store/planner'
import { LIMITS } from '../../convex/lib/limits'
import { MenuLabel } from './MenuLabel'
import { Avatar, Icon, MenuItem, Popover } from './qivo'

/* One data hook of the walk, e.g. `data-sync-jump="<profile uuid>"`. */
function hook(name: string, value = '') {
  return { [`data-sync-${name}`]: value }
}

const BAR_PORTRAITS = 5

export function WalkRail({
  people,
  current,
  allDone,
  onPick,
  inBar,
  className,
}: {
  people: readonly SyncUser[]
  current: string
  allDone: (id: string) => boolean
  onPick: (id: string) => void
  inBar: boolean
  className?: string
}) {
  const t = useText('ui')
  const locale = useCurrentLocale()
  const limit = inBar ? BAR_PORTRAITS : people.length
  const visible = people.slice(0, limit)
  const more = people.slice(limit)
  const index = more.findIndex((person) => person.id === current)
  if (index !== -1) {
    visible[BAR_PORTRAITS - 1] = more[index]
    more.splice(index, 1)
    more.unshift(people[BAR_PORTRAITS - 1])
  }
  const rail = useRef<HTMLDivElement>(null)
  const focused = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    if (!inBar || !focused.current || focused.current.isConnected) return
    focused.current = null
    if (document.activeElement !== document.body) return
    const buttons = rail.current?.querySelectorAll('button')
    restoreFocus(buttons?.item(buttons.length - 1))
  })
  const portrait = (id: string) => (
    <span className="relative grid size-8 shrink-0 place-items-center">
      <Avatar id={id} size={28} />
      {allDone(id) && (
        <span
          {...hook('done', id)}
          className="absolute -right-0.5 -bottom-0.5 grid size-[11px] place-items-center rounded-full border-[1.5px] border-background bg-success"
        >
          <Icon name="check" size={7} color="#fff" strokeWidth={3.5} />
        </span>
      )}
    </span>
  )
  return (
    <div
      ref={rail}
      onFocus={(event) => {
        focused.current = event.target
      }}
      onBlur={(event) => {
        if (document.activeElement !== event.target) focused.current = null
      }}
      {...hook('rail')}
      className={cn(
        'flex items-center',
        inBar ? 'shrink-0 gap-1.5 px-1' : 'flex-wrap justify-end gap-1',
        className,
      )}
    >
      <Button
        type="button"
        variant="unstyled"
        data-sync-jump="team"
        onClick={() => onPick('team')}
        title={t('team')}
        aria-label={t('teamOpening')}
        aria-current={current === 'team' ? 'true' : undefined}
        className="mr-1 grid size-8 shrink-0 cursor-pointer place-items-center rounded-sm border-none bg-transparent p-0 aria-[current=true]:shadow-[0_0_0_2px_var(--primary)]"
      >
        <span className="grid size-7 place-items-center rounded-[5px] border border-border bg-surface-1">
          <Icon name="people" size={15} color="var(--text-2)" />
        </span>
      </Button>
      {visible.map((u, i) => (
        <Button
          type="button"
          key={u.id}
          {...hook('jump', u.id)}
          onClick={() => onPick(u.id)}
          title={u.name}
          aria-label={t('openPersonPage', { name: u.name })}
          aria-current={
            u.id === current || (!inBar && current === 'agents' && u.isAgent) ? 'true' : undefined
          }
          className={cn(
            'size-8 shrink-0 cursor-pointer rounded-sm border-none bg-transparent p-0 aria-[current=true]:shadow-[0_0_0_2px_var(--primary)]',
            !inBar && i > 0 && u.isAgent && !visible[i - 1].isAgent && 'ml-2',
          )}
          variant="unstyled"
        >
          {portrait(u.id)}
        </Button>
      ))}
      {more.length > 0 && (
        <Popover
          label={t('moreParticipants')}
          width={260}
          collisionPadding={12}
          button={() => (
            <Button
              type="button"
              variant="quiet"
              data-sync-more
              aria-label={t('additionalParticipants', { count: more.length })}
              className="menu-control ml-2 gap-1.5 border-none px-1.5 text-base tabular-nums has-[>svg]:px-1.5"
            >
              <MenuLabel reserve="+999">{`+${more.length.toLocaleString(locale)}`}</MenuLabel>
              <DropdownChevron />
            </Button>
          )}
        >
          {(close) => (
            <div className="max-h-[min(320px,calc(var(--popover-available-height)_-_12px))] overflow-y-auto overscroll-contain">
              {more.map((u) => (
                <MenuItem
                  key={u.id}
                  {...hook('jump', u.id)}
                  onClick={() => close(() => onPick(u.id))}
                >
                  {portrait(u.id)}
                  <span className="min-w-0 wrap-anywhere whitespace-normal">{u.name}</span>
                </MenuItem>
              ))}
            </div>
          )}
        </Popover>
      )}
    </div>
  )
}

/** A task's Remaining box. Uncontrolled, but the key folds in the STORE
    value: typing never remounts (the store hasn't moved), while a remote
    edit or a rollback replaces the node, so the box can never keep showing a
    number the server doesn't hold, and a later blur can't write that stale
    number back over the newer one. A walk exists to make the field true; it
    must not be the surface that quietly undoes someone else's edit.
    Commits on blur or Enter with the details pane's rule (lib/remaining):
    empty = unset, a stored 0 is a value, unparseable or unchanged text writes
    nothing, so a bare tab-through is not an edit. `onCommit` runs once the
    server accepts the write, so a refused value (whose refusal the store
    shows) leaves the row unreviewed. `readOnly` keeps what was typed
    in the box and writes nothing, also on a
    blur, so the hours stay typed until the box writes again, and holds the
    unsaved lease as paused edits do, so a move away still asks first. */
export function RemainingInput({
  it,
  title,
  onCommit,
  onDraft,
  onReplaced,
  disabled,
  readOnly = false,
  className,
}: {
  it: IssueVM
  title: string
  onCommit?: (it: IssueVM) => void
  onDraft?: (text: string) => void
  onReplaced?: () => void
  disabled?: boolean
  readOnly?: boolean
  className?: string
}) {
  const t = useText('ui')
  // takes the ELEMENT, not its value: the parse verdict (validity.badInput)
  // only exists on the element, and without it unparseable text arrives as ""
  // and reads as a deliberate clear
  // the hours typed and not yet saved, kept past a blur that sends nothing
  const unsaved = useFieldUnsaved(
    () => readOnly || P.editsPaused(),
    `${it.uuid}:${it.remaining ?? ''}`,
    'remaining hours',
    onReplaced,
  )
  const revision = useRef(0)
  const commit = (el: HTMLInputElement) => {
    if (readOnly) return
    const p = remainingPatchFromInput(el, it.remaining)
    if (!p.write) return
    const paused = P.editsPaused()
    const submitted = ++revision.current
    if (!paused) onDraft?.('')
    void P.updateIssue(it.id, { remaining: p.value }).then((saved) => {
      if (saved) onCommit?.(it)
      else if (!paused && revision.current === submitted) el.value = el.defaultValue
    })
  }
  return (
    <Input
      {...hook('input')}
      aria-label={t('remainingHoursFor', { task: it.title })}
      type="number"
      min={LIMITS.remainingHours.min}
      max={LIMITS.remainingHours.max}
      placeholder="—"
      key={`${it.uuid}:${it.remaining != null ? it.remaining : ''}`}
      defaultValue={remainingValue(it.remaining)}
      title={title}
      disabled={disabled}
      readOnly={readOnly}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
      }}
      {...unsaved}
      onInput={(e) => {
        revision.current++
        unsaved.onInput(e)
        const el = e.currentTarget
        onDraft?.(remainingPatchFromInput(el, it.remaining).write ? el.value : '')
      }}
      onBlur={(e) => commit(e.target)}
      className={cn('h-control w-15 shrink-0 bg-surface-1 px-2 py-0 text-sm !font-mono', className)}
    />
  )
}

/** The review tick: marks a row looked at without an edit. */
export function ReviewTick({
  it,
  on,
  onToggle,
}: {
  it: IssueVM
  on: boolean
  onToggle: () => void
}) {
  const t = useText('ui')
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      {...hook('tick', it.id)}
      {...hook('reviewed', on ? '1' : '0')}
      aria-label={t(on ? 'unmarkTaskReviewed' : 'markTaskReviewed', { task: it.title })}
      aria-pressed={on}
      onClick={onToggle}
      className="w-control-sm h-control-sm [flex-shrink:0]"
      title={on ? t('unmarkReviewed') : t('markReviewed')}
    >
      <Icon
        name="check"
        size={16}
        color={on ? 'var(--success)' : 'var(--text-3)'}
        strokeWidth={on ? 2.75 : 2}
      />
    </Button>
  )
}

export function WalkNavigation({
  inBar,
  reviewed,
  total,
  atStart,
  last,
  onPrev,
  onNext,
}: {
  inBar: boolean
  reviewed: number
  total: number | null
  atStart: boolean
  /** the last step: Next reads Done */
  last: boolean
  onPrev: () => void
  onNext: () => void
}) {
  const t = useText('ui')
  const locale = useCurrentLocale()
  const reviewedOf = (done: number, count: number) =>
    t('tasksReviewed', { reviewed: done.toLocaleString(locale), count })
  const progress =
    total === null ? '…' : total === 0 ? t('noTasksReviewed') : reviewedOf(reviewed, total)
  return (
    <>
      {inBar && <span aria-hidden="true" className="workspace-bar-divider" />}
      <span
        {...hook('progress')}
        className={cn('text-sm text-text-1 tabular-nums', inBar && 'px-2')}
      >
        {inBar ? <MenuLabel reserve={reviewedOf(1000, 1000)}>{progress}</MenuLabel> : progress}
      </span>
      {!inBar && <div className="[flex:1]" />}
      <Button
        type="button"
        variant="ghost"
        {...hook('prev')}
        disabled={atStart}
        onClick={onPrev}
        className={atStart ? 'cursor-default opacity-40' : undefined}
      >
        <Icon name="chevronLeft" size={16} />
        {t('previous')}
      </Button>
      <Button
        type="button"
        variant="primary"
        {...hook('next')}
        onClick={onNext}
        className="font-semibold"
      >
        {last && <Icon name="check" size={16} />}
        <MenuLabel reserve={t('finishWalk')}>{last ? t('finishWalk') : t('next')}</MenuLabel>
        {!last && <Icon name="chevronRight" size={16} />}
      </Button>
    </>
  )
}
