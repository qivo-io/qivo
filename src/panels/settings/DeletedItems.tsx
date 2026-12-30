/* Settings › Projects › Deleted items (design 10). The page reads the
   server's Deleted items a page of 25 entries at a time, deleted projects
   first (deletedItems.page), with Previous and Next. Without a scope it
   lists every seat's deleted projects and says that deleted tasks show
   once projects are chosen; Projects, the shared project picker with
   Archived tasks' rules, picks up to 50 projects of one organization or
   All projects in it, and only then are deleted tasks read. The kind
   control, the search, Deleted by (a person and the way they deleted, or
   Someone) and Assigned to go to the server as the page's filters, their
   people read from deletedItems.people while a popover is open, only
   those who deleted an item the seat sees or hold a deleted task it may
   read. The subtitle and whether Deleted by shows come from each seat's
   role (deletedItems.roles), whose answer drops a Deleted by choice once it
   takes the control away, and Delete now's count from
   deletedItems.purgeSummary. The page never sorts, filters, groups or
   counts entries itself, and its notes say what the answer says, never an
   empty or complete list the server did not answer.

   The selection is kept across the pages of one list, at most
   SELECT_MOST.items, and cleared when a filter changes or an action
   starts. One item restores at once; several open a window that says where
   they go back and, when the restore runs in more than one round, that
   Qivo must stay open. The store runs every restore and Delete now
   (store/planner.ts runDeletedItems) on the shared runner, keeps its
   progress, which the page shows however often it is left and opened
   again, and sends a deferred item again once its project is back. A line
   that can only come back with a whole item, a task found inside a deleted
   project or a subtask of a deleted task, and an item deleted before its
   project, opens a window that says what else comes back; when the item
   was deleted before its project, also for a line search found inside it,
   that project comes back first. An organization admin can delete an item
   for good from its row menu.

   Every read stops while the tab is hidden and ends when the page is left.
   Of the store the page reads only the organizations, the login's own
   seats and the running action. The page never names the 30 days an item
   stays, which only the user guide does. Row text, folding and the
   sentences live in lib/deletedItems.ts, and times in lib/deletedTime.ts. */

import { type ReactNode, useEffect, useRef, useState } from 'react'
import { FieldTrigger } from '@/components/FieldTrigger'
import { PageTitle } from '@/components/settingsPage'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { NativeSelect } from '@/components/ui/native-select'
import { HoverTooltip } from '@/components/ui/tooltip'
import { currentLocale, useText } from '@/i18n/text'
import { cn } from '@/lib/utils'
import { api } from '../../../convex/_generated/api'
import { LIMITS } from '../../../convex/lib/limits'
import { FilterSearch } from '../../components/FilterSearch'
import { PickChips, ProjectPicker } from '../../components/ProjectPicker'
import { PageFold } from '../../components/pageFold'
import { pagesState, useMoveFocus } from '../../components/pageMoves'
import { ChoiceEnd, PickerList, PickerSearch } from '../../components/pickerParts'
import { type ChoiceWords, escapeClearsFirst, heldLine } from '../../components/pickerWords'
import { Icon, MenuItem, Popover, Seg, StatusDot } from '../../components/qivo'
import { ACCESS_CAPS } from '../../lib/accessCaps'
import { KEEP_OPEN } from '../../lib/batchRunner'
import {
  alongText,
  andList,
  blockedText,
  type DeletedEntry,
  type DeletedHit,
  type DeletedPage,
  type DeletedPeople,
  type DeletedPerson,
  type DeletedRole,
  type DeletedRow,
  deletedBusy,
  deleterName,
  deleterSentence,
  destinations,
  FOLD,
  fold,
  foldText,
  heldAnswer,
  heldOf,
  itemName,
  itemSuffix,
  itemsNoun,
  type KindFilter,
  type Line,
  lineItem,
  lineKey,
  linesOf,
  notesOf,
  PAGE_ROWS,
  type Piece,
  type PurgeSummary,
  placeText,
  planOf,
  plural,
  progressText,
  type RestoreRefusal,
  refusalText,
  restoresWithProject,
  restoreToast,
  SELECT_MOST,
  stateText,
  subtitleOf,
  viaText,
} from '../../lib/deletedItems'
import { deletedAtFull, deletedAtLabel } from '../../lib/deletedTime'
import { restoreFocus } from '../../lib/focusVisibility'
import { useLiveView } from '../../lib/liveView'
import {
  listEnd,
  pageEnd,
  usePagedList,
  usePagedPages,
  useSettledSearch,
} from '../../lib/pagedList'
import {
  deletedScopeOf,
  PICK_MOST,
  type PickRules,
  type ProjectPick,
  pickedProjects,
  unpick,
} from '../../lib/projectPick'
import { P } from '../../store/planner'
import { usePlannerVersion } from '../../store/usePlannerVersion'
import { ModalShell } from '../Modals'
import '../../styles/deleted-items.css'

/** How the page picks projects: up to PICK_MOST of one organization, or
    All projects of one, as Archived tasks picks them. */
const PICK_RULES: PickRules = { many: true, most: PICK_MOST, oneOrg: true, all: 'org' }

/** Who Deleted by asks for: anyone, one person or agent, with whether it
    is the login's own seat and its name kept for the trigger, or the
    deletes of people no longer in the organization. */
type ByChoice =
  | { kind: 'anyone' }
  | { kind: 'person'; id: string; name: string; agent: boolean; you: boolean }
  | { kind: 'someone' }

/** The way a person deleted, which Deleted by narrows to (`via`). */
type Way = 'any' | 'app' | 'mcp_tokens' | 'oauth_connections'

/** Who Assigned to asks for, with the name kept for the trigger. */
type Assignee = { id: string; name: string; you: boolean }

const ANYONE: ByChoice = { kind: 'anyone' }

type ProjectText = ReturnType<typeof useText<'projectSettings'>>

const ways = [
  { value: 'any', label: 'anyWay', trigger: null },
  { value: 'app', label: 'inApp', trigger: 'viaApp' },
  { value: 'mcp_tokens', label: 'viaTokenLabel', trigger: 'viaToken' },
  { value: 'oauth_connections', label: 'viaConnectionLabel', trigger: 'viaConnection' },
] as const

/** What the Deleted by trigger says: "Deleted by anyone", "Deleted by
    Daniel Berg via a personal token". */
function byLabel(by: ByChoice, way: Way, t: ProjectText): string {
  if (by.kind === 'anyone') return t('deletedAnyone')
  if (by.kind === 'someone') return t('deletedFormer')
  const how = ways.find((w) => w.value === way)?.trigger
  return t('deletedBy', {
    name: by.you ? t('youLower') : by.name,
    how: !by.agent && how ? t(how) : '',
  })
}

/** An item the selection holds: the row it was selected from, and the hit
    line it was selected through, when no line of its own was. */
type Picked = { row: DeletedRow; hit?: DeletedHit }

/** The windows the page opens: restore several items, restore a line that
    can only come back with a whole item (WholeItemWindow), or delete one for
    good. `key` is the line that opened it, for focus. `selection` marks a
    whole item window that Restore N selected opened, which hands focus back
    like the bulk one. */
type Ask =
  | { kind: 'bulk'; rows: DeletedRow[] }
  | { kind: 'whole'; line: Line; key: string; selection?: boolean }
  | { kind: 'purge'; row: DeletedRow; key: string }

/** The rows on either side of a row that may leave the list. */
type Around = { next?: string; previous?: string }

const toast = (text: string, tone?: 'error') => window.showToast?.(text, tone)

