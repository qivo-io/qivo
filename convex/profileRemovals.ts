/* Background cleanup after a profile removal. model/cascade.ts removeProfile
 * deletes the profile and ends its access in one transaction. It also
 * clears the profile from project leads, and deletes or clears as many of
 * its keys, tokens, memberships, grants and preferences, its newest
 * activity rows and its open tasks as its budgets allow. It then inserts a profile_removals
 * row and schedules `step`. Each step clears a bounded part of the
 * remaining rows that name the removed id, phase by phase
 * (REMOVAL_PHASES), and schedules the next step until nothing names the
 * id. Then it deletes the row, which also frees the id for profiles.create,
 * unless the organization's API usage names it. Usage rows outlive the
 * profile, so profiles.create keeps refusing the id in that organization
 * for good (model/billingUsage.ts usageNamesProfile).
 *
 * Every step reads each range again from its start, in one pass
 * (model/cascade.ts sweep). Clearing a row moves it out of that range, so
 * no cursor is kept, and a repeated step can neither skip a row nor clear
 * one twice. A step stops when it has
 * cleared REMOVAL_BUDGET.rows rows or about REMOVAL_BUDGET.bytes of
 * documents, but always clears at least one row. The byte budget matters
 * because comment bodies are large. They hold up to TEXT_MAX characters
 * (lib/limits.ts, at most about 60 KB stored). The finish
 * phase checks for late rows and starts again from the first phase if it
 * finds any. A personal agent needs a live owner to be created, so no new
 * one can appear after the access phase drops the owner's retired agents.
 *
 * Convex drops the calls a failed mutation scheduled, so a step that fails
 * leaves the row at its last committed phase. `recover` runs every minute
 * (crons.ts) and restarts a row whose last step committed more than
 * STALLED_MS ago and that has no step waiting or running. The job is keyed
 * by profile id, not organization, so it also finishes after deleteOrgDeep
 * removed the organization. */

import { makeFunctionReference } from 'convex/server'
import { v } from 'convex/values'
import type { Doc } from './_generated/dataModel'
import { internalMutation, type MutationCtx } from './_generated/server'
import { byId } from './lib/db'
import { REMOVAL_PHASES, type RemovalPhase } from './lib/enums'
import {
  accessRowsRemain,
  budgetSpent,
  clearHolder,
  deleteAccessRows,
  heldTasks,
  pendingRemoval,
  REMOVAL_BUDGET,
  type RemovalBudget,
  removePersonalAgents,
  sweep,
  TASK_HOLDERS,
} from './model/cascade'
import { estimateDocumentBytes } from './model/demoMetrics'
import { itemEdits, recipientItems, stateRows } from './model/inboxItems'
import { ownerRows } from './model/overviewCounts'
import { countingOrgOf } from './model/teamCounts'
import { revokeConnectionTokens } from './oauthConnectionEnd'

/** A row whose last step committed longer ago than this is restarted. */
export const STALLED_MS = 60_000

const RECOVER_BATCH = 32
/* The most stalled rows one recovery looks at, oldest progress first. Rows
 * whose step still waits are skipped without counting toward RECOVER_BATCH,
 * so waiting rows hide a failed one only while RECOVER_SCAN or more of them
 * are older. Such a backlog only delays its restart, because each waiting
 * step that runs moves its row's progress_at past the failed row's. */
const RECOVER_SCAN = 512

const stepRef = makeFunctionReference<'mutation', { profile_id: string }, null>(
  'profileRemovals:step',
)

/** One index range whose rows still name the removed profile. */
type Edge = {
  /** Clears rows until the range is empty (true) or the budget is spent. */
  sweep: (
    ctx: MutationCtx,
    profileId: string,
    budget: RemovalBudget,
    now: string,
  ) => Promise<boolean>
  /** Whether any row is left in the range. */
  remains: (ctx: MutationCtx, profileId: string) => Promise<boolean>
}

/** An Edge over `range`, a new query for each read, whose rows `clear`
 * patches or deletes. */
function edge<Row>(a: {
  range: (
    ctx: MutationCtx,
    profileId: string,
  ) => { [Symbol.asyncIterator](): AsyncIterator<Row>; first(): Promise<Row | null> }
  clear: (ctx: MutationCtx, row: Row, now: string) => Promise<void>
}): Edge {
  return {
    sweep: (ctx, profileId, budget, now) =>
      sweep(budget, a.range(ctx, profileId), (row) => a.clear(ctx, row, now)),
    remains: async (ctx, profileId) => (await a.range(ctx, profileId).first()) !== null,
  }
}

/** The OAuth connections of `profileId`, as a new query for each read. */
const connectionsOf = (ctx: MutationCtx, profileId: string) =>
  ctx.db.query('oauth_connections').withIndex('by_profile', (q) => q.eq('profile_id', profileId))

