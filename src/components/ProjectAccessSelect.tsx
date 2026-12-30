import { useId, useLayoutEffect, useRef, useState } from 'react'
import { Checkbox } from '@/components/ui/checkbox'
import { NativeSelect } from '@/components/ui/native-select'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { ORG_ROLE_LABELS } from '@/lib/orgRoles'
import { LIMITS } from '../../convex/lib/limits'
import { useText } from '../i18n/text'
import { ACCESS_CAPS } from '../lib/accessCaps'
import { restoreFocus } from '../lib/focusVisibility'
import { listEnd, usePagedList, useSettledSearch } from '../lib/pagedList'
import { usePickerPlacement } from '../lib/usePickerPlacement'
import {
  type AccessChoices,
  type AccessLevel,
  P,
  type ProjectRecipientRefusal,
  type TeamAccessLevel,
} from '../store/planner'
import { FieldTrigger } from './FieldTrigger'
import { ChoiceEnd, PickerList, PickerSearch } from './pickerParts'
import { ACCESS_WORDS, escapeClearsFirst } from './pickerWords'
import { Avatar } from './qivo'
import { usePeople } from './usePeople'

/** A choice of the New project dialog's Project access. */
type Choice = Extract<AccessChoices, { state: 'ready' }>['rows'][number]
type PersonChoice = Extract<Choice, { type: 'user' }>
type GrantLevel = 'user' | 'viewer'

/** Who the choices are read for: the organization of the new project and
    the lead the dialog has chosen, whom the server leaves out. */
type AccessOn = { org_id: string; lead_id: string }

export type PickedPerson = Pick<PersonChoice, 'name' | 'invitation_revision'> & {
  levels: readonly GrantLevel[]
}

type KeptNames = {
  teams: ReadonlyMap<string, string>
  people: ReadonlyMap<string, PickedPerson>
}

/* The levels the creator may be given, an organization admin's or a
   standard user's, as only they may create a project. */
const CREATOR_LEVELS: readonly GrantLevel[] = ['user', 'viewer']

const MAX_LIST_HEIGHT = 420

/** The draft's checked teams and people, by id, in the order they were
    checked. */
const checkedOf = (
  teamAccess: Record<string, TeamAccessLevel>,
  access: Record<string, AccessLevel>,
) => ({ teams: Object.keys(teamAccess), people: Object.keys(access) })

/**
 * The New project dialog's Project access: a button naming the checked
 * teams and people that opens the server's choices
 * (projectSettings.candidates without a project, P.accessChoices), teams
 * first and then people, 25 at a time in the server's name order with its
 * search and Load more, read once a batch only while the popover is open.
 * The browser filters, sorts and counts nothing, so organization admins are
 * offered as the server offers them, and the server leaves out the chosen
 * lead. Creation keeps its selection in the draft (`teamAccess` and
 * `access`); opening, searching and closing the picker never changes it,
 * and each checkbox applies at once. A checked choice keeps its name and
 * roles, apart for teams and people since their ids can be equal, so
 * it stays checked and named outside the loaded rows. While the search is
 * empty, Selected lists the choices checked when the popover opened or the
 * search last changed, before the server's rows. `you` (the signed-in
 * user's id) marks that user's row "(you)" and names them `youName` in the
 * closed field once they are selected: "Aisha Rahman (you)" alone, "You,
 * 1 team" beside others.
 */