export function DeletedItemsPage() {
  const t = useText('projectSettings')
  usePlannerVersion('deleted')
  // each seat's role, kept across a hide, so the subtitle and Deleted by
  // stay while the read starts again
  const roles = useLiveView<DeletedRole[]>(api.deletedItems.roles, '{}')
  const knownRoles = useRef<DeletedRole[] | null>(null)
  if (roles.value !== undefined) knownRoles.current = roles.value
  const seats = knownRoles.current
  // a backend without roles cannot show the page as it should
  const rolesFailed = seats === null && roles.error !== undefined

  const [pick, setPick] = useState<ProjectPick | null>(null)
  const [kind, setKind] = useState<KindFilter>('all')
  const [text, setText] = useState('')
  const search = useSettledSearch(text, LIMITS.search)
  const [by, setBy] = useState<ByChoice>(ANYONE)
  const [way, setWay] = useState<Way>('any')
  const [assignee, setAssignee] = useState<Assignee | null>(null)
  const scope = pick === null ? undefined : deletedScopeOf(pick)
  // the organization the people popovers list: the scope's, or the only
  // seat's; a login of several seats has none without a scope
  const listOrg = scope?.org_id ?? (P.orgs.length === 1 ? (P.orgs[0]?.id ?? null) : null)
  const shownRoles = (seats ?? []).filter((r) => scope === undefined || r.org_id === scope.org_id)
  const showsBy = shownRoles.some((r) => r.role !== 'user')

  /* A roles answer that takes Deleted by away, as when a lead's last lead
     role ends, also drops its choice, which no control could clear then,
     and the page starts again without it. A read that waits, fails or
     stops while the tab is hidden keeps the roles it knew, and the choice. */
  useEffect(() => {
    if (roles.value === undefined || showsBy) return
    setBy(ANYONE)
    setWay('any')
  }, [roles.value, showsBy])

  /* The list's ask, in a fixed key order with empty fields left out. */
  const ask = {
    ...(scope === undefined ? {} : { scope }),
    ...(kind === 'all' ? {} : { kind }),
    ...(search.settled === '' ? {} : { search: search.settled }),
    ...(by.kind === 'person'
      ? { deleted_by: by.id, ...(way === 'any' || by.agent ? {} : { via: way }) }
      : {}),
    ...(by.kind === 'someone' ? { someone: true as const } : {}),
    ...(assignee === null ? {} : { assignee: assignee.id }),
  }
  const key = JSON.stringify(ask)
  const page = usePagedPages<DeletedPage, DeletedEntry>({
    key,
    query: api.deletedItems.page,
    args: (after) => ({ ...ask, ...(after === null ? {} : { cursor: after }) }),
    // a scope too wide to list, or a part Qivo could not check, shows no
    // rows and no end line calls it empty
    batch: (answer) =>
      heldAnswer(answer)
        ? null
        : {
            rows: answer.entries,
            next: answer.next_cursor,
            stopped: answer.entries.length < PAGE_ROWS && answer.next_cursor !== null,
          },
  })
  // the rows of the entries on screen, also beside a failed move
  const lastAnswer = useRef<DeletedPage | null>(null)
  if (page.answer !== null) lastAnswer.current = page.answer
  const items = (page.answer ?? lastAnswer.current)?.items ?? []
  const lines = linesOf({ entries: page.rows, items })
  const onPage = new Map(items.map((row) => [row.id, row]))
  const searching = search.settled !== ''
  const end = pageEnd(page, searching)
  const notes = notesOf(page.answer, searching)

  const action = P.deletedAction
  const running = deletedBusy(action)
  const pending = new Set(running ? (action?.pending ?? []) : [])
  const waiting = P.deletedWaiting

  const [selected, setSelected] = useState<ReadonlyMap<string, Picked>>(() => new Map())
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set())
  const [refusals, setRefusals] = useState<ReadonlyMap<string, RestoreRefusal>>(() => new Map())
  const [ask2, setAsk] = useState<Ask | null>(null)
  const [saving, setSaving] = useState(false)
  // whether the open window did what it asks, for where focus goes after it
  const acted = useRef(false)
  const pageRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  // a focus move for after the next commit, once rows that left are gone
  const focusNext = useRef<(() => void) | null>(null)
  // the rows around the one a window acts on, taken when it acts, for the
  // window's focus after it closes
  const windowSides = useRef<Around>({})
  useEffect(() => {
    const run = focusNext.current
    focusNext.current = null
    run?.()
  })

  /* A filter change starts a new list, whose selection starts empty. */
  useEffect(() => {
    setSelected((current) => (current.size === 0 ? current : new Map()))
  }, [key])

  /* The selection holds what the person can still act on. A selected row
     the page shows in a state that cannot be restored leaves it, unless the
     last restore refused it with a reason or an action still answers for
     it; one of another page stays until a restore or Delete now answers
     for it. A row the page shows again replaces the one kept. */
  useEffect(() => {
    setSelected((current) => {
      let next: Map<string, Picked> | null = null
      for (const row of onPage.values()) {
        const had = current.get(row.id)
        if (!had) continue
        next ??= new Map(current)
        if (!row.can_restore && !refusals.has(row.id) && !pending.has(row.id)) next.delete(row.id)
        else if (had.row !== row) next.set(row.id, { ...had, row })
      }
      return next ?? current
    })
  }, [page.answer])

  /* Who deleted and who is assigned follow the scope's organization. A
     pick in another organization, or clearing the scope, which Assigned to
     needs, start them again; for a login of several seats Deleted by needs
     a scope too. */
  const choosePick = (next: ProjectPick | null) => {
    const was = pick === null ? null : (deletedScopeOf(pick)?.org_id ?? null)
    const now = next === null ? null : (deletedScopeOf(next)?.org_id ?? null)
    setPick(next)
    if (was === now) return
    setAssignee(null)
    if ((was !== null && now !== null) || (now === null && P.orgs.length > 1)) {
      setBy(ANYONE)
      setWay('any')
    }
  }

  /* -------------------------------------------------------------- focus */
  const lineEls = () => [...(pageRef.current?.querySelectorAll<HTMLElement>('[data-line]') ?? [])]
  const findLine = (k: string | undefined) =>
    k === undefined ? null : (lineEls().find((el) => el.dataset.line === k) ?? null)
  const around = (k: string): Around => {
    const els = lineEls()
    const at = els.findIndex((el) => el.dataset.line === k)
    return at < 0 ? {} : { next: els[at + 1]?.dataset.line, previous: els[at - 1]?.dataset.line }
  }
  const controlOf = (el: HTMLElement | null, prefer = '[data-restore]') =>
    el?.querySelector<HTMLElement>(`${prefer}:not(:disabled)`) ??
    el?.querySelector<HTMLElement>(
      '[data-restore]:not(:disabled), [data-select]:not(:disabled), [data-row-menu]',
    ) ??
    null
  /** Where focus goes after an action on row `k`: back to the row while it
      is there, else the next row's Restore, the previous row's, or the
      search box. */
  const targetAround = (k: string, sides: Around, prefer?: string) => {
    const here = findLine(k)
    if (here) return controlOf(here, prefer)
    return (
      controlOf(findLine(sides.next)) ?? controlOf(findLine(sides.previous)) ?? searchRef.current
    )
  }
  /* After an action that did not open a window, focus moves only when it was
     on the row, or fell to the page when the row left. */
  const settleFocus = (k: string, sides: Around) => () => {
    const active = document.activeElement
    const here = findLine(k)
    const lost = !active || active === document.body || !active.isConnected
    if (!lost && !here?.contains(active)) return
    restoreFocus(targetAround(k, sides))
  }
  /** Where focus goes after a restore of the selection: the select-all
      box, or the search box when nothing is left to select. */
  const selectAllOrSearch = () =>
    pageRef.current?.querySelector<HTMLElement>('[data-select-all]:not(:disabled)') ??
    searchRef.current
  /** Focus after a window that Restore N selected opened. A restore sends it
      to the select-all box, and a Cancel back to the button (ModalShell's
      own return, when this answers null). */
  const afterSelectionWindow = () => (acted.current ? selectAllOrSearch() : null)
  const openAsk = (next: Ask) => {
    acted.current = false
    windowSides.current = {}
    setAsk(next)
  }
  const closeActed = () => {
    acted.current = true
    setAsk(null)
  }
  const move = useMoveFocus(
    page,
    'deleted-page',
    () => controlOf(lineEls()[0] ?? null, '[data-select]'),
    () => searchRef.current,
  )

  /* ----------------------------------------------------------- restoring */
  /** Restores `rows`, an action of one round, and says how it went. `announce`
      are the items the person asked for; others in the call are what they
      wait for. `settle` moves focus once the page shows the answer. `bulk`
      marks a restore of several items the person chose, which sends no
      Restored notice however the calls split it (design 5.4). */
  async function restore(
    rows: DeletedRow[],
    {
      announce = rows,
      settle,
      bulk = false,
    }: { announce?: DeletedRow[]; settle?: () => void; bulk?: boolean } = {},
  ) {
    const ids = new Set(rows.map((row) => row.id))
    setRefusals((current) => new Map([...current].filter(([id]) => !ids.has(id))))
    // the store sends a deferred item again once its project is back
    const outcome = await P.restoreDeletedItems(rows, { bulk })
    if (settle) focusNext.current = settle
    setRefusals((current) => {
      const next = new Map(current)
      for (const { id, reason } of outcome.refused) next.set(id, reason)
      return next
    })
    const back = new Set([...outcome.done, ...outcome.deferred])
    setSelected((current) => new Map([...current].filter(([id]) => !back.has(id))))
    const said = restoreToast(announce, outcome, undefined, rows)
    if (said.text) toast(said.text, said.tone)
    return outcome
  }

  /** A row's Restore. One item restores at once. A hit line, and an item
      whose project is deleted too, go through the whole item window. */
  const restoreLine = (line: Line, k: string) => {
    const row = lineItem(line)
    const reason = row.blocked?.reason
    if (line.kind === 'hit' || reason === 'project_deleted' || reason === 'parent_deleted') {
      openAsk({ kind: 'whole', line, key: k })
      return
    }
    if (!row.can_restore || running) return
    void restore([row], { settle: settleFocus(k, around(k)) })
  }

  const chosen = [...selected.values()]
  const chosenReady = chosen.map((p) => p.row).filter((row) => row.can_restore)
  /** Restore N selected. One item restores at once, unless it was selected
      through a hit line alone, which opens the whole item window, so the
      person learns that the whole project or task comes back. More open
      the bulk window. */
  const restoreSelected = () => {
    if (chosenReady.length === 0 || running) return
    if (chosenReady.length > 1) {
      openAsk({ kind: 'bulk', rows: chosenReady })
      return
    }
    const [only] = chosen.filter((p) => p.row.can_restore)
    if (only?.hit) {
      const line: Line = { kind: 'hit', hit: only.hit, item: only.row }
      openAsk({ kind: 'whole', line, key: lineKey(line), selection: true })
      return
    }
    void restore(chosenReady, { settle: () => restoreFocus(selectAllOrSearch()) })
  }

  /* ---------------------------------------------------------- selection */
  const full = selected.size >= SELECT_MOST.items
  /** Selects or clears `picks`, at most SELECT_MOST.items in all. A line of
      its own wins over a hit line of the same item. */
  const choose = (picks: Picked[], on: boolean) =>
    setSelected((current) => {
      const next = new Map(current)
      for (const p of picks) {
        if (!on) {
          next.delete(p.row.id)
          continue
        }
        const had = next.get(p.row.id)
        if (had) {
          if (had.hit && !p.hit) next.set(p.row.id, p)
          continue
        }
        if (next.size >= SELECT_MOST.items) break
        next.set(p.row.id, p)
      }
      return next
    })
  const pickOf = (line: Line): Picked =>
    line.kind === 'item' ? { row: line.row } : { row: line.item, hit: line.hit }
  const shownPicks = lines.map(pickOf).filter((p) => p.row.can_restore && p.row.state === 'ready')
  const shownIds = [...new Set(shownPicks.map((p) => p.row.id))]
  const boxState = (ids: string[]): boolean | 'indeterminate' => {
    const on = ids.filter((id) => selected.has(id)).length
    return on === 0 ? false : on === ids.length ? true : 'indeterminate'
  }
  const elsewhere = chosen.filter((p) => !onPage.has(p.row.id)).length

  /* --------------------------------------------------------------- render */
  const orgs = new Set(lines.map((line) => lineItem(line).org_id))
  const namesOrg = orgs.size > 1
  const wide = lines.some((line) => lineItem(line).can_purge)
  // oxlint-disable-next-line react/purity -- deletion times read as today or yesterday from the clock at each render
  const now = new Date()
  const itemCount = new Set(lines.map((line) => lineItem(line).id)).size
  const countText =
    page.phase === 'first' || page.phase === 'failed' || page.phase === 'held'
      ? ''
      : page.hasNext || page.hasPrevious
        ? t('itemsOnPage', { count: itemCount })
        : plural(itemCount, 'item')
  const filtered = kind !== 'all' || by.kind !== 'anyone' || assignee !== null
  const progress = running && action?.long ? progressText(action) : ''

  function selectedText() {
    const count = selected.size
    return elsewhere > 0
      ? t('selectedOther', { count, elsewhere: elsewhere.toLocaleString(currentLocale()) })
      : t('selected', { count })
  }
  const selectionBar = (place: 'top' | 'bottom') => (
    <>
      {place === 'bottom' && (
        <span className="text-sm font-semibold text-text-1">{selectedText()}</span>
      )}
      <Button
        type="button"
        variant="quiet"
        size="sm"
        data-clear-selection
        onClick={() => setSelected(new Map())}
      >
        {t('clear')}
      </Button>
      <div className="min-w-0 flex-1" />
      <Button
        type="button"
        variant="primary"
        size="sm"
        className="font-semibold"
        data-restore-selected
        disabled={chosenReady.length === 0 || running}
        onClick={restoreSelected}
      >
        <Icon name="rotateCcw" size={16} />
        {t('restoreSelected', { count: chosenReady.length })}
      </Button>
    </>
  )

  const renderLine = (line: Line, k: string) => {
    const item = lineItem(line)
    const hit = line.kind === 'hit' ? line.hit : null
    const { state, blocked, deleter } = item
    const ready = state === 'ready'
    const hidden = !hit && item.hidden === true
    const name = hit ? hit.key : itemName(item)
    const opensWindow =
      hit !== null || blocked?.reason === 'project_deleted' || blocked?.reason === 'parent_deleted'
    const canRestore = ready && (item.can_restore || opensWindow)
    const holder = blocked?.item_id === undefined ? undefined : onPage.get(blocked.item_id)
    const refused = refusals.get(item.id)
    // what a running action is doing to the row, which its button says
    const acting = pending.has(item.id) ? action?.kind : undefined
    // the reason given at deletion, then why the row cannot be restored now
    const rowNotes: { key: string; text: ReactNode }[] = []
    if (!hit && item.reason && !hidden)
      rowNotes.push({
        key: 'reason',
        text: (
          <>
            {t('reason')} <span className="text-text-1">“{item.reason}”</span>
          </>
        ),
      })
    const stateLine = stateText(state)
    const blockedLine = blocked ? blockedText(blocked, holder?.title) : null
    if (stateLine) rowNotes.push({ key: 'state', text: stateLine })
    else if (waiting.has(item.id)) rowNotes.push({ key: 'waiting', text: t('waiting') })
    else if (blockedLine) rowNotes.push({ key: 'blocked', text: blockedLine })
    else if (refused) rowNotes.push({ key: 'refused', text: refusalText(refused) })
    if (hidden)
      rowNotes.push({
        key: 'hidden',
        text: t('hiddenReason'),
      })
    const place = hit ? hit.path.filter(Boolean).join(' › ') : placeText(item)
    const archived = hit ? hit.archived : item.archived
    // a row with no place line puts its deleter there on a phone
    const placed = !!place || archived || namesOrg
    const time = new Date(item.deleted_at)
    const status = !hit && !hidden && item.kind === 'task' ? item.status : undefined
    const selectable = item.can_restore || selected.has(item.id)
    return (
      <div
        key={k}
        data-line={k}
        data-deleted-row={hit ? undefined : item.id}
        data-deleted-hit={hit ? hit.key : undefined}
        data-hidden-row={hidden ? '' : undefined}
        data-state={state}
        className={cn(
          'deleted-row rounded-md border border-border bg-surface-1 p-2',
          !placed && 'deleted-row-unplaced',
          selected.has(item.id) && 'bg-lit',
          (state === 'moving' || state === 'restoring') && 'opacity-60',
        )}
      >
        <div className="deleted-row-check mt-[3px] flex">
          {ready ? (
            <Checkbox
              data-select
              aria-label={t('selectNamed', { name })}
              checked={selected.has(item.id)}
              // a refused row that stays selected can still be cleared, and
              // at the cap only a selected row's box takes a press
              disabled={!selectable || (full && !selected.has(item.id))}
              onCheckedChange={(on) => choose([pickOf(line)], on === true)}
            />
          ) : (
            <span className="size-4" />
          )}
        </div>
        <span className="deleted-row-icon mt-[2px] flex text-text-2">
          {item.kind === 'project' && !hit ? (
            <Icon name="layers" size={16} color="var(--text-2)" />
          ) : status ? (
            <StatusDot status={status} size={16} />
          ) : (
            <Icon name="circleDot" size={16} />
          )}
        </span>
        <div className="deleted-row-title flex min-w-0 items-baseline gap-2">
          {(hit || item.kind === 'task') && (
            <span data-deleted-key className="shrink-0 font-mono text-xs text-text-2">
              {name}
            </span>
          )}
          {hidden ? (
            <span className="min-w-0 text-base italic text-text-2">{t('titleHidden')}</span>
          ) : (
            <span
              data-deleted-title
              className="line-clamp-2 min-w-0 break-words text-base font-medium leading-[1.4] text-text-1"
            >
              {hit ? hit.title : item.title}
            </span>
          )}
          {/* a hidden row keeps its counts, which name no title */}
          {!hit && itemSuffix(item) && (
            <span className="shrink-0 text-sm text-text-2">{itemSuffix(item)}</span>
          )}
        </div>
        <div className="deleted-row-meta mt-1 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-text-2">
          {placed && (
            <span data-row-place className="deleted-row-where flex flex-wrap gap-x-3">
              {namesOrg && <span data-row-org>{item.org_name}</span>}
              {place && (
                <span>
                  {place}
                  {hit && (
                    <span className="text-danger">
                      {t('deletedWith', {
                        name:
                          item.kind === 'project'
                            ? t('theProject')
                            : (hit.root_key ?? t('itsTask')),
                      })}
                    </span>
                  )}
                </span>
              )}
              {archived && <span>{t('archived')}</span>}
            </span>
          )}
          <span data-row-who className="deleted-row-who">
            <span className="text-text-1">{deleterName(deleter)}</span>
            {viaText(deleter, 'row')}
          </span>
        </div>
        {rowNotes.length > 0 && (
          <div data-row-notes className="deleted-row-notes">
            {rowNotes.map((note) => (
              <div key={note.key} data-row-note={note.key} className="mt-1 text-xs text-text-2">
                {note.text}
              </div>
            ))}
          </div>
        )}
        <HoverTooltip content={deletedAtFull(time)}>
          <span
            tabIndex={-1}
            data-row-time
            className="deleted-row-time font-mono text-xs text-text-2"
          >
            {deletedAtLabel(time, now)}
          </span>
        </HoverTooltip>
        {/* at least the width of Restore and the menu, so the times line up,
            and wider while a row says Restoring… or Deleting…, which never runs
            into its time */}
        <div
          className={cn(
            'deleted-row-actions flex shrink-0 items-center justify-end gap-0.5',
            wide ? 'min-w-[128px]' : 'min-w-[96px]',
          )}
        >
          {canRestore && (
            <Button
              type="button"
              variant="ghost"
              data-restore
              aria-label={t('restoreNamed', { name })}
              disabled={running}
              className="h-control-sm shrink-0 text-sm text-text-1"
              onClick={() => restoreLine(line, k)}
            >
              <Icon name="rotateCcw" size={16} />
              <span className="deleted-restore-label">
                {acting === 'restore'
                  ? t('restoring')
                  : acting === 'purge'
                    ? t('deleting')
                    : t('restore')}
              </span>
            </Button>
          )}
          {item.can_purge && !hit && (
            <Popover
              width={200}
              align="right"
              button={(toggle, menuOpen) => (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  data-row-menu
                  data-on={menuOpen ? '' : undefined}
                  aria-label={t('moreActions', { name })}
                  onClick={toggle}
                >
                  <Icon name="more" size={16} />
                </Button>
              )}
            >
              {(close) => (
                <MenuItem
                  danger
                  data-delete-now
                  disabled={running}
                  onClick={() => close(() => openAsk({ kind: 'purge', row: item, key: k }))}
                >
                  <Icon name="trash" size={14} />
                  {t('deleteNow')}
                </MenuItem>
              )}
            </Popover>
          )}
        </div>
      </div>
    )
  }

  const renderPiece = (piece: Piece) => {
    if (piece.kind === 'line') return renderLine(piece.line, lineKey(piece.line))
    if (piece.kind === 'fewer')
      return (
        <div key={`fewer-${piece.key}`} className="flex min-h-control items-center px-[9px]">
          <Button
            type="button"
            variant="quiet"
            size="sm"
            className="text-text-1"
            data-show-fewer
            onClick={() => {
              focusNext.current = () =>
                restoreFocus(
                  [
                    ...(pageRef.current?.querySelectorAll<HTMLElement>('[data-show-all]') ?? []),
                  ].find((el) => el.dataset.showAll === piece.key),
                )
              setOpen((current) => new Set([...current].filter((x) => x !== piece.key)))
            }}
          >
            {t('showFewer')}
          </Button>
        </div>
      )
    const runPicks = piece.run.filter((row) => row.can_restore).map((row) => ({ row }))
    const ids = runPicks.map((p) => p.row.id)
    return (
      <div
        key={`fold-${piece.key}`}
        data-fold={piece.key}
        className="flex min-h-control items-center gap-2.5 px-[9px]"
      >
        <Checkbox
          data-select-run
          aria-label={t('selectRun', { count: piece.run.length })}
          checked={ids.length ? boxState(ids) : false}
          disabled={!ids.length || (full && boxState(ids) === false)}
          onCheckedChange={(on) => choose(runPicks, on === true)}
        />
        <span className="text-sm text-text-2">{foldText(piece.hidden, now)}</span>
        <Button
          type="button"
          variant="quiet"
          size="sm"
          className="text-text-1"
          data-show-all={piece.key}
          onClick={() => {
            // focus goes to the first row the run shows now
            const first = piece.run[FOLD.shown]?.id
            focusNext.current = () => restoreFocus(controlOf(findLine(first), '[data-select]'))
            setOpen((current) => new Set([...current, piece.key]))
          }}
        >
          {t('showAll')}
        </Button>
      </div>
    )
  }

  const scopeNeeded = page.answer?.scope_needed === true
  const words = {
    loading: t('loading'),
    failed: t('deletedFailed'),
    stopped: t('partialDeleted'),
    stoppedEmpty: t('partialDeletedEmpty'),
    stuck: t('deletedStuck'),
    none: t('noDeletedSearch', { query: search.settled }),
    // without a scope the server reads no task entries, so the line never
    // says there are no deleted projects when Tasks only left them out
    empty: scopeNeeded
      ? kind === 'task'
        ? t('chooseForDeleted')
        : filtered
          ? t('noDeletedProjectMatches')
          : t('noDeletedProjects')
      : filtered
        ? t('noDeletedMatches')
        : pick?.kind === 'projects'
          ? t('noChosenDeleted')
          : t('noDeleted'),
    nomore: t('noMoreDeleted'),
  }
  const state = rolesFailed ? 'failed' : pagesState(page)
  const subtitle = subtitleOf(shownRoles)

  return (
    <>
      <PageTitle sub={subtitle || undefined}>{t('deletedItems')}</PageTitle>
      <div ref={pageRef} data-deleted-items>
        <div className="deleted-filter-block sticky top-[-16px] z-10 -mx-1 mb-2 px-1 pt-1 pb-1">
          <div className="deleted-filters flex flex-col gap-2">
            <div className="deleted-filters-row flex items-center gap-2">
              <ProjectPicker
                trigger={{ 'data-deleted-scope': '' }}
                name={t('projects')}
                none={t('chooseProjects')}
                pick={pick}
                rules={PICK_RULES}
                label={t('searchProjects')}
                oneOrgNote={t('deletedOneOrg')}
                onPick={choosePick}
                className="deleted-scope h-control"
              />
              <FilterSearch
                limited
                ref={searchRef}
                data-deleted-search
                aria-label={t('searchDeleted')}
                placeholder={t('deletedPlaceholder')}
                value={text}
                onValue={setText}
                className="deleted-search"
              />
            </div>
            <div className="deleted-filters-row flex flex-wrap items-center gap-2">
              <Seg<KindFilter>
                menu
                value={kind}
                onChange={setKind}
                label={t('kind')}
                options={[
                  { value: 'all', label: t('all') },
                  { value: 'task', label: t('tasks') },
                  // the server lists no project entry for an assignee
                  { value: 'project', label: t('projects'), disabled: assignee !== null },
                ]}
              />
              {showsBy && (
                <PeoplePicker
                  hook="data-deleted-by"
                  label={byLabel(by, way, t)}
                  org={listOrg}
                  of="deleters"
                  why={listOrg === null ? t('chooseForDeleter') : null}
                  fixed={[
                    { id: 'anyone', label: t('deletedAnyone'), on: by.kind === 'anyone' },
                    ...(listOrg !== null && P.seatIn(listOrg) !== ''
                      ? [{ id: 'you', label: t('you'), on: by.kind === 'person' && by.you }]
                      : []),
                    {
                      id: 'someone',
                      label: t('formerMember'),
                      on: by.kind === 'someone',
                    },
                  ]}
                  chosen={by.kind === 'person' && !by.you ? by.id : null}
                  // pending seats have deleted nothing, and You is fixed
                  keep={(person) => !person.you && !person.pending}
                  onFixed={(id) => {
                    setWay('any')
                    if (id === 'anyone') setBy(ANYONE)
                    else if (id === 'someone') setBy({ kind: 'someone' })
                    else if (listOrg !== null)
                      setBy({
                        kind: 'person',
                        id: P.seatIn(listOrg),
                        name: 'you',
                        agent: false,
                        you: true,
                      })
                  }}
                  onPerson={(person) => {
                    setWay('any')
                    setBy({
                      kind: 'person',
                      id: person.id,
                      name: person.name,
                      agent: person.kind === 'agent',
                      you: false,
                    })
                  }}
                />
              )}
              {showsBy && by.kind === 'person' && !by.agent && (
                <NativeSelect
                  aria-label={t('deleteMethod')}
                  data-deleted-by-way
                  value={way}
                  onChange={(e) => setWay(e.target.value as Way)}
                  className="deleted-way h-control cursor-pointer bg-surface-1 font-sans text-sm"
                >
                  {ways.map((w) => (
                    <option key={w.value} value={w.value}>
                      {t(w.label)}
                    </option>
                  ))}
                </NativeSelect>
              )}
              <PeoplePicker
                hook="data-deleted-assignee"
                label={
                  assignee === null
                    ? t('assignedAnyone')
                    : t('assignedTo', { name: assignee.you ? t('youLower') : assignee.name })
                }
                org={scope === undefined ? null : scope.org_id}
                of="assignees"
                why={
                  scope === undefined
                    ? t('chooseForAssignee')
                    : kind === 'project'
                      ? t('noAssignee')
                      : null
                }
                fixed={[
                  { id: 'anyone', label: t('assignedAnyone'), on: assignee === null },
                  ...(scope !== undefined && P.seatIn(scope.org_id) !== ''
                    ? [{ id: 'you', label: t('you'), on: assignee?.you === true }]
                    : []),
                ]}
                chosen={assignee !== null && !assignee.you ? assignee.id : null}
                keep={(person) => !person.you}
                onFixed={(id) => {
                  if (id === 'anyone' || scope === undefined) setAssignee(null)
                  else setAssignee({ id: P.seatIn(scope.org_id), name: 'you', you: true })
                }}
                onPerson={(person) => setAssignee({ id: person.id, name: person.name, you: false })}
              />
            </div>
          </div>
          <PickChips
            picked={pickedProjects(pick)}
            onRemove={(id) => choosePick(unpick(pick, id))}
            hooks={{
              row: 'data-deleted-picks',
              chip: 'data-deleted-pick',
              more: 'data-deleted-picks-more',
            }}
            className="mt-2"
          />
          <div
            data-deleted-progress
            role="status"
            aria-live="polite"
            className={cn('deleted-progress text-sm text-text-2', progress && 'mt-2')}
          >
            {progress}
          </div>
          <div className="mt-2 flex h-control items-center gap-2.5 border-b border-border pr-1 pl-[9px]">
            <Checkbox
              data-select-all
              aria-label={t('selectShown')}
              checked={shownIds.length ? boxState(shownIds) : false}
              disabled={!shownIds.length || (full && boxState(shownIds) === false)}
              onCheckedChange={(on) => choose(shownPicks, on === true)}
            />
            <span role="status" data-deleted-count>
              {selected.size > 0 ? (
                <span className="text-sm font-semibold text-text-1">{selectedText()}</span>
              ) : (
                countText && <span className="font-mono text-sm text-text-2">{countText}</span>
              )}
            </span>
            {selected.size > 0 && (
              <div className="deleted-selection-actions flex min-w-0 flex-1 items-center gap-2.5">
                {selectionBar('top')}
              </div>
            )}
          </div>
          {full && (
            <p data-deleted-cap className="mt-1 px-1 text-sm text-text-2">
              {t('selectionLimit', { count: SELECT_MOST.items })}
            </p>
          )}
        </div>
        {notes.map((note) => (
          <p key={note.key} data-deleted-note={note.key} className="mb-2 px-1 text-sm text-text-2">
            {note.text}
          </p>
        ))}
        <div
          className="deleted-list"
          data-deleted-state={state}
          aria-busy={state === 'loading' || state === 'refreshing' || undefined}
        >
          {rolesFailed ? (
            <div role="alert" className="flex items-center gap-3 px-2 py-4">
              <span className="text-base text-text-2">{t('deletedFailed')}</span>
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  roles.retry()
                  page.retry()
                }}
              >
                {t('tryAgain')}
              </Button>
            </div>
          ) : (
            <>
              <div className="flex flex-col gap-2">{fold(lines, open).map(renderPiece)}</div>
              <PageFold
                page={page}
                end={end}
                hook="deleted-page"
                words={words}
                held={heldOf}
                tooLong={search.tooLong}
                focus={move}
              />
            </>
          )}
        </div>
        {selected.size > 0 && (
          <div data-selection-bar className="deleted-selection-bar">
            {selectionBar('bottom')}
          </div>
        )}
      </div>
      {ask2?.kind === 'bulk' && (
        <BulkRestoreWindow
          rows={ask2.rows}
          now={now}
          saving={saving}
          onClose={() => setAsk(null)}
          onRestore={async () => {
            const { rows } = ask2
            if (planOf(rows, LIMITS.restoreBatch.max).long) {
              // the store runs it and says how it went, wherever the
              // person is; the window closes at once. An action that
              // starts sets P.deletedAction before its first call, so an
              // unchanged one means the store refused it at the press (the
              // pause, another action) and sent nothing, so the window and
              // the selection stay and the page says why.
              const before = P.deletedAction
              const started = P.restoreDeletedItems(rows, { bulk: true })
              if (P.deletedAction === before) {
                const outcome = await started
                if (outcome.error !== null) toast(outcome.error, 'error')
                return
              }
              setSelected(new Map())
              closeActed()
              return
            }
            setSaving(true)
            const outcome = await restore(rows, { bulk: true })
            setSaving(false)
            // a call refused whole (billing, offline) keeps it open for another try
            if (outcome.error === null || outcome.done.length > 0) closeActed()
          }}
          focusAfterClose={afterSelectionWindow}
        />
      )}
      {ask2?.kind === 'whole' && (
        <WholeItemWindow
          line={ask2.line}
          onPage={onPage}
          saving={saving}
          onClose={() => setAsk(null)}
          onRestore={async (holder) => {
            const { line } = ask2
            windowSides.current = around(ask2.key)
            setSaving(true)
            // a hit comes back with its item; an item that waits for its
            // project, a hit's or the line's own, goes in the same call
            // after that project and is deferred, unless it is a task the
            // person cannot read and will not edit once that project is
            // back, which stays (restoresWithProject)
            const item = lineItem(line)
            const alone = holder.id === item.id || !restoresWithProject(item)
            const outcome = await restore(alone ? [holder] : [holder, item], {
              announce: [holder],
            })
            setSaving(false)
            // a call refused whole (billing, offline) keeps it open for another try
            if (outcome.error === null || outcome.done.length > 0) closeActed()
          }}
          focusAfterClose={
            ask2.selection
              ? afterSelectionWindow
              : () => targetAround(ask2.key, windowSides.current)
          }
        />
      )}
      {ask2?.kind === 'purge' && (
        <PurgeWindow
          row={ask2.row}
          saving={saving}
          onClose={() => setAsk(null)}
          onPurge={async () => {
            const { row } = ask2
            windowSides.current = around(ask2.key)
            setSaving(true)
            const outcome = await P.purgeDeletedItems([row])
            setSaving(false)
            // an item deleted for good leaves the selection, which no page
            // shows it in any more to take it out
            const gone = new Set(outcome.done)
            setSelected((current) => new Map([...current].filter(([id]) => !gone.has(id))))
            const name = row.kind === 'task' ? row.key : `“${row.title}”`
            const refused = outcome.refused[0]
            if (outcome.done.includes(row.id)) toast(t('purged', { name }))
            else if (refused)
              toast(t('purgeRefused', { name, reason: refusalText(refused.reason) }), 'error')
            else {
              // a call refused whole (billing, offline) keeps it open for another try
              toast(outcome.error ?? t('purgeFailed', { name }), 'error')
              return
            }
            closeActed()
          }}
          focusAfterClose={() => targetAround(ask2.key, windowSides.current, '[data-row-menu]')}
        />
      )}
    </>
  )
}

