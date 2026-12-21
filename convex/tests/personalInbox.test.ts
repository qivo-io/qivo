import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, internal } from '../_generated/api'
import type { Doc } from '../_generated/dataModel'
import { LIMITS } from '../lib/limits'
import { FOLLOWER_FANOUT } from '../model/messages'
import {
  as,
  enableAllInbox,
  expectRefusal,
  messagesFor,
  NOW,
  newT,
  plantIssue,
  plantSubscription,
  TODAY,
  uuid,
  withReadingAdmin,
} from './helpers.setup'

const fanout = { ...FOLLOWER_FANOUT }
const followerLimit = LIMITS.followers.max
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(NOW))
})
afterEach(() => {
  Object.assign(FOLLOWER_FANOUT, fanout)
  Object.assign(LIMITS.followers, { max: followerLimit })
  vi.useRealTimers()
})

type Participant = Pick<Doc<'profiles'>, 'id' | 'name'>
const mention = (who: Participant) => `@[${who.name}](user:${who.id})`
const caller = (who: Participant) => ({ callerId: who.id, access: 'write' as const })

async function setup() {
  const t = newT({ transactionLimits: true })
  const { org, admin: owner, user: lead, sub } = await withReadingAdmin(t)
  await enableAllInbox(t, lead)
  const agent = async (name: string) => ({
    id: await as(t, owner).mutation(api.personalAgents.create, { org_id: org.id, name }),
    name,
  })
  const builder = await agent('Builder')
  const checker = await agent('Checker')
  const project = { org_id: org.id, project_id: sub.id }
  const task = await plantIssue(t, project)
  const target = { org_id: org.id, issue_id: task.id }
  const follow = (who: Participant) =>
    plantSubscription(t, { issue_id: task.id, profile_id: who.id })
  const notices = (who: Participant) => messagesFor(t, who.id, task.id)
  const comment = (who: Participant, body: string) =>
    t.mutation(internal.machine.rest.addComment, {
      ...caller(who),
      ref: task.id,
      body: JSON.stringify({ body }),
    })
  return { t, owner, lead, builder, checker, project, task, target, follow, notices, comment }
}

