/* The sidebar's project tree: the Projects header, whose title opens All
   projects and lights while it shows (`allOn`), with New project, and the
   person's projects below it, from the server's navigation reads
   (convex/projectNav.ts), each judged by ordinary access, so an
   organization admin's tree holds the projects they take part in, as All
   projects (components/ProjectDirectory.tsx) does. It reads no task.

   - The top-level list is projectNav.page: the person's favorites across
     every seat first, then the rest, each in the server's name order, each
     project once. Every row is one keyed sibling of the others, so a star
     or an unstar that moves a row between the favorites and the rest
     keeps it mounted, with its expanded list's loaded sub-projects and
     focus inside it, which React gives back to a node it moved. Each
     favorite's row sits in a group named Favorite projects
     ([data-sidebar-group=favorites]) and each other row in
     [data-sidebar-group=rest], with no star; stars are set in All
     projects. It loads 25 at first and 25 more as its end scrolls into
     view or Load more is pressed, at most SIDEBAR_MOST.list
     (lib/projectPick.ts), past which it points to All projects.
   - The opened project (openedProject) is the scope while it names a
     project. On My view it is the project the person opened last, the one
     App saves for them (UIPrefs.lastProject, store/preferences.ts) and
     the front door opens, so a reload on My view expands the same
     project. A scope that names nothing, as while App looks up the
     project a link names or shows the project chooser, has none. Its
     top-level project, from the project cache (P.project), which App
     names the scope with and the tree names the opened project with, the
     facts a navigation row seeded included, is the one expanded project
     once a loaded row holds it. On My view, while the cache has no facts
     of the project opened last, as once it was archived, the top-level
     project App saves beside it (UIPrefs.lastProject top_id) stands in,
     so its parent stays expanded while the list holds the parent's row,
     after a reload and a task link too. Its sub-projects come from
     projectNav.children the same way, at most SIDEBAR_MOST.children, past
     which it asks for a search. A change of the expanded project unmounts
     that list, which stops its read. Rows light by App's `lit`, never for
     being expanded.
   - When the scope's project is not among the loaded rows, the tree reads
     its next batches, one at a time, until one holds it, the list ends,
     reaches its bound, a batch fails or stops without moving, or the rows
     have passed its place in the server's order; the expanded list does
     the same for a scoped sub-project. The project opened last is not
     read toward on My view: its row expands once the list holds it. The
     row the scope names scrolls
     into the tree's view once, the first time it renders after a scope
     change or the boot, by the tree's own scrollTop, so nothing else
     scrolls and the person's own scrolling is left alone. Every scope
     change counts, also to a scope that names no row, such as My view, so
     a return to a project reveals its row again.
   - Rows carry the shared rules of components/projectNavRows.tsx: another
     organization's name on a second line inside the name button, so a
     foreign row's accessible name includes it, number tags for equal
     names among the rows shown, and the open rule (useNavOpen), which
     seeds the row's facts into the project cache and opens its project at
     once, with no check of its own: App says "Opening <name>…" until the
     cache answers for it. A pick in a row's menu opens the row's project
     too.
   - New sub-project… in a row's menu, and Add sub-project at a confirmed
     empty end of the expanded list, show where the person manages the
     project (P.canManageOwnProjectAccess, its lead or an organization
     admin) by the project cache's answer, which the open menu and the
     expanded list name the project with. The menu decides whether to
     reserve a row for New sub-project… only when it opens, so a change
     of access cannot move another action under the pointer.
   - No list says it is empty or ended before the server said so: not
     ready, the access_unchecked refusal, a stopped batch, a failure and
     the bound each show as themselves, the refusal and a failure with
     Retry.
   - The tree scrolls without a visible scrollbar (styles/appearance.css).
     A control in it that takes focus by anything but a press inside the
     tree scrolls into its view, and the rail's, with the whole row that
     holds it, between their top and bottom scroll padding (MoreBelow,
     styles/appearance.css): the No image layout fades the edge that cuts
     the tree while more of it lies below (styles/flat.css), the tree's own
     or, in a window short enough that the rail scrolls, the rail's. Load
     more gives focus to the first new row only for the batch the person's
     press asked for; the tree's own loads, as its end scrolls into view or
     the scope rule reads on, never move focus, also after a pressed batch
     landed.
   - App asks for focus on a row once the tree shows it (FocusRow), as
     after a create whose row comes with the server's answer, and holds
     the request itself (App.tsx focusRow), so a tree mounted again never
     takes one twice. The row's name button takes focus in the first
     commit that renders it, if focus is nowhere or in a hidden view, and
     the tree tells App it is done with the request (onFocusRowDone) once
     the row rendered or nothing reads toward the row any more. App drops
     it itself when the scope moves or the rail leaves or hides.

   While Settings shows, App keeps the tree mounted and hidden
   (components/KeptView.tsx KeptInPlace): its reads stop and it keeps its
   rows and its place, and coming back reads the same batches again,
   `refreshing` until they answered (lib/pagedList.ts). While the tab is
   hidden every read stops and the scope rule waits. */

