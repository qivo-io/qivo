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
import { type NotificationCategory, notificationPreferences } from '../lib/notificationPreferences'
import { issueKey } from '../lib/taskRefs'
import { accountRow } from './notificationSessions'

const GRACE_MS = 5 * 60_000
type Batch = Doc<'notification_emails'>
type Event = Batch['events'][number]

function notificationSite() {
  if (isDemoDeployment() || !process.env.LETTERMINT_API_KEY || !mailFrom()) return null
  try {
    return deploymentOrigin()
  } catch {
    return null
  }
}

// Keep the latest event per category, separately for email-only events.
// Reading the Inbox can suppress one but must never suppress the other.
function combine(events: Event[], incoming: Event): Event[] {
  const kept: Event[] = []
  const linked = new Set<NotificationCategory>()
  const standalone = new Set<NotificationCategory>()
  for (const event of [incoming, ...events].sort((a, b) => b.occurred_at - a.occurred_at)) {
    const seen = event.message_id ? linked : standalone
    const categories = event.categories.filter((c) => !seen.has(c))
    for (const category of categories) seen.add(category)
    if (categories.length) kept.push({ ...event, categories })
  }
  return kept
}

export async function enqueueNotificationEmail(
  ctx: MutationCtx,
  { recipient, issue, ...event }: Event & { recipient: Doc<'profiles'>; issue: Doc<'issues'> },
): Promise<void> {
  const login = recipient.auth_user_id
  if (
    !login ||
    !recipient.email ||
    !recipient.active ||
    recipient.kind !== 'person' ||
    recipient.org_id !== issue.org_id ||
    issue.archived_at !== undefined ||
    !event.categories.length ||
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
  if (pending) {
    if (pending.events.some((e) => e.event_id === event.event_id)) return
    const events = combine(pending.events, event)
    if (!events.some((e) => e.event_id === event.event_id)) return
    await ctx.db.patch(pending._id, {
      due_at: Math.max(pending.due_at, due),
      events,
    })
    return
  }
  const id = await ctx.db.insert('notification_emails', {
    auth_user_id: login,
    recipient_id: recipient._id,
    issue_id: issue._id,
    org_id: issue.org_id,
    due_at: due,
    events: [event],
  })
  await ctx.scheduler.runAfter(GRACE_MS, internal.notificationEmail.dispatch, { id })
}

const CHANGE: Record<NotificationCategory, string> = {
  mention: 'mentioned you',
  assignment: 'updated your assignment',
  review: 'asked you to review the task',
  comment: 'commented on the task',
  status: 'changed the task status',
  other: 'updated the task',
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
  const { email } = notificationPreferences(account)
  if (!email.length) return null
  const issue = await ctx.db.get(batch.issue_id)
  if (issue?.org_id !== batch.org_id || !(await accessOf(ctx, recipient).holds(issue))) return null
  const org = await byId(ctx, 'organizations', batch.org_id)
  if (!org || (await deletionBegun(ctx, org.id))) return null

  const seen = new Set<NotificationCategory>()
  const updates: string[] = []
  const reasons: string[] = []
  for (const event of batch.events) {
    const changes = event.categories.filter(
      (c) =>
        email.includes(c) && !seen.has(c) && event.occurred_at >= (account?.email_since?.[c] ?? 0),
    )
    if (!changes.length) continue
    if (event.message_id) {
      const message = await ctx.db.get(event.message_id)
      if (
        !message?.email_eligible ||
        message.org_id !== org.id ||
        message.recipient_id !== recipient.id ||
        message.issue_id !== issue.id ||
        message.read_at !== undefined ||
        message.snoozed_until !== undefined
      )
        continue
    }
    const actor = await actorName(ctx, org.id, event.actor_id)
    updates.push(`${actor} ${changes.map((c) => CHANGE[c]).join(' and ')}.`)
    reasons.push(`${event.event_id}:${changes.join(',')}`)
    for (const category of changes) seen.add(category)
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
