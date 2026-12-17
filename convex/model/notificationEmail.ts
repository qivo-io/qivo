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
import { mailFrom } from '../lib/mailConfig'
import {
  deliveryPreferences,
  type NotificationCategory,
  type NotificationChange,
} from '../lib/notificationPreferences'
import { issueKey } from '../lib/taskRefs'
import { accountRow } from './notificationSessions'

const GRACE_MS = 5 * 60_000
type Batch = Doc<'notification_emails'>
type StoredEvent = Batch['events'][number]
type Event = Extract<StoredEvent, { reasons: unknown }>

function emailEvent(event: StoredEvent): Event {
  if ('reasons' in event) return event
  const { categories, ...rest } = event
  return {
    ...rest,
    reasons: categories.map((category) => ({ category, linked: event.message_id !== undefined })),
  }
}

function notificationSite() {
  if (isDemoDeployment() || !process.env.LETTERMINT_API_KEY || !mailFrom()) return null
  try {
    return deploymentOrigin()
  } catch {
    return null
  }
}

async function stillUnread(
  ctx: QueryCtx,
  event: Event,
  recipient: Doc<'profiles'>,
  issue: Doc<'issues'>,
) {
  if (!event.message_id) return false
  const message = await ctx.db.get(event.message_id)
  return (
    message?.email_eligible !== undefined &&
    message.org_id === issue.org_id &&
    message.recipient_id === recipient.id &&
    message.issue_id === issue.id &&
    message.read_at === undefined &&
    message.snoozed_until === undefined
  )
}

export function activityKey({ category, change }: Event['reasons'][number]) {
  if (change === 'resumed') return 'paused'
  if (change === 'detached') return 'attached'
  if (change === 'restored') return 'archived'
  return change ?? category
}

// Inbox actions use arrival cutoffs, so even an older edit can be the last
// unread one. Recheck long batches periodically to discard canceled links
// without reading the whole Inbox item on every edit. An item keeps 50 unread.
const RECHECK_AT = 100

async function combine(
  ctx: QueryCtx,
  events: StoredEvent[],
  incoming: Event,
  recipient: Doc<'profiles'>,
  issue: Doc<'issues'>,
): Promise<Event[]> {
  const kept: Event[] = []
  const standalone = new Set<ReturnType<typeof activityKey>>()
  const newestFirst = [incoming, ...events.map(emailEvent)].sort(
    (a, b) => b.occurred_at - a.occurred_at,
  )
  for (const event of newestFirst) {
    const keepLinked =
      events.length < RECHECK_AT ||
      event === incoming ||
      (await stillUnread(ctx, event, recipient, issue))
    const reasons = event.reasons.filter((reason) => {
      if (reason.linked) return keepLinked
      const key = activityKey(reason)
      if (standalone.has(key)) return false
      standalone.add(key)
      return true
    })
    if (reasons.length) kept.push({ ...event, reasons })
  }
  return kept
}

export async function prepareNotificationEmail(
  ctx: MutationCtx,
  { recipient, issue, ...event }: Event & { recipient: Doc<'profiles'>; issue: Doc<'issues'> },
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
  const id =
    pending?._id ??
    (await ctx.db.insert('notification_emails', {
      auth_user_id: login,
      recipient_id: recipient._id,
      issue_id: issue._id,
      org_id: issue.org_id,
      due_at: due,
      events: [],
    }))
  if (!pending) await ctx.scheduler.runAfter(GRACE_MS, internal.notificationEmail.dispatch, { id })
  return {
    id,
    async enqueue(message_id?: Id<'messages'>) {
      const incoming = { ...event, message_id }
      const events = pending
        ? await combine(ctx, pending.events, incoming, recipient, issue)
        : [incoming]
      await ctx.db.patch(id, { due_at: Math.max(pending?.due_at ?? due, due), events })
    },
  }
}

const CHANGE: Record<NotificationCategory | NotificationChange, string> = {
  mention: 'mentioned you',
  assignment: 'updated your assignment',
  review: 'asked you to review the task',
  comment: 'commented on the task',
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
  if (issue?.org_id !== batch.org_id || !(await accessOf(ctx, recipient).holds(issue))) return null
  const org = await byId(ctx, 'organizations', batch.org_id)
  if (!org || (await deletionBegun(ctx, org.id))) return null

  const seen = new Set<ReturnType<typeof activityKey>>()
  const byActor = new Map<Event['actor_id'], Set<string>>()
  const reasons: string[] = []
  for (const event of batch.events.map(emailEvent)) {
    let changes = event.reasons.filter(
      (reason) => !seen.has(activityKey(reason)) && canEmail(reason.category, event.occurred_at),
    )
    if (changes.some((r) => r.linked) && !(await stillUnread(ctx, event, recipient, issue)))
      changes = changes.filter((r) => !r.linked)
    if (!changes.length) continue
    const summary = byActor.get(event.actor_id) ?? new Set<string>()
    const mentioned = changes.some((r) => r.category === 'mention')
    for (const reason of changes) {
      const { category, change } = reason
      seen.add(activityKey(reason))
      if (mentioned && (category === 'comment' || change === 'description')) continue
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