import { compareValues } from 'convex/values'
import { Box } from 'lucide-react'
import {
  type MouseEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { api } from '../../convex/_generated/api'
import { nameKey } from '../../convex/lib/nameKey'
import type {
  NavChildRow,
  NavChildren,
  NavPage,
  NavPageRow,
  NavProject,
} from '../../convex/model/projectNavReads'
import { useText } from '../i18n/text'
import { restoreFocus } from '../lib/focusVisibility'
import { menuTrigger } from '../lib/focusWhenGone'
import { intoView } from '../lib/intoView'
import { useLoadMore } from '../lib/loadMore'
import { type ListEnd, listEnd, type PagedList, usePagedList } from '../lib/pagedList'
import { SIDEBAR_MOST } from '../lib/projectPick'
import { cn } from '../lib/utils'
import { OUT_OF_USE } from '../lib/viewHidden'
import { useViewVisibility } from '../lib/viewVisibility'
import { P } from '../store/planner'
import { MenuLabel } from './MenuLabel'
import { MoreBelow } from './MoreBelow'
import { navRowDiv } from './navRow'
import {
  CHILDREN_WORDS,
  foreignOrg,
  heldText,
  navCursors,
  navTags,
  subprojectLabel,
  tagged,
  useNavOpen,
} from './projectNavRows'
import { Icon, MenuItem, Popover } from './qivo'
import { Button } from './ui/button'
import { useProjects } from './useProjects'

type Actions = Record<string, (...args: unknown[]) => void>

function ActiveProjectIcon() {
  const mask = useId()
  return (
    <svg
      aria-hidden="true"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      className="mt-[2px] size-[16px] text-text-1 forced-colors:text-[ButtonText]"
      fill="currentColor"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <mask id={mask} maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24">
        <rect width="24" height="24" fill="white" stroke="none" />
        <path d="m3.3 7 8.7 5 8.7-5M12 22V12" fill="none" stroke="black" />
      </mask>
      <path
        mask={`url(#${mask})`}
        d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"
      />
    </svg>
  )
}

function NewSubprojectItem({
  row,
  close,
  actions,
}: {
  row: NavPageRow
  close: () => void
  actions: Actions
}) {
  const t = useText('workspace')
  useProjects([row.id])
  const manages = P.canManageOwnProjectAccess(row.id)
  const state = P.projectState(row.id)
  const [hasSlot] = useState(() => {
    if (manages) return true
    if (state === 'ok' || state === 'gone') return false
    const seat = P.seatIn(row.org_id)
    return !!seat && (seat === row.lead_id || P.isAdmin(seat))
  })
  if (!hasSlot) return null
  if (!manages) {
    return (
      <MenuItem aria-disabled tabIndex={-1} onClick={(event) => event.stopPropagation()}>
        <span className="wrap-anywhere whitespace-normal">
          {state === 'loading'
            ? t('checkingAccess')
            : state === 'failed' || state === 'unchecked'
              ? t('checkAccessFailed')
              : t('accessChanged')}
        </span>
      </MenuItem>
    )
  }
  return (
    <MenuItem
      data-new-subproject={row.id}
      onClick={(e) => {
        const trigger = menuTrigger(e.currentTarget)
        close()
        actions.newProject({ parent: row.id }, () => trigger)
      }}
    >
      <Icon name="plus" size={16} />
      <span className="wrap-anywhere whitespace-normal">{t('newSubproject')}</span>
    </MenuItem>
  )
}

/** App's request to focus row `id` once the tree shows it; `n` tells two
    requests apart, and the tree hands it back to App's onFocusRowDone. */
export type FocusRow = { id: string; n: number }

/** The opened project of the module header, `id`, with `top`, the
    top-level project the tree expands for it while the project cache has
    no facts of it: `scope` while it names a project, with none, on My view
    the project the person opened last, with the one saved beside it, else
    none. */
function openedProject(scope: string): { id: string; top: string | null } | null {
  if (!scope) return null
  if (!P.isMineScope(scope)) return { id: scope, top: null }
  const last = P.loadUI().lastProject
  return last?.project_id ? { id: last.project_id, top: last.top_id ?? null } : null
}

/** The top-level project of the opened project `opened`, its own id or
    its parent's, which it names with the project cache, else its `top`. */
function useOwner(opened: { id: string; top: string | null } | null): string | null {
  useProjects([opened?.id])
  if (!opened) return null
  const facts = P.project(opened.id)
  if (!facts) return opened.top
  return facts.type === 'meta' ? facts.id : (facts.parent ?? null)
}

/** The top-level list's identity, one list across every seat. */
const TREE_KEY = JSON.stringify(['sidebar'])

const noteClass = 'px-2 py-1 text-sm text-text-2'
const childNoteClass = 'py-1 pr-2 pl-12 text-sm text-text-2'

/** The place of a project named `name` with id `id` in the server's name
    order, tied by the id. */
const placeOf = (name: string, id: string) => [nameKey(name), id]

/** Whether `last`, the last row a list in the server's name order has
    loaded, sorts after the place of a project named `name` with id `id`,
    so no later batch of that order holds it. */
const after = (last: NavProject | undefined, name: string, id: string) =>
  !!last && compareValues(placeOf(last.name, last.id), placeOf(name, id)) > 0

/** Whether the top-level rows `rows` have passed the place of the project
    named `name` with id `id`: a row that is no favorite has loaded, so the
    favorites are complete, and the last row sorts after it among the rest. */
function passedTop(rows: readonly NavPageRow[], name: string, id: string) {
  const last = rows.at(-1)
  return last?.favorite === false && after(last, name, id)
}

const TREE_ROW = '[data-project-row], [data-subproject-row]'

/** Scrolls the tree `list` so `row` shows in it, and then the rail around
    it where the rail scrolls too, as in a window too short for it
    (styles/appearance.css), and nothing else. */
function intoTreeView(list: HTMLElement, row: Element) {
  intoView(list, row)
  const rail = list.parentElement
  if (rail && rail.scrollHeight > rail.clientHeight) intoView(rail, row)
}

/** Whether focus is nowhere, or in a view hidden behind another page. */
const focusOutOfUse = () => {
  const active = document.activeElement
  return !active || active === document.body || !active.isConnected || !!active.closest(OUT_OF_USE)
}

/** Whether a list reads now or is about to: its first batch or a split on
    their way, Load more, or the same batches again after it showed again,
    whose answers may hold what the earlier ones did not. */
const reading = (list: Pick<PagedList<unknown, unknown>, 'phase' | 'refreshing'>, end: ListEnd) =>
  end === 'loading' || list.phase === 'more' || list.refreshing

/**
 * The sidebar's project tree, on the rules in the module header. `scope`
 * is App's scope, `lit` whether a row lights for it, `allOn` whether the
 * All projects page shows, `actions` App's
 * (openProject, openProjects, openSettings, openArchivedTasks and
 * newProject), `focusRow` App's focus request while it lasts, and
 * `onFocusRowDone` what the tree calls with the request's `n` once it is
 * done with it.
 */
export function SidebarProjects({
  scope,
  lit,
  allOn,
  actions,
  focusRow,
  onFocusRowDone,
}: {
  scope: string
  lit: (id: string) => boolean
  allOn: boolean
  actions: Actions
  focusRow: FocusRow | null
  onFocusRowDone: (n: number) => void
}) {
  const tree = useRef<HTMLDivElement>(null)
  const t = useText('workspace')
  const { visible } = useViewVisibility()
  const list = usePagedList<NavPage, NavPageRow>({
    key: TREE_KEY,
    source: { kind: 'live', query: api.projectNav.page, args: navCursors },
    // an answer without rows, not ready or refused, is held and worded
    batch: (answer) => (answer.state === 'ok' ? answer : null),
    id: (row) => row.id,
    most: SIDEBAR_MOST.list,
  })
  const end = listEnd(list, false)

  const opened = openedProject(scope)
  const owner = useOwner(opened)
  const ownerName = owner === null ? undefined : P.project(owner)?.name
  const ownerRow = owner === null ? undefined : list.rows.find((r) => r.id === owner)

  /* Whether the batch the person asked for by pressing Load more is still
     on its way, so its focus rule, which moves focus that is nowhere once
     Load more goes, acts only for that press's own batch: the tree loads
     by itself as its end comes into view and as the scope rule reads on,
     also before anyone touched the page and after a pressed batch landed
     with more to come, and must never take focus for that. */
  const pressedMore = useRef(false)
  const { more, marker } = useLoadMore(
    list,
    end,
    (id) =>
      pressedMore.current
        ? (tree.current?.querySelector<HTMLElement>(`[data-project-row="${id}"] button`) ?? null)
        : null,
    () =>
      !pressedMore.current
        ? null
        : (tree.current?.querySelector<HTMLElement>('[data-sidebar-all]') ??
          [
            ...(tree.current?.querySelectorAll<HTMLElement>('[data-project-row] > button') ?? []),
          ].at(-1) ??
          null),
  )
  // after useLoadMore's focus rule, which reads the flag first; a pressed
  // batch that landed with more to come counts no more
  useLayoutEffect(() => {
    if (end !== 'more' || list.phase === 'ready') pressedMore.current = false
  })

  // the scope rule: read on, a batch at a time, until a batch holds the
  // scope's project, within the bound and while each batch moved
  const seek =
    owner !== null &&
    opened?.id === scope &&
    !ownerRow &&
    visible &&
    end === 'more' &&
    list.phase === 'ready' &&
    !list.partial &&
    !(ownerName !== undefined && passedTop(list.rows, ownerName, owner))
  // each landed batch asks again, also where its render met seek unchanged
  useEffect(() => {
    if (!seek) return
    pressedMore.current = false
    list.more()
  }, [seek, list.batches.length, list.rows.length])

  // whether the expanded list still reads toward the scope's sub-project,
  // which its own layout effect writes before this component's run
  const childrenSeek = useRef(false)

  // the scope the tree last looked at, and whether the row it names still
  // waits for its one-time reveal
  const seenScope = useRef<string | null>(null)
  const revealing = useRef(false)
  /* Looks at the rows after each commit of the tree, and of its expanded
     list, which renders on its own as its batches land. Every scope change,
     the boot's included, also to a scope that names no row, such as My
     view or a sub-project the tree does not hold, asks for the reveal
     again, and the row the scope names scrolls into view the first time it
     shows after it. The row App's focus request names takes focus the
     first time it shows, and App hears once the tree is done with the
     request. It reads this render's values, which stay the tree's latest
     until it renders again. */
  const settle = useRef(() => {})
  settle.current = () => {
    const box = tree.current
    if (!box) return
    if (seenScope.current !== scope) {
      seenScope.current = scope
      revealing.current = true
    }
    if (revealing.current) {
      const row = box.querySelector(
        `[data-project-row="${scope}"], [data-subproject-row="${scope}"]`,
      )
      if (row) {
        revealing.current = false
        intoTreeView(box, row)
      }
    }
    if (!focusRow) return
    const control = box.querySelector<HTMLElement>(
      `[data-project-row="${focusRow.id}"] > button, [data-subproject-row="${focusRow.id}"] > button`,
    )
    if (control) {
      onFocusRowDone(focusRow.n)
      if (focusOutOfUse()) restoreFocus(control)
    } else if (!seek && !reading(list, end) && !childrenSeek.current) {
      // nothing reads toward the row any more
      onFocusRowDone(focusRow.n)
    }
  }
  useLayoutEffect(() => settle.current())

  const tags = navTags(list.rows)
  const open = useNavOpen((id) => actions.openProject(id))
  /* A press on a row opens it. A pick in its menu, portaled out of the
     row, reaches the row too, and moves the scope by the same open rule. */
  const pressRow = (_e: MouseEvent<HTMLElement>, row: NavProject) => open(row)

  const favorites = { role: 'group', 'aria-label': t('favoriteProjects') } as const
  const topRow = (row: NavPageRow) => {
    const org = foreignOrg(row.org_id)
    const on = lit(row.id)
    const active = on || (row.id === owner && opened?.id === scope && lit(scope))
    return (
      // a star or an unstar changes only these attributes, so the row
      // stays mounted
      <div
        key={row.id}
        {...(row.favorite ? favorites : {})}
        data-sidebar-group={row.favorite ? 'favorites' : 'rest'}
        className="[margin-bottom:2px]"
      >
        <div
          data-project-row={row.id}
          data-on={on ? '' : undefined}
          className={cn(navRowDiv, 'gap-1.5 pl-[12px] font-semibold')}
          onClick={(e) => pressRow(e, row)}
        >
          <Button
            variant="unstyled"
            type="button"
            aria-current={on ? 'page' : undefined}
            onClick={(e) => {
              e.stopPropagation()
              open(row)
            }}
            className="flex min-w-0 flex-1 items-start gap-2 border-0 bg-transparent p-0 text-left leading-[20px]"
          >
            {active ? (
              <ActiveProjectIcon />
            ) : (
              <Box strokeWidth={1.75} className="mt-[2px] size-[16px]" aria-hidden="true" />
            )}
            <span className="min-w-0">
              <span className="block truncate">
                {tagged({ name: row.name, tag: tags.get(row.id), truncate: true })}
              </span>
              {org && (
                <span
                  data-sidebar-org=""
                  className="block truncate text-xs font-normal text-text-2"
                >
                  {org}
                </span>
              )}
            </span>
          </Button>
          {/* Keep one trailing action target so ordinary project names
            fit the rail. The menu retains New sub-project for leads. */}
          <Popover
            width={196}
            align="right"
            button={(toggle) => (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="w-control-xs h-control-xs"
                data-row-menu
                aria-label={t('projectActions')}
                onClick={(e) => {
                  e.stopPropagation()
                  toggle()
                }}
              >
                <Icon name="more" size={16} />
              </Button>
            )}
          >
            {(close) => (
              <>
                <NewSubprojectItem row={row} close={close} actions={actions} />
                <MenuItem
                  onClick={() => {
                    close()
                    actions.openSettings(`project:${row.id}`)
                  }}
                >
                  <Icon name="cog" size={16} />
                  <span className="wrap-anywhere whitespace-normal">{t('projectSettings')}</span>
                </MenuItem>
                <MenuItem
                  onClick={() => {
                    close()
                    actions.openArchivedTasks(row.id)
                  }}
                >
                  <Icon name="inbox" size={14} />
                  <span className="wrap-anywhere whitespace-normal">{t('archivedTasks')}</span>
                </MenuItem>
              </>
            )}
          </Popover>
        </div>
        {row.id === owner && (
          <SidebarChildren
            key={row.id}
            parent={row}
            scope={scope}
            lit={lit}
            actions={actions}
            onOpen={open}
            onPress={pressRow}
            onSeeking={(on) => {
              childrenSeek.current = on
            }}
            onCommit={settle}
          />
        )}
      </div>
    )
  }

  // the rows in the server's order, the favorites first, as one keyed
  // sequence, so a row that moves between the groups keeps its place in
  // React's tree, with each batch's note after its rows
  const rows: ReactNode[] = []
  list.batches.forEach((batch, i) => {
    for (const row of batch.rows) rows.push(topRow(row))
    rows.push(
      <BatchNote
        key={`note:${batch.id}`}
        list={list}
        batch={batch}
        last={i === list.batches.length - 1}
        className={noteClass}
      />,
    )
  })

  const state =
    list.phase === 'first'
      ? 'loading'
      : list.phase === 'held'
        ? 'held'
        : list.phase === 'failed'
          ? 'failed'
          : list.refreshing
            ? 'refreshing'
            : 'ok'
  const canCreateProject = P.canCreateProject()
  return (
    <>
      {/* outside the list below, so the title and New project stay in
          place while the list scrolls */}
      <div className="[display:flex] [align-items:center] [gap:8px] [min-height:32px] [padding:12px_20px_8px_12px]">
        <Button
          variant="quiet"
          size="xs"
          type="button"
          aria-current={allOn ? 'page' : undefined}
          data-on={allOn ? '' : undefined}
          data-all-nav
          onClick={() => actions.openProjects()}
          className="menu-control px-2 text-xs font-semibold text-text-3"
        >
          <MenuLabel>{t('projects')}</MenuLabel>
        </Button>
        <div className="[flex:1]" />
        {canCreateProject && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="w-control-xs h-control-xs"
            data-sidebar-new-project
            aria-label={t('newProject')}
            onClick={() => actions.newProject({ kind: 'program' })}
          >
            <Icon name="plus" size={16} />
          </Button>
        )}
      </div>
      <div
        ref={tree}
        data-sidebar-projects=""
        data-sidebar-projects-state={state}
        aria-busy={state === 'loading' || state === 'refreshing' || undefined}
        className="planner-project-list min-h-0 flex-[0_1_auto] overflow-y-auto overscroll-contain [padding:0_12px]"
      >
        {rows}
        {/* the marker comes with the first rows, below them, so it is not
           taken as in view from before they landed, which would load the
           next batch at once */}
        {list.rows.length > 0 && <div ref={marker} aria-hidden="true" className="h-px" />}
        <TreeEnd
          list={list}
          end={end}
          onMore={() => {
            pressedMore.current = true
            more()
          }}
          onAll={() => actions.openProjects()}
        />
        <MoreBelow row={TREE_ROW} />
      </div>
      {/* the rail's, which scrolls as a whole in a short window: it marks the
         rail while the rail's lower edge cuts the tree */}
      <MoreBelow row={TREE_ROW} />
    </>
  )
}

