import type { CSSProperties, KeyboardEvent, MouseEvent, PointerEvent, ReactNode } from 'react'
import { useContext, useLayoutEffect, useRef as useRefR } from 'react'
import { Button } from '@/components/ui/button'
import { HoverTooltip } from '@/components/ui/tooltip'
import { appScale } from '@/lib/appScale'
import { LandscapeContext, type LandscapeViewport } from '@/lib/landscape'
import { cn } from '@/lib/utils'
import { Icon } from '../../components/qivo'
import { type MilestoneVM, P } from '../../store/planner'
import { type TailPress, tailClickOpens } from './barShape'
import {
  FLAG_LANE_H,
  type FlagPlace,
  type FlagView,
  flagBandHeight,
  flagLanesShown,
} from './flagLanes'
import type { TaskBar } from './taskBar'

/* Whether the store knows the caller's level on project `id`, which a bar
   that takes no drag says as ", read-only": the project cache's current
   answer gave it or left it out. While the
   cache loads it, failed or did not check it, the bar says ", loading"
   instead, so a project not yet answered never reads as read-only
   (P.projectState). */
const projectKnown = (id: string) => {
  const state = P.projectState(id)
  return state === 'ok' || state === 'gone'
}

export const BAR_RING = 4

const timelineX = (event: PointerEvent, landscape: LandscapeViewport | null) =>
  landscape ? landscape.toLocal(event.clientX, event.clientY).x : event.clientX / appScale()

export function WeekCountEdge({
  bar,
  side,
  fade,
  ring,
  onReveal,
}: {
  bar: TaskBar
  side: 'before' | 'after'
  fade: number
  ring?: string
  onReveal: (side: 'before' | 'after', endpoint: number) => void
}) {
  const { it, edges, shape, end, paint, pressure, paused, notes } = bar
  const before = side === 'before'
  const edge = before ? edges.left : edges.right
  if (!edge) return null
  const outside = edge.kind === 'outside'
  // A detached task still occupies the nearest hidden week when there is no gap.
  const filled = !outside || edge.weeks === 0
  const week = outside ? edge.endpoint : before ? bar.w0 - 1 : bar.w1 + 1
  const part = week <= end ? 'plan' : week <= shape.solidEnd ? 'run' : 'projection'
  const past = part === 'plan' && week < P.TODAY_WEEK && paint !== 'done'
  const revealStart = outside ? !before : before
  const endpoint = (label: string) =>
    revealStart
      ? `Planned start ${label}`
      : shape.stripesTo !== null
        ? `Projected finish ${label}`
        : shape.solidEnd > end
          ? `Extends through this week (${label})`
          : `Planned end ${label}`
  const count = `${edge.weeks} ${edge.weeks === 1 ? 'week' : 'weeks'}`
  const explanation = outside
    ? `${count} between the bar and this window`
    : `${count} of the bar ${before ? 'before' : 'after'} this window`
  return (
    <Button
      type="button"
      variant="unstyled"
      className="roadmap-week-edge"
      data-roadmap-edge={it.id}
      data-edge-kind={edge.kind}
      data-edge-filled={filled}
      data-edge-side={side}
      data-offwin={outside ? it.id : undefined}
      data-bar-paint={past ? 'past' : paint}
      data-edge-part={filled ? part : undefined}
      data-plain={(filled && part === 'run' && !pressure) || undefined}
      data-unknown={paint === 'unknown' || undefined}
      data-paused={(part === 'plan' && paused) || undefined}
      style={
        {
          opacity: fade,
          '--roadmap-edge-color': pressure ? `var(--roadmap-bar-${paint}-rim)` : 'var(--text-3)',
          // a connected chip is the visible start or end of its bar, so a
          // ringed bar rings it too (Roadmap.css)
          '--roadmap-edge-ring': outside ? undefined : ring,
          '--stripe-offset':
            !before && shape.projection?.cutEnd
              ? `calc(var(--roadmap-arrow-width) + ${shape.projection.width}px)`
              : undefined,
        } as CSSProperties
      }
      aria-label={`${it.title}, ${notes}. ${endpoint(P.weekLabel(edge.endpoint))}. ${explanation}. Show ${before ? 'earlier' : 'later'} weeks`}
      title={endpoint(P.weekNumLabel(edge.endpoint))}
      onClick={(event) => {
        if (document.activeElement === event.currentTarget) {
          event.currentTarget
            .closest('[data-roadmap-task-top]')
            ?.querySelector<HTMLButtonElement>('[data-roadmap-task-open]')
            ?.focus({ preventScroll: true })
        }
        onReveal(side, edge.endpoint)
      }}
    >
      <span className="roadmap-week-count">
        {before && <Icon name="chevronLeft" size={12} />}
        {!before && <Icon name="chevronRight" size={12} />}
      </span>
    </Button>
  )
}

