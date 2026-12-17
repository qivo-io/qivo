/* The project chooser: what the main pane shows in place of the Overview,
   the Board or the Roadmap while no project is chosen (App.tsx startup).
   App renders it outside the kept pages, so it is never one of them, and
   keeps the desktop's top bar up over it, so the Inbox tab and the view
   pills stay in reach; a view pill changes the view a pick opens.

   - `checking`: the project cache checks a remembered project or a link
     by id, projectNav.resolve checks a link by number, or startup waits
     for the first project in the sidebar's order.
   - `retry`: the check could not finish, its refusal's sentence or a
     failed read's, with Retry, which checks again. It never shows the
     list or another project.
   - `choose` and `lost`: the shared picker's panel
     (components/ProjectPicker.tsx), every organization's projects from
     the navigation reads, favorites first, one pick and no All projects
     row, under a heading and a line that says where the pick opens; `lost`
     adds App's note of why no project opened. A press opens the row at
     once by the lists' open rule (components/projectNavRows.tsx
     useNavOpen). Once the list answers empty, a project shared later
     appears in the live list for the person to choose.
   - `empty`: once the browse list ended confirmed empty, the panel gives
     way to the empty state, which says the person has no active projects
     and who can give access, with New project where they may create one.
   - `purpose`, App's line for why the chooser shows, as after a Team sync
     person jump ("Choose a project to see Leo's tasks on the Board."),
     takes the place of the line that says where the pick opens, under the
     chooser's own heading, and is announced politely as it comes.

   The page keeps one h1, the top bar's or the phone header's, so the
   chooser's heading is an h2. Its search field takes focus only on a
   desktop where focus is nowhere as it mounts, never on a phone, where the
   keyboard would open over the page. */

import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { api } from '../../convex/_generated/api'
import type { NavPage } from '../../convex/model/projectNavReads'
import { announce } from '../lib/announce'
import { useFocusWhenGone } from '../lib/focusWhenGone'
import { useKeptLiveView } from '../lib/liveView'
import { cn } from '../lib/utils'
import { useViewVisibility } from '../lib/viewVisibility'
import { NoProjects } from './NoProjects'
import { ProjectPickerPanel } from './ProjectPicker'
import { heldText, noNavProjectsHint, useNavOpen } from './projectNavRows'
import { Icon } from './qivo'
import { Button } from './ui/button'

/** What App asks the chooser to show: a check on its way with its line,
    a check that could not finish with its sentence, or the list, with the
    note that says why no project opened, if one does. */
export type ChooserShows =
  | { kind: 'checking'; line: string }
  | { kind: 'retry'; line: string }
  | { kind: 'choose'; note: string | null }

/** The views a pick opens on, as the line names them. */
const VIEW_NAMES: Record<string, string> = {
  overview: 'Overview',
  kanban: 'Board',
  roadmap: 'Roadmap',
}

function firstProjectStatus(page: NavPage | null, error: unknown): ChooserShows {
  if (error !== undefined) return { kind: 'retry', line: "Couldn't load your projects." }
  if (page?.state === 'unavailable') return { kind: 'retry', line: heldText(page, 'page') }
  return {
    kind: 'checking',
    line: page?.state === 'not_ready' ? heldText(page, 'page') : 'Loading projects…',
  }
}

/* Whether focus is nowhere: on the page itself, or on an element that has
   left it. */
const focusIsNowhere = () => {
  const active = document.activeElement
  return !active || active === document.body || !active.isConnected
}

/** Calls `onShown` with true as its content mounts and false as it goes. */
function Shown({ onShown, children }: { onShown: (shown: boolean) => void; children: ReactNode }) {
  useLayoutEffect(() => {
    onShown(true)
    return () => onShown(false)
  }, [onShown])
  return children
}

/**
 * The chooser in the state `shows`, on the rules in the module header.
 * `view` is the view a pick opens on, `onOpen` opens a project the
 * workspace holds, `onRetry` checks again and `onNewProject`
 * opens New project. `purpose`, when given, says why the chooser shows.
 */
