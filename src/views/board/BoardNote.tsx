/* What the Board says in place of its columns or its phone sections when it
   cannot show a selection's tasks (useBoardView): the narrowing message of
   a selection past the Board's limits,
   a Board that is not available or did not load, a text filter past its
   limit, a wait too large to show tasks during and a top-level project
   without sub-projects. Each is an empty state (components/ViewNote.tsx,
   or components/qivo EmptyState for the desktop's note of a project
   without sub-projects), where focus goes once a task window closes
   over it (lib/taskFocus.ts). The filter row stays usable beside every
   one. */

import type { FocusEventHandler, ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { LIMITS } from '../../../convex/lib/limits'
import { EmptyState } from '../../components/qivo'
import { ViewNote } from '../../components/ViewNote'
import { useCurrentLocale, useText } from '../../i18n/text'
import { limitSentence } from '../../lib/fieldLimits'
import { byNameOrder } from '../../lib/pagedList'
import { P, type ScopeInfo } from '../../store/planner'
import type { BoardVariant } from './boardArgs'
import type { BoardView } from './useBoardView'

type Actions = Record<string, (...args: unknown[]) => void>

/** What the Board says for `view`'s state, or null when it shows tasks. */
export function BoardNote({
  view,
  info,
  actions,
  variant,
}: {
  view: BoardView
  info: ScopeInfo
  actions: Actions
  variant: BoardVariant
}) {
  const t = useText('board')
  const locale = useCurrentLocale()
  const phone = variant === 'phone'
  // a project's Board, by the way each face opens one
  const open = (id: string) => (phone ? actions.openProject(id) : actions.setScope(id))
  /** The ways to narrow a selection past the Board's limits. */
  const narrowing = () => {
    if (info.mine)
      return {
        hint: phone ? t('narrowMinePhone') : t('narrowMine'),
      }
    if (info.isMeta) {
      // the answer's sub-projects the project cache names, in the sidebar's
      // order, as the Roadmap's and Team sync's notes list them
      return {
        hint: t('narrowProject'),
        projects: view.groups.flatMap((g) => (g.proj ? [g.proj] : [])).sort(byNameOrder),
      }
    }
    return { hint: t('narrow') }
  }
  switch (view.state) {
    case 'over_ceiling': {
      const { hint, projects } = narrowing()
      return (
        <ViewNote
          hooks="board"
          phone={phone}
          icon="filter"
          title={limitSentence(LIMITS.boardTasks)}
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
          hooks="board"
          phone={phone}
          icon="filter"
          title={t('overBudget')}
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
          hooks="board"
          phone={phone}
          icon="eyeOff"
          title={t('unavailable')}
          hint={
            view.answer?.state === 'unavailable' && view.answer.message
              ? locale !== 'en' && view.answer.reason === 'access_unchecked'
                ? t('accessUnchecked')
                : view.answer.message
              : t('chooseAnother')
          }
        />
      )
    case 'error':
      return (
        <ViewNote
          hooks="board"
          phone={phone}
          icon="alert"
          title={t('loadFailed')}
          hint={t('retryHint')}
          action={{ label: t('tryAgain'), onClick: view.retry }}
        />
      )
    case 'search_limit':
      return (
        <ViewNote
          hooks="board"
          phone={phone}
          icon="search"
          title={limitSentence(LIMITS.search)}
          hint={t('shortenFilter')}
        />
      )
    case 'loading':
    case 'refreshing':
      if (view.shows) return null
      return (
        <ViewNote
          hooks="board"
          phone={phone}
          icon="board"
          title={t('loadingTasks')}
          hint={t('checkingTasks')}
        />
      )
    default:
      return null
  }
}

/** What the Board says in place of its columns or its phone sections for a
    top-level project without sub-projects (useBoardView.ts
    holdsNoSubProject), with New
    sub-project for whoever manages the project. */
export function NoSubProjectsNote({
  info,
  actions,
  variant,
}: {
  info: ScopeInfo
  actions: Actions
  variant: BoardVariant
}) {
  const t = useText('board')
  const label = P.canManageOwnProjectAccess(info.id) ? t('newSubproject') : undefined
  const onAction = () => actions.newProject({ parent: info.id })
  if (variant === 'phone')
    return (
      <ViewNote
        hooks="board"
        phone
        icon="layers"
        title={t('noSubprojects')}
        hint={t('tasksInSubprojects')}
        action={label ? { label, onClick: onAction } : undefined}
      />
    )
  return (
    <EmptyState
      icon="layers"
      title={t('noSubprojects')}
      hint={t('tasksInSubprojects')}
      actionLabel={label}
      onAction={onAction}
    />
  )
}

/** The note a Board shows above its tasks while its row source did not
    bring some of the tasks the answer names (state incomplete). The whole
    answer brings each task's row, so today no Board shows it; a source that
    brings rows in batches would (views/board/useBoardView.ts). Try again
    asks only for the Board's answer, and the note says so rather than
    promise the tasks. */
export function IncompleteNote({ onRetry }: { onRetry: () => void }) {
  const t = useText('board')
  return (
    <div
      data-board-incomplete
      className="board-empty-note flex flex-col items-center gap-1.5 px-4 py-[26px] text-center"
    >
      <span className="text-base text-text-3">{t('incomplete')}</span>
      <span className="text-sm text-text-3">{t('reloadHint')}</span>
      <Button type="button" onClick={onRetry}>
        {t('tryAgain')}
      </Button>
    </div>
  )
}

/** A Board's own root, which names its state for drives, tests and the
    benchmark (data-board-state) and is busy while it waits for an answer.
    The pane inside carries the mount scheduler's marks. */
export function BoardFrame({
  view,
  grow,
  focus,
  children,
}: {
  view: BoardView
  grow: boolean
  focus?: { onFocus: FocusEventHandler; onBlur: FocusEventHandler }
  children: ReactNode
}) {
  return (
    <div
      {...focus}
      data-board-root
      data-board-state={view.state}
      aria-busy={view.busy || undefined}
      className={`flex min-h-0 flex-col ${grow ? 'flex-1 overflow-hidden' : ''}`}
    >
      {children}
    </div>
  )
}
