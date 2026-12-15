/* Backlog visibility affects the server's row limit, so the server and
   the timeline apply it together. Only the app hides Done rows. */
export { isRoadmapTaskVisible } from '../../convex/lib/roadmapVisibility'

export const hidesBacklog = (preferences: { roadmap_hide_backlog?: boolean } | null | undefined) =>
  preferences?.roadmap_hide_backlog !== false

export const BACKLOG_HIDDEN =
  'Backlog tasks are hidden. To show them, turn off Hide Backlog in Roadmap in Settings → Your preferences → Appearance.'

/** Whether task `it`, one without subtasks, has nothing to plan on the
    Roadmap, as it is Done without both dates, which the Roadmap's status
    rule never shows, planned or not (isRoadmapTaskVisible). */
export const doneWithoutDates = (it: {
  status?: string
  start?: number | null
  end?: number | null
}): boolean => it.status === 'done' && (it.start == null || it.end == null)

/** Why Plan on roadmap cannot plan such a task (doneWithoutDates), as its
    button's title and the Roadmap's note say. */
export const DONE_WITHOUT_DATES = 'A Done task without dates has nothing to plan on the Roadmap.'

/** Whether the Roadmap gives Done tasks no row for the account whose
    appearance is `preferences` (Hide Done in Roadmap): on unless the
    account turned it off, also while its appearance has not loaded. */
export const hidesDone = (preferences: { roadmap_hide_done?: boolean } | null | undefined) =>
  preferences?.roadmap_hide_done !== false

/** Hide Done in Roadmap as the Roadmap applies it, for the appearance the
    app's provider holds (lib/appearanceContext.ts): hidesDone once its
    read answered, and also once it failed, and null while it loads. */
export const hideDoneSetting = (appearance: {
  preferences: { roadmap_hide_done?: boolean } | null
  preferencesState: 'loading' | 'ok' | 'failed' | 'retrying'
}): boolean | null =>
  appearance.preferences === null && appearance.preferencesState === 'loading'
    ? null
    : hidesDone(appearance.preferences)

/** The tasks of `tasks` the Roadmap gives a row, in their order, and the
    ones Hide Done in Roadmap hides, while `hide` is on: those `isDone`
    calls Done, as P.isDone does for the bars, so a task with subtasks
    counts once all its subtask work is Done. While it is off every task
    shows, as the same list. */
export function withoutDone<T>(
  tasks: readonly T[],
  hide: boolean,
  isDone: (task: T) => boolean,
): { shown: readonly T[]; hidden: readonly T[] } {
  if (!hide) return { shown: tasks, hidden: [] }
  const shown: T[] = []
  const hidden: T[] = []
  for (const task of tasks) (isDone(task) ? hidden : shown).push(task)
  return { shown, hidden }
}

/** How the Roadmap says to show Done tasks again, as a clause. */
export const TURN_OFF_HIDE_DONE =
  'turn off Hide Done in Roadmap in Settings → Your preferences → Appearance'
