import { components, internal } from '../_generated/api'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { accessOf, loginBanned } from '../lib/access'
import { actorLabel } from '../lib/actors'
import { deletionBegun } from '../lib/billingAccess'
import { byId } from '../lib/db'
import { isDemoDeployment } from '../lib/demo'
import { deploymentOrigin } from '../lib/deployment'
import { asciiEmail } from '../lib/email'
import { inboxGeneration } from '../lib/inbox'
import { mailFrom } from '../lib/mailConfig'
import {
  deliveryPreferences,
  type NotificationCategory,
  type NotificationChange,
} from '../lib/notificationPreferences'
import { issueKey, STATUS_NAMES } from '../lib/taskRefs'
import { stateRows } from './inboxItems'
import { accountRow } from './notificationSessions'

const GRACE_MS = 5 * 60_000
type Batch = Doc<'notification_emails'>
type Receipt = Doc<'notification_email_receipts'>
type Pair = Pick<Receipt, 'recipient_id' | 'issue_id'>
type Event = Batch['events'][number]

function notificationSite() {
  if (isDemoDeployment() || !process.env.LETTERMINT_API_KEY || !mailFrom()) return null
  try {
    return deploymentOrigin()
  } catch {
    return null
  }
}

function receiptFor(ctx: QueryCtx, pair: Pair) {
  return ctx.db
    .query('notification_email_receipts')
    .withIndex('by_recipient_issue', (q) =>
      q.eq('recipient_id', pair.recipient_id).eq('issue_id', pair.issue_id),
    )
    .unique()
}

export async function acknowledgeNotificationEmails(
  ctx: MutationCtx,
  pair: Pair,
  through?: number,
) {
  const receipt = await receiptFor(ctx, pair)
  if (!receipt) return
  if (through === undefined || through >= receipt.latest) await ctx.db.delete(receipt._id)
  else if (receipt.through === undefined || through > receipt.through)
    await ctx.db.patch(receipt._id, { through })
}

export async function deleteNotificationEmail(ctx: MutationCtx, batch: Batch) {
  const receipt = batch.receipt_id && (await ctx.db.get(batch.receipt_id))
  if (receipt) {
    if (receipt.batches === 1) await ctx.db.delete(receipt._id)
    else await ctx.db.patch(receipt._id, { batches: receipt.batches - 1 })
  }
  await ctx.db.delete(batch._id)
}

function activityKey({ category, change }: Event['reasons'][number]) {
  if (change === 'resumed') return 'paused'
  if (change === 'detached') return 'attached'
  if (change === 'restored') return 'archived'
  return change ?? category
}

function summaryKey(reason: Event['reasons'][number]) {
  return reason.category === 'done' ? 'status' : activityKey(reason)
}

function unacknowledged(
  arrival: number | undefined,
  receipt: Receipt | null,
  bulkThrough?: number,
) {
  return (
    arrival !== undefined &&
    receipt !== null &&
    (bulkThrough === undefined || arrival > bulkThrough) &&
    (receipt.through === undefined || arrival > receipt.through)
  )
}

function combine(pending: Batch, receipt: Receipt | null, incoming: Event): Event[] {
  const kept: Event[] = []
  const standalone = new Set<ReturnType<typeof activityKey>>()
  const linked = new Map<ReturnType<typeof activityKey>, number>()
  const newestFirst = [incoming, ...pending.events].sort((a, b) => b.occurred_at - a.occurred_at)
  for (const event of newestFirst) {
    const reasons = event.reasons.filter((reason) => {
      const key = activityKey(reason)
      if (!reason.linked) {
        if (standalone.has(key)) return false
        standalone.add(key)
        return true
      }
      const arrival = event.arrived_at
      if (arrival === undefined) return false
      if (event !== incoming && !unacknowledged(arrival, receipt)) return false
      // An older edit that arrived later can survive a read of the newer
      // one. Otherwise every cutoff that cancels the newer cancels both.
      const latest = linked.get(key)
      if (latest !== undefined && latest >= arrival) return false
      linked.set(key, arrival)
      return true
    })
    if (reasons.length) kept.push({ ...event, reasons })
  }
  return kept
}

