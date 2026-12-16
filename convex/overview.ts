/* My view spans the caller's seats. A project subscription must answer
 * unavailable when its seat goes away, so these reads use authedQuery.
 * The client supplies local dates because Convex caches query results
 * across midnight and has no access to the browser's time zone. */

import { v } from 'convex/values'
import { authedQuery } from './lib/functions'
import { readHealth, readSummary } from './lib/overview'
import { readNeeds, vNeedsFilter } from './lib/overviewNeeds'
import { readWork } from './lib/overviewWork'
import { vClock } from './lib/viewLoads'

const vScope = v.union(
  v.object({ kind: v.literal('project'), org_id: v.string(), project_id: v.string() }),
  v.object({ kind: v.literal('mine') }),
)

export const summary = authedQuery({
  args: { scope: vScope, day: v.string() },
  handler: (ctx, args) => readSummary(ctx, ctx.myProfiles, args),
})

/* The Needs attention list of a project or sub-project's Overview: the
 * first `limit` rows of `kind`, with every kind's count, the people of the
 * scope's open work and the Late tasks by due date, and a top-level
 * project's Sub-projects (lib/overviewNeeds.ts). It reads every task of the
 * scope that is not done, their subtasks and blockers, the owners' loads its
 * verdicts need, and for a top-level project the organization's readiness
 * and each sub-project's count rows, so a change to any of them reruns it. */
export const needs = authedQuery({
  args: {
    scope: v.object({ org_id: v.string(), project_id: v.string() }),
    ...vClock,
    kind: vNeedsFilter,
    limit: v.number(),
  },
  handler: (ctx, args) => readNeeds(ctx, ctx.myProfiles, args),
})

export const work = authedQuery({
  args: { ...vClock, progress: v.number(), review: v.number(), next: v.number() },
  handler: (ctx, args) => readWork(ctx, ctx.myProfiles, args),
})

export const health = authedQuery({
  args: {
    scope: v.object({ kind: v.literal('mine') }),
    ...vClock,
    sort: v.literal('late'),
    dir: v.literal('desc'),
    limit: v.number(),
    open_only: v.literal(true),
  },
  handler: (ctx, args) => readHealth(ctx, ctx.myProfiles, args),
})