/** A fixed row of a people popover. */
type FixedChoice = { id: string; label: string; on: boolean }

/**
 * Deleted by or Assigned to: a trigger naming the choice and a popover of
 * fixed rows and the people of organization `org` that deletedItems.people
 * offers for it (`of`): those who deleted an item the seat sees, or who
 * hold a deleted task it may read, all at once with a search, read only
 * while open. `keep` leaves rows out of the list, the login's own seat,
 * which a fixed You row stands for. With `why` the trigger takes no press and
 * says why in its tooltip.
 */
function PeoplePicker({
  hook,
  label,
  org,
  of,
  why,
  fixed,
  chosen,
  keep,
  onFixed,
  onPerson,
}: {
  hook: `data-${string}`
  label: string
  org: string | null
  /** which of the two lists the popover reads */
  of: 'deleters' | 'assignees'
  why: string | null
  fixed: FixedChoice[]
  chosen: string | null
  keep: (person: DeletedPerson) => boolean
  onFixed: (id: string) => void
  onPerson: (person: DeletedPerson) => void
}) {
  const trigger = (toggle: () => void) => (
    <FieldTrigger
      {...{ [hook]: '' }}
      aria-disabled={why !== null || undefined}
      data-disabled-why={why ?? undefined}
      onClick={() => why === null && toggle()}
      className={cn(
        'deleted-person min-w-0 max-w-[260px] font-sans text-sm',
        why !== null && 'cursor-default text-text-2',
      )}
    >
      <span className="min-w-0 truncate">{label}</span>
    </FieldTrigger>
  )
  if (why !== null || org === null)
    return <HoverTooltip content={why ?? undefined}>{trigger(() => undefined)}</HoverTooltip>
  return (
    <Popover
      picker
      width={280}
      backLayer
      collisionPadding={16}
      onEscapeKeyDown={escapeClearsFirst('data-deleted-people-search')}
      wrapStyle={{ minWidth: 0 }}
      button={trigger}
    >
      {(close) => (
        <PeopleChoices
          org={org}
          of={of}
          fixed={fixed}
          chosen={chosen}
          keep={keep}
          onFixed={(id) => close(() => onFixed(id))}
          onPerson={(person) => close(() => onPerson(person))}
        />
      )}
    </Popover>
  )
}