/** The note of a batch above the last that failed, or of any batch that
    stopped without moving, with Retry, after that batch's rows. */
function BatchNote<A, Row>({
  list,
  batch,
  last,
  childrenList,
  className,
}: {
  list: PagedList<A, Row>
  batch: PagedList<A, Row>['batches'][number]
  last: boolean
  childrenList?: boolean
  className: string
}) {
  const t = useText('workspace')
  if (batch.note === null || (batch.note === 'failed' && last)) return null
  return (
    <div
      role="status"
      data-sidebar-note={childrenList ? undefined : batch.note}
      data-sidebar-children-note={childrenList ? batch.note : undefined}
      className={cn('flex flex-wrap items-center gap-2', className)}
    >
      {childrenList
        ? batch.note === 'stuck'
          ? CHILDREN_WORDS.stuck
          : CHILDREN_WORDS.partFailed
        : batch.note === 'stuck'
          ? t('checkSomeFailed')
          : t('loadSomeFailed')}
      <Button
        variant="ghost"
        className="h-control-sm text-sm"
        aria-disabled={batch.retrying || undefined}
        onClick={() => !batch.retrying && list.retry(batch.id)}
      >
        {batch.retrying ? t('retrying') : t('retry')}
      </Button>
    </div>
  )
}

/* The line that ends the top-level list (lib/pagedList.ts listEnd). Its
   Load more stays in place while it reads, so keyboard focus stays on it.
   The access_unchecked refusal and a failure offer Retry; not ready
   answers by itself once the server is ready. Past the bound it points to
   All projects. Its end says nothing after rows, and that the person has
   no active project only with none. */