export function ProjectChooser({
  shows: requested,
  view,
  mobile,
  onOpen,
  autoOpenFirst,
  onRetry,
  onNewProject,
  purpose = null,
}: {
  shows: ChooserShows
  view: string
  mobile: boolean
  onOpen: (id: string) => void
  autoOpenFirst?: { onManual: () => void }
  onRetry: () => void
  onNewProject: () => void
  purpose?: string | null
}) {
  const open = useNavOpen(onOpen)
  const [pickerEmpty, setEmpty] = useState(false)
  // The sidebar shares this subscription. Retry must refresh it for both
  // readers or the new subscription would receive the same failed result.
  const first = useKeptLiveView<NavPage>(api.projectNav.page, autoOpenFirst ? '{}' : null)
  const { visible } = useViewVisibility()
  const page = first.state === 'failed' ? null : first.value
  const firstEmpty =
    page?.state === 'ok' && !page.rows.length && !page.stopped && page.next === null
  const wasEmpty = useRef(false)
  useLayoutEffect(() => {
    if (!autoOpenFirst || !visible || first.state !== 'ok' || page?.state !== 'ok') return
    if (firstEmpty) {
      wasEmpty.current = true
      return
    }
    const row = page.rows[0]
    if (row && !wasEmpty.current) open(row)
    else autoOpenFirst.onManual()
  })
  const shows = autoOpenFirst && !firstEmpty ? firstProjectStatus(page, first.error) : requested
  const focusView = () =>
    document.querySelector<HTMLElement>(
      '[data-view-switch] button[aria-checked="true"], [data-projects-nav]',
    )
  useFocusWhenGone(
    firstEmpty,
    () => document.querySelector<HTMLElement>('[data-project-chooser-retry]') ?? focusView(),
  )
  useFocusWhenGone(!!autoOpenFirst && shows.kind === 'retry', focusView)
  // the field takes focus only where nothing else holds it, on a desktop
  const [focusField] = useState(() => !mobile && focusIsNowhere())
  // the purpose is said once as it comes, through the page's announcer
  useEffect(() => {
    if (purpose) announce(purpose)
  }, [purpose])
  // the empty state brings its own panel
  const frame = (state: string, children: ReactNode) => (
    <div
      data-project-chooser=""
      data-project-chooser-state={state}
      className={cn(
        'animate-in fade-in flex min-h-0 flex-1 flex-col overflow-hidden',
        mobile ? 'px-4 pb-6' : 'px-5 pb-5',
      )}
    >
      <div
        className={cn(
          'flex min-h-0 w-full flex-1 flex-col',
          state !== 'empty' && 'project-chooser gap-3 p-4',
        )}
      >
        {children}
      </div>
    </div>
  )
  if (shows.kind === 'checking')
    return frame(
      'checking',
      <p role="status" data-project-chooser-line="" className="m-auto text-base text-text-2">
        {shows.line}
      </p>,
    )
  if (shows.kind === 'retry')
    return frame(
      'retry',
      <div className="m-auto flex flex-col items-center gap-3 text-center">
        <p role="status" data-project-chooser-line="" className="text-base text-text-2">
          {shows.line}
        </p>
        <Button
          type="button"
          data-project-chooser-retry=""
          onClick={autoOpenFirst ? first.retry : onRetry}
        >
          <Icon name="rotateCcw" size={16} />
          Retry
        </Button>
      </div>,
    )
  const where = mobile
    ? 'The project you choose opens in its task list.'
    : `The project you choose opens on the ${VIEW_NAMES[view] ?? 'Board'}.`
  const empty = firstEmpty || pickerEmpty
  const noProjects = (
    <NoProjects
      icon="layers"
      title="Nothing to show yet"
      hint={noNavProjectsHint()}
      onNewProject={onNewProject}
    />
  )
  return frame(
    empty ? 'empty' : shows.note === null ? 'choose' : 'lost',
    <>
      <div className="flex flex-col gap-1 px-1">
        {!empty && (
          <>
            <h2 data-project-chooser-title="" className="text-md font-semibold">
              Choose a project
            </h2>
            {purpose ? (
              <p data-project-chooser-purpose="" className="text-base text-text-1">
                {purpose}
              </p>
            ) : (
              <p className="text-base text-text-2">{where}</p>
            )}
          </>
        )}
        <p
          role="status"
          data-project-chooser-note=""
          className={cn('text-base text-text-1', !shows.note && 'sr-only')}
        >
          {shows.note}
        </p>
      </div>
      {firstEmpty ? (
        noProjects
      ) : (
        <ProjectPickerPanel
          pick={null}
          onPick={(pick) => {
            const row = pick?.kind === 'projects' ? pick.projects[0] : undefined
            if (row) open(row)
          }}
          rules={{ many: false, oneOrg: false, all: 'none' }}
          label="Search your projects"
          autoFocus={focusField}
          fill
          whenEmpty={<Shown onShown={setEmpty}>{noProjects}</Shown>}
        />
      )}
    </>,
  )
}
