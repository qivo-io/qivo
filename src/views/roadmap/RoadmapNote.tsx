/* What the Roadmap says in place of its rows when it cannot show a
   selection's tasks (useRoadmapView): the narrowing message of a
   selection past the Roadmap's limits, a Roadmap
   that is not available or did not load, a text filter past its limit, a
   wait, and a row source that did not bring a task. Each is an empty state
   (components/ViewNote.tsx). The Roadmap keeps its toolbar beside every
   one, and its timeline frame in a project, a sub-project and My view, and
   none names a shorter window as a way to narrow. The window bounds only
   Done tasks, since unfinished work shows whatever its dates; the line
   about the milestone flags may offer it (roadmapMilestones.ts
   markerLine), as the window bounds their range read. None shows part of
   a Roadmap. DoneHiddenNote is the one note beside rows the answer
   brings: it shows where Hide Done in Roadmap hides every one of them. */

import type { ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { useCurrentLocale, useText } from '@/i18n/text'
import { LIMITS } from '../../../convex/lib/limits'
import { ViewNote } from '../../components/ViewNote'
import { limitSentence } from '../../lib/fieldLimits'
import { byNameOrder } from '../../lib/pagedList'
import type { ScopeInfo } from '../../store/planner'
import type { RoadmapView } from './useRoadmapView'

type Actions = Record<string, (...args: unknown[]) => void>

/** What the Roadmap says for `view`'s state, or null when it shows tasks. */
export function RoadmapNote({
  view,
  info,
  actions,
  phone,
  priorityPath,
}: {
  view: RoadmapView
  info: ScopeInfo
  actions: Actions
  phone: boolean
  priorityPath: string
}): ReactNode {
  const t = useText('roadmap')
  const locale = useCurrentLocale()
  const open = (id: string) => actions.setScope(id)
  const narrowing = () => {
    if (info.mine)
      return {
        hint: t(phone ? 'narrowPhone' : 'narrowDesktop', { priority: priorityPath }),
      }
    if (info.isMeta) {
      // the answer's sub-projects the project cache names, in the sidebar's
      // order, as the Board's and Team sync's notes list them
      return {
        hint: t('chooseSubproject'),
        projects: view.groups.flatMap((g) => (g.proj ? [g.proj] : [])).sort(byNameOrder),
      }
    }
    return { hint: t('narrowFilters') }
  }

  switch (view.state) {
    case 'over_ceiling': {
      const { hint, projects } = narrowing()
      return (
        <ViewNote
          hooks="roadmap"
          phone={phone}
          icon="filter"
          title={limitSentence(LIMITS.roadmapTasks)}
          hint={hint}
          projects={projects}
          onProject={open}
        />
      )
    }
    case 'over_budget': {
      // one sub-project offers nothing smaller to choose, so Search finds
      // its tasks instead
      const sub = !info.mine && !info.isMeta
      const { hint, projects } = narrowing()
      return (
        <ViewNote
          hooks="roadmap"
          phone={phone}
          icon="filter"
          title={t('selectionLimit')}
          hint={sub ? t('narrowOrSearch') : hint}
          projects={projects}
          onProject={open}
          action={
            sub
              ? { label: t('searchSubproject'), onClick: () => actions.openPalette(info.id) }
              : undefined
          }
        />
      )
    }
    case 'unavailable':
      return (
        <ViewNote
          hooks="roadmap"
          phone={phone}
          icon="eyeOff"
          title={t('unavailable')}
          hint={
            view.answer?.state === 'unavailable' && view.answer.message
              ? view.answer.reason === 'access_unchecked' && locale !== 'en'
                ? t('accessUnchecked')
                : view.answer.message
              : t('chooseOtherProject')
          }
        />
      )
    case 'error':
      return (
        <ViewNote
          hooks="roadmap"
          phone={phone}
          icon="alert"
          title={t('loadFailed')}
          hint={t('tryAgainHint')}
          action={{ label: t('tryAgain'), onClick: view.retry }}
        />
      )
    case 'search_limit':
      return (
        <ViewNote
          hooks="roadmap"
          phone={phone}
          icon="search"
          title={limitSentence(LIMITS.search)}
          hint={t('textLimit')}
        />
      )
    case 'incomplete':
      return (
        <ViewNote
          hooks="roadmap"
          phone={phone}
          icon="alert"
          title={t('incomplete')}
          hint={t('incompleteHint')}
          action={{ label: t('tryAgain'), onClick: view.retry }}
        />
      )
    case 'loading':
      return (
        <ViewNote
          hooks="roadmap"
          phone={phone}
          icon="timeline"
          title={t('loadingTasks')}
          hint={t('checkingTasks')}
        />
      )
    default:
      return null
  }
}

/** What the Roadmap says under its headings where Hide Done in Roadmap
    hides every task its answer brings, with Clear filters where a filter
    is on (`filtered`). It is as compact as the note for no matches, so the
    phone's landscape timeline shows it whole. */
export function DoneHiddenNote({
  filtered,
  onClear,
  showDone,
}: {
  filtered: boolean
  onClear: () => void
  showDone: string
}) {
  const t = useText('roadmap')
  return (
    <div
      data-empty-state
      className="animate-in fade-in slide-in-from-bottom-1 flex flex-1 flex-col items-center gap-2 px-4 py-[26px] text-center"
    >
      <span data-empty-state-title className="text-base font-semibold text-text-2">
        {t('doneHidden')}
      </span>
      <span className="max-w-[440px] text-sm text-text-3">
        {t(filtered ? 'filteredHidden' : 'allHidden', { action: showDone })}
      </span>
      {filtered && (
        <Button type="button" onClick={onClear}>
          {t('clearFilters')}
        </Button>
      )}
    </div>
  )
}
