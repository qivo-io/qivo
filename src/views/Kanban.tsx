/* Kanban board: status columns × project or owner swimlanes, with compact sibling
   groups, individual task drag-and-drop, quick add and real empty states. */
import React, { useState as useStateK } from 'react'
import { DeferredList } from '@/components/DeferredList'
import { Button } from '@/components/ui/button'
import { HoverTooltip } from '@/components/ui/tooltip'
import {
  type BoardCellGroup,
  boardDropPatch,
  CARD_GAP,
  createCellGrouper,
  eagerCounts,
  groupBoardAssignees,
  SYNC_LIMIT,
  sideEagerCounts,
} from '@/lib/boardGroups'
import { dateFormatInUse } from '@/lib/dates'
import { createMountScheduler, useMountGuards } from '@/lib/mountScheduler'
import { type RevealRequest, useReveal } from '@/lib/reveal'
import { NoProjects } from '../components/NoProjects'
import { Avatar, EmptyState, Icon, ProjectName, StatusDot } from '../components/qivo'
import { useHolds } from '../components/useHolds'
import { personLabel, sortName, usePeople } from '../components/usePeople'
import { registerTaskMount, useFollowTaskFocus } from '../lib/taskFocus'
import { useUpdateBlocker } from '../lib/updateSafety'
import { useLatest } from '../lib/useLatest'
import {
  type IssueFilters,
  type IssueVM,
  type NamedPerson,
  type NewTaskInit,
  P,
  type ProjectFacts,
  type ProjectPlace,
  type ScopeInfo,
} from '../store/planner'
import { BoardPanelMaterial } from './BoardPanelMaterial'
import './Board.css'
import type { ScopeGroup } from '../store/scopeGroups'
import { BoardFrame, BoardNote, IncompleteNote, NoSubProjectsNote } from './board/BoardNote'
import { createEstimateCache } from './board/cardEstimate'
import { BOARD_TASK_TYPE, createDropOver, type DropOver, useDropOver } from './board/dropOver'
import { type BoardView, holdsNoSubProject, useBoardView } from './board/useBoardView'
import { BoardCard } from './kanbanCards'
import { useBoardPanelClipping } from './useBoardPanelClipping'

/* Cards stay below the pinned lane chrome. */
const Z_LANE_HEAD = 7
const Z_LANE_FOOT = 8

/* The status columns sit above the body scrollport. */
const COL_HEAD_H = 48

/* Board geometry shares the app's 20px canvas inset. Panels sit one
   --panel-gap apart. The filter row supplies it above the first panel, and
   it separates the status columns from headed lanes and each lane or
   side-by-side board from the next. The canvas constants also drive sticky
   offsets and the last lane's snap room, so visible spacing and scroll
   geometry stay in agreement. */
const CANVAS_PAD_X = 20
const CANVAS_PAD_T = 0
const CANVAS_PAD_B = 24

const PANEL_R = 12
const FRAME = '1px solid var(--border)'
/* The foot supplies natural bottom padding. When pinned, its transparent
   border lets body content continue through to the panel's rounded edge. */
const FOOT_H = PANEL_R * 2

/* The narrowest a status column gets, and a side-board's width. */
const MIN_COLUMN_W = 220
const SIDE_BOARD_W = 248
/* A cell's padding and rule, inside its column, its top padding and its
   least height (DropCell). */
const CELL_CHROME_X = 8 * 2 + 1
const CELL_PAD_T = 8
const CELL_MIN_H = 60

/* The Board pane's width when it was last bound, for the cards' height
   estimates. Before the first Board, the window less the sidebar. */
let lastBoardWidth: number | null = null

/* The cards in one block of a cell (DeferredList). A block is what the
   browser lays out when it comes into view, unless the mount scheduler
   laid it out while the page was idle. Blocks of 64 make the frames of a
   large Board's first scroll longer than blocks of 16 do, and blocks of 8
   make every frame of a later scroll longer, as the browser checks each
   block on every frame. */
const BOARD_BLOCK_SIZE = 16

/* The first screen a Board mounts at once reaches this far below the
   window's height. */
const FIRST_SCREEN_EXTRA_PX = 500

type CardGroup = BoardCellGroup<IssueVM>
const groupKey = (group: CardGroup) => group.key
const pendingLabel = (n: number) => `Loading ${n} more ${n === 1 ? 'card' : 'cards'}`

/** One status cell's tasks and cards, with the id its list mounts under. */
type BoardCellCards = { key: string; items: IssueVM[]; groups: CardGroup[] }

/** The owners of the parent headings `cells` draw above their cards
    (ParentHeading), as usePeople names them. The same array while every cell keeps its groups, which
    createCellGrouper hands back unchanged until a card or its heading
    changes, so the Board's list of named people keeps its identity. */
function useHeadingOwners(cells: BoardCellCards[]): NamedPerson[] {
  const last = React.useRef<{ groups: CardGroup[][]; owners: NamedPerson[] } | null>(null)
  const groups = cells.map((cell) => cell.groups)
  const was = last.current
  if (was && was.groups.length === groups.length && was.groups.every((g, i) => g === groups[i]))
    return was.owners
  const owners = groups.flatMap((list) =>
    list.flatMap((group) =>
      group.parent ? [{ org: group.parent.org, id: group.parent.owner ?? '' }] : [],
    ),
  )
  last.current = { groups, owners }
  return owners
}

/** The task's card in each cell that shows it, in board order. A parent
    heading repeats in every cell that holds one of its subtasks. */
function holdingCards(cells: BoardCellCards[], taskId: string) {
  return cells.flatMap((cell) => {
    const group = cell.groups.find(
      (it) => it.issues.some((task) => task.id === taskId) || it.parent?.id === taskId,
    )
    return group ? [{ cell: cell.key, group: group.key }] : []
  })
}

type CardDropTarget = {
  projectIds?: string[]
  /** the person lane's owner (null = Unassigned); absent without person lanes */
  owner?: string | null
}

/* Enter the next lane at its heading and the previous lane at its last tasks
   once the current lane has been read in the scroll direction. Leave scrolling
   inside a tall lane to the browser. Returns a stable `bind(pane)` that
   installs the listeners and returns their removal, so binding the pane sets
   no state and the Board renders once when it mounts. While `enabled` is
   false the listeners do nothing, and the first of them to see it drops any
   snap or boundary in progress. The wheel listener, which cannot be passive,
   is bound only while enabled, so a Board without the snap scrolls off the
   main thread. */