export function ProjectAccessSelect({
  on,
  teamAccess,
  access,
  people,
  changedRecipient,
  onReselect,
  you,
  youName,
  onTeamChange,
  onUserChange,
}: {
  on: AccessOn
  teamAccess: Record<string, TeamAccessLevel>
  access: Record<string, AccessLevel>
  people: KeptNames['people']
  changedRecipient?: ProjectRecipientRefusal
  onReselect?: (id: string) => void
  you: string
  youName: string
  onTeamChange: (id: string, level: TeamAccessLevel | null) => void
  onUserChange: (id: string, level: AccessLevel | null, picked?: PickedPerson) => void
}) {
  const t = useText('projects')
  const [open, setOpen] = useState(false)
  const placement = usePickerPlacement(open, 12, MAX_LIST_HEIGHT)
  const [search, setSearch] = useState('')
  const [teams, setTeams] = useState<KeptNames['teams']>(new Map())
  // the Selected group's members, taken as the popover opens and as the
  // search changes, so a check never moves the rows under the pointer
  const [members, setMembers] = useState(() => checkedOf(teamAccess, access))
  const teamIds = Object.keys(teamAccess)
  const userIds = Object.keys(access)
  const selectionCount = teamIds.length + userIds.length
  const nameOf = (kind: 'team' | 'user', id: string) =>
    kind === 'team' ? teams.get(id) : id === you ? youName : people.get(id)?.name
  const countOf = (teams: number, users: number) => {
    if (!teams) return t('userCount', { count: users })
    if (!users) return t('teamCount', { count: teams })
    return t('selectionCounts', {
      teams: t('teamCount', { count: teams }),
      users: t('userCount', { count: users }),
    })
  }
  const summary =
    you && access[you]
      ? selectionCount === 1
        ? t('yourName', { name: youName })
        : t('youAndSelection', { selection: countOf(teamIds.length, userIds.length - 1) })
      : selectionCount === 0
        ? t('selectAccess')
        : selectionCount === 1
          ? ((teamIds[0] ? nameOf('team', teamIds[0]) : nameOf('user', userIds[0])) ??
            t('oneSelected'))
          : countOf(teamIds.length, userIds.length)
  const changeSearch = (text: string) => {
    setSearch(text)
    setMembers(checkedOf(teamAccess, access))
  }
  const checkTeam = (id: string, name: string, on: boolean) => {
    if (on) setTeams((was) => new Map(was).set(id, name))
    onTeamChange(id, on ? 'user' : null)
  }
  const checkPerson = (id: string, person: PickedPerson, on: boolean, fresh: boolean) => {
    if (!on) return onUserChange(id, null)
    if (fresh) onReselect?.(id)
    const level = person.levels.includes('user') && access[id] !== 'viewer' ? 'user' : 'viewer'
    onUserChange(id, level, person)
  }

  return (
    <Popover
      modal
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        // a close leaves the search as it was, which the list shows until
        // it has faded
        if (next) {
          setSearch('')
          setMembers(checkedOf(teamAccess, access))
        }
      }}
    >
      <PopoverTrigger asChild>
        <FieldTrigger
          ref={placement.trigger}
          data-new-project-access
          aria-label={t('projectUsers', { selection: summary })}
          className="w-full"
        >
          <span className={selectionCount ? 'min-w-0 truncate' : 'min-w-0 truncate text-text-2'}>
            {summary}
          </span>
        </FieldTrigger>
      </PopoverTrigger>
      <PopoverContent
        data-new-project-access-popup
        aria-label={t('selectProjectAccess')}
        align="start"
        side={placement.side}
        sideOffset={placement.sideOffset}
        collisionPadding={placement.collisionPadding}
        className="z-[120] flex max-h-[min(420px,var(--popover-available-height))] w-[calc(var(--radix-popover-trigger-width)/var(--app-scale,1))] max-w-[calc(100vw-24px)] flex-col overflow-y-auto overscroll-contain rounded-lg bg-surface-1 p-0 shadow-pop"
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          document.querySelector<HTMLInputElement>('[data-project-access-search]')?.focus()
        }}
        // Radix restores focus; the shared modality rule keeps a pointer
        // dismissal quiet without losing the trigger's place in the Tab order.
        onEscapeKeyDown={(event) => {
          // a typed search takes the Escape first, which its box clears
          // (PickerSearch), and keeps the popup open
          escapeClearsFirst('data-project-access-search')(event)
          if (event.defaultPrevented) return
          // Consume the nested popup's Escape before the create dialog or
          // Settings' page-level Escape handler can receive the same key.
          event.preventDefault()
          event.stopPropagation()
          setOpen(false)
        }}
      >
        <AccessChoiceList
          on={on}
          search={search}
          onSearch={changeSearch}
          teamAccess={teamAccess}
          access={access}
          you={you}
          youName={youName}
          names={{ teams, people }}
          changedRecipient={changedRecipient}
          members={members}
          onTeam={checkTeam}
          onPerson={checkPerson}
          onTeamLevel={(id, level) => onTeamChange(id, level)}
          onPersonLevel={(id, level) => onUserChange(id, level)}
        />
      </PopoverContent>
    </Popover>
  )
}

/* The open Project access: the search, Selected while the search is empty,
   and the server's choices with their end line. It mounts with the
   popover's content, so a closed picker reads nothing, and keeps its rows
   while the content fades. */
