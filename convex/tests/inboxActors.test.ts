import { expect, it } from 'vitest'
import { api, internal } from '../_generated/api'
import { messageLine } from '../lib/inbox'
import { as, newT, plantIssue, plantSeat, withReadingAdmin } from './helpers.setup'
import { at, deliver } from './inboxItems.setup'

async function setup() {
  const t = newT({ transactionLimits: true })
  const { org, sub, admin, user, guest, agent, otherAdmin } = await withReadingAdmin(t)
  await t.run(async (ctx) => {
    await ctx.db.patch(admin._id, { name: 'Sam' })
    await ctx.db.patch(user._id, { name: 'Kit' })
  })
  const claude = (personal_owner_id: string) =>
    plantSeat(t, {
      org_id: org.id,
      kind: 'agent',
      name: 'Claude',
      personal_owner_id,
      plannable_hours: undefined,
    })
  const first = await claude(admin.id)
  const second = await claude(user.id)
  const task = await plantIssue(t, { org_id: org.id, project_id: sub.id })
  await deliver(
    t,
    guest,
    task,
    { minute: 1, actor: agent.id, kind: 'change' },
    { minute: 2, actor: first.id, kind: 'comment' },
    { minute: 3, actor: second.id, kind: 'mention' },
  )
  await t.run((ctx) => ctx.db.patch(first._id, { active: false }))
  return { t, admin, user, guest, first, second, task, otherAdmin }
}

it('names the latest sender’s owner and finds an older message by its retired sender’s owner', async () => {
  const { t, guest, task } = await setup()
  const page = (search: string) =>
    as(t, guest).query(api.inbox.page, {
      order: 'newest',
      unread_only: false,
      include_snoozed: false,
      kinds: [],
      search,
    })
  const { latest } = (await page('Claude')).rows[0]
  expect(messageLine(latest, latest.actor_name)).toBe('from @Claude (Kit’s agent)')
  expect((await page('Sam Claude')).rows.map((r) => r.issue_id)).toEqual([task.id])
  await as(t, guest).mutation(api.messages.readItem, { org_id: guest.org_id, issue_id: task.id })
  expect((await page('Sam Claude')).rows).toEqual([])
  expect((await page('Kit Claude')).rows.map((r) => r.issue_id)).toEqual([task.id])
})

it('names personal senders on Inbox comments and changes and keeps ordinary previews short', async () => {
  const { t, guest, task, second, admin } = await setup()
  const line = async () => {
    const { rows } = await as(t, guest).query(api.inbox.page, {
      order: 'newest',
      unread_only: false,
      include_snoozed: false,
      kinds: [],
    })
    const { latest } = rows[0]
    return messageLine(latest, latest.actor_name)
  }
  await deliver(t, guest, task, { minute: 4, actor: second.id, kind: 'comment' })
  expect(await line()).toBe('Claude (Kit’s agent) · New comment')
  await deliver(t, guest, task, {
    minute: 5,
    actor: second.id,
    kind: 'change',
    body: 'Assigned to you',
  })
  expect(await line()).toBe('Claude (Kit’s agent) · Assigned to you')
  await deliver(t, guest, task, { minute: 6, actor: admin.id, kind: 'comment' })
  expect(await line()).toBe('New comment')
})

it('distinguishes same-named senders on alerts including a message just before the feed floor', async () => {
  const { t, guest } = await setup()
  const after = Date.parse(at(2)) + 1
  const feed = await as(t, guest).query(api.inbox.feed, { after })
  expect(feed.events.map((event) => event.actor_name)).toEqual([
    'Claude (Kit’s agent)',
    'Claude (Sam’s agent)',
  ])
})

it('keeps sender identities and adds only same-organization owner details in REST and MCP', async () => {
  const { t, admin, user, guest, first, second, otherAdmin } = await setup()
  const { restListInbox, mcpListInbox } = internal.machine.discussion
  const caller = { callerId: guest.id, access: 'read' as const }
  const rest = await t.query(restListInbox, caller)
  expect(JSON.parse(await t.query(mcpListInbox, caller))).toEqual(rest)
  const messages = rest.items[0].messages
  expect(messages).toMatchObject([
    { actor_name: 'Relay' },
    {
      actor_id: first.id,
      actor_name: 'Claude',
      actor_personal_owner_id: admin.id,
      actor_personal_owner_name: 'Sam',
    },
    {
      actor_id: second.id,
      actor_name: 'Claude',
      actor_personal_owner_id: user.id,
      actor_personal_owner_name: 'Kit',
    },
  ])
  expect(messages[0]).not.toHaveProperty('actor_personal_owner_id')
  expect(messages[0]).not.toHaveProperty('actor_personal_owner_name')
  await t.run((ctx) => ctx.db.patch(second._id, { personal_owner_id: otherAdmin.id }))
  const latest = (await t.query(restListInbox, caller)).items[0].messages.at(-1)
  expect(latest).toMatchObject({ actor_id: second.id, actor_name: 'Claude' })
  expect(latest).not.toHaveProperty('actor_personal_owner_id')
  expect(latest).not.toHaveProperty('actor_personal_owner_name')
})