function useLaneWheelSnap(enabled: boolean) {
  const isEnabled = useLatest(() => enabled)
  // binds or unbinds the bound pane's wheel listener to match `enabled`
  const syncWheel = React.useRef<(() => void) | null>(null)
  React.useLayoutEffect(() => {
    syncWheel.current?.()
  }, [enabled])
  return React.useCallback(
    (pane: HTMLDivElement) => {
      let wheelBoundary: { panel: HTMLElement; direction: number } | null = null
      let pendingSnap: {
        from: number
        top: number
        direction: number
        lastTop: number
        lastMovementAt: number
        /** the lane the snap enters, null for a reversal between edges */
        panel: HTMLElement | null
      } | null = null
      const clearBoundary = () => {
        wheelBoundary = null
      }
      /* False while disabled, after dropping what a disabled snap leaves. */
      const active = () => {
        if (isEnabled()) return true
        wheelBoundary = null
        pendingSnap = null
        return false
      }
      /* How far `panel`'s edge is from where a snap in `direction` puts
         it: going down its heading at the snap line, going up its bottom at
         the pane's foot, or its heading if the lane fits. */
      const offsetTo = (panel: HTMLElement, direction: number) => {
        const bounds = pane.getBoundingClientRect()
        const snapTop = bounds.top + Number.parseFloat(getComputedStyle(pane).scrollPaddingTop)
        const destination = panel.getBoundingClientRect()
        const headingOffset = destination.top - snapTop
        // Read a tall preceding lane from its bottom instead of skipping its
        // lower tasks. A short lane fits in full at its heading. clientHeight
        // keeps the bottom above any horizontal scrollbar.
        return direction > 0
          ? headingOffset
          : Math.max(headingOffset, destination.bottom - (bounds.top + pane.clientHeight))
      }
      /* Ends the snap in progress. Cards that render during it can take
         another height than their estimate, which moves the lane, so it
         lands on the lane's edge again with one instant scroll. */
      const settleSnap = () => {
        const snap = pendingSnap
        pendingSnap = null
        if (!snap?.panel || !pane.contains(snap.panel)) return
        const offset = offsetTo(snap.panel, snap.direction)
        if (Math.abs(offset) > 1)
          pane.scrollTo({ top: pane.scrollTop + offset, behavior: 'instant' })
      }
      const snapTo = (
        top: number,
        direction: number,
        from = pane.scrollTop,
        panel: HTMLElement | null = null,
      ) => {
        const max = pane.scrollHeight - pane.clientHeight
        top = Math.max(0, Math.min(max, top))
        from = Math.max(0, Math.min(max, from))
        pendingSnap = {
          from,
          top,
          direction,
          lastTop: pane.scrollTop,
          lastMovementAt: performance.now(),
          panel,
        }
        pane.scrollTo({
          top,
          behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches
            ? 'auto'
            : 'smooth',
        })
      }
      const onOtherInput = () => {
        if (!active()) return
        clearBoundary()
        if (pendingSnap) {
          pendingSnap = null
          pane.scrollTo({ top: pane.scrollTop, behavior: 'instant' })
        }
      }
      const onScroll = () => {
        if (!active()) return
        if (wheelBoundary) {
          const { panel, direction } = wheelBoundary
          if (!pane.contains(panel)) {
            clearBoundary()
          } else {
            const bounds = pane.getBoundingClientRect()
            const rect = panel.getBoundingClientRect()
            const heading =
              rect.top - bounds.top - Number.parseFloat(getComputedStyle(pane).scrollPaddingTop)
            const offset =
              direction > 0
                ? Math.max(heading, rect.bottom - bounds.top - pane.clientHeight)
                : heading
            // Native wheel animation can carry even a modest tick past an edge.
            // Stop at the edge actually crossed, without accumulating or holding
            // ticks inside the lane. Keep the boundary until another input so an
            // animated wheel's remaining movement cannot skip the final row.
            if (direction * offset < -1) {
              pane.scrollTo({ top: pane.scrollTop + offset, behavior: 'instant' })
            }
          }
        }
        if (!pendingSnap) return
        if (pendingSnap.direction * (pane.scrollTop - pendingSnap.top) >= -1) {
          settleSnap()
        } else if (pane.scrollTop !== pendingSnap.lastTop) {
          pendingSnap.lastTop = pane.scrollTop
          pendingSnap.lastMovementAt = performance.now()
        }
      }
      const onWheel = (event: WheelEvent) => {
        if (!active()) return
        clearBoundary()
        if (
          event.defaultPrevented ||
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey ||
          Math.abs(event.deltaX) >= Math.abs(event.deltaY)
        )
          return
        const direction = Math.sign(event.deltaY)
        const now = performance.now()
        const bounds = pane.getBoundingClientRect()
        const snapTop = bounds.top + Number.parseFloat(getComputedStyle(pane).scrollPaddingTop)
        if (pendingSnap) {
          const arrived = pendingSnap.direction * (pane.scrollTop - pendingSnap.top) >= -1
          // Protect only a moving snap. Refreshing a timeout on each wheel
          // event would swallow steady mouse ticks forever after arrival.
          // Actual movement also bounds the wait if a resize or interruption
          // makes the original target unreachable.
          const moving = now - pendingSnap.lastMovementAt < 180
          if (direction === pendingSnap.direction && !arrived && moving) {
            event.preventDefault()
            return
          }
          if (direction !== pendingSnap.direction && !arrived && moving) {
            event.preventDefault()
            const { from, top } = pendingSnap
            pane.scrollTo({ top: pane.scrollTop, behavior: 'instant' })
            // Reverse between the same readable edges, even when one wheel tick
            // could not cover the distance already travelled. Swapping endpoints
            // also keeps repeated reversals aimed at those edges.
            snapTo(from, direction, top)
            return
          }
          // Native wheel scrolling does not reliably cancel a smooth scrollTo.
          // Stop an unfinished snap before reading geometry in the new direction.
          if (!arrived) pane.scrollTo({ top: pane.scrollTop, behavior: 'instant' })
          pendingSnap = null
        }
        // A Board that fits has no lane to enter, and cancelling the event
        // would drop the sideways part of a diagonal gesture.
        if (pane.scrollHeight <= pane.clientHeight) return
        const panels = Array.from(pane.querySelectorAll<HTMLElement>('[data-swimlane-panel]'))
        const current = panels.findIndex((panel) => {
          const rect = panel.getBoundingClientRect()
          if (direction < 0) {
            // Keep the lane being left active throughout the upward transition.
            // Native wheel motion can carry its heading past the pin line before
            // the next event, into the gap or over the preceding panel. That
            // preceding lane is ready to read only when its bottom (or its
            // heading, if it fits) reaches the corresponding viewport edge.
            const heading = rect.top - snapTop
            const bottom = rect.bottom - bounds.top - pane.clientHeight
            return Math.max(heading, bottom) >= -1
          }
          return rect.top <= snapTop + 1 && rect.bottom > snapTop
        })
        const next = current + direction
        if (current < 0) return
        const currentBounds = panels[current].getBoundingClientRect()
        if (direction > 0) {
          // The natural panel bottom includes the sticky foot's height. Once
          // it fits, the final task row is fully visible above the foot.
          if (currentBounds.bottom > bounds.top + pane.clientHeight + 1) {
            wheelBoundary = { panel: panels[current], direction }
            return
          }
        } else if (currentBounds.top < snapTop - 1) {
          // A sticky heading can stay pinned while earlier task rows are off
          // screen. Scroll back through those rows before leaving this lane.
          wheelBoundary = { panel: panels[current], direction }
          return
        }
        if (next < 0 || next >= panels.length) return
        event.preventDefault()
        const top = Math.max(
          0,
          Math.min(
            pane.scrollHeight - pane.clientHeight,
            pane.scrollTop + offsetTo(panels[next], direction),
          ),
        )
        snapTo(top, direction, pane.scrollTop, panels[next])
      }
      let wheelBound = false
      const sync = () => {
        if (isEnabled() === wheelBound) return
        wheelBound = !wheelBound
        if (wheelBound) pane.addEventListener('wheel', onWheel, { passive: false })
        else pane.removeEventListener('wheel', onWheel)
      }
      syncWheel.current = sync
      sync()
      pane.addEventListener('scroll', onScroll, { passive: true })
      const onScrollEnd = () => {
        if (!active()) return
        clearBoundary()
        // a snap whose target moved while it ran never arrives
        if (pendingSnap) settleSnap()
      }
      pane.addEventListener('scrollend', onScrollEnd, { passive: true })
      window.addEventListener('pointerdown', onOtherInput, { capture: true, passive: true })
      window.addEventListener('keydown', onOtherInput, { capture: true })
      return () => {
        if (syncWheel.current === sync) syncWheel.current = null
        pane.removeEventListener('wheel', onWheel)
        pane.removeEventListener('scroll', onScroll)
        pane.removeEventListener('scrollend', onScrollEnd)
        window.removeEventListener('pointerdown', onOtherInput, true)
        window.removeEventListener('keydown', onOtherInput, true)
      }
    },
    [isEnabled],
  )
}

const SNAP_ROOM = '--board-snap-room'

/* Takes away the room below the last headed lane, and the canvas's padding
   below the lanes, while the lanes at their natural height fit in the pane,
   so that Board neither scrolls nor shows a scrollbar. Lanes that overflow
   keep both, and the room lets the last one scroll up to the snap line like
   any earlier lane. Neither moves a lane, since each sits at the top of its
   grid row, and the pane's gutter is always reserved, so taking them away
   never changes the measure that decides it. The grid, which alone reads the
   property, carries it, and Board.css registers it as not inherited, so a
   write restyles no card. Binds without setting state and returns the
   unbinding. A pane without a lane grid, the side-by-side boards, is left
   alone. */
function bindSnapRoom(pane: HTMLDivElement) {
  const grid = pane.querySelector<HTMLElement>('[data-lane-grid]')
  if (!grid) return () => {}
  let fits = false
  // The pane's content height as its resize entry gives it: without a
  // horizontal scrollbar and in fractions of a pixel like the lanes' own,
  // where clientHeight is rounded.
  let paneHeight = 0
  const measure = () => {
    const last = grid.lastElementChild
    const natural = last
      ? last.getBoundingClientRect().bottom - grid.getBoundingClientRect().top
      : 0
    // Browsers round both heights, each in its own way, before they decide
    // whether the pane scrolls, and lanes no taller than the pane leave none
    // of them anything to scroll. The hundredth absorbs the noise of a
    // zoomed measure.
    const fit = natural <= paneHeight + 0.01
    if (fit === fits) return
    fits = fit
    if (fits) grid.style.setProperty(SNAP_ROOM, '0px')
    else grid.style.removeProperty(SNAP_ROOM)
  }
  // Every lane is watched, as an earlier lane that grows moves the last one
  // without resizing it. Observing an element reports its size once, so
  // observing them all again when lanes come or go also measures after a
  // lane leaves, which resizes none of the others. It reports the pane too,
  // so the first report measures.
  const resizeObserver = new ResizeObserver((entries) => {
    for (const entry of entries) {
      if (entry.target === pane) paneHeight = entry.contentRect.height
    }
    measure()
  })
  const observe = () => {
    resizeObserver.disconnect()
    resizeObserver.observe(pane)
    for (const lane of grid.children) resizeObserver.observe(lane)
  }
  const mutationObserver = new MutationObserver(observe)
  mutationObserver.observe(grid, { childList: true })
  observe()
  return () => {
    mutationObserver.disconnect()
    resizeObserver.disconnect()
    grid.style.removeProperty(SNAP_ROOM)
  }
}