/* The open people popover: its fixed rows, a search and the server's
   people. A list whose rows `keep` leaves out says so, never that nobody
   is there. */
function PeopleChoices({
  org,
  of,
  fixed,
  chosen,
  keep,
  onFixed,
  onPerson,
}: {
  org: string
  of: 'deleters' | 'assignees'
  fixed: FixedChoice[]
  chosen: string | null
  keep: (person: DeletedPerson) => boolean
  onFixed: (id: string) => void
  onPerson: (person: DeletedPerson) => void
}) {
  const t = useText('projectSettings')
  const peopleWords: ChoiceWords = {
    held: (held) => heldLine(held, true),
    failed: t('peopleFailed'),
    stopped: t('partialPeople'),
    empty: t('noOtherPeople'),
    none: t('noPeopleMatch'),
  }
  const [text, setText] = useState('')
  const { tooLong, settled } = useSettledSearch(text, LIMITS.search)
  const list = usePagedList({
    key: JSON.stringify([org, of, settled]),
    source: { kind: 'once', read: () => P.deletedPeople(org, of, settled) },
    batch: (answer: DeletedPeople) => (answer.state === 'ready' ? answer : null),
    id: (person: DeletedPerson) => person.id,
    most: ACCESS_CAPS.choices,
  })
  const end = listEnd(list, settled !== '')
  const shown = list.rows.filter(keep)
  const leftOut = shown.length === 0 && list.rows.length > 0
  return (
    <div data-deleted-people="" className="flex flex-col gap-1">
      {fixed.map((row) => (
        <MenuItem
          key={row.id}
          active={row.on}
          data-deleted-people-fixed={row.id}
          onClick={() => onFixed(row.id)}
        >
          <span className="min-w-0 whitespace-normal">{row.label}</span>
        </MenuItem>
      ))}
      <PickerSearch
        text={text}
        onText={setText}
        label={t('searchPeople')}
        probe="data-deleted-people-search"
      />
      <PickerList className="max-h-[280px] overflow-y-auto">
        {shown.map((person) => (
          <MenuItem
            key={person.id}
            active={chosen === person.id}
            data-deleted-person={person.id}
            onClick={() => onPerson(person)}
          >
            <span className="min-w-0 truncate">{person.name}</span>
            {person.kind === 'agent' && (
              <span className="ml-auto shrink-0 text-xs text-text-2">{t('agent')}</span>
            )}
            {person.pending && person.kind === 'person' && (
              <span className="ml-auto shrink-0 text-xs text-text-2">{t('invited')}</span>
            )}
          </MenuItem>
        ))}
        {tooLong ? (
          <ChoiceEnd end={end} tooLong={tooLong} list={list} words={peopleWords} />
        ) : end === 'partial' ? (
          // the server's walk ended on its read budget, so more may follow
          <p data-picker-stopped="" className="px-2 py-1 text-sm text-text-2">
            {peopleWords.stopped}
          </p>
        ) : leftOut && end === 'end' ? (
          // the only rows are ones a fixed row stands for: under a search
          // nobody else matches it, and without one nobody else is there
          <p data-picker-empty="" className="px-2 py-1 text-sm text-text-2">
            {settled !== '' ? peopleWords.none : peopleWords.empty}
          </p>
        ) : (
          <ChoiceEnd end={end} tooLong={tooLong} list={list} words={peopleWords} />
        )}
      </PickerList>
    </div>
  )
}