export function Bar({
  bar,
  onSched,
  onCommit,
  onOpen,
  ring,
}: {
  bar: TaskBar
  onSched: (id: string, start: number, end: number) => void
  onCommit: (id: string, epoch: number) => void
  onOpen: (id: string) => void
  ring?: string
}) {
  const { it, start, end, w0, w1, weekW, paint, pressure, group, paused, notes, shape } = bar
  const drag = useRefR<{
    mode: 'move' | 'start' | 'end'
    x: number
    s: number
    e: number
    moved: boolean
    epoch: number
    frozen: boolean
  } | null>(null)
  const landscape = useContext(LandscapeContext)
  // Keep pointer handlers for read-only clicks, but gate all plan drags. A
  // group's dates come from its subtasks, so its bar is never dragged either.
  const movable = P.canWrite(it.project) && !group
  const runNote = shape.solidEnd > end ? ', extends through this week' : ''
  const finishNote =
    shape.stripesTo === null
      ? ''
      : `, projected to finish in the week of ${P.fmtDate(P.weekToDate(shape.stripesTo))}`
  const label = `${it.title}, planned ${P.fmtRange(start, end)}, ${notes}${runNote}${finishNote}${group ? ', dates from subtasks' : movable ? '' : projectKnown(it.project) ? ', read-only' : ', loading'}`
  const { plan, runOn, projection } = shape
  const tail = runOn ?? projection
  const tailEnd = projection ?? runOn
  // the plan and its run-on or stripes read as one shape: no rim, rounding
  // or ring where they meet
  const joined = !!plan && !!tail && !plan.cutEnd

  const dragged = useRefR(false)
  const onDown = (mode: 'move' | 'start' | 'end') => (e: PointerEvent<HTMLDivElement>) => {
    e.stopPropagation()
    e.currentTarget.setPointerCapture(e.pointerId)
    dragged.current = false
    // epoch: the grid can re-anchor mid-drag (another admin changes the org's
    // week start; realtime rebuild) — the held indexes are then stale units
    drag.current = {
      mode,
      x: timelineX(e, landscape),
      s: start,
      e: end,
      moved: false,
      epoch: P.gridEpoch,
      frozen: !movable,
    }
  }
  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!drag.current || drag.current.frozen) return
    if (drag.current.epoch !== P.gridEpoch) return
    const d = Math.round((timelineX(e, landscape) - drag.current.x) / weekW)
    // partially-visible bars clamp INTO the window — don't snap them there
    // before the pointer has actually dragged a full week
    if (d === 0 && !drag.current.moved) return
    if (d !== 0) drag.current.moved = true
    const { mode, s: os, e: oe } = drag.current
    // the window clamp keeps the bar intersecting the window, or it would
    // unmount mid-drag and lose the release commit (see clampBarDrag)
    const r = P.clampBarDrag(mode, os, oe, d, w0, w1)
    onSched(it.id, r.start, r.end)
  }
  const endDrag = () => {
    const moved = !!drag.current?.moved
    if (drag.current && moved) onCommit(it.id, drag.current.epoch)
    drag.current = null
    return moved
  }
  // The click that follows a drag's release opens nothing. That click comes
  // before any timer, and a release off the bar sends none, so the mark is
  // dropped after it either way. Any other click opens the task, also one an
  // assistive tool sends alone.
  const onUp = () => {
    if (!endDrag()) return
    dragged.current = true
    setTimeout(() => {
      dragged.current = false
    }, 0)
  }
  const onClick = () => {
    if (!dragged.current) onOpen(it.id)
  }
  // The run-on and the stripes are no plan to drag: a press that travels
  // across them moves nothing and opens nothing. The press holds the pointer,
  // so its release and the click of that release come here (tailClickOpens).
  const tailPress = useRefR<TailPress | null>(null)
  const onTailDown = (e: PointerEvent<HTMLDivElement>) => {
    // only the main button's release sends a click
    if (e.button !== 0) return
    e.currentTarget.setPointerCapture(e.pointerId)
    tailPress.current = { x: e.clientX, y: e.clientY, far: false, releasedAt: null }
  }
  const onTailMove = (e: PointerEvent<HTMLDivElement>) => {
    const press = tailPress.current
    if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 4) press.far = true
  }
  const onTailUp = (e: PointerEvent<HTMLDivElement>) => {
    if (tailPress.current) tailPress.current.releasedAt = e.timeStamp
  }
  const onTailClick = (e: MouseEvent<HTMLDivElement>) => {
    const press = tailPress.current
    tailPress.current = null
    const inside = e.currentTarget.contains(document.elementFromPoint(e.clientX, e.clientY))
    if (tailClickOpens(press, { detail: e.detail, at: e.timeStamp, inside })) onOpen(it.id)
  }
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Enter' && e.key !== ' ') return
    e.preventDefault()
    onOpen(it.id)
  }
  // Nothing a part paints (ring, shadow) may cross a side that is cut at the
  // timeline's edge, where an edge chip joins it, or one that meets another
  // part.
  const clip = (openStart: boolean, openEnd: boolean) =>
    openStart || openEnd
      ? `inset(-${BAR_RING * 2}px ${openEnd ? 0 : -BAR_RING * 2}px -${BAR_RING * 2}px ${openStart ? 0 : -BAR_RING * 2}px)`
      : undefined
  const ringStyle = ring ? ({ '--roadmap-bar-ring': ring } as CSSProperties) : null

  return (
    <>
      {plan && (
        <HoverTooltip content={label}>
          {/* biome-ignore lint/a11y/useSemanticElements: a drag handle; a native button would also click at the end of every drag. */}
          <div
            data-bar={it.id}
            data-bar-paint={paint}
            data-paused={paused || undefined}
            data-open-start={plan.cutStart || undefined}
            data-open-end={plan.cutEnd || joined || undefined}
            role="button"
            tabIndex={0}
            aria-label={label}
            onPointerDown={onDown('move')}
            onPointerMove={onMove}
            onPointerUp={onUp}
            onPointerCancel={endDrag}
            onClick={onClick}
            onKeyDown={onKey}
            style={
              {
                ...ringStyle,
                '--bar-split': `${shape.past}px`,
                left: plan.left,
                width: plan.width,
                clipPath: clip(plan.cutStart, plan.cutEnd || joined),
                cursor: movable ? 'grab' : 'pointer',
              } as CSSProperties
            }
            className="roadmap-bar"
          >
            {shape.past > 0 && (
              <span
                className="roadmap-bar-past"
                data-split={shape.past < plan.width || undefined}
              />
            )}
            {shape.past < plan.width && (
              <span className="roadmap-bar-now" data-split={shape.past > 0 || undefined} />
            )}
            {paused && plan.width >= 20 && (
              <span className="roadmap-bar-pause">
                <span className="glyph glyph-pause" />
              </span>
            )}
            {movable && !plan.cutStart && (
              <div
                onPointerDown={onDown('start')}
                className="[position:absolute] [left:0] [top:0] [bottom:0] [width:9px] [cursor:ew-resize]"
              />
            )}
            {movable && !plan.cutEnd && (
              <div
                onPointerDown={onDown('end')}
                className="[position:absolute] [right:0] [top:0] [bottom:0] [width:9px] [cursor:ew-resize]"
              />
            )}
          </div>
        </HoverTooltip>
      )}
      {tail && tailEnd && (
        <HoverTooltip content={label}>
          {/* biome-ignore lint/a11y/useSemanticElements: it sits beside the plan's bar, which is no native button either. */}
          <div
            data-bar-tail={it.id}
            data-bar-paint={paint}
            data-open-start=""
            data-open-end={tailEnd.cutEnd || undefined}
            role="button"
            aria-label={label}
            // the plan's bar speaks for both parts wherever it is in the window
            aria-hidden={plan ? true : undefined}
            tabIndex={plan ? -1 : 0}
            onPointerDown={onTailDown}
            onPointerMove={onTailMove}
            onPointerUp={onTailUp}
            onPointerCancel={() => {
              tailPress.current = null
            }}
            onClick={onTailClick}
            onKeyDown={onKey}
            style={
              {
                ...ringStyle,
                '--bar-run': `${runOn?.width ?? 0}px`,
                left: tail.left,
                width: tailEnd.left + tailEnd.width - tail.left,
                clipPath: clip(true, tailEnd.cutEnd),
              } as CSSProperties
            }
            className="roadmap-bar"
          >
            {runOn && (
              <span
                className="roadmap-bar-run"
                data-plain={!pressure || undefined}
                data-split={!!projection || undefined}
              />
            )}
            {projection && <span className="roadmap-bar-stripes" />}
          </div>
        </HoverTooltip>
      )}
    </>
  )
}