/* The Overview's card, whole — for the panels one element can draw by itself
   (the status-column header, a side-board). A swimlane's box is drawn by two
   elements and assembles the same look out of FRAME and PANEL_R piece by
   piece; see below for why it has to. */
/* A swimlane's heading — the sub-project (or, across all projects, the
   project) the cards under it belong to. It PINS under the status-column
   headers while its own lane scrolls, and the next lane's heading pushes it
   out, so a long board never leaves you reading nameless cards. That is what
   the lane lives outside the shared column grid for: a sticky grid ITEM is
   constrained to its own grid area — one row tall — so it has nowhere to
   travel. Each lane gets a grid of its own instead, with identical
   `gridTemplateColumns` inside the same width, so the columns still line up
   across lanes.

   THE HEADING IS THE TOP OF THE BOX. Not a bar inside one: it carries the
   panel's top border and its top two corners, and the grid below it carries
   the other three sides. The first cut of this had the box drawn by a single
   wrapper with the heading floating inside, and the moment the lane's own top
   scrolled past the pin line the box lost its lid — two side hairlines running
   up out of a heading and stopping dead against the sticky band. Moving the
   lid onto the thing that stays means the box is closed at every scroll
   position, which is the whole point of pinning the heading in the first
   place.

   useBoardPanelClipping stops body content at the pinned heading's bottom.
   Hidden cards and side borders cannot show through the lid or outside its
   corners. One continuous underlay supplies the panel's tint and blur. The
   same clipping keeps a departing heading below the status-header band. */
function LaneHeader({
  proj,
  loading = false,
  owner,
  stick,
  onOpen,
  onAdd,
}: {
  proj?: ProjectFacts | null
  /** a group whose project the project cache has not answered: its
      heading says it is loading, never a wrong name */
  loading?: boolean
  /** a person lane's owner (null = Unassigned) */
  owner?: string | null
  stick: number
  onOpen?: (id: string) => void
  /** opens the new-task window on the lane's sub-project; none in My view,
      whose lanes are top-level projects */
  onAdd?: (id: string) => void
}) {
  // a project lane's lead, or a person lane's owner, as P.person names
  // them: "Loading…" while their details are on their way, never "Unknown
  // user" before the server's answer says so
  const leadId = proj ? P.leadOf(proj.id) : owner
  const lead = leadId ? P.person(leadId, proj?.org) : null
  const name = loading
    ? 'Loading…'
    : proj?.name || personLabel(lead, owner ? 'Unknown user' : 'Unassigned')
  return (
    <div
      data-lane={proj?.id || `assignee:${owner || 'unassigned'}`}
      style={{
        border: `var(--board-heading-frame, ${FRAME})`,
        borderRadius: `var(--board-heading-radius, ${PANEL_R}px ${PANEL_R}px 0 0)`,
        boxShadow: `0 -${PANEL_R}px 0 0 var(--board-pin-mask, var(--bg))`,
        top: stick,
        zIndex: Z_LANE_HEAD,
      }}
      className="board-panel-heading [display:flex] [align-items:center] [gap:8px] [padding:8px] [background:var(--surface-1)] [position:sticky]"
    >
      {/* the lid is a fixed-height bar now, so the name has to be one line —
          a wrapped project name (and across all projects a lane IS a project,
          which is where the long names are) would deepen the bar at every pin */}
      {/* …and the name is the way IN to what it names: across every project
          this heading is the only place a project is written on the board, and
          it was the one label in the app you could read but not follow. It
          re-scopes to the lane's own project (a sub-project at project scope,
          the project across all of them), the same move the top bar's crumb
          makes one altitude up. A button, not a div with a click: it is
          keyboard-reachable and says what it is. It hovers as a fill, like the
          Roadmap's heading of the same kind and every quiet control (deviation
          #232), never an underline (deviation #237); the negative margin keeps
          the name where the lid's padding put it. No hover help (deviation
          #238): the name is the whole label, and the fill says it is pressable. */}
      {proj ? (
        <Button
          type="button"
          data-lane-open={proj.id}
          onClick={() => onOpen?.(proj.id)}
          className="-mx-1 h-control-xs min-w-0 justify-start rounded-sm border-0 px-1 text-md font-semibold"
          variant="ghost"
        >
          <span className="truncate">
            <ProjectName project={proj} />
          </span>
        </Button>
      ) : (
        <HoverTooltip content={name}>
          <span className="min-w-0 truncate text-md font-semibold text-text-1">{name}</span>
        </HoverTooltip>
      )}
      {/* …and the way to put something IN what it names (deviation #236): a +
          right after the name opens the new-task window on this lane's
          sub-project, as the side-board's + does, behind the same gate, since
          a viewer's grant can't hold a task. An assignee lane names a person,
          not a place, and My view's lanes name top-level projects, so they
          have none. */}
      {proj && onAdd && P.canWrite(proj.id) && (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="w-control-xs h-control-xs shrink-0"
          data-lane-add={proj.id}
          aria-label={`New task in ${name}`}
          title={`New task in ${name}`}
          onClick={() => onAdd(proj.id)}
        >
          <Icon name="plus" size={16} />
        </Button>
      )}
      {/* no task counter after the name in either kind of lane (deviation
          #232): the status columns already count, and a lane's width is the
          measure that matters */}
      {!proj && lead?.state === 'ok' && lead.kind === 'agent' && (
        <span className="text-xs text-text-3">Agent</span>
      )}
      <div className="[flex:1]" />
      {/* The lane lead's full name stays available through the portrait's
          tooltip and accessible label. */}
      {!loading && ((lead && lead.state !== 'gone') || !proj) && <Avatar id={leadId} size={28} />}
    </div>
  )
}

/* The other end of the box, and the lid's mirror in every way that matters.
   It pins to the FOOT of the pane instead of the head, and it carries the
   bottom border and the bottom two corners so that a lane running off the
   bottom of the window closes there instead of having its two side hairlines
   sheared off by the window edge — which was the same open box the lid was
   built to fix, just upside down.
   It is also what bounds the lid: the lid lives in a block of its own beside
   this, so it can travel no further than that block's foot, which is this
   element's head. The lid is pushed up the instant the corners would reach it,
   and neither ever paints on the other. */
function LaneFoot() {
  return (
    <div
      data-lane-foot
      aria-hidden="true"
      style={{
        height: FOOT_H,
        borderLeft: `var(--board-body-frame, ${FRAME})`,
        borderRight: `var(--board-body-frame, ${FRAME})`,
        borderBottom: `var(--board-body-frame, ${FRAME})`,
        borderRadius: `0 0 ${PANEL_R}px ${PANEL_R}px`,
        boxShadow: `0 ${PANEL_R}px 0 0 var(--board-pin-mask, var(--bg))`,
        zIndex: Z_LANE_FOOT,
      }}
      className="[background:transparent] [position:sticky] [bottom:0] [pointer-events:none]"
    />
  )
}