/** The bulk restore window: who deleted the items and when, where they go
    back, what does not come back with them, and, for a restore of more
    than one round, that it runs in steps and Qivo must stay open. */
function BulkRestoreWindow({
  rows,
  now,
  saving,
  onClose,
  onRestore,
  focusAfterClose,
}: {
  rows: DeletedRow[]
  now: Date
  saving: boolean
  onClose: () => void
  onRestore: () => void
  focusAfterClose: () => HTMLElement | null
}) {
  const t = useText('projectSettings')
  const who = deleterSentence(rows, now)
  const noun = itemsNoun(rows)
  const { long } = planOf(rows, LIMITS.restoreBatch.max)
  return (
    <ModalShell
      icon="rotateCcw"
      title={t('confirmRestore', { items: noun })}
      width={480}
      onClose={saving ? () => false : onClose}
      onSubmit={onRestore}
      canSubmit={!saving}
      submitLabel={saving ? t('restoring') : t('restoreNamed', { name: noun })}
      focusAfterClose={focusAfterClose}
    >
      <div data-bulk-restore className="flex flex-col gap-3 text-base leading-normal text-text-2">
        <p>
          {who ? `${who} ` : ''}
          {t('restorePlace')}
        </p>
        <div className="max-h-72 overflow-y-auto rounded-md border border-border bg-surface-1">
          {destinations(rows).map((place) => (
            <div
              key={place.key}
              data-destination
              className="flex items-center gap-2 px-2.5 py-[5px] text-sm leading-[1.4]"
            >
              <Icon name="layers" size={14} color="var(--text-2)" />
              <span className="min-w-0 flex-1 truncate text-text-1">{place.name}</span>
              <span className="shrink-0 text-text-2">{place.count}</span>
            </div>
          ))}
        </div>
        <p className="text-sm">{t('restoreKeys')}</p>
        {long && (
          <p data-keep-open className="text-sm text-text-1">
            {t('restoreSteps')} {KEEP_OPEN()}
          </p>
        )}
      </div>
    </ModalShell>
  )
}

