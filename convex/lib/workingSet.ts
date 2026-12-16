/* What a read may say about the tasks around the ones it returns. In the
 * app, a reader is shown its working set (the active tasks of the projects
 * it can see that are not archived). Over REST and MCP, it is shown the
 * tasks whose project it can read, except in the inbox, which shows the
 * working set on every surface. A parent, a link, an inbox row or a group
 * total that a read sends goes through these rules, so no read names or
 * counts a task its reader is not shown. A parent and its subtasks share a
 * sub-project, and a read names one from the other only where they do
 * (lib/liveTasks.ts liveLink), so a reader shown either end is shown the
 * other, and no read says that a task it does not show exists. The app's
 * workspace parts (lib/workspaceParts.ts), its task window
 * (lib/taskWindow.ts), its Board (lib/board.ts) and its Overview
 * (lib/overview.ts), both through lib/viewReads.ts, apply them, and machine
 * outputs reuse them. */

import type { Doc } from '../_generated/dataModel'
import { countsAsSubtask, type LinkEnd, liveLink } from './liveTasks'

/** Whether the reader is shown the task with this id. */
export type Shown = (taskId: string) => boolean

/**
 * Whether a task belongs to a member's working set: the task and its own
 * project are not archived, and the member can see the project (`visible`).
 */
export function inWorkingSet(
  task: Pick<Doc<'issues'>, 'archived_at'>,
  project: Pick<Doc<'projects'>, 'archived_at'> | undefined,
  visible: boolean,
): boolean {
  return (
    visible &&
    project !== undefined &&
    task.archived_at === undefined &&
    project.archived_at === undefined
  )
}

/**
 * A task's parent as a read states it. `parent` is the task the read shows
 * as the parent, or none. Its id goes out only inside the task's own
 * sub-project (lib/liveTasks.ts liveLink).
 */
export function parentLink(
  task: Pick<Doc<'issues'>, 'parent_id' | 'org_id' | 'project_id'>,
  parent: LinkEnd | null | undefined,
): { parent_id?: string } {
  return parent != null && liveLink(parent, task) ? { parent_id: parent.id } : {}
}

/** Whether a read may send a link, which needs the reader shown both ends. */
export function linkShown(
  link: Pick<Doc<'issue_links'>, 'source_id' | 'target_id'>,
  shown: Shown,
): boolean {
  return shown(link.source_id) && shown(link.target_id)
}

/**
 * A group's remaining hours as the app shows them (src/store/planner.ts
 * remainingOf). It is the sum over its unfinished subtasks that the reader
 * is shown, to one decimal, or null when none has hours. A subtask has no
 * subtasks of its own, so each is a leaf. Only the subtasks that make the
 * group one count (lib/liveTasks.ts countsAsSubtask).
 */
export function groupRemainingHours(
  group: Pick<Doc<'issues'>, 'id' | 'org_id' | 'archived_at' | 'project_id'>,
  childrenOf: (taskId: string) => readonly Doc<'issues'>[],
  shown: Shown,
): number | null {
  let sum = 0
  let counted = false
  for (const task of childrenOf(group.id)) {
    if (!countsAsSubtask(group, task) || !shown(task.id)) continue
    if (task.status === 'done' || task.remaining_hours === undefined) continue
    sum += task.remaining_hours
    counted = true
  }
  return counted ? Math.round(sum * 10) / 10 : null
}