function ColHeaderRow({
  statuses,
  counts,
  counted,
  onAdd,
}: {
  statuses: typeof P.STATUSES
  counts: Record<string, number>
  /** whether the counts are the Board's answer, else they wait (…) */
  counted: boolean
  onAdd: ((statusId: string) => void) | null
}) {
  return (
    <div className="[display:contents]">
      {statuses.map((s, i) => (
        // the panel around the row draws the outer edge — the divider is
        // between columns only, never against the card's own border
        <div
          key={s.id}
          style={{
            borderRight: i < statuses.length - 1 ? '1px solid var(--border)' : 'none',
            minHeight: COL_HEAD_H,
          }}
          className="[display:flex] [align-items:center] [gap:8px] [padding:8px]"
        >
          <StatusDot status={s.id} size={13} />
          <span className="[font-size:var(--fs-md)] [font-weight:600] [color:var(--text-1)]">
            {s.name}
          </span>
          <span data-status-count={s.id} className="[font-size:var(--fs-xs)] [color:var(--text-3)]">
            {/* a count waits for the Board's answer */}
            {counted ? counts[s.id] || 0 : '…'}
          </span>
          <div className="[flex:1]" />
          {/* a column names a status, not a place, so it has a + only where
              the Board shows one sub-project to create in */}
          {onAdd && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="w-control-sm h-control-sm"
              // where a task window gives focus once it took the last card
              // of a cell in this column (taskFocus.ts)
              data-status-add={s.id}
              aria-label={`New task in ${s.name}`}
              title={`New task in ${s.name}`}
              onClick={() => onAdd(s.id)}
            >
              <Icon name="plus" size={16} />
            </Button>
          )}
        </div>
      ))}
    </div>
  )
}

/** The note over the columns of a Board whose answer matches no task under
    a filter Clear clears. It shows only once that answer is whole. */
function NoMatchNote({ onClear }: { onClear: () => void }) {
  return (
    <div
      // an empty state, as taskFocus.ts reads it
      data-empty-state
      className="board-empty-note animate-in fade-in slide-in-from-bottom-1 [display:flex] [flex-direction:column] [align-items:center] [gap:6px] [padding:26px_16px]"
    >
      <span data-empty-state-title className="[font-size:var(--fs-base)] [color:var(--text-3)]">
        Nothing matches your filters
      </span>
      <Button type="button" onClick={onClear}>
        Clear filters
      </Button>
    </div>
  )
}

type KanbanProps = {
  info: ScopeInfo
  filters: IssueFilters
  tweaks: { metaViz: string }
  actions: { [name: string]: (...args: unknown[]) => void; newIssue?: (init: NewTaskInit) => void }
  /** A task to scroll to and ring for a moment, behind its task window */
  revealTask?: RevealRequest | null
  onRevealConsumed?: (n: number) => void
}

/** The desktop Board of `info` with the filter row `filters` (App's
    effFilters): the server's answer for the selection, joined to the
    store's tasks (board/useBoardView.ts), in the layout `tweaks` chooses. */
function Kanban(props: KanbanProps) {
  const view = useBoardView(props.info, props.filters, 'desktop')
  return (
    <BoardFrame view={view} grow>
      <KanbanBoard {...props} view={view} />
    </BoardFrame>
  )
}