/** What a project item brings back with it: "with its 2 sub-projects and all
    48 tasks, 9 of them archived". */
function comesBack(holder: DeletedRow, t: ProjectText): string {
  const { sub_projects: subs, tasks, archived_tasks: archived } = holder.counts
  const parts = [
    subs > 0 ? t('itsChildren', { count: subs }) : '',
    tasks === 1 ? t('itsSingleTask') : tasks > 1 ? t('allTasks', { count: tasks }) : '',
  ].filter(Boolean)
  if (parts.length === 0) return t('restoreAlone', { name: holder.title })
  const kept =
    archived === 0 ? '' : tasks === 1 ? t('whichArchived') : t('archivedPart', { count: archived })
  return t('restoreContents', { name: holder.title, contents: andList(parts), archived: kept })
}
const nameSlots = { name: '\uE000', parent: '\uE001' }

function withNames(sentence: string, name: string, parent?: string) {
  return sentence.split(/([\uE000\uE001])/).map((part) => {
    if (part !== nameSlots.name && part !== nameSlots.parent) return part
    return (
      <b key={part} className="font-semibold text-text-1">
        {part === nameSlots.name ? name : parent}
      </b>
    )
  })
}

/** The window of a line that can only come back with a whole item. A hit
    inside a deleted project comes back with that project item ("<key> is
    in a deleted project"), and a hit on a subtask of a deleted task with
    the whole item, its root and every other subtask ("<key> is a subtask
    of a deleted task"). An item deleted before its project (for admins)
    comes back only after that project item, and so does a hit whose item
    was, so Restore brings that project back first, in the same call, and
    the store sends the item again once the project is back. A task item the
    person cannot read now is sent only when the project item gives them
    Edit on its project once it is back (restoresWithProject). Otherwise
    Restore brings the project back alone, and the window says the task
    stays in Deleted items until they can edit its project. The project
    item the line's item waits for is the page's when it holds it, and is
    read from deletedItems.item while the window shows otherwise, Restore
    waiting for it; a failed read says so with Try again, and an answer
    that the person cannot see it says Qivo can't find it. When nothing can
    be restored, the window says why and offers Close. While a restore is
    saving, the window waits for it, also when the page meanwhile shows the
    item restoring or gone. */