/* The header's band of milestone flags, `lanes` rows inside a box `height`
   pixels tall. It scrolls, starting at its bottom row, only when one week
   holds more milestones than it shows (`scrolls`). Then it tells `onView`
   which rows are in sight and how wide its scrollbar is, so the layout keeps
   a dragged flag in sight, counts the flags out of it and ends labels before
   the scrollbar. It tells null when it does not scroll. */
export function FlagBand({
  width,
  height,
  lanes,
  scrolls,
  busy = false,
  onView,
  children,
}: {
  width: number
  height: number
  lanes: number
  scrolls: boolean
  /** whether the flags' read is on its way, so the band is aria-busy */
  busy?: boolean
  onView: (view: FlagView | null) => void
  children: ReactNode
}) {
  const ref = useRefR<HTMLDivElement>(null)
  const read = () => {
    const band = ref.current
    if (!band || !scrolls) {
      onView(null)
      return
    }
    // a column-reverse box counts scrollTop down from 0 at its bottom row;
    // layout sizes, so the phone's turned timeline reads the same
    const shown = flagLanesShown(lanes, Math.max(0, -band.scrollTop), band.clientHeight)
    onView({ ...shown, bar: band.offsetWidth - band.clientWidth })
  }
  useLayoutEffect(read, [scrolls, lanes, height, width])
  return (
    <div
      ref={ref}
      data-msband
      data-msband-scrolls={scrolls || undefined}
      aria-busy={busy || undefined}
      onScroll={read}
      style={{ width, height }}
      className={`[position:absolute] [left:0] [bottom:0] ${
        scrolls
          ? '[display:flex] [flex-direction:column-reverse] [overflow-x:hidden] [overflow-y:auto] [overscroll-behavior:contain] [scrollbar-width:thin]'
          : ''
      }`}
    >
      <div style={{ height: flagBandHeight(lanes) }} className="[position:relative] [flex:none]">
        {children}
      </div>
    </div>
  )
}

