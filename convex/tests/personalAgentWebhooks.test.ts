import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api, internal } from '../_generated/api'
import { mcpResource } from '../lib/oauth'
import type { EventOwner } from '../lib/taskEvents'
import {
  as,
  expectRefusal,
  flushWebhookEvents,
  NOW,
  newT,
  plantIssue,
  runInAuth,
  uuid,
  withOrg,
} from './helpers.setup'
import { plantCredential } from './trash.setup'

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
})
afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
})

async function fixture(role: 'admin' | 'user') {
  const t = newT({ transactionLimits: true })
  const f = await withOrg(t)
  const human = f[role]
  const org_id = f.org.id
  const create = () =>
    as(t, human).mutation(api.personalAgents.create, { org_id, name: 'Release notes' })
  const agentId = await create()
  const clientId = uuid()
  const resource = mcpResource()
  await runInAuth(t, async (ctx) => {
    await ctx.db.insert('oauthClient', { clientId, redirectUris: ['https://app.example/callback'] })
    await ctx.db.insert('oauthClientResource', { clientId, resourceId: resource })
  })
  const id = uuid()
  const row = await t.run((ctx) =>
    ctx.db.insert('oauth_connections', {
      id,
      org_id,
      profile_id: human.id,
      personal_agent_id: agentId,
      auth_user_id: human.auth_user_id!,
      client_id: clientId,
      client_name: 'Publishing',
      resource,
      authorization_hash: uuid(),
      requested_scopes: ['qivo:read', 'qivo:write'],
      scopes: ['qivo:read'],
      created_at: NOW,
      approved_at: NOW,
      code_used_at: NOW,
      authorization_expires_at: new Date(Date.now() + 60_000).toISOString(),
    }),
  )
  const owner: EventOwner = {
    profile_id: agentId,
    credential_table: 'oauth_connections',
    credential_id: id,
    credential_row_id: row,
  }
  const admin = await plantCredential(t, f.admin, 'mcp_tokens', 'Webhook admin')
  const list = () => t.query(internal.webhooks.listOrganization, { owner: admin })
  const subscribe = (credential = owner) =>
    t.mutation(internal.webhooks.save, {
      owner: credential,
      id: uuid(),
      name: 'task.updated',
      filters: { project_id: f.sub.id },
      url: 'https://receiver.example/events',
      encrypted_secret: 'encrypted-test-key',
    })
  const task = await plantIssue(t, { org_id, project_id: f.sub.id })
  const update = async (title: string) => {
    await as(t, f.user).mutation(api.issues.update, { org_id, id: task.id, patch: { title } })
    await flushWebhookEvents(t)
    return t.run((ctx) => ctx.db.query('webhook_deliveries').collect())
  }
  return { t, f, human, agentId, owner, row, create, list, subscribe, update }
}

it('binds a read-only subscription to the selected agent and the admin’s current project grants', async () => {
  const { t, f, owner, row, list, subscribe, update } = await fixture('admin')
  const access = await t.run((ctx) =>
    ctx.db.insert('project_access', {
      profile_id: f.admin.id,
      project_id: f.sub.id,
      level: 'viewer',
    }),
  )
  await expectRefusal(subscribe({ ...owner, profile_id: f.admin.id }), 'forbidden')
  const sub = await subscribe()
  await expectRefusal(t.query(internal.webhooks.listOrganization, { owner }), 'forbidden')
  expect(await list()).toMatchObject([
    { id: sub.id, status: 'active', owner: { profile_id: owner.profile_id } },
  ])
  const [delivery] = await update('Check the changelog')
  expect(delivery.subscription_id).toBe(sub.id)
  await t.run((ctx) => ctx.db.delete(access))
  await expectRefusal(subscribe(), 'not_found')
  expect(await t.mutation(internal.webhooks.claim, { id: delivery.id })).toBeNull()
  expect(await update('Publish the changelog')).toMatchObject([
    { id: delivery.id, status: 'failed' },
  ])
  await t.run((ctx) => ctx.db.patch(row, { scopes: ['qivo:write'] }))
  await expectRefusal(t.query(internal.webhooks.list, { owner }), 'forbidden')
})

it('drops queued webhook deliveries and frees the quota when the owner’s sign-in changes', async () => {
  const { t, f, human, list, subscribe, update } = await fixture('user')
  const sub = await subscribe()
  const [delivery] = await update('Check the changelog')
  await t.run(async (ctx) => {
    await ctx.db.patch(human._id, { email: 'writer@news.test' })
    await ctx.db.insert('sign_in_domains', {
      org_id: f.org.id,
      domain: 'news.test',
      requirement: { method: 'google', company: 'news.test' },
      version: uuid(),
    })
  })
  expect(await t.mutation(internal.webhooks.claim, { id: delivery.id })).toBeNull()
  expect(await list()).toMatchObject([{ id: sub.id, status: 'unauthorized' }])
  const guest = await plantCredential(t, f.guest, 'mcp_tokens', 'Release calendar')
  const replacement = await subscribe(guest)
  expect(await list()).toMatchObject([{ id: replacement.id, status: 'active' }])
})

it('keeps subscriptions across owner suspension but releases them permanently on retirement', async () => {
  const { t, f, human, agentId, create, list, subscribe, update } = await fixture('user')
  const guest = await plantCredential(t, f.guest, 'mcp_tokens', 'Release calendar')
  const sub = await subscribe()
  const status = async () => (await list()).find((item) => item.id === sub.id)?.status
  const [pending] = await update('Draft ready')
  await t.run((ctx) => ctx.db.patch(human._id, { active: false }))
  expect(await status()).toBe('suspended')
  expect(await t.mutation(internal.webhooks.claim, { id: pending.id })).toBeNull()
  await t.run((ctx) => ctx.db.patch(human._id, { active: true }))
  const ban = (banned: boolean) =>
    runInAuth(t, async (ctx) => {
      const login = await ctx.db
        .query('user')
        .withIndex('email_name', (q) => q.eq('email', human.email!))
        .unique()
      await ctx.db.patch(login!._id, { banned })
    })
  await ban(true)
  const other = await subscribe(guest)
  await t.mutation(internal.webhooks.remove, { owner: guest, id: other.id })
  expect(await status()).toBe('suspended')
  expect(await update('With legal')).toMatchObject([{ id: pending.id, status: 'failed' }])
  await ban(false)
  expect(await status()).toBe('active')
  const [, next] = await update('Approved')
  expect(next.subscription_id).toBe(sub.id)
  await as(t, human).mutation(api.personalAgents.retire, { org_id: f.org.id, agent_id: agentId })
  await create()
  expect(await t.mutation(internal.webhooks.claim, { id: next.id })).toBeNull()
  expect(await status()).toBe('unauthorized')
  const fresh = await subscribe(guest)
  expect(await list()).toMatchObject([{ id: fresh.id, status: 'active' }])
})
