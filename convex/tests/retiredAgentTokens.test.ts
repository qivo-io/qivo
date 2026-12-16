import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api, internal } from '../_generated/api'
import { mcpResource } from '../lib/oauth'
import { CONNECTION_END } from '../oauthConnectionEnd'
import { as, NOW, newT, runInAuth, uuid, withOrg } from './helpers.setup'

const DAY = 86_400_000
const defaults = { ...CONNECTION_END }

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
})

afterEach(() => {
  Object.assign(CONNECTION_END, defaults)
  vi.useRealTimers()
})

async function fixture() {
  const t = newT({ transactionLimits: true })
  const { org, user, admin } = await withOrg(t)
  const owner = as(t, user)
  const create = (name: string) =>
    owner.mutation(api.personalAgents.create, { org_id: org.id, name })
  const agent_id = await create('Editor')
  const retire = () => owner.mutation(api.personalAgents.retire, { org_id: org.id, agent_id })
  const clientId = uuid()
  const scopes = ['qivo:read', 'offline_access']
  await runInAuth(t, (ctx) =>
    ctx.db.insert('oauthClient', { clientId, redirectUris: ['https://app.example/callback'] }),
  )
  const connect = async (personal_agent_id?: string, seat = user) => {
    const id = uuid()
    const auth_user_id = seat.auth_user_id!
    await t.run((ctx) =>
      ctx.db.insert('oauth_connections', {
        id,
        authorization_hash: uuid(),
        auth_user_id,
        profile_id: seat.id,
        org_id: seat.org_id,
        personal_agent_id,
        client_id: clientId,
        client_name: 'Publishing',
        resource: mcpResource(),
        requested_scopes: scopes,
        scopes,
        created_at: NOW,
        authorization_expires_at: NOW,
        approved_at: NOW,
        code_used_at: NOW,
      }),
    )
    const issue = (createdAt = Date.now(), days = 100 * 365) =>
      runInAuth(t, (ctx) =>
        ctx.db.insert('oauthRefreshToken', {
          token: uuid(),
          referenceId: id,
          clientId,
          userId: auth_user_id,
          scopes,
          createdAt,
          expiresAt: createdAt + days * DAY,
        }),
      )
    return { id, issue }
  }
  const tokens = () => runInAuth(t, (ctx) => ctx.db.query('oauthRefreshToken').collect())
  const live = async () =>
    (await tokens()).filter((row) => row.revoked == null).map((row) => row.referenceId)
  return { t, owner, user, admin, create, agent_id, retire, connect, tokens, live }
}

it('revokes only the retired agent’s renewals across batches and keeps its connections', async () => {
  Object.assign(CONNECTION_END, { agentConnections: 1 })
  const { t, owner, admin, create, agent_id, retire, connect, live, tokens } = await fixture()
  const first = await connect(agent_id)
  const me = await connect()
  const other = await connect(await create('Reviewer'))
  const wrongOwner = await connect(agent_id, admin)
  const last = await connect(agent_id)
  for (const grant of [first, me, other, wrongOwner, last]) await grant.issue()

  await retire()
  expect(await live()).toEqual([me.id, other.id, wrongOwner.id, last.id])
  const replacement = await connect(await create('Editor'))
  await replacement.issue()
  await t.finishAllScheduledFunctions(vi.runAllTimers)
  const kept = [me.id, other.id, wrongOwner.id, replacement.id]
  expect(await live()).toEqual(kept)
  vi.advanceTimersByTime(2 * 3_600_000)
  await t.mutation(internal.authRetention.expireTokens, {})
  expect((await tokens()).map((row) => row.referenceId)).toEqual(kept)
  const apps = await owner.query(api.connectedApps.list, {})
  for (const { id } of [first, last])
    expect(apps.rows.find((row) => row.id === id)).toMatchObject({
      revokedAt: null,
      personalAgent: { state: 'retired', name: 'Editor' },
    })
})

it('catches a renewal that finishes storing its successor after retirement', async () => {
  const { t, agent_id, retire, connect, live } = await fixture()
  const grant = await connect(agent_id)
  await retire()
  await vi.advanceTimersByTimeAsync(29 * 60_000)
  await grant.issue()
  expect(await live()).toEqual([grant.id])
  await t.finishAllScheduledFunctions(vi.runAllTimers)
  expect(await live()).toEqual([])
})

it('never extends a retired agent’s expired renewal but keeps a suspended owner’s other grants', async () => {
  const { t, user, create, agent_id, retire, connect, tokens } = await fixture()
  const retired = await connect(agent_id)
  const suspended = await connect(await create('Reviewer'))
  await retire()
  await t.run((ctx) => ctx.db.patch(user._id, { active: false }))
  const issued = Date.now() - 31 * DAY
  await retired.issue(issued, 30)
  await suspended.issue(issued, 30)
  await t.mutation(internal.authRetention.expireTokens, {})
  expect(await tokens()).toMatchObject([
    { referenceId: suspended.id, expiresAt: issued + 100 * 365 * DAY },
  ])
})
