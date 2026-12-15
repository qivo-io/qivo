/* Which tasks the Roadmap shows, one rule for the app's timeline
 * (src/views/Roadmap.tsx, src/views/MobileRoadmap.tsx, through
 * src/lib/roadmapVisibility.ts) and the server's Roadmap read
 * (lib/roadmap.ts readRoadmap). Pure, with no imports, so the app can load
 * it. */

/** Backlog leaves stay off the Roadmap unless requested. A group's own
 * status is dormant. Completed tasks (`done` is true for a leaf in
 * Done or a group whose leaves are all done, as P.isDone answers) remain only
 * while their planned period intersects the inclusive visible window. Active
 * tasks also appear when unplanned or outside it so they can still be
 * scheduled. */
export function isRoadmapTaskVisible(
  task: { status: string; isGroup: boolean; start?: number | null; end?: number | null },
  done: boolean,
  windowStart: number,
  windowEnd: number,
  includeBacklog = false,
): boolean {
  if (!includeBacklog && !task.isGroup && task.status === 'backlog') return false
  if (!done) return true
  return (
    task.start != null && task.end != null && task.start <= windowEnd && task.end >= windowStart
  )
}