/* A connection is deleted after its replay hashes, which grow by one row per
 * refresh. removeProfile revoked only the newest REVOKE_AT_ONCE connections,
 * so older ones are deleted here unrevoked. That is safe because consent
 * (oauthConnections.ensure), token issuance and refresh (claimIssuance) and
 * every token use (oauthAccess.lookupAccess) refuse once the profile row is
 * gone.
 * registerCode does not look at the profile, but a code it records only
 * becomes a token through claimIssuance. */
const oauthEdge: Edge = {
  sweep: async (ctx, profileId, budget) => {
    if (budgetSpent(budget)) return false
    for await (const connection of connectionsOf(ctx, profileId)) {
      const uses = ctx.db
        .query('oauth_credential_uses')
        .withIndex('by_connection', (q) => q.eq('connection_id', connection.id))
      if (!(await sweep(budget, uses, (use) => ctx.db.delete(use._id)))) return false
      budget.rows -= await revokeConnectionTokens(ctx, connection)
      await ctx.db.delete(connection._id)
      budget.rows -= 1
      budget.bytes -= estimateDocumentBytes(connection)
      if (budgetSpent(budget)) return false
    }
    return true
  },
  remains: async (ctx, profileId) => (await connectionsOf(ctx, profileId).first()) !== null,
}

const sentMessagesOf = (ctx: MutationCtx, profileId: string) =>
  ctx.db.query('messages').withIndex('by_actor', (q) => q.eq('actor_id', profileId))

/* The ranges each phase clears, in order. The SET NULLs keep their rows;
 * the access rows, inbox, subscriptions and connections are deleted. The
 * inbox goes with its items and build state after the messages
 * (model/inboxItems.ts), so no write to a message still waiting can build
 * an item again. */
const PHASE_EDGES: Record<Exclude<RemovalPhase, 'finish'>, Edge[]> = {
  // the keys, tokens, memberships, grants, preferences and export requests
  // the removal transaction left
  access: [
    {
      // memberships the removal row still counts leave their teams' counts
      sweep: async (ctx, profileId, budget) =>
        deleteAccessRows(ctx, profileId, budget, await countingOrgOf(ctx, profileId)),
      remains: accessRowsRemain,
    },
  ],
  // open tasks the removal transaction left, archived tasks, and any task
  // restored before this step reached it; then the person's Overview count
  // rows, which hold nothing once no task names them
  // (model/overviewCounts.ts)
  tasks: [
    ...TASK_HOLDERS.map((holder) =>
      edge({
        range: (ctx, profileId) => heldTasks(ctx, holder, profileId, false),
        clear: (ctx, task: Doc<'issues'>, now) => clearHolder(ctx, task, holder, now),
      }),
    ),
    edge({
      range: (ctx, profileId) => ownerRows(ctx.db, profileId),
      clear: (ctx, row) => ctx.db.delete(row._id),
    }),
  ],
  // rows older than the newest 500 the removal transaction cleared
  activity: [
    edge({
      range: (ctx, profileId) =>
        ctx.db.query('activity_events').withIndex('by_actor', (q) => q.eq('actor_id', profileId)),
      clear: (ctx, row) => ctx.db.patch(row._id, { actor_id: undefined }),
    }),
  ],
  comments: [
    edge({
      range: (ctx, profileId) =>
        ctx.db.query('comments').withIndex('by_author', (q) => q.eq('author', profileId)),
      clear: (ctx, comment) => ctx.db.patch(comment._id, { author: undefined }),
    }),
    edge({
      range: (ctx, profileId) =>
        ctx.db.query('comments').withIndex('by_edited_by', (q) => q.eq('edited_by', profileId)),
      clear: (ctx, comment) => ctx.db.patch(comment._id, { edited_by: undefined }),
    }),
    // the post logs of the comment posting rate (model/commentLimits.ts)
    edge({
      range: (ctx, profileId) =>
        ctx.db
          .query('comment_rates')
          .withIndex('by_author_issue', (q) => q.eq('author', profileId)),
      clear: (ctx, rate) => ctx.db.delete(rate._id),
    }),
  ],
  sent_messages: [
    {
      sweep: async (ctx, profileId, budget) => {
        const edits = itemEdits(ctx)
        const done = await sweep(budget, sentMessagesOf(ctx, profileId), (message) =>
          edits.patch(message, { actor_id: undefined }),
        )
        await edits.flush()
        return done
      },
      remains: async (ctx, profileId) => (await sentMessagesOf(ctx, profileId).first()) !== null,
    },
  ],
  inbox: [
    edge({
      range: (ctx, profileId) =>
        ctx.db.query('messages').withIndex('by_recipient', (q) => q.eq('recipient_id', profileId)),
      clear: (ctx, message) => ctx.db.delete(message._id),
    }),
    edge({
      range: recipientItems,
      clear: (ctx, item) => ctx.db.delete(item._id),
    }),
    edge({
      range: stateRows,
      clear: (ctx, state) => ctx.db.delete(state._id),
    }),
  ],
  subscriptions: [
    edge({
      range: (ctx, profileId) =>
        ctx.db
          .query('issue_subscriptions')
          .withIndex('by_profile_task_archived', (q) => q.eq('profile_id', profileId)),
      clear: (ctx, subscription) => ctx.db.delete(subscription._id),
    }),
  ],
  attachments: [
    edge({
      range: (ctx, profileId) =>
        ctx.db
          .query('issue_attachments')
          .withIndex('by_uploaded_by', (q) => q.eq('uploaded_by', profileId)),
      clear: (ctx, attachment) => ctx.db.patch(attachment._id, { uploaded_by: undefined }),
    }),
  ],
  agent_keys: [
    edge({
      range: (ctx, profileId) =>
        ctx.db.query('agent_keys').withIndex('by_created_by', (q) => q.eq('created_by', profileId)),
      clear: (ctx, key) => ctx.db.patch(key._id, { created_by: undefined }),
    }),
  ],
  oauth: [oauthEdge],
}

