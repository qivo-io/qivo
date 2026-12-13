/* The Teams choice of the Users page's add form: a trigger that names the
   chosen teams and opens the home organization's teams as checkboxes, read
   from the server (teams.picker, P.teamChoices) 25 a batch in name order,
   with its search and Load more, once a batch and only while the popover
   is open. While the search is empty, Selected lists the teams chosen when
   the popover opened or the search last changed, before the server's rows,
   so a team past the loaded batches stays in view and a check never moves
   the rows under the pointer. */
import { type CSSProperties, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { DropdownChevron } from '@/components/ui/select'
import { LIMITS } from '../../../convex/lib/limits'
import { ChoiceEnd, PickerSearch } from '../../components/pickerParts'
import { escapeClearsFirst, TEAM_WORDS } from '../../components/pickerWords'
import { Popover } from '../../components/qivo'
import { TEAM_CAPS } from '../../lib/accessCaps'
import { appScale } from '../../lib/appScale'
import { restoreFocus } from '../../lib/focusVisibility'
import { listEnd, usePagedList, useSettledSearch } from '../../lib/pagedList'
import { P, type ScopeTeamChoice, type ScopeTeamChoices } from '../../store/planner'

/** A chosen team, by id with its name when it was checked. */
export type ChosenTeam = { id: string; name: string }

type SetChosen = (update: (was: readonly ChosenTeam[]) => readonly ChosenTeam[]) => void

const SEARCH = 'data-add-teams-search'

/** The trigger's words: Teams, the one team's name, or a count. */
const teamsLabel = (chosen: readonly ChosenTeam[]) =>
  chosen.length === 0 ? 'Teams' : chosen.length === 1 ? chosen[0].name : `${chosen.length} teams`

/** The trigger's accessible name, which holds its words, so voice control
    finds the button by what it shows. */
function teamsName(chosen: readonly ChosenTeam[]) {
  if (chosen.length === 0) return 'Teams: none chosen'
  const names = chosen.map((t) => t.name).join(', ')
  return chosen.length === 1 ? `Teams: ${names}` : `${chosen.length} teams: ${names}`
}

export function TeamsSelect({
  chosen,
  setChosen,
}: {
  chosen: readonly ChosenTeam[]
  setChosen: SetChosen
}) {
  return (
    <Popover
      width={280}
      label="Choose teams"
      backLayer
      collisionPadding={12}
      onEscapeKeyDown={escapeClearsFirst(SEARCH)}
      button={() => (
        <Button
          type="button"
          data-add-teams={chosen.map((t) => t.id).join(' ')}
          data-field-trigger
          aria-label={teamsName(chosen)}
          className="h-control w-full justify-between gap-2 bg-surface-1 pr-2 pl-2.5 text-sm font-normal text-text-1 has-[>svg]:pr-2"
        >
          <span className={chosen.length > 0 ? 'min-w-0 truncate' : 'min-w-0 truncate text-text-2'}>
            {teamsLabel(chosen)}
          </span>
          <DropdownChevron />
        </Button>
      )}
    >
      {() => <TeamChoiceList chosen={chosen} setChosen={setChosen} />}
    </Popover>
  )
}

/* The height in view. A phone's keyboard shortens it and leaves vh as it
   was, so a share of vh would reach under the keyboard. */
const visibleHeight = () => (window.visualViewport?.height ?? window.innerHeight) / appScale()

function useVisibleHeight() {
  const [height, setHeight] = useState(visibleHeight)
  useEffect(() => {
    const viewport = window.visualViewport
    const update = () => setHeight(visibleHeight())
    window.addEventListener('resize', update)
    viewport?.addEventListener('resize', update)
    return () => {
      window.removeEventListener('resize', update)
      viewport?.removeEventListener('resize', update)
    }
  }, [])
  return height
}

/* The open choice: the search, Selected while the search is empty, and the
   server's teams with their end line. It mounts with the popover's
   content, so a closed choice reads nothing. */
function TeamChoiceList({
  chosen,
  setChosen,
}: {
  chosen: readonly ChosenTeam[]
  setChosen: SetChosen
}) {
  const boxId = useId()
  const visible = useVisibleHeight()
  const [text, setText] = useState('')
  const { typed, tooLong, settled: query } = useSettledSearch(text, LIMITS.search)
  const org = P.homeOrg
  const list = usePagedList<ScopeTeamChoices, ScopeTeamChoice>({
    key: org ? `${org}\n${query}` : null,
    source: {
      kind: 'once',
      read: (at) => P.teamChoices({ org, search: query, cursor: at.after }),
    },
    batch: (answer) => (answer.state === 'ready' ? answer : null),
    id: (row) => row.id,
    most: TEAM_CAPS.teams,
  })
  const end = listEnd(list, query !== '')
  const [members, setMembers] = useState(chosen)

  // Load more keeps focus while it reads; then focus moves to the first new
  // row's checkbox, else the search box
  const from = useRef<number | null>(null)
  useLayoutEffect(() => {
    if (from.current === null || list.phase === 'more') return
    const at = from.current
    from.current = null
    const active = document.activeElement
    if (
      active &&
      active !== document.body &&
      active.isConnected &&
      !active.matches('[data-add-teams-more]')
    )
      return
    const row = list.rows[at]
    restoreFocus(
      (row && document.querySelector<HTMLElement>(`[data-add-team-option="${row.id}"]`)) ||
        document.querySelector<HTMLElement>(`[${SEARCH}]`),
    )
  })
  const more = () => {
    if (list.phase === 'more') return
    from.current = list.rows.length
    list.more()
  }

  const chosenIds = new Set(chosen.map((team) => team.id))
  // a team renamed since it was checked reads the same in both groups and
  // on the button
  const loadedNames = new Map(list.rows.map((team) => [team.id, team.name]))
  const renamed = chosen.some((team) => (loadedNames.get(team.id) ?? team.name) !== team.name)
  useLayoutEffect(() => {
    if (!renamed) return
    const names = new Map(list.rows.map((team) => [team.id, team.name]))
    setChosen((was) => was.map((team) => ({ id: team.id, name: names.get(team.id) ?? team.name })))
  }, [renamed, list.rows, setChosen])
  const check = (team: ChosenTeam, on: boolean) =>
    setChosen((was) =>
      on
        ? was.some((t) => t.id === team.id)
          ? was
          : [...was, team]
        : was.filter((t) => t.id !== team.id),
    )
  const row = (team: ChosenTeam, hook: string, id: string) => (
    <label
      key={id}
      htmlFor={id}
      className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-2 hover:bg-hover"
    >
      <Checkbox
        id={id}
        {...{ [hook]: team.id }}
        checked={chosenIds.has(team.id)}
        onCheckedChange={(on) => check(team, on === true)}
      />
      <span className="min-w-0 truncate text-sm">{team.name}</span>
    </label>
  )
  const selected = typed === '' && members.length > 0
  const legend = (words: string) => (
    <legend className="w-full px-2 pt-2 pb-1 text-xs font-semibold text-text-2">{words}</legend>
  )
  return (
    <div data-add-teams-choices="" className="flex flex-col gap-1">
      <PickerSearch
        text={text}
        onText={(next) => {
          setText(next)
          setMembers(chosen)
        }}
        label="Search teams"
        probe={SEARCH}
      />
      {/* The list takes the room Radix finds free on its side, less the
          search box above it, but never less than a floor. On a side with
          less room than the floor the list overflows, which makes Radix
          move it to the other side, where the room then lets it grow. A
          list shorter than the floor keeps its own height either way. */}
      <div
        style={{ '--list-floor': `${Math.min(132, Math.round(visible / 4))}px` } as CSSProperties}
        className="max-h-[max(var(--list-floor),min(300px,calc(var(--radix-popover-content-available-height)_-_var(--ctl-md)_-_16px)))] overflow-y-auto overscroll-contain"
      >
        {selected && (
          <fieldset
            data-add-teams-selected=""
            className="mb-1 min-w-0 border-0 border-b border-solid border-b-border p-0 pb-1"
          >
            {legend('Selected')}
            {members.map((team) =>
              row(
                { id: team.id, name: loadedNames.get(team.id) ?? team.name },
                'data-add-team-selected',
                `${boxId}-selected-${team.id}`,
              ),
            )}
          </fieldset>
        )}
        {list.rows.length > 0 && (
          <fieldset className="min-w-0 border-0 p-0">
            {selected && legend('Teams')}
            {list.rows.map((team) => row(team, 'data-add-team-option', `${boxId}-${team.id}`))}
          </fieldset>
        )}
        <ChoiceEnd
          end={end}
          tooLong={tooLong}
          list={list}
          words={TEAM_WORDS}
          menu={false}
          moreHook="data-add-teams-more"
          onMore={more}
        />
      </div>
    </div>
  )
}