function TreeEnd({
  list,
  end,
  onMore,
  onAll,
}: {
  list: PagedList<NavPage, NavPageRow>
  end: ListEnd
  onMore: () => void
  onAll: () => void
}) {
  const t = useText('workspace')
  const line = (text: string, role?: 'status' | 'alert') => (
    <p data-sidebar-end={end} role={role} className={noteClass}>
      {text}
    </p>
  )
  const retry = (text: string, role?: 'alert') => (
    <div
      data-sidebar-end={end}
      role={role}
      className={cn('flex flex-wrap items-center gap-2', noteClass)}
    >
      {text}
      <Button variant="ghost" className="h-control-sm text-sm" onClick={() => list.retry()}>
        {t('retry')}
      </Button>
    </div>
  )
  switch (end) {
    case 'loading':
      return line(t('loadingProjects'), 'status')
    case 'held': {
      const answer = list.answers[0]
      return answer?.state === 'unavailable' && answer.reason === 'access_unchecked'
        ? retry(heldText(answer, 'page'))
        : line(heldText(answer, 'page'))
    }
    case 'failed':
      return retry(list.rows.length === 0 ? t('loadProjectsFailed') : t('loadMoreFailed'), 'alert')
    case 'full':
      return (
        <div data-sidebar-end={end} className={cn('flex flex-wrap items-center gap-2', noteClass)}>
          {t('moreProjects')}
          <Button
            variant="ghost"
            data-sidebar-all=""
            className="h-auto! min-h-control-sm max-w-full wrap-anywhere whitespace-normal text-sm"
            onClick={onAll}
          >
            {t('openAllProjects')}
          </Button>
        </div>
      )
    case 'more':
      return (
        <div data-sidebar-end={end} className="flex flex-wrap items-center gap-2 px-1 pb-2">
          {list.stopped && <span className={noteClass}>{t('checkedSome')}</span>}
          <Button
            variant="ghost"
            data-sidebar-more=""
            aria-disabled={list.phase === 'more' || undefined}
            onClick={() => list.phase !== 'more' && onMore()}
            className="h-control-sm text-sm text-text-2"
          >
            {list.phase === 'more' ? t('loading') : t('loadMore')}
          </Button>
        </div>
      )
    case 'end':
      // the list's end after its rows says nothing
      if (list.rows.length > 0) return <span data-sidebar-end={end} hidden />
      return line(P.isAdmin() ? t('noActiveAdmin') : t('noActive'))
    default:
      // a batch's own note says why the end is unknown
      return <span data-sidebar-end={end} hidden />
  }
}