/** The first phase whose ranges still hold a row, or null when none does. */
async function phaseWithRows(
  ctx: MutationCtx,
  profileId: string,
): Promise<Exclude<RemovalPhase, 'finish'> | null> {
  for (const phase of REMOVAL_PHASES) {
    if (phase === 'finish') continue
    for (const e of PHASE_EDGES[phase]) if (await e.remains(ctx, profileId)) return phase
  }
  return null
}

/** One bounded step of a removal. Safe to run twice or after the row is
 * gone. A live profile with the id ends the job with an error log. Only a
 * fixture or demo re-seed creates one (profiles.create refuses a pending
 * id), and the rows left can no longer be told apart from the new
 * profile's. */
export const step = internalMutation({
  args: { profile_id: v.string() },
  handler: async (ctx, { profile_id }): Promise<null> => {
    const job = await pendingRemoval(ctx, profile_id)
    if (job === null) return null
    if ((await byId(ctx, 'profiles', profile_id)) !== null) {
      console.error('Profile removal stopped because a live profile has its id', {
        profile_id,
        phase: job.phase,
      })
      await ctx.db.delete(job._id)
      return null
    }
    // Archived tasks are stamped with the step's own time, so a task
    // restored after the removal never moves back in time.
    const now = new Date().toISOString()
    const budget: RemovalBudget = { ...REMOVAL_BUDGET }
    let phase: RemovalPhase = job.phase
    for (;;) {
      if (phase === 'access' && job.personal_agents_org_id !== undefined) {
        const done = await removePersonalAgents(
          ctx,
          job.personal_agents_org_id,
          profile_id,
          budget,
          now,
        )
        if (!done) break
      }
      if (phase === 'finish') {
        const left = await phaseWithRows(ctx, profile_id)
        if (left === null) {
          await ctx.db.delete(job._id)
          console.info('Profile removal completed', {
            profile_id,
            lag_ms: Math.max(0, Date.now() - Date.parse(job.removed_at)),
          })
          return null
        }
        // A row named the profile after its phase had passed.
        console.warn('Profile removal starts again', { profile_id, phase: left })
        phase = REMOVAL_PHASES[0]
        break
      }
      let done = true
      for (const e of PHASE_EDGES[phase]) {
        if (!(await e.sweep(ctx, profile_id, budget, now))) {
          done = false
          break
        }
      }
      if (!done) break
      phase = REMOVAL_PHASES[REMOVAL_PHASES.indexOf(phase) + 1]
    }
    const scheduled_id = await ctx.scheduler.runAfter(0, stepRef, { profile_id })
    await ctx.db.patch(job._id, { phase, progress_at: now, scheduled_id })
    return null
  },
})

/** Restarts removals whose last step committed more than STALLED_MS ago,
 * for example after a step failed. A row whose next step still waits or
 * runs is left alone, because a second chain would only repeat its work. */
export const recover = internalMutation({
  args: {},
  handler: async (ctx): Promise<null> => {
    const now = Date.now()
    const stalled = await ctx.db
      .query('profile_removals')
      .withIndex('by_progress', (q) =>
        q.lt('progress_at', new Date(now - STALLED_MS).toISOString()),
      )
      .take(RECOVER_SCAN)
    let restarted = 0
    for (const job of stalled) {
      if (restarted === RECOVER_BATCH) break
      const next = job.scheduled_id === undefined ? null : await ctx.db.system.get(job.scheduled_id)
      if (next?.state.kind === 'pending' || next?.state.kind === 'inProgress') continue
      restarted += 1
      const scheduled_id = await ctx.scheduler.runAfter(0, stepRef, { profile_id: job.profile_id })
      await ctx.db.patch(job._id, { progress_at: new Date(now).toISOString(), scheduled_id })
      console.warn('Profile removal resumed', {
        profile_id: job.profile_id,
        phase: job.phase,
        stalled_ms: now - Date.parse(job.progress_at),
      })
    }
    return null
  },
})