function WholeItemWindow({
  line,
  onPage,
  saving,
  onClose,
  onRestore,
  focusAfterClose,
}: {
  line: Line
  onPage: ReadonlyMap<string, DeletedRow>
  saving: boolean
  onClose: () => void
  onRestore: (holder: DeletedRow) => void
  focusAfterClose: () => HTMLElement | null
}) {
  const t = useText('projectSettings')
  const item = lineItem(line)
  // the deleted project the line's item waits for, an item's or a hit's alike
  const waits =
    item.blocked?.reason === 'project_deleted' || item.blocked?.reason === 'parent_deleted'
  const waitsFor = waits ? item.blocked?.item_id : undefined
  const held = waitsFor === undefined ? undefined : onPage.get(waitsFor)
  const read = useLiveView<DeletedRow | null>(
    api.deletedItems.item,
    waitsFor !== undefined && held === undefined ? JSON.stringify({ id: waitsFor }) : null,
  )
  // the item the restore sends first, the project item the line's item
  // waits for or else a hit's own item
  const holder = waits ? (held ?? read.value ?? undefined) : item
  // the read of that project item while the page holds no row of it, which
  // still asks, failed, or answered that the person cannot see it now
  const reading = waitsFor !== undefined && held === undefined
  const asking = reading && read.value === undefined && read.error === undefined
  const failed = reading && read.value === undefined && read.error !== undefined
  const gone = reading && read.value === null
  const name = line.kind === 'hit' ? line.hit.key : itemName(item)
  // the task item a subtask's hit belongs to, by its root
  const root =
    line.kind === 'hit' && item.kind === 'task'
      ? { key: line.hit.root_key ?? item.key, title: line.hit.root_title ?? '' }
      : undefined
  // what the line's item is called in a sentence, a subtask's root, a hit's
  // project item or the item itself
  const itemCalled = root?.key ?? (line.kind === 'hit' ? item.title : name)
  const project = waits ? (holder?.kind === 'project' ? holder.title : undefined) : undefined
  // a task the person cannot read stays behind when its project comes
  // back without giving them Edit on it
  const stays = waits && !restoresWithProject(item)
  const canRestore = holder?.can_restore === true
  const reason = !holder
    ? null
    : (stateText(holder.state) ??
      (holder.blocked ? blockedText(holder.blocked) : null) ??
      (canRestore ? null : refusalText('no_access')))
  // what Restore brings back, in order: the project waited for, the hit's
  // item and the line itself
  const restores = [
    ...(waits ? [project ?? t('theProject')] : []),
    ...(stays ? [] : [...(line.kind === 'hit' ? [itemCalled] : []), name]),
  ]
  /** The sentence of an item deleted before its project, which names it. */
  const before = (who: string) => {
    const key = !holder
      ? 'projectDeletedToo'
      : project !== undefined
        ? 'deletedBeforeNamed'
        : 'deletedBefore'
    return <p>{withNames(t(key, nameSlots), who, project)}</p>
  }
  /** What the window says while it has no project item to send. */
  const holderNote = failed ? (
    <div role="alert" className="flex items-center gap-3 text-sm">
      <span>{t('holderFailed')}</span>
      <Button type="button" size="sm" data-whole-retry onClick={read.retry}>
        {t('tryAgain')}
      </Button>
    </div>
  ) : gone ? (
    <p data-whole-gone className="text-sm">
      {t('holderGone')}
    </p>
  ) : asking ? (
    <p role="status" className="text-sm">
      {t('holderLoading')}
    </p>
  ) : null
  // what the store sends once the project waited for is back, or what
  // stays behind
  const follows = stays
    ? t('staysBehind', { name: itemCalled })
    : t('followsProject', { name: itemCalled })
  return (
    <ModalShell
      icon="rotateCcw"
      title={root ? t('inDeletedTask', { name }) : t('inDeletedProject', { name })}
      width={440}
      onClose={saving ? () => false : onClose}
      onSubmit={() => holder && onRestore(holder)}
      canSubmit={canRestore && !saving}
      submitLabel={saving ? t('restoring') : t('restoreNamed', { name: andList(restores) })}
      focusAfterClose={focusAfterClose}
      footer={
        // Restore stays, disabled, while the project item may still come
        canRestore || saving || asking || failed ? undefined : (
          <>
            <div className="min-w-0 flex-1" />
            <Button type="button" variant="ghost" className="text-text-1" onClick={onClose}>
              {t('close')}
            </Button>
          </>
        )
      }
    >
      {root ? (
        <div
          data-task-first
          className="flex flex-col gap-3 break-words text-base leading-normal text-text-2"
        >
          <p>{withNames(t('deletedWithTask', nameSlots), name, `${root.key} ${root.title}`)}</p>
          <p className="text-sm">{reason ?? t('restoreFamily', { name: root.key })}</p>
        </div>
      ) : (
        <div
          data-project-first
          className="flex flex-col gap-3 break-words text-base leading-normal text-text-2"
        >
          {line.kind === 'hit' && (
            <p>{withNames(t('deletedWithProject', nameSlots), name, item.title)}</p>
          )}
          {waits && before(line.kind === 'hit' ? item.title : name)}
          {waits && holderNote}
          {holder && (
            <p className="text-sm">
              {reason ??
                `${comesBack(holder, t)}${waits && (line.kind === 'hit' || stays) ? follows : ''}`}
            </p>
          )}
        </div>
      )}
    </ModalShell>
  )
}