export async function enqueueNotificationEmail(
  ctx: MutationCtx,
  {
    recipient,
    issue,
    message_id,
    ...event
  }: Omit<Event, 'arrived_at'> & {
    message_id?: Id<'messages'>
    recipient: Doc<'profiles'>
    issue: Doc<'issues'>
  },
) {
  const login = recipient.auth_user_id
  if (
    !login ||
    !recipient.email ||
    !recipient.active ||
    recipient.kind !== 'person' ||
    recipient.org_id !== issue.org_id ||
    issue.archived_at !== undefined ||
    !event.reasons.length ||
    !notificationSite()
  )
    return

  const pending = await ctx.db
    .query('notification_emails')
    .withIndex('by_recipient_issue_attempt', (q) =>
      q
        .eq('recipient_id', recipient._id)
        .eq('issue_id', issue._id)
        .eq('auth_user_id', login)
        .eq('attempt', undefined),
    )
    .unique()
  const due = Date.now() + GRACE_MS
  if (pending?.events.some((e) => e.event_id === event.event_id)) return
  const message =
    message_id && event.reasons.some((reason) => reason.linked)
      ? await ctx.db.get(message_id)
      : null
  const pair = { recipient_id: recipient.id, issue_id: issue.id }
  let receipt = message || pending?.receipt_id ? await receiptFor(ctx, pair) : null
  // Mark all as read followed by Remove all read can leave a receipt
  // with no messages for archive cleanup to find.
  if (message && receipt && (receipt.inbox_generation ?? 0) !== (message.inbox_generation ?? 0)) {
    await ctx.db.delete(receipt._id)
    receipt = null
  }
  const previous = receipt?._id === pending?.receipt_id ? receipt : null
  const incoming = { ...event, arrived_at: message?._creationTime }
  const events = pending ? combine(pending, previous, incoming) : [incoming]
  let receipt_id = previous?._id
  if (message) {
    if (receipt) {
      receipt_id = receipt._id
      await ctx.db.patch(receipt._id, {
        latest: Math.max(receipt.latest, message._creationTime),
        batches: receipt.batches + (previous ? 0 : 1),
      })
    } else {
      receipt_id = await ctx.db.insert('notification_email_receipts', {
        ...pair,
        inbox_generation: message.inbox_generation,
        latest: message._creationTime,
        batches: 1,
      })
    }
  }
  if (pending) {
    await ctx.db.patch(pending._id, { due_at: Math.max(pending.due_at, due), receipt_id, events })
    return
  }
  const id = await ctx.db.insert('notification_emails', {
    auth_user_id: login,
    recipient_id: recipient._id,
    issue_id: issue._id,
    org_id: issue.org_id,
    due_at: due,
    receipt_id,
    events,
  })
  await ctx.scheduler.runAfter(GRACE_MS, internal.notificationEmail.dispatch, { id })
}

const CHANGE: Record<NotificationCategory | NotificationChange, string> = {
  mention: 'mentioned you',
  assignment: 'updated your assignment',
  own_agent_assignment: 'updated your assignment',
  review: 'asked you to review the task',
  comment: 'commented on the task',
  own_agent_comment: 'commented on the task',
  done: `marked the task as ${STATUS_NAMES.done}`,
  status: 'changed the task status',
  other: 'updated the task',
  assignee: 'changed the assignee',
  reviewer: 'changed the reviewer',
  priority: 'changed the priority',
  title: 'changed the title',
  description: 'changed the description',
  due_date: 'changed the due date',
  schedule: 'changed the schedule',
  remaining_hours: 'changed the remaining hours',
  paused: 'paused the task',
  resumed: 'resumed the task',
  moved: 'moved the task',
  attached: 'attached the task to a parent',
  detached: 'detached the task from its parent',
  archived: 'archived the task',
  restored: 'restored the task',
}