/* The live sub-projects of the expanded project `parent`
   (projectNav.children), 25 at first and 25 more as the list's end scrolls
   into view or Load more is pressed, up to SIDEBAR_MOST.children. The rows
   are siblings in one container with each batch's note after its rows, so
   the branch line ends on the last row (styles/appearance.css), and the
   marker and the end line follow it. It reads only while it is mounted, so
   a change of the expanded project stops it. A scoped sub-project the rows
   do not hold is read on toward, as the top-level list reads on toward the
   scope's project, and `onSeeking` tells the tree whether it still is.
   After each of its commits it hands the rows to the tree's `onCommit`. */
function SidebarChildren({
  parent,
  scope,
  lit,
  actions,
  onOpen,
  onPress,
  onSeeking,
  onCommit,
}: {
  parent: NavProject
  scope: string
  lit: (id: string) => boolean
  actions: Actions
  onOpen: (row: NavProject) => void
  onPress: (e: MouseEvent<HTMLElement>, row: NavProject) => void
  onSeeking: (seeking: boolean) => void
  onCommit: { current: () => void }
}) {
  const t = useText('workspace')
  const { visible } = useViewVisibility()
  const list = usePagedList<NavChildren, NavChildRow>({
    key: JSON.stringify(['children', parent.id]),
    source: {
      kind: 'live',
      query: api.projectNav.children,
      args: (at) => ({ project_id: parent.id, ...navCursors(at) }),
    },
    // an answer without rows, not ready or unavailable, is held and worded
    batch: (answer) => (answer.state === 'ok' ? answer : null),
    id: (row) => row.id,
    most: SIDEBAR_MOST.children,
  })
  const end = listEnd(list, false)

  // the expanded parent, named while its list shows, so its New sub-project
  // offer reads its level from the project cache
  useProjects([parent.id])
  // the scoped sub-project, when the scope is one of this project's
  const scoped = scope ? P.project(scope) : undefined
  const target = scoped && scoped.type !== 'meta' && scoped.parent === parent.id ? scoped : null
  // as the tree's own list, Load more's focus rule acts only for the batch
  // a press asked for
  const pressedMore = useRef(false)
  const { more, marker } = useLoadMore(
    list,
    end,
    (id) =>
      pressedMore.current
        ? document.querySelector<HTMLElement>(
            `[data-sidebar-children="${parent.id}"] [data-subproject-row="${id}"] > button`,
          )
        : null,
    () =>
      pressedMore.current
        ? document.querySelector<HTMLElement>(
            `[data-sidebar-projects] [data-project-row="${parent.id}"] > button`,
          )
        : null,
  )
  useLayoutEffect(() => {
    if (end !== 'more' || list.phase === 'ready') pressedMore.current = false
  })
  const seek =
    target !== null &&
    !list.rows.some((r) => r.id === target.id) &&
    visible &&
    end === 'more' &&
    list.phase === 'ready' &&
    !list.partial &&
    !after(list.rows.at(-1), target.name, target.id)
  // each landed batch asks again, also where its render met seek unchanged
  useEffect(() => {
    if (!seek) return
    pressedMore.current = false
    list.more()
  }, [seek, list.batches.length, list.rows.length])
  // the tree's focus request waits while this list still reads toward the
  // scope's sub-project
  useLayoutEffect(() => {
    onSeeking(
      target !== null && !list.rows.some((r) => r.id === target.id) && (seek || reading(list, end)),
    )
  })
  useLayoutEffect(() => () => onSeeking(false), [])
  // after onSeeking, so the tree reads this commit's seeking
  useLayoutEffect(() => onCommit.current())

  const tags = navTags(list.rows, () => parent)
  const manages = P.canManageOwnProjectAccess(parent.id)
  return (
    <>
      <div data-sidebar-children={parent.id} className="ml-[40px] flex flex-col">
        {list.batches.flatMap((batch, i) => [
          ...batch.rows.map((row) => (
            <div
              key={row.id}
              data-subproject-row={row.id}
              data-on={lit(row.id) ? '' : undefined}
              onClick={(e) => onPress(e, row)}
              className={cn(navRowDiv, 'planner-subproject gap-1.5')}
            >
              <Button
                variant="unstyled"
                type="button"
                aria-current={lit(row.id) ? 'page' : undefined}
                onClick={(e) => {
                  e.stopPropagation()
                  onOpen(row)
                }}
                className="min-w-0 flex-1 truncate wrap-anywhere border-0 bg-transparent p-0 text-left"
              >
                {subprojectLabel(row.name, tags.get(row.id))}
              </Button>
              <Popover
                width={206}
                align="right"
                button={(toggle) => (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="w-control-xs h-control-xs"
                    data-row-menu
                    aria-label={t('subprojectActions')}
                    onClick={(e) => {
                      e.stopPropagation()
                      toggle()
                    }}
                  >
                    <Icon name="more" size={16} />
                  </Button>
                )}
              >
                {(close) => (
                  <>
                    <MenuItem
                      onClick={() => {
                        close()
                        actions.openSettings(`project:${row.id}`)
                      }}
                    >
                      <Icon name="cog" size={16} />
                      <span className="wrap-anywhere whitespace-normal">
                        {t('subprojectSettings')}
                      </span>
                    </MenuItem>
                    <MenuItem
                      onClick={() => {
                        close()
                        actions.openArchivedTasks(row.id)
                      }}
                    >
                      <Icon name="inbox" size={14} />
                      <span className="wrap-anywhere whitespace-normal">{t('archivedTasks')}</span>
                    </MenuItem>
                  </>
                )}
              </Popover>
            </div>
          )),
          <BatchNote
            key={`note:${batch.id}`}
            list={list}
            batch={batch}
            last={i === list.batches.length - 1}
            childrenList
            className={noteClass}
          />,
        ])}
      </div>
      {list.rows.length > 0 && <div ref={marker} aria-hidden="true" className="-mb-px h-px" />}
      <ChildrenEnd
        list={list}
        end={end}
        onMore={() => {
          pressedMore.current = true
          more()
        }}
        onAdd={manages ? () => actions.newProject({ parent: parent.id }) : null}
      />
    </>
  )
}