describe('personal agent Inboxes', () => {
  it('resubscribes a human who holds both roles on review entry and completion', async () => {
    const { t, owner, builder, task, target, notices } = await setup()
    const human = as(t, owner)
    await human.mutation(api.issues.update, {
      org_id: owner.org_id,
      id: task.id,
      patch: { assignee_id: owner.id, reviewer_id: owner.id },
    })
    for (const status of ['review', 'done'] as const) {
      await human.mutation(api.issues.unsubscribe, target)
      expect((await human.query(api.issues.subscribers, target)).subscribers).toEqual([])
      await t.mutation(internal.machine.mcp.updateIssue, {
        ...caller(builder),
        ref: task.id,
        status,
      })
      expect((await human.query(api.issues.subscribers, target)).subscribers).toMatchObject([
        { id: owner.id },
      ])
    }
    expect(await notices(owner)).toMatchObject([
      { actor_id: builder.id, detail: expect.stringMatching(/^Ready for your review/) },
      { actor_id: builder.id, detail: expect.stringMatching(/In Review → Done/) },
    ])
  })

  it('follows tasks assigned by the owner’s agents and still sends reviews and mentions', async () => {
    const { t, owner, builder, checker, project } = await setup()
    const create = (
      agent: Participant,
      fields: { assignee_id?: string; reviewer_id?: string; description?: string },
    ) =>
      t.mutation(internal.machine.rest.createIssue, {
        ...caller(agent),
        keyName: agent.name,
        body: JSON.stringify({
          project: project.project_id,
          title: 'Review the revised plan',
          status: fields.reviewer_id ? 'review' : 'todo',
          ...fields,
        }),
      })
    const assigned = await create(builder, { assignee_id: owner.id })
    const target = { org_id: owner.org_id, issue_id: assigned.id }
    expect((await as(t, owner).query(api.issues.subscribers, target)).subscribers).toMatchObject([
      { id: owner.id },
    ])
    const review = await create(checker, { reviewer_id: owner.id })
    const mentioned = await create(builder, {
      assignee_id: owner.id,
      reviewer_id: owner.id,
      description: `Please confirm, ${mention(owner)}.`,
    })
    expect(await messagesFor(t, owner.id)).toMatchObject([
      { issue_id: review.id, actor_id: checker.id, detail: 'Ready for your review' },
      {
        issue_id: mentioned.id,
        actor_id: builder.id,
        kind: 'mention',
        detail: 'Mentioned you in the description. Ready for your review',
      },
    ])
  })

  it('follows a later assignment silently but still tells the owner about review returns', async () => {
    const { t, owner, builder, checker, task, target, notices } = await setup()
    await as(t, owner).mutation(api.issues.update, {
      org_id: owner.org_id,
      id: task.id,
      patch: { reviewer_id: checker.id },
    })
    const edit = internal.machine.mcp.updateIssue
    const byBuilder = { ...caller(builder), ref: task.id }
    const byChecker = { ...caller(checker), ref: task.id }
    await t.mutation(edit, { ...byBuilder, assignee_id: owner.id })
    expect((await as(t, owner).query(api.issues.subscribers, target)).subscribers).toMatchObject([
      { id: owner.id },
    ])
    await t.mutation(edit, { ...byBuilder, status: 'review' })
    await t.mutation(edit, { ...byChecker, status: 'progress' })
    await t.mutation(edit, { ...byBuilder, status: 'review' })
    FOLLOWER_FANOUT.inline = 0
    await t.mutation(edit, { ...byChecker, reviewer_id: null })
    await t.mutation(edit, { ...byChecker, priority: 'high' })
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(await notices(owner)).toMatchObject([
      { actor_id: checker.id, detail: 'Status: In Review → In Progress' },
      { actor_id: checker.id, detail: 'Reviewer removed (was Checker)' },
    ])
  })

  it('queues the owner’s review on entry and reassignment without routine updates', async () => {
    const { t, owner, builder, checker, lead, task, target, notices } = await setup()
    const human = as(t, owner)
    await human.mutation(api.issues.update, {
      org_id: owner.org_id,
      id: task.id,
      patch: { assignee_id: builder.id, reviewer_id: owner.id },
    })
    expect((await human.query(api.issues.subscribers, target)).subscribers).toMatchObject([
      { id: builder.id },
    ])
    FOLLOWER_FANOUT.inline = 0
    const edit = internal.machine.mcp.updateIssue
    const byBuilder = { ...caller(builder), ref: task.id }
    const byChecker = { ...caller(checker), ref: task.id }
    await t.mutation(edit, { ...byBuilder, status: 'review' })
    await t.mutation(edit, { ...byBuilder, reviewer_id: lead.id })
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    await t.mutation(edit, { ...byChecker, reviewer_id: owner.id })
    await t.mutation(edit, { ...byChecker, priority: 'high' })
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(await notices(owner)).toMatchObject([
      { actor_id: builder.id, detail: 'Ready for your review' },
      { actor_id: checker.id, detail: 'Ready for your review' },
    ])
  })

  it('delivers both roles on creation In Review even when one person holds both', async () => {
    const { t, owner, builder, checker, project } = await setup()
    const id = uuid()
    await as(t, owner).mutation(api.issues.create, {
      ...project,
      id,
      title: 'Review the revised plan',
      status: 'review',
      assignee_id: builder.id,
      reviewer_id: checker.id,
    })
    expect(await messagesFor(t, builder.id, id)).toMatchObject([{ detail: 'Assigned to you' }])
    expect(await messagesFor(t, checker.id, id)).toMatchObject([
      { detail: 'Ready for your review' },
    ])
    expect(await messagesFor(t, owner.id, id)).toEqual([])
  })

  it('hands off between agents on entry and return from review without notifying their following owner', async () => {
    const { t, owner, lead, builder, checker, task, follow, notices } = await setup()
    await follow(owner)
    await follow(lead)
    await as(t, owner).mutation(api.issues.update, {
      org_id: owner.org_id,
      id: task.id,
      patch: { assignee_id: builder.id, reviewer_id: checker.id },
    })
    expect(await notices(builder)).toMatchObject([
      { detail: 'Assigned to you. Reviewer set to Checker' },
    ])
    expect(await notices(checker)).toEqual([])
    expect(await notices(lead)).toMatchObject([
      { detail: 'Assigned to admin. Reviewer set to admin' },
    ])
    await t.mutation(internal.machine.discussion.mcpSetFollowing, {
      ...caller(builder),
      ref: task.id,
      following: false,
    })
    await t.mutation(internal.machine.mcp.updateIssue, {
      ...caller(builder),
      ref: task.id,
      status: 'review',
    })
    expect(await notices(checker)).toMatchObject([
      { actor_id: builder.id, detail: expect.stringMatching(/^Ready for your review/) },
    ])
    await t.mutation(internal.machine.mcp.updateIssue, {
      ...caller(checker),
      ref: task.id,
      status: 'progress',
    })
    expect(await notices(builder)).toMatchObject([
      { actor_id: owner.id },
      { actor_id: checker.id, detail: expect.stringContaining('Status: In Review → In Progress') },
    ])
    expect(await notices(owner)).toEqual([])
    expect((await notices(lead)).map((m) => m.actor_id)).toEqual([owner.id, builder.id, checker.id])
  })

  it('notifies a replacement agent when the assigned person stays the same', async () => {
    const { t, owner, lead, builder, checker, task, follow, notices } = await setup()
    await follow(lead)
    const assign = (id: string) =>
      as(t, owner).mutation(api.issues.update, {
        org_id: owner.org_id,
        id: task.id,
        patch: { assignee_id: id },
      })
    await assign(builder.id)
    FOLLOWER_FANOUT.inline = 0
    await assign(checker.id)
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(await notices(checker)).toMatchObject([{ detail: 'Assigned to you' }])
    expect(await notices(builder)).toMatchObject([
      { detail: 'Assigned to you' },
      { detail: 'Assigned to Checker' },
    ])
    expect(await notices(lead)).toMatchObject([{ detail: 'Assigned to admin' }])
  })

  it('skips a retired reviewer in the queue and hands the review to the replacement', async () => {
    FOLLOWER_FANOUT.inline = 0
    const { t, owner, builder, checker, task, notices } = await setup()
    const review = (reviewer_id: string) =>
      as(t, owner).mutation(api.issues.update, {
        org_id: owner.org_id,
        id: task.id,
        patch: { status: 'review', reviewer_id },
      })
    await review(builder.id)
    await as(t, owner).mutation(api.personalAgents.retire, {
      org_id: owner.org_id,
      agent_id: builder.id,
    })
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    await review(checker.id)
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(await notices(builder)).toEqual([])
    expect(await notices(checker)).toMatchObject([{ detail: 'Ready for your review' }])
  })

  it('delivers only explicit mentions to the owner, including edits, with independent unread counts', async () => {
    const { t, owner, lead, builder, checker, target, follow, notices, comment } = await setup()
    await follow(owner)
    await follow(lead)
    const body = `${mention(checker)} reviewed by ${mention(builder)}`
    const first = await comment(builder, body)
    expect(await notices(owner)).toEqual([])
    expect(await notices(builder)).toEqual([])
    expect(await notices(lead)).toMatchObject([{ kind: 'comment' }])
    await t.mutation(internal.machine.discussion.mcpUpdateComment, {
      ...caller(builder),
      comment: first.id,
      body: `${body} Please confirm, ${mention(owner)}.`,
    })
    expect(await notices(owner)).toMatchObject([
      { kind: 'mention', actor_id: builder.id, detail: 'Mentioned you in a comment' },
    ])
    await as(t, owner).mutation(api.messages.readItem, target)
    const inbox = (who: Participant) =>
      t.query(internal.machine.discussion.restListInbox, caller(who))
    expect((await inbox(owner)).items).toMatchObject([{ unread_count: 0 }])
    expect((await inbox(checker)).items).toMatchObject([
      { unread_count: 1, messages: [{ kind: 'mention', actor_id: builder.id }] },
    ])
  })

  it('ignores a private mention ID from another person in a description, comment or edit', async () => {
    const { t, owner, lead, builder, checker, task, target, notices, comment } = await setup()
    const text = `@[Owner](user:${builder.id.toUpperCase()}) ${mention(owner)}`
    await as(t, lead).mutation(api.issues.update, {
      org_id: lead.org_id,
      id: task.id,
      patch: { description: text },
    })
    const posted = await comment(lead, text)
    await as(t, lead).mutation(api.comments.update, {
      org_id: lead.org_id,
      id: posted.id,
      body: `${text} ${mention(checker)}`,
    })
    expect((await notices(owner)).map((m) => m.detail)).toEqual([
      'Mentioned you in the description',
      'Mentioned you in a comment',
    ])
    await as(t, owner).mutation(api.comments.create, {
      ...target,
      id: uuid(),
      body: mention(checker),
    })
    expect(await notices(builder)).toEqual([])
    expect(await notices(checker)).toMatchObject([{ actor_id: owner.id, kind: 'mention' }])
  })

  it('keeps private follows out of another lead’s follower list and management controls', async () => {
    const { t, owner, lead, builder, checker, task, target, follow } = await setup()
    await follow(owner)
    await follow(builder)
    const manager = as(t, lead)
    const app = await manager.query(api.issues.subscribers, target)
    expect(app.subscribers.map((p) => p.id)).toEqual([owner.id])
    const rest = await t.query(internal.machine.rest.getIssue, {
      ...caller(lead),
      today: TODAY,
      ref: task.id,
    })
    expect(rest.followers).toEqual([{ name: owner.name, id: owner.id }])
    for (const [profile_id, subscribed] of [
      [checker.id, true],
      [builder.id, false],
    ] as const) {
      await expectRefusal(
        manager.mutation(api.issues.setSubscriber, { ...target, profile_id, subscribed }),
        'not_found',
      )
    }
  })

  it('reports the follower limit even when a private agent took the last place', async () => {
    Object.assign(LIMITS.followers, { max: 2 })
    const { t, owner, lead, builder, target, follow } = await setup()
    await follow(owner)
    await follow(builder)
    const manager = as(t, lead)
    expect(await manager.query(api.issues.subscribers, target)).toMatchObject({
      subscribers: [{ id: owner.id }],
      full: true,
      more: false,
    })
    await expectRefusal(manager.mutation(api.issues.subscribe, target), 'rule')
  })

  it('delivers queued comments from the owner’s agent only after the owner starts following', async () => {
    FOLLOWER_FANOUT.inline = 0
    const { t, owner, builder, follow, comment, notices } = await setup()
    await enableAllInbox(t, owner)
    await comment(builder, 'Initial draft')
    await follow(owner)
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(await notices(owner)).toEqual([])
    await comment(builder, 'Revised draft')
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(await notices(owner)).toMatchObject([{ kind: 'comment', actor_id: builder.id }])
  })

  it('keeps queued exchanges quiet for the owner and rechecks access before delivery', async () => {
    Object.assign(FOLLOWER_FANOUT, { inline: 0, inlineRoom: 0 })
    const { t, owner, lead, builder, checker, follow, comment, notices } = await setup()
    await follow(owner)
    await follow(lead)
    await comment(builder, mention(checker))
    await comment(builder, `Approved? ${mention(owner)}`)
    await t.run((ctx) => ctx.db.patch(owner._id, { org_role: 'viewer' }))
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(await notices(checker)).toEqual([])
    expect(await notices(owner)).toMatchObject([{ kind: 'mention', actor_id: builder.id }])
    expect(await notices(lead)).toMatchObject([{ kind: 'comment' }, { kind: 'comment' }])
  })
})