/* draggable milestone diamond in the header, or in a track row of My view,
   in the row, on the side and with the room that layoutFlags or
   layoutTrackFlags (flagLanes.ts) gave it, its diamond nudged right of its
   week's line where the place says (`shift`). The flag is as
   wide as its label, so only the diamond and the name it shows take the
   pointer, also inside a box that takes none, as a track row's does so
   its Today line keeps its tooltip, and Enter or Space opens it as a click
   does. A label cut short
   still has the full name as its accessible name, and the tooltip shows it
   with the week on hover and on keyboard focus. A flag whose label runs left
   is placed from the band's left edge too, so a scrollbar that narrows the
   band cannot move it off its week's line. */
export function MilestoneFlag({
  m,
  week,
  w0,
  w1,
  weekW,
  place,
  movable,
  onLive,
  onCommit,
  onEdit,
}: {
  m: MilestoneVM
  week: number
  w0: number
  w1: number
  weekW: number
  place: FlagPlace
  movable: boolean // edit access to the milestone's project; otherwise a click only opens it
  onLive: (id: string, week: number) => void
  onCommit: (id: string, epoch: number) => void
  /** opens the milestone, naming the project it sits on */
  onEdit?: (id: string, project: string) => void
}) {
  const drag = useRefR<{
    x: number
    w: number
    moved: boolean
    epoch: number
  } | null>(null)
  const landscape = useContext(LandscapeContext)
  const onDown = (e: PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = {
      x: timelineX(e, landscape),
      w: week,
      moved: false,
      epoch: P.gridEpoch,
    }
  }
  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!drag.current || !movable) return
    if (drag.current.epoch !== P.gridEpoch) return
    const d = Math.round((timelineX(e, landscape) - drag.current.x) / weekW)
    if (d === 0 && !drag.current.moved) return
    if (d !== 0) drag.current.moved = true
    onLive(m.id, Math.max(w0, Math.min(w1, drag.current.w + d)))
  }
  const onUp = () => {
    if (drag.current) {
      if (!drag.current.moved) {
        onEdit?.(m.id, m.project)
      } else {
        onCommit(m.id, drag.current.epoch)
      }
    }
    drag.current = null
  }
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Enter' && e.key !== ' ') return
    e.preventDefault()
    onEdit?.(m.id, m.project)
  }
  const x = (week - w0) * weekW + (place.shift ?? 0)
  const left = place.side === 'left'
  return (
    <HoverTooltip content={`${m.name}, ${P.weekLabel(week)}`}>
      {/* biome-ignore lint/a11y/useSemanticElements: a drag handle; a native button would also click at the end of every drag. */}
      <div
        data-msflag={m.id}
        data-msflag-side={place.side}
        role="button"
        tabIndex={0}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onKeyDown={onKey}
        style={{
          ...(left ? { right: `calc(100% - ${x + 4.5}px)` } : { left: x - 4.5 }),
          maxWidth: place.room,
          height: FLAG_LANE_H,
          bottom: place.bottom,
        }}
        className={cn(
          '[position:absolute] [display:flex] [align-items:center] [gap:8px] [touch-action:none] [user-select:none] [pointer-events:auto]',
          // a flag being dragged passes over the others, hiding what it covers
          week === m.week ? '[z-index:2]' : '[z-index:3] bg-surface-1',
          left ? '[flex-direction:row-reverse] [padding:0_0_0_4px]' : '[padding:0_4px_0_0]',
          movable ? '[cursor:ew-resize]' : '[cursor:pointer]',
        )}
      >
        <span
          style={{ background: P.MILESTONE_COLOR }}
          className="[width:9px] [height:9px] [transform:rotate(45deg)] [border-radius:var(--r-2xs)] [flex-shrink:0] [box-shadow:var(--qivo-shadow-card)]"
        />
        <span className="min-w-0 truncate [font-size:var(--fs-2xs)] [line-height:13px] [font-weight:600] [color:var(--text-2)]">
          {m.name}
        </span>
      </div>
    </HoverTooltip>
  )
}