function AccessChoiceList({
  on,
  search,
  onSearch,
  teamAccess,
  access,
  you,
  youName,
  names,
  changedRecipient,
  members,
  onTeam,
  onPerson,
  onTeamLevel,
  onPersonLevel,
}: {
  on: AccessOn
  search: string
  onSearch: (text: string) => void
  teamAccess: Record<string, TeamAccessLevel>
  access: Record<string, AccessLevel>
  you: string
  youName: string
  names: KeptNames
  changedRecipient?: ProjectRecipientRefusal
  members: { teams: string[]; people: string[] }
  onTeam: (id: string, name: string, on: boolean) => void
  onPerson: (id: string, person: PickedPerson, on: boolean, fresh: boolean) => void
  onTeamLevel: (id: string, level: TeamAccessLevel) => void
  onPersonLevel: (id: string, level: AccessLevel) => void
}) {
  const t = useText('projects')
  const inputId = useId()
  const { typed, tooLong, settled: query } = useSettledSearch(search, LIMITS.search)
  const list = usePagedList({
    key: `${on.org_id}|${on.lead_id}|${query}`,
    source: {
      kind: 'once',
      read: (at) => P.accessChoices({ org_id: on.org_id, lead_id: on.lead_id }, query, at.after),
    },
    batch: (answer: AccessChoices) => (answer.state === 'ready' ? answer : null),
    id: (choice: Choice) => `${choice.type}:${choice.id}`,
    most: ACCESS_CAPS.choices,
  })
  const end = listEnd(list, query !== '')
  const teamRows = list.rows.filter((r) => r.type === 'team')
  const people = list.rows.filter((r): r is PersonChoice => r.type === 'user')
  // the people the list shows, chosen ones first, named while it is open
  usePeople(
    [...members.people, ...people.map((row) => row.id)].map((id) => ({ org: on.org_id, id })),
  )
  const ended = end === 'end'
  const noTeams = list.rows.length > 0 && teamRows.length === 0 && (people.length > 0 || ended)
  const noPeople = list.rows.length > 0 && people.length === 0 && ended
  // Load more keeps focus while it reads; then focus moves to the first new
  // row's checkbox, else the search box
  const from = useRef<number | null>(null)
  useLayoutEffect(() => {
    if (from.current === null || list.phase === 'more') return
    const at = from.current
    from.current = null
    const active = document.activeElement
    const onMore =
      !active ||
      active === document.body ||
      !active.isConnected ||
      active.matches('[data-new-project-access-more]')
    if (!onMore) return
    const row = list.rows[at]
    const box = row
      ? document.querySelector<HTMLElement>(
          `[data-project-access-${row.type === 'team' ? 'team' : 'user'}-option="${row.id}"]`,
        )
      : null
    restoreFocus(box ?? document.querySelector<HTMLElement>('[data-project-access-search]'))
  })
  const more = () => {
    if (list.phase === 'more') return
    from.current = list.rows.length
    list.more()
  }
  const selected = typed === '' && members.teams.length + members.people.length > 0
  // a row's checkbox carries `hook` and its role select `roleHook`, valued
  // team:<id> or user:<id> in Selected, as a team's id can equal a
  // person's, and the id alone in the server's rows, whose attributes
  // already tell teams from people
  const teamRow = (id: string, name: string, hook: Record<string, string>, roleHook: string) => {
    const level = teamAccess[id]
    const box = `${inputId}-${hook['data-project-access-selected-option'] ? 'selected-' : ''}team-${id}`
    return (
      <div key={`team:${id}`} className="flex items-center gap-2 rounded-md px-2 hover:bg-hover">
        <label htmlFor={box} className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 py-2">
          <Checkbox
            id={box}
            {...hook}
            aria-label={t('teamName', { name })}
            checked={!!level}
            onCheckedChange={(checked) => onTeam(id, name, checked === true)}
          />
          <span className="min-w-0 truncate text-sm">{name}</span>
        </label>
        {level && (
          <NativeSelect
            {...{ [roleHook]: hook['data-project-access-selected-option'] ?? id }}
            aria-label={t('projectRole', { name })}
            value={level}
            onChange={(event) => onTeamLevel(id, event.target.value as TeamAccessLevel)}
            className="h-control-sm min-w-24 max-w-[50%] shrink-0 bg-surface-1 text-sm"
          >
            <option value="user">{t('user')}</option>
            <option value="viewer">{t('viewer')}</option>
          </NativeSelect>
        )}
      </div>
    )
  }
  const personRow = (
    person: PickedPerson & { id: string; mark?: string },
    hook: Record<string, string>,
    roleHook: string,
  ) => {
    const { id, name, levels, invitation_revision } = person
    const changed = id === changedRecipient?.id
    const fresh = !!hook['data-project-access-user-option']
    const warning = changedRecipient?.unavailable
      ? changedRecipient.recipientChanged
        ? 'changedUnavailable'
        : 'unavailableRole'
      : 'changedRecipient'
    const label = id === you ? t('yourName', { name }) : name
    const level = changed && fresh ? undefined : access[id]
    const viewerOnly = !levels.includes('user')
    const box = `${inputId}-${hook['data-project-access-selected-option'] ? 'selected-' : ''}user-${id}`
    return (
      <div key={`user:${id}`} className="flex items-center gap-2 rounded-md px-2 hover:bg-hover">
        <label htmlFor={box} className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 py-2">
          <Checkbox
            id={box}
            {...hook}
            aria-label={changed && !fresh ? t(`${warning}Label`, { name: label }) : label}
            checked={!!level}
            onCheckedChange={(checked) =>
              onPerson(id, { name, levels, invitation_revision }, checked === true, fresh)
            }
          />
          <Avatar id={id} size={28} />
          <span className="min-w-0 text-sm">
            <span className="block truncate">
              {name}
              {id === you && <span className="text-text-2"> {t('youMark')}</span>}
            </span>
            {changed && !fresh && <span className="block text-xs text-danger">{t(warning)}</span>}
          </span>
          {person.mark && <span className="ml-auto text-xs text-text-2">{person.mark}</span>}
        </label>
        {level && (
          <NativeSelect
            {...{ [roleHook]: hook['data-project-access-selected-option'] ?? id }}
            aria-label={t('projectRole', { name })}
            value={level}
            disabled={viewerOnly || changed}
            title={viewerOnly ? t('viewerOnly') : undefined}
            onChange={(event) => onPersonLevel(id, event.target.value as AccessLevel)}
            className="h-control-sm min-w-24 max-w-[50%] shrink-0 bg-surface-1 text-sm"
          >
            {!viewerOnly && <option value="user">{t('user')}</option>}
            <option value="viewer">{t('viewer')}</option>
          </NativeSelect>
        )}
      </div>
    )
  }
  const legend = (text: string) => (
    <legend className="w-full px-2 pt-2 pb-1 text-xs font-semibold text-text-2">{text}</legend>
  )
  const markOf = (row: PersonChoice) =>
    row.kind === 'agent'
      ? t('agent')
      : row.org_role === 'viewer'
        ? ORG_ROLE_LABELS.viewer
        : undefined
  return (
    <>
      <div className="shrink-0 border-b border-border p-2">
        <PickerSearch
          text={search}
          onText={onSearch}
          label={t('searchTeamsAndUsers')}
          placeholder={t('searchAccessPlaceholder')}
          probe="data-project-access-search"
        />
      </div>
      <PickerList className="overflow-y-auto p-1">
        {selected && (
          <fieldset
            className="mb-1 min-w-0 border-0 border-b border-solid border-b-border p-0 pb-1"
            data-project-access-selected
          >
            {legend(t('selected'))}
            {members.teams.map((id) =>
              teamRow(
                id,
                names.teams.get(id) ?? t('team'),
                { 'data-project-access-selected-option': `team:${id}` },
                'data-project-access-selected-role',
              ),
            )}
            {members.people.map((id) =>
              personRow(
                {
                  id,
                  name: (id === you ? youName : names.people.get(id)?.name) ?? t('someone'),
                  levels:
                    id === you ? CREATOR_LEVELS : (names.people.get(id)?.levels ?? ['viewer']),
                  invitation_revision: names.people.get(id)?.invitation_revision,
                },
                { 'data-project-access-selected-option': `user:${id}` },
                'data-project-access-selected-role',
              ),
            )}
          </fieldset>
        )}
        {(teamRows.length > 0 || noTeams) && (
          <fieldset className="min-w-0 border-0 p-0" data-project-access-teams>
            {legend(t('teams'))}
            {teamRows.map((row) =>
              teamRow(
                row.id,
                row.name,
                { 'data-project-access-team-option': row.id },
                'data-project-team-role',
              ),
            )}
            {noTeams && (
              <p data-picker-group-none="team" className="px-2 py-2 text-sm text-text-2">
                {query ? t('noTeamsMatch') : t('noTeamsToAdd')}
              </p>
            )}
          </fieldset>
        )}
        {(people.length > 0 || noPeople) && (
          <fieldset
            className="mt-1 min-w-0 border-0 border-t border-solid border-t-border p-0"
            data-project-access-users
          >
            {legend(t('users'))}
            {people.map((row) =>
              personRow(
                { ...row, mark: markOf(row) },
                { 'data-project-access-user-option': row.id },
                'data-project-role',
              ),
            )}
            {noPeople && (
              <p data-picker-group-none="user" className="px-2 py-2 text-sm text-text-2">
                {query ? t('noOneMatches') : t('noOneToAdd')}
              </p>
            )}
          </fieldset>
        )}
        <ChoiceEnd
          end={end}
          tooLong={tooLong}
          list={list}
          words={ACCESS_WORDS}
          menu={false}
          moreHook="data-new-project-access-more"
          onMore={more}
        />
      </PickerList>
    </>
  )
}