/* The line that ends the expanded list, in the directory's words
   (projectNavRows.tsx CHILDREN_WORDS). At a confirmed empty end whoever
   manages the project gets Add sub-project, and anyone else the sentence
   that they can open none; Add sub-project never shows while the list
   loads, is held, failed
   or stopped. */
function ChildrenEnd({
  list,
  end,
  onMore,
  onAdd,
}: {
  list: PagedList<NavChildren, NavChildRow>
  end: ListEnd
  onMore: () => void
  onAdd: (() => void) | null
}) {
  const t = useText('workspace')
  const line = (text: string, role?: 'status') => (
    <p data-sidebar-children-end={end} role={role} className={childNoteClass}>
      {text}
    </p>
  )
  const retry = (text: string, role?: 'alert') => (
    <div
      data-sidebar-children-end={end}
      role={role}
      className={cn('flex flex-wrap items-center gap-2', childNoteClass)}
    >
      {text}
      <Button variant="ghost" className="h-control-sm text-sm" onClick={() => list.retry()}>
        {t('retry')}
      </Button>
    </div>
  )
  switch (end) {
    case 'loading':
      return line(CHILDREN_WORDS.loading, 'status')
    case 'held': {
      const answer = list.answers[0]
      // the refusal of a check the server could not finish offers Retry;
      // not ready answers by itself, and a project the person cannot open
      // has nothing to read again
      return answer?.state === 'unavailable' && answer.reason === 'access_unchecked'
        ? retry(heldText(answer, 'children'))
        : line(heldText(answer, 'children'))
    }
    case 'failed':
      return retry(
        list.rows.length === 0 ? CHILDREN_WORDS.failed : CHILDREN_WORDS.failedMore,
        'alert',
      )
    case 'full':
      return line(CHILDREN_WORDS.full)
    case 'more':
      return (
        <div data-sidebar-children-end={end} className="flex flex-wrap items-center gap-2 pl-10">
          {list.stopped && <span className={noteClass}>{CHILDREN_WORDS.stopped}</span>}
          <Button
            variant="ghost"
            data-sidebar-children-more=""
            aria-disabled={list.phase === 'more' || undefined}
            onClick={() => list.phase !== 'more' && onMore()}
            className="h-control-sm text-sm text-text-2"
          >
            {list.phase === 'more' ? t('loading') : t('loadMore')}
          </Button>
        </div>
      )
    case 'end':
      if (list.rows.length > 0) return <span data-sidebar-children-end={end} hidden />
      return onAdd ? (
        <Button
          type="button"
          data-sidebar-children-end={end}
          onClick={onAdd}
          variant="ghost"
          className="[margin:8px_0_8px_40px] h-auto! min-h-control-sm max-w-[calc(100%-40px)] wrap-anywhere whitespace-normal [font-size:var(--fs-sm)] [color:var(--text-3)]"
        >
          <Icon name="plus" size={16} />
          {t('addSubproject')}
        </Button>
      ) : (
        line(CHILDREN_WORDS.empty)
      )
    default:
      return <span data-sidebar-children-end={end} hidden />
  }
}