function KanbanBoard({
  info,
  tweaks,
  actions,
  revealTask = null,
  onRevealConsumed,
  view,
}: KanbanProps & { view: BoardView }) {
  // the filter row as the Board applies it
  const filters = view.filters
  // App makes its actions again every render; the cards keep one identity
  // a card of a task only the Board's answer brings opens by a reference
  // the window reads from the server (P.openTarget)
  const onOpenIssue = useLatest((id: string) => actions.openIssue(P.openTarget(id)))
  const [dragId, setDragId] = useStateK<string | null>(null)
  useUpdateBlocker(!!dragId)
  // The cell the drag is over. Cells read it themselves, so a dragover
  // renders neither the Board nor any card.
  const [dropOver] = useStateK(createDropOver)
  // The dragged row. dragend reaches React only through it, so a delivery
  // that moves or removes the task while it is dragged replaces the row and
  // the drag would never end.
  const dragSource = React.useRef<HTMLElement | null>(null)
  const startDrag = useLatest((id: string, source: HTMLElement) => {
    dragSource.current = source
    setDragId(id)
  })
  const endDrag = useLatest(() => {
    dragSource.current = null
    setDragId(null)
    dropOver.set(null)
  })
  // A native drag fires no pointer or key events, so the first one after a
  // drag whose row left the page ends it. That releases the update blocker
  // and the wheel snap.
  React.useEffect(() => {
    if (!dragId) return
    const orphaned = () => {
      if (dragSource.current?.isConnected === false) endDrag()
    }
    const events = ['pointermove', 'pointerdown', 'keydown'] as const
    for (const name of events) window.addEventListener(name, orphaned, true)
    return () => {
      for (const name of events) window.removeEventListener(name, orphaned, true)
    }
  }, [dragId, endDrag])

  // My view, the scope that names no project and narrows to my own tasks
  const mine = info.mine
  // Scopes that hold project groups worth labelling: one project's sub-projects, or,
  // in My view, the projects themselves. A lone sub-project is its own project
  // group, which pools unless assignee grouping is selected.
  const grouped = mine || info.isMeta
  const byAssignee = tweaks.metaViz === 'assignees'
  // the groups and their sub-projects from the answer on screen
  // (useBoardView, store/scopeGroups.ts)
  const groups = view.groups
  const bindSnap = useLaneWheelSnap(
    (byAssignee || (grouped && tweaks.metaViz === 'swimlanes')) && !dragId,
  )
  const { paneRef: bindClipping, materialRef } = useBoardPanelClipping()
  const headerRef = React.useRef<HTMLDivElement>(null)
  const bodyRef = React.useRef<HTMLDivElement | null>(null)
  // A large Board mounts its first screen at once and the rest in slices.
  const [scheduler] = useStateK(createMountScheduler)
  const [estimates] = useStateK(createEstimateCache)
  const [groupCell] = useStateK(createCellGrouper<IssueVM>)
  useMountGuards(scheduler)
  // Binding sets no state, so mounting renders the Board once. React 19
  // calls the returned cleanup when the pane goes; StrictMode binds twice.
  const scrollRef = React.useCallback(
    (pane: HTMLDivElement) => {
      bodyRef.current = pane
      lastBoardWidth = pane.clientWidth || lastBoardWidth
      const unbindSnap = bindSnap(pane)
      const unbindRoom = bindSnapRoom(pane)
      const unbindClipping = bindClipping(pane)
      scheduler.setRoot(pane)
      return () => {
        unbindClipping()
        unbindRoom()
        unbindSnap()
        if (bodyRef.current === pane) bodyRef.current = null
      }
    },
    [bindSnap, bindClipping, scheduler],
  )
  // Keyboard focus stays on a task's card when a change moves the card.
  const followFocus = useFollowTaskFocus(bodyRef)

  // the cards: the leaves among the tasks the Board shows
  const visible = view.tasks.filter((it) => !P.isGroup(it))
  // a message in place of the Board ends a drag over it
  React.useEffect(() => {
    if (!view.shows && dragId) endDrag()
  }, [view.shows, dragId, endDrag])
  // Focus drops the Backlog and Done COLUMNS, not just their cards —
  // passesFilters already emptied them, and an empty shell column would
  // read as "no backlog" rather than "backlog hidden"
  const statuses = filters.focus
    ? P.STATUSES.filter((s) => s.id !== 'backlog' && s.id !== 'done')
    : P.STATUSES
  /* Two questions the one `anyFilter` flag used to answer at once, and they
     came apart when a SCOPE gained the power to narrow (My view).
     · `clearable` — is a TOOLBAR filter on (useBoardView, which the phone's
       list shares)? It gates the "nothing matches" note, whose only action
       is Clear. The scope's own narrowing is not one (Clear can't undo a
       scope) and neither is Focus, which survives Clear — the same reason
       deviation #33 kept Focus out of this test.
     · `holdsScoped` — does the SCOPE put anything in this group at all? That
       is what decides whether a group belongs on this board: in My view a
       project I have no task in isn't part of the board, while a project I do
       have work in keeps its lane even when Focus empties it — exactly what a
       project scope has always done, and what "the board keeps its shape"
       promises. Asking `anyFilter` here instead would hide EVERY group the
       moment Focus emptied them, with no note (it isn't clearable) and, in
       the Boards layout, nothing left to draw. The answer's held_projects
       says it (useBoardView), with the groups of the cards on screen, and
       before an answer the loading frame holds no group (`dropsEmpty`). */
  const clearable = view.clearable
  const dropsEmpty = clearable && !view.frame
  // the empty Board, whose My view note asks the server whether the person
  // sees any project (useHolds), only while that note could show
  const empty = visible.length === 0 && view.state !== 'incomplete' && view.empty()
  const holds = useHolds(mine && view.shows && empty && !view.busy)
  // a New task without a place of its own (a status column's +, the empty
  // Board's button) creates in the Board's one sub-project, counted from its
  // answer whatever lanes a filter leaves
  const onlySub = view.selection?.length === 1 ? view.selection[0] : null
  const addHere = onlySub !== null && P.canWrite(onlySub)
  // an empty Board of several sub-projects shows every one's heading, each
  // with its +, in the layouts that head them
  const headsEvery = empty && (view.selection?.length ?? 0) > 1
  const holdsScoped = (g: ScopeGroup) => headsEvery || view.holds(g.id, g.subIds)
  const byPrio = (a, b) => P.PRIORITIES[a.priority].rank - P.PRIORITIES[b.priority].rank

  const counts = {}
  statuses.forEach((s) => {
    counts[s.id] = visible.filter((i) => i.status === s.id).length
  })

  /* What to print on the card: the sub-project it lives in, prefixed with its
     PROJECT when nothing else on the board names that (the pooled board across
     all projects). Lanes and side-boards name their own group, so they ask for
     the short form. */
  const cardPlace = (it: IssueVM, withOwner: boolean) => P.projectPlace(it.project, withOwner)
  // the board's own header names the group; across all projects that leaves
  // the sub-project still to say
  const sidePlace = (it: IssueVM) => (mine ? cardPlace(it, false) : null)

  const minColumnWidth = MIN_COLUMN_W
  // the width a card takes in a lane's cell and in a side-board
  const laneCardWidth =
    Math.max(
      minColumnWidth,
      ((lastBoardWidth ?? window.innerWidth - 280) - CANVAS_PAD_X * 2 - 2) / statuses.length,
    ) - CELL_CHROME_X
  const sideCardWidth = SIDE_BOARD_W - 2 - 8 * 2

  // ---- the layout's cells, worked out before anything renders -----------
  // Group only after scope, filters, lane and status have selected the cell.
  // Keep the surrounding column counts and empty-state geometry unchanged.
  const sideBoards = grouped && tweaks.metaViz === 'sideboards'
  const swimlanes = grouped && tweaks.metaViz === 'swimlanes'
  const cellOf = (key: string, items: IssueVM[]): BoardCellCards => ({
    key,
    items,
    // the tasks only the Board's answer brings head cards too
    groups: groupCell(key, items, P.boardTasksById()),
  })
  // side-boards: each group its own mini board
  const boards = sideBoards
    ? groups.flatMap((g) => {
        const gset = new Set(g.subIds)
        const list = visible.filter((i) => gset.has(i.project))
        if (!holdsScoped(g) || (dropsEmpty && list.length === 0)) return []
        const cells = statuses.map((s) =>
          cellOf(`${g.id}:${s.id}`, list.filter((i) => i.status === s.id).sort(byPrio)),
        )
        return [{ g, cells }]
      })
    : []
  // swimlanes and pooled: one shared grid
  type Lane = {
    key: string
    proj: ProjectFacts | null
    /** a group whose project the project cache has not answered */
    loading?: boolean
    projectIds?: string[]
    owner?: string | null
    items: IssueVM[]
  }
  let lanes: Lane[] = sideBoards
    ? []
    : byAssignee
      ? // a lane for each owner of a card, so no lane is empty
        groupBoardAssignees(visible, (id) => sortName(P.person(id), 'Unknown user')).map(
          (lane) => ({
            ...lane,
            proj: null,
          }),
        )
      : swimlanes
        ? groups
            .filter((g) => holdsScoped(g))
            .map((g) => {
              const gset = new Set(g.subIds)
              return {
                key: g.id,
                proj: g.proj,
                loading: g.proj === null,
                projectIds: g.subIds,
                items: visible.filter((i) => gset.has(i.project)),
              }
            })
            .filter((l) => !(dropsEmpty && l.items.length === 0))
        : [{ key: 'pool', proj: null, items: visible }]
  // all swimlanes filtered away: keep one unlabeled empty lane so the status
  // columns still render their (empty) stacks
  if (!sideBoards && lanes.length === 0) lanes = [{ key: 'pool', proj: null, items: [] }]
  const headed = (lane: Lane) => !!lane.proj || !!lane.loading || lane.owner !== undefined
  /** The name a lane's heading shows, or null for a lane without one. */
  const laneName = (lane: Lane) =>
    lane.proj
      ? lane.proj.name
      : lane.owner !== undefined
        ? personLabel(P.person(lane.owner), lane.owner ? 'Unknown user' : 'Unassigned')
        : null
  const laneCells = lanes.map((lane) =>
    statuses.map((s) =>
      cellOf(`${lane.key}:${s.id}`, lane.items.filter((i) => i.status === s.id).sort(byPrio)),
    ),
  )
  const rows = sideBoards ? boards.map((board) => board.cells) : laneCells
  const cells = rows.flat()
  // the people the Board shows, named while it shows: each row's assignee
  // and reviewer in the rows' order, which the lanes' owners are; the
  // owners of the parent headings the cells draw, which a filter such as
  // Assignee, Focus or the text can leave out of the rows while their
  // subtasks match; and the leads of the project lanes, whose headings
  // alone draw a lead's portrait (LaneHeader), so only while it draws them
  // as swimlanes
  const headingOwners = useHeadingOwners(cells)
  usePeople(
    React.useMemo(
      () => [
        ...view.tasks.flatMap((it) => [
          { org: it.org, id: it.assignee ?? '' },
          { org: it.org, id: it.reviewer ?? '' },
        ]),
        ...headingOwners,
        ...(swimlanes
          ? groups.flatMap((g) => (g.proj ? [{ org: g.proj.org, id: P.leadOf(g.id) ?? '' }] : []))
          : []),
      ],
      [view.tasks, headingOwners, groups, swimlanes, P.contextVersion],
    ),
  )

  /* How many cards each cell mounts at once: all of them on a Board of
     SYNC_LIMIT cards or fewer, else the cards that fit in the first screen.
     The counts come from a scope and layout's first render with cards to
     show, not its loading frame, which has none, so the cards a change
     brings in later mount in slices. */
  const firstScreen = () => {
    const budget = window.innerHeight + FIRST_SCREEN_EXTRA_PX
    const sizes = rows.map((row) => row.map((cell) => cell.groups.length))
    const counts = sideBoards
      ? sideEagerCounts(sizes, budget, window.innerWidth)
      : eagerCounts(
          lanes.map((lane, i) => ({ headed: headed(lane), cells: sizes[i] })),
          budget,
        )
    return new Map(rows.flatMap((row, i) => row.map((cell, j) => [cell.key, counts[i][j]])))
  }
  const layoutKey = `${info.id}:${tweaks.metaViz}`
  const [eager, setEager] = useStateK(() => ({
    key: layoutKey,
    frame: view.frame,
    counts: firstScreen(),
  }))
  if (eager.key !== layoutKey || (eager.frame && !view.frame))
    setEager({ key: layoutKey, frame: view.frame, counts: firstScreen() })
  const sync = cells.reduce((total, cell) => total + cell.groups.length, 0) <= SYNC_LIMIT
  const initialOf = (key: string) =>
    sync ? Number.POSITIVE_INFINITY : eager.key === layoutKey ? (eager.counts.get(key) ?? 0) : 0

  /* A lane that starts below the first screen of a Board that mounts in
     slices: the browser skips its body while it is offscreen
     (Board.css), so the cards a slice adds there cost no style, layout or
     paint in that frame, nor in any frame after until the lane comes near
     the view. The body stands at its cells' estimated height until then.
     A lane skips only until it first renders: the browser keeps a skipped
     body at the height it last rendered at, whatever changed in it since,
     so scrolling back up into a lane that changed offscreen would move the
     Board by the difference. A lane that has rendered skips its blocks
     alone (DeferredList.css), as a small Board's lanes do. */
  const [shownLanes] = useStateK(() => new Set<string>())
  const deferredLane = (key: string, cells: BoardCellCards[]) =>
    !sync && !shownLanes.has(key) && cells.every((cell) => initialOf(cell.key) === 0)
  /** Ends a deferred lane body's skipping once it first renders, without
      a React render: every render after leaves the lane out too. */
  const watchLane = (key: string) => (body: HTMLDivElement | null) => {
    if (!body?.hasAttribute('data-lane-deferred')) return
    const shown = (event: ContentVisibilityAutoStateChangeEvent) => {
      if (event.skipped) return
      shownLanes.add(key)
      body.removeAttribute('data-lane-deferred')
      body.style.containIntrinsicBlockSize = ''
    }
    body.addEventListener('contentvisibilityautostatechange', shown)
    return () => body.removeEventListener('contentvisibilityautostatechange', shown)
  }
  const [cellHeights] = useStateK(
    () =>
      new Map<
        string,
        {
          groups: CardGroup[]
          width: number
          kind: string
          projects: typeof P.projectsVersion
          dates: string
          value: number
        }
      >(),
  )
  /** A cell's estimated height in a lane: its top padding and its cards
      with the gaps between them, at least the cell's least height. */
  const cellHeight = (
    cell: BoardCellCards,
    place: (it: IssueVM) => ProjectPlace | null,
    cardWidth: number,
  ) => {
    // a card's estimate also follows the projects and the date format
    // (createEstimateCache)
    const known = cellHeights.get(cell.key)
    if (
      known &&
      known.groups === cell.groups &&
      known.width === cardWidth &&
      known.kind === layoutKey &&
      known.projects === P.projectsVersion &&
      known.dates === dateFormatInUse()
    )
      return known.value
    let cards = 0
    for (const group of cell.groups)
      cards += estimates(group, place, cardWidth, layoutKey, cell.key) + CARD_GAP
    const value = Math.max(CELL_MIN_H, CELL_PAD_T + cards - (cell.groups.length ? CARD_GAP : 0))
    cellHeights.set(cell.key, {
      groups: cell.groups,
      width: cardWidth,
      kind: layoutKey,
      projects: P.projectsVersion,
      dates: dateFormatInUse(),
      value,
    })
    return value
  }

  // Focus that follows a task into a cell whose cards still wait mounts
  // that cell through the task's card first (taskFocus.ts).
  const latestCells = useLatest(() => cells)
  React.useEffect(
    () =>
      registerTaskMount((mark) => {
        const holding = holdingCards(latestCells(), mark.taskId)
        // the remembered cell when it still holds the task, else the first:
        // focus needs one card, and mounting is synchronous work
        const one = holding.find((it) => it.cell === `${mark.cell}:${mark.status}`) ?? holding[0]
        if (one) scheduler.mountThrough(one.cell, one.group)
      }),
    [latestCells, scheduler],
  )
  // A jump to the Board (Team sync, the Inbox, the task crumb, search)
  // shows the task's first card, mounting its cell through it.
  // it waits for the answer, so the card it looks for is the Board's; a
  // message in place of the Board takes it without showing anything
  useReveal(
    view.busy ? null : revealTask,
    onRevealConsumed,
    bodyRef,
    (id) => {
      const [one] = holdingCards(latestCells(), id)
      if (one) scheduler.mountThrough(one.cell, one.group)
    },
    !view.shows,
  )

  /** A cell's cards, mounting under the cell's key in slices past its first
      screen. Staleness is read only for the cards that mount. */
  function cardList(
    cell: BoardCellCards,
    place: (it: IssueVM) => ProjectPlace | null,
    cardWidth: number,
  ) {
    // the place a card shows follows the scope and layout, which key them
    const estimate = (group: CardGroup) => estimates(group, place, cardWidth, layoutKey, cell.key)
    return (
      <DeferredList
        // the loading frame's empty list is not the list's first render, which
        // decides how it mounts its cards (DeferredList's plain blocks)
        key={view.frame ? 'frame' : 'cards'}
        id={cell.key}
        items={cell.groups}
        keyOf={groupKey}
        render={(group: CardGroup) => (
          <BoardCard
            key={group.key}
            group={group}
            place={place}
            onOpen={onOpenIssue}
            onDragStart={startDrag}
            onDragEnd={endDrag}
            dragId={dragId}
            context={P.contextVersion}
            stale={group.issues
              .filter((it) => P.isStale(it))
              .map((it) => it.id)
              .join()}
          />
        )}
        estimate={estimate}
        gap={CARD_GAP}
        initial={initialOf(cell.key)}
        scheduler={scheduler}
        label={pendingLabel}
        listRole
        blockSize={BOARD_BLOCK_SIZE}
      />
    )
  }

  /* What dropping the task into this status cell writes (boardDropPatch),
     or null when the cell refuses it. The browser does not judge the
     person a patch names, a new assignee or reviewer. The write checks
     them, and its refusal takes the painted drop back with the server's
     sentence (P.updateIssue). */
  const dropPatchFor = (id: string, statusId: string, { projectIds, owner }: CardDropTarget) => {
    const task = P.anyTask(id)
    if (!task || P.isGroup(task) || !P.canWrite(task.project)) return null
    if (projectIds && !projectIds.includes(task.project)) return null
    return boardDropPatch(task, statusId as IssueVM['status'], owner)
  }
  /* Writes the drop of task `id`, which the drag itself carries. A drop can
     come from a synthetic drag, which never went through a card's own
     `draggable`, so the right is checked again here. */
  const moveCard = (statusId: string, id: string, target: CardDropTarget) => {
    const patch = id ? dropPatchFor(id, statusId, target) : null
    // One mutation keeps the owner change and status move atomic.
    if (patch && Object.keys(patch).length) P.updateIssue(id, patch)
    endDrag()
  }
  // Native drag previews can leave the board. Only advertise and accept a
  // drop where the task already belongs (or a person's lane, which the
  // write checks), and
  // only from a Board card's drag: a file or another page's drag never
  // takes over a drag the Board still remembers.
  const cardDropHandlers = (key: string, statusId: string, target: CardDropTarget) => ({
    onDragOver: (e: React.DragEvent) => {
      const ours = e.dataTransfer.types.includes(BOARD_TASK_TYPE)
      const patch = dragId && ours ? dropPatchFor(dragId, statusId, target) : null
      if (patch) {
        e.preventDefault()
        e.dataTransfer.dropEffect = 'move'
        // Returning to the source is a harmless drop, not a new destination.
        dropOver.set(Object.keys(patch).length ? key : null)
      } else {
        e.dataTransfer.dropEffect = 'none'
        dropOver.set(null)
      }
    },
    onDragLeave: (e: React.DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null) && dropOver.get() === key) {
        dropOver.set(null)
      }
    },
    onDrop: (e: React.DragEvent) => {
      e.preventDefault()
      moveCard(statusId, e.dataTransfer.getData(BOARD_TASK_TYPE), target)
    },
  })
  const addTo = addHere
    ? (statusId: string) =>
        actions.newIssue({ status: statusId as IssueVM['status'], project: onlySub })
    : null

  /* ---------- empty states ---------- */
  // a message in place of the columns: a selection past the Board's
  // limits, a Board that did not load
  if (!view.shows) return <BoardNote view={view} info={info} actions={actions} variant="desktop" />
  // a top-level project whose answer names no sub-project
  if (holdsNoSubProject(view, info))
    return <NoSubProjectsNote info={info} actions={actions} variant="desktop" />
  // an incomplete Board is no empty one: its note says tasks are missing
  if (empty) {
    // a kept answer with no rows, while the fresh one is on its way
    if (view.busy) return <EmptyState icon="board" title="Loading tasks…" />
    // My view empties for a reason of its own — an empty board here doesn't
    // mean nobody has created anything, only that none of it landed on me.
    // Whether the person sees any project or sub-project at all is the
    // server's word (useHolds), never taken as none before it confirmed it
    if (mine) {
      if (holds === 'none')
        return (
          <NoProjects
            icon="layers"
            title="Nothing to show yet"
            onNewProject={() => actions.newProject({ kind: 'program' })}
          />
        )
      if (holds === 'no_sub')
        return (
          <EmptyState
            icon="layers"
            title="Nothing to show yet"
            hint="Tasks live in sub-projects."
          />
        )
      return <EmptyState icon="user" title="Nothing assigned to you" />
    }
    if (onlySub !== null)
      return (
        <EmptyState
          icon="board"
          title="No tasks yet"
          actionLabel={addHere ? 'New task' : undefined}
          onAction={() => actions.newIssue({ project: onlySub })}
        />
      )
    // several sub-projects: the layouts that head them show the Board, and
    // the others point a person who may write in one of them there
    if (!headsEvery || (!swimlanes && !sideBoards))
      return (
        <EmptyState
          icon="board"
          title="No tasks yet"
          hint={
            view.selection?.some((id) => P.canWrite(id))
              ? 'Open a sub-project to add tasks.'
              : undefined
          }
        />
      )
  }
  // a filter that matches nothing keeps the status columns standing (empty)
  // with an inline note — a full-screen empty state would hide the board.
  // Gated on the CLEARABLE filters: the note's only action is Clear.
  // It waits while the Board waits for its answer (busy): before any answer
  // for these arguments (the loading frame), while it narrows the answer
  // on screen by the text typed so far, and while tasks the answer names
  // are missing, which may match. An answer's rows are all there.
  const noMatches = visible.length === 0 && clearable && view.state !== 'incomplete' && !view.busy
  const gridCols = `repeat(${statuses.length}, minmax(${minColumnWidth}px, 1fr))`

  // ---- side-boards layout (each group its own mini board) ----------------
  if (sideBoards) {
    return (
      /* The canvas padding is on the div INSIDE the scroller, not on the
         scroller — measured, and it is not cosmetic: a scroll container's own
         padding insets the offsets its sticky descendants resolve against, so
         with `padding: 14px … 28px` here a head asking for `top: 14` pinned 28
         below the pane and a foot asking for `bottom: 0` stopped 28 short. The
         swimlane pane never hit it because its padding already lives on the
         band and the lane list; this one is now built the same way. */
      <div
        ref={scrollRef}
        data-scroll
        {...followFocus}
        className="[flex:1] [overflow:auto] [scrollbar-gutter:stable]"
      >
        <BoardPanelMaterial materialRef={materialRef} />
        <div style={{ padding: `${CANVAS_PAD_T}px ${CANVAS_PAD_X}px ${CANVAS_PAD_B}px` }}>
          {/* every sub-board hides itself when filtered empty, so a zero-match
            filter leaves nothing — say so instead of a blank pane */}
          {view.state === 'incomplete' && <IncompleteNote onRetry={view.retry} />}
          {noMatches && <NoMatchNote onClear={actions.clearFilters} />}
          <div className="[position:relative] [display:flex] [align-items:flex-start] [gap:var(--panel-gap)]">
            {boards.map(({ g, cells: boardCells }) => {
              const proj = g.proj
              const name = proj?.name ?? 'Loading…'
              return (
                /* Built like a swimlane, for the same reason: a box whose edges
                 scroll past the pane's is not a box. This layout is a row of
                 tall narrow panels and BOTH its ends used to shear off — the
                 head against the top of the pane, the foot against the window
                 edge — so the head pins and carries the lid, and LaneFoot
                 closes the bottom. Pinning the head is the same bargain the
                 swimlanes struck: it is the only thing naming which board a
                 column of cards belongs to, and here there are four or five of
                 them side by side, so reading a nameless one is easier still.
                 Its lid pins at CANVAS_PAD_T rather than under a header block,
                 because this layout has no status-column band above it.
                 The shared clipping hook keeps body content below the lid
                 and inside the foot's rounded border, above one underlay. */
                <div
                  key={g.id}
                  data-board-group={g.id}
                  style={{ borderRadius: PANEL_R }}
                  className="[width:248px] [flex-shrink:0] [overflow:clip] [box-shadow:var(--qivo-shadow-card)]"
                >
                  <div>
                    <div
                      style={{
                        border: `var(--board-heading-frame, ${FRAME})`,
                        borderRadius: `var(--board-heading-radius, ${PANEL_R}px ${PANEL_R}px 0 0)`,
                        boxShadow: `0 -${CANVAS_PAD_T + PANEL_R}px 0 0 var(--board-pin-mask, var(--bg))`,
                        top: CANVAS_PAD_T,
                        zIndex: Z_LANE_HEAD,
                      }}
                      className="board-panel-heading [display:flex] [align-items:center] [gap:8px] [padding:8px] [background:var(--surface-1)] [position:sticky]"
                    >
                      {/* pressable for the same reason the swimlane lid is, and by
                      the same hook: a heading that names a project is the way
                      into it, whichever layout drew it */}
                      {proj ? (
                        <Button
                          type="button"
                          data-lane-open={proj.id}
                          onClick={() => actions.setScope(proj.id)}
                          className="-mx-1 h-control-xs min-w-0 justify-start rounded-sm border-0 px-1 text-md font-semibold"
                          variant="ghost"
                        >
                          <span className="truncate">
                            <ProjectName project={proj} />
                          </span>
                        </Button>
                      ) : (
                        <span className="min-w-0 truncate text-md font-semibold text-text-3">
                          {name}
                        </span>
                      )}
                      <div className="[flex:1]" />
                      {/* a side-board of a sub-project opens the new-task window
                      on it, where the person may write; My view's boards are
                      top-level projects, which hold no task */}
                      {!mine && proj && P.canWrite(proj.id) && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="w-control-xs h-control-xs"
                          data-lane-add={proj.id}
                          aria-label={`New task in ${name}`}
                          title={`New task in ${name}`}
                          onClick={() => actions.newIssue({ project: proj.id })}
                        >
                          <Icon name="plus" size={16} />
                        </Button>
                      )}
                    </div>
                    <div
                      style={{
                        borderLeft: `var(--board-body-frame, ${FRAME})`,
                        borderRight: `var(--board-body-frame, ${FRAME})`,
                      }}
                      className="board-lane-body [background:var(--surface-1)]"
                    >
                      {statuses.map((s, si) => {
                        const cell = boardCells[si]
                        const items = cell.items
                        const dkey = cell.key
                        return (
                          <DropCell
                            key={s.id}
                            variant="side"
                            store={dropOver}
                            dropKey={dkey}
                            holdsDrag={items.some((it) => it.id === dragId)}
                            laneId={g.id}
                            status={s.id}
                            {...cardDropHandlers(dkey, s.id, { projectIds: g.subIds })}
                          >
                            <div className="[display:flex] [align-items:center] [gap:6px] [padding:4px_2px] [font-size:var(--fs-xs)] [color:var(--text-3)] [font-weight:600]">
                              <StatusDot status={s.id} size={12} />
                              {s.name}{' '}
                              <span className="[font-weight:400]">
                                {view.counted ? items.length : '…'}
                              </span>
                            </div>
                            {/* biome-ignore lint/a11y/useSemanticElements: a styled flex div inside the cell that takes drops */}
                            <div
                              role="list"
                              aria-label={`${s.name}, ${name}`}
                              className="[display:flex] [flex-direction:column] [gap:8px] [min-height:8px]"
                            >
                              {cardList(cell, sidePlace, sideCardWidth)}
                            </div>
                          </DropCell>
                        )
                      })}
                    </div>
                  </div>
                  <LaneFoot />
                </div>
              )
            })}
          </div>
        </div>
      </div>
    )
  }

  // ---- swimlanes / pooled layout (shared grid) ---------------------------
  // A sub-project heading already names the card's home; a project heading
  // still owes the sub-project. Pooled and assignee lanes owe both in My view.
  const lanePlace = (it: IssueVM) =>
    swimlanes ? (mine ? cardPlace(it, false) : null) : cardPlace(it, mine)

  /* One panel with nothing to head it — the pooled layout, or a scope that IS
     a single sub-project — has no sticky heading to carry its lid. The
     status-column header is pinned up there anyway, so it BECOMES the lid and
     the two close up into one box. With swimlanes the header stays a strip of
     its own, because it heads all of them and no single one of them.
     Weld only a single headless lane. Assignee lanes, including Unassigned,
     carry their own heading even when only one remains after filtering. */
  const fused = lanes.length === 1 && !headed(lanes[0])
  const foot = `0 0 ${PANEL_R}px ${PANEL_R}px`

  return (
    /* The gutter is reserved whether or not the scrollbar is up (the Roadmap's
       pane already does this). Without it, anything that takes the content
       under the pane height — Focus dropping two columns, a filter, dragging
       the last card out of the tallest column — reclaims 20px and every panel
       edge and column divider on screen jumps sideways. On the old full-bleed
       grid there was nothing whose edge you could watch move.

       The wheel handler stops at each lane's corresponding edge, then enters
       the next heading going down or the previous lane's last tasks going up.
       Native CSS snapping must stay off: its compositor can latch a discrete
       mouse-wheel gesture at an oversized lane's edge and ignore later ticks,
       even when no application listener prevents their default action. */
    <div className="[display:flex] [flex-direction:column] [flex:1] [min-height:0] [overflow:hidden]">
      <div
        ref={headerRef}
        onScroll={(event) => {
          if (bodyRef.current && bodyRef.current.scrollLeft !== event.currentTarget.scrollLeft) {
            bodyRef.current.scrollLeft = event.currentTarget.scrollLeft
          }
        }}
        className="[flex-shrink:0] [overflow:hidden] [scrollbar-gutter:stable]"
      >
        {/* The status columns and their gap sit outside vertical scrolling.
            Match the body's gutter and horizontal offset so every column
            remains aligned even when the board is wider than the viewport. */}
        <div
          style={{
            minWidth: statuses.length * minColumnWidth + CANVAS_PAD_X * 2,
            padding: `${CANVAS_PAD_T}px ${CANVAS_PAD_X}px ${fused ? '0px' : 'var(--panel-gap)'}`,
          }}
          className="board-status-band [background:var(--bg)]"
        >
          {/* `hidden` is allowed HERE, unlike on a lane (see below): nothing
              inside this card is sticky, so there is no pinning for it to
              break. It aligns with the lanes below only because both are a
              1px-bordered box inside the same 20px of padding — the header
              draws its sides on the same element as its grid, a lane draws
              them on the grid inside a border-less wrapper, and the two arrive
              at the same content width by different routes. Padding added to
              either one desynchronises the column dividers, which are the only
              thing carrying the column structure at 4/255 of fill contrast. */}
          <div
            style={{
              gridTemplateColumns: gridCols,
            }}
            className={`board-status-panel grid overflow-hidden border border-border bg-surface-1 ${
              fused ? 'rounded-t-[12px] shadow-none' : 'rounded-[12px] shadow-card'
            }`}
            data-board-fused={fused}
          >
            <ColHeaderRow
              statuses={statuses}
              counts={counts}
              counted={view.counted}
              onAdd={addTo}
            />
          </div>
        </div>
      </div>
      {view.state === 'incomplete' && (
        // inset as the canvas below (CANVAS_PAD_X)
        <div className="px-[20px] pb-[var(--panel-gap)]">
          <IncompleteNote onRetry={view.retry} />
        </div>
      )}
      <div
        ref={scrollRef}
        data-scroll
        {...followFocus}
        onScroll={(event) => {
          if (
            headerRef.current &&
            headerRef.current.scrollLeft !== event.currentTarget.scrollLeft
          ) {
            headerRef.current.scrollLeft = event.currentTarget.scrollLeft
          }
        }}
        className="[flex:1] [min-height:0] [overflow:auto] [scrollbar-gutter:stable] [container-type:size] [scroll-padding-top:0]"
      >
        <BoardPanelMaterial materialRef={materialRef} />
        <div
          style={{ minWidth: statuses.length * minColumnWidth + CANVAS_PAD_X * 2 }}
          className="[position:relative]"
        >
          {/* "pool" keys the unlabelled lane below — it is not a scope id */}
          <div
            data-lane-grid
            style={{
              // Lanes that fit in the pane get neither this padding nor the
              // room below (bindSnapRoom).
              padding: `0 ${CANVAS_PAD_X}px var(${SNAP_ROOM}, ${CANVAS_PAD_B}px)`,
              // The last headed lane's row grows to the pane's height, the
              // room it needs to reach the snap line, leaving the panel at
              // its natural height with blank canvas below. cqh follows this
              // scrollport, including resizes and toolbar changes.
              gridTemplateRows: headed(lanes[lanes.length - 1])
                ? `${lanes.length > 1 ? `repeat(${lanes.length - 1}, auto) ` : ''}minmax(var(${SNAP_ROOM}, max(0px, calc(100cqh - ${CANVAS_PAD_B}px))), auto)`
                : undefined,
            }}
            className="[display:grid] [align-items:start] [gap:var(--panel-gap)]"
          >
            {lanes.map((lane, li) => (
              /* The box's corners live on this wrapper, not on either of the two
             elements that draw its sides.

             THE HEADING IS EVICTED BEFORE IT REACHES THE FOOT. A sticky element
             may travel to the bottom of its containing block's CONTENT box, so
             left alone the heading walks all the way down onto the corners and
             the box's foot turns to mush: the heading's own bottom border comes
             to rest on the foot's, and the two strokes, clipped to the arc,
             read as one thick smeared curve instead of a 1px corner. Clipping
             alone cannot fix that; it shapes the heading's fill but the arc's
             stroke is still behind it. So the lid and the grid share a block of
             their own, one level in, and the foot sits outside it — the lid's
             containing block now ends exactly where the foot begins, and it is
             pushed up the moment the corners would reach it.

             `clip`, not `hidden`. `hidden` would make this wrapper the
             heading's scrollport — a box that never scrolls, so the heading
             would never pin at all (measured: with `hidden` it tracks the
             scroll 1:1 and sails straight past the band). `clip` does not
             create a scroll container, so the pane stays the scrollport and
             the corners still cut. Where it isn't supported the declaration is
             simply dropped and the only thing lost is the push-out rounding.
             Leave this wrapper free of stacking contexts so sticky headings
             keep their shared z-order across lanes. A fixed underlay paints
             the material through a clip of the visible panel shapes. */
              <div
                key={lane.key}
                data-swimlane-panel={headed(lane) ? '' : undefined}
                // the flat layout draws no empty lane without a heading (styles/flat.css)
                data-lane-empty={
                  laneCells[li].every((cell) => cell.items.length === 0) ? '' : undefined
                }
                style={{ borderRadius: fused ? foot : PANEL_R }}
                className="board-lane [overflow:clip] [box-shadow:var(--qivo-shadow-card)]"
              >
                <div>
                  {headed(lane) && (
                    <LaneHeader
                      proj={lane.proj}
                      loading={lane.loading}
                      owner={lane.owner}
                      stick={0}
                      onOpen={actions.setScope}
                      onAdd={mine ? undefined : (id) => actions.newIssue({ project: id })}
                    />
                  )}
                  {/* the lid — this lane's heading, or the fused header card above —
                  draws the top border and the foot draws the bottom, so the
                  grid is only ever the two sides */}
                  <div
                    ref={watchLane(lane.key)}
                    data-lane-deferred={deferredLane(lane.key, laneCells[li]) ? '' : undefined}
                    style={{
                      gridTemplateColumns: gridCols,
                      borderLeft: `var(--board-body-frame, ${FRAME})`,
                      borderRight: `var(--board-body-frame, ${FRAME})`,
                      containIntrinsicBlockSize: deferredLane(lane.key, laneCells[li])
                        ? `auto ${Math.max(...laneCells[li].map((cell) => cellHeight(cell, lanePlace, laneCardWidth)))}px`
                        : undefined,
                    }}
                    className="board-lane-body [display:grid] [background:var(--surface-1)]"
                  >
                    {statuses.map((s, ci) => {
                      const cell = laneCells[li][ci]
                      const laneKey = cell.key
                      const items = cell.items
                      return (
                        <DropCell
                          key={s.id}
                          variant="lane"
                          store={dropOver}
                          dropKey={laneKey}
                          holdsDrag={items.some((it) => it.id === dragId)}
                          laneId={lane.key}
                          status={s.id}
                          last={ci === statuses.length - 1}
                          label={[s.name, laneName(lane)].filter(Boolean).join(', ')}
                          {...cardDropHandlers(laneKey, s.id, lane)}
                        >
                          {cardList(cell, lanePlace, laneCardWidth)}
                        </DropCell>
                      )
                    })}
                  </div>
                </div>
                <LaneFoot />
              </div>
            ))}
            {noMatches && <NoMatchNote onClear={actions.clearFilters} />}
          </div>
        </div>
      </div>
    </div>
  )
}