/** The Delete now window, where an organization admin deletes one item for
    good. A project item's window reads how many items deleted from the
    project earlier go with it (deletedItems.purgeSummary) while it shows,
    and keeps Delete for good off until the count or its failure, which
    says it could not count. A task item takes nothing along. */
function PurgeWindow({
  row,
  saving,
  onClose,
  onPurge,
  focusAfterClose,
}: {
  row: DeletedRow
  saving: boolean
  onClose: () => void
  onPurge: () => void
  focusAfterClose: () => HTMLElement | null
}) {
  const t = useText('projectSettings')
  const count = useLiveView<PurgeSummary | null>(
    api.deletedItems.purgeSummary,
    row.kind === 'project' ? JSON.stringify({ id: row.id }) : null,
  )
  const { subtasks, sub_projects: subs, tasks } = row.counts
  const name = nameSlots.name
  let sentence: string
  if (row.kind === 'task')
    sentence = subtasks
      ? t('purgeSubtasks', { name, subtasks: plural(subtasks, 'subtask') })
      : t('purgeTask', { name })
  else if (subs && tasks)
    sentence = t('purgeChildrenAndTasks', {
      name,
      children: plural(subs, 'sub-project'),
      tasks: plural(tasks, 'task'),
    })
  else if (tasks) sentence = t('purgeTasks', { name, tasks: plural(tasks, 'task') })
  else if (subs) sentence = t('purgeChildren', { name, children: plural(subs, 'sub-project') })
  else sentence = t('purgeProject', { name })
  const along =
    row.kind === 'task'
      ? { text: '', ready: true }
      : alongText(count.error !== undefined ? 'failed' : count.value)
  return (
    <ModalShell
      icon="warning"
      title={t('confirmPurge', { name: itemName(row) })}
      width={440}
      danger
      onClose={saving ? () => false : onClose}
      onSubmit={onPurge}
      canSubmit={!saving && along.ready}
      submitLabel={saving ? t('deleting') : t('purge')}
      focusAfterClose={focusAfterClose}
    >
      <p data-purge className="break-words text-base leading-normal text-text-2">
        {withNames(sentence, row.kind === 'task' ? `${row.key} ${row.title}` : row.title)}
        <span data-purge-along>{along.text}</span> {t('purgeWarning')}
      </p>
    </ModalShell>
  )
}