async function actorName(ctx: QueryCtx, orgId: string, id: Id<'profiles'> | undefined) {
  const actor = id && (await ctx.db.get(id))
  if (!actor || actor.org_id !== orgId) return 'Someone'
  if (!actor.personal_owner_id) return actor.name
  const owner = await byId(ctx, 'profiles', actor.personal_owner_id)
  if (owner?.org_id !== orgId || owner.kind !== 'person') return 'Someone'
  return actorLabel({ name: actor.name, owner }) ?? 'Someone'
}

export async function notificationEmailDelivery(ctx: QueryCtx, batch: Batch) {
  const site = notificationSite()
  if (!site) return null
  const recipient = await ctx.db.get(batch.recipient_id)
  if (
    !recipient?.active ||
    recipient.kind !== 'person' ||
    recipient.org_id !== batch.org_id ||
    recipient.auth_user_id !== batch.auth_user_id ||
    !recipient.email
  )
    return null
  const account = await accountRow(ctx, batch.auth_user_id)
  if (!account?.email?.length) return null
  const { canEmail } = deliveryPreferences(account)
  const issue = await ctx.db.get(batch.issue_id)
  const access = accessOf(ctx, recipient)
  if (issue?.org_id !== batch.org_id || !(await access.holds(issue))) return null
  const org = await byId(ctx, 'organizations', batch.org_id)
  if (!org || (await deletionBegun(ctx, org.id))) return null

  const seen = new Set<ReturnType<typeof summaryKey>>()
  let receipt = batch.receipt_id ? await ctx.db.get(batch.receipt_id) : null
  if (receipt) {
    const project = await access.project(issue.project_id)
    if ((receipt.inbox_generation ?? 0) !== inboxGeneration(issue, project)) receipt = null
  }
  const bulkThrough = receipt
    ? (await stateRows(ctx, recipient.id).first())?.bulk_read_through
    : undefined
  const byActor = new Map<Event['actor_id'], Set<string>>()
  const reasons: string[] = []
  for (const event of batch.events) {
    const changes = event.reasons.filter(
      (reason) =>
        !seen.has(summaryKey(reason)) &&
        canEmail(reason.category, event.occurred_at) &&
        (!reason.linked || unacknowledged(event.arrived_at, receipt, bulkThrough)),
    )
    if (!changes.length) continue
    const summary = byActor.get(event.actor_id) ?? new Set<string>()
    const mentioned = changes.some((r) => r.category === 'mention')
    for (const reason of changes) {
      const { category, change } = reason
      seen.add(summaryKey(reason))
      if (
        mentioned &&
        (category === 'comment' || category === 'own_agent_comment' || change === 'description')
      )
        continue
      summary.add(CHANGE[change ?? category])
    }
    byActor.set(event.actor_id, summary)
    reasons.push(`${event.event_id}:${changes.map((r) => r.change ?? r.category).join(',')}`)
  }
  const updates: string[] = []
  for (const [id, summary] of byActor) {
    const actor = await actorName(ctx, org.id, id)
    updates.push(`${actor} ${[...summary].join(' and ')}.`)
  }
  if (!updates.length) return null
  const login = await ctx.runQuery(components.betterAuth.lookups.notificationRecipient, {
    userId: batch.auth_user_id,
  })
  if (!login || loginBanned(login, Date.now()) || asciiEmail(login.email) !== recipient.email)
    return null
  const key = issueKey(issue.num)
  return {
    to: recipient.email,
    reasons: reasons.join('|'),
    organization: org.name,
    task: `${key} ${issue.title}`,
    updates,
    url: `${site}/app/${encodeURIComponent(org.slug)}/tasks/${key.toLowerCase()}`,
    preferences: `${site}/app/~/settings/account-notifications`,
  }
}