/** A status cell that takes drops: a column of a lane, or a status of a
    side-board. It reads from `store` whether the drag is over it, so only
    the cell the drag leaves and the cell it enters render. Its cards recede
    (Board.css) unless the cell holds the dragged card. */
function DropCell({
  children,
  variant,
  store,
  dropKey,
  holdsDrag,
  laneId,
  status,
  last = false,
  label,
  onDragOver,
  onDragLeave,
  onDrop,
}: {
  children?: React.ReactNode
  variant: 'lane' | 'side'
  store: DropOver
  dropKey: string
  holdsDrag: boolean
  laneId: string
  status: string
  last?: boolean
  /** a lane cell's list name: its status, and its lane's when the lane has one */
  label?: string
  onDragOver: React.DragEventHandler
  onDragLeave: React.DragEventHandler
  onDrop: React.DragEventHandler
}) {
  const over = useDropOver(store, dropKey)
  // A lane's cell is the list of its cards; a side-board's cell holds its
  // heading and the list.
  const list = variant === 'lane' ? { role: 'list', 'aria-label': label } : {}
  return (
    <div
      {...list}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      data-board-cell={laneId}
      data-status={status}
      data-drop-over={over && !holdsDrag ? '' : undefined}
      // A lane's column keeps the established inset under the bordered lid.
      // The sticky foot supplies bottom padding; grouping changes only the
      // cards inside.
      style={{
        borderRight:
          variant === 'lane' && !last
            ? '1px solid var(--board-column-rule, var(--border))'
            : undefined,
        background: over ? 'var(--accent-soft)' : 'transparent',
        outline: over ? '2px dashed var(--primary)' : 'none',
      }}
      className={
        variant === 'lane'
          ? '[display:flex] [flex-direction:column] [gap:8px] [padding:8px_8px_0] [min-height:60px] [outline-offset:-3px] [transition:background_var(--dur-fast)_var(--ease-out)]'
          : '[padding:8px] [outline-offset:-3px] [transition:background_var(--dur-fast)_var(--ease-out)]'
      }
    >
      {children}
    </div>
  )
}

export { Kanban }
