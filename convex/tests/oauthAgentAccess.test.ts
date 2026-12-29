import { describe, expect, it } from 'vitest'
import { components } from '../_generated/api'
import { byId } from '../lib/db'
import { mcpResource } from '../lib/oauth'
import { sha256hex } from '../machine/auth'
import { REMOVAL_BUDGET } from '../model/cascade'
import { deleteOrgStep } from '../model/orgDeletion'
import { requireGoogle } from './fileSignIn.setup'
import {
  beforeBodyRead,
  NOW,
  newT,
  plantIssue,
  plantSeat,
  type T,
  uuid,
  withReadingAdmin,
} from './helpers.setup'
import { deliver } from './inboxItems.setup'
import { installTrashTimers, itemFor } from './trash.setup'

installTrashTimers()

function request(t: T, secret: string, name: string, args: Record<string, unknown> = {}) {
  return t.fetch('/mcp', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${secret}`,
      'Content-Type': 'application/json',
      'Mcp-Method': 'tools/call',
      'Mcp-Name': name,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name,
        arguments: args,
        _meta: {
          'io.modelcontextprotocol/protocolVersion': '2026-07-28',
          'io.modelcontextprotocol/clientCapabilities': {},
        },
      },
    }),
  })
}

async function call(t: T, secret: string, name: string, args: Record<string, unknown> = {}) {
  const res = await request(t, secret, name, args)
  const text = await res.text()
  expect(res.status, text).toBe(200)
  const { result } = JSON.parse(text) as {
    result: { content: { text: string }[]; isError?: boolean }
  }
  return result.isError ? { error: result.content[0].text } : JSON.parse(result.content[0].text)
}

async function setup() {
  const t = newT()
  const { org, admin: owner, sub, user, otherOrg } = await withReadingAdmin(t)
  const agent = await plantSeat(t, {
    org_id: org.id,
    name: 'Proofreader',
    kind: 'agent',
    personal_owner_id: owner.id,
    plannable_hours: undefined,
  })
  const key = `qva_${uuid()}`
  const key_hash = await sha256hex(key)
  await t.run((ctx) =>
    ctx.db.insert('agent_keys', {
      id: uuid(),
      name: 'Inbox reader',
      profile_id: agent.id,
      personal_owner_id: owner.id,
      org_id: org.id,
      key_prefix: key.slice(0, 11),
      key_hash,
      created_at: NOW,
    }),
  )
  const clientId = uuid()
  const resource = mcpResource()
  const scopes = ['qivo:read', 'qivo:write']
  await t.mutation(components.betterAuth.adapter.create, {
    input: {
      model: 'oauthClient',
      data: { clientId, redirectUris: ['https://client.example/callback'], scopes },
    },
  })
  await t.mutation(components.betterAuth.adapter.create, {
    input: { model: 'oauthClientResource', data: { clientId, resourceId: resource } },
  })
  const connect = async (personal_agent_id?: string, tokenScopes = scopes) => {
    const secret = `qvo_${uuid()}`
    const id = uuid()
    const now = new Date().toISOString()
    const row = await t.run((ctx) =>
      ctx.db.insert('oauth_connections', {
        id,
        profile_id: owner.id,
        personal_agent_id,
        org_id: org.id,
        auth_user_id: owner.auth_user_id!,
        client_id: clientId,
        client_name: 'Editorial assistant',
        resource,
        authorization_hash: uuid(),
        requested_scopes: scopes,
        scopes,
        created_at: now,
        approved_at: now,
        code_used_at: now,
        authorization_expires_at: new Date(Date.now() + 60_000).toISOString(),
      }),
    )
    await t.mutation(components.betterAuth.adapter.create, {
      input: {
        model: 'oauthAccessToken',
        data: {
          token: await sha256hex(secret.slice(4)),
          clientId,
          userId: owner.auth_user_id!,
          referenceId: id,
          scopes: tokenScopes,
          expiresAt: Date.now() + 60_000,
        },
      },
    })
    return { secret, id, row }
  }
  return { t, owner, agent, key, connect, org, sub, user, otherOrg }
}

async function pictureRequest(t: T, key: string, input?: Record<string, unknown>) {
  const res = await t.fetch(input ? '/v1/me/picture' : '/v1/me', {
    method: input ? 'PUT' : 'GET',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: input ? JSON.stringify(input) : undefined,
  })
  return { status: res.status, body: JSON.parse(await res.text()) }
}

describe('MCP connections approved as a personal agent', () => {
  it('shares one picture and version across the agent’s MCP connection and REST key', async () => {
    const { t, agent, connect, key } = await setup()
    const { secret } = await connect(agent.id)
    const initial = await pictureRequest(t, key)
    expect(initial.status).toBe(200)
    expect(initial.body.user.picture).toEqual({
      kind: 'default',
      portrait: null,
      version: expect.any(String),
    })
    const choice = { expected_version: initial.body.user.picture.version, portrait: 30 }
    const selected = await call(t, secret, 'set_my_picture', choice)
    expect(selected).toEqual({
      picture: { kind: 'portrait', portrait: 30, version: expect.any(String) },
    })
    expect(selected.picture.version).not.toBe(choice.expected_version)
    expect((await pictureRequest(t, key)).body.user.picture).toEqual(selected.picture)
    expect(await pictureRequest(t, key, choice)).toEqual({ status: 200, body: selected })
    expect(await pictureRequest(t, key, { ...choice, portrait: null })).toEqual({
      status: 409,
      body: {
        error:
          'This agent’s picture changed. Read the current picture and try again with its version.',
      },
    })
    const { user } = await call(t, secret, 'get_me')
    expect(user.picture).toEqual(selected.picture)
    const reset = await pictureRequest(t, key, {
      expected_version: user.picture.version,
      portrait: null,
    })
    expect(reset).toEqual({
      status: 200,
      body: { picture: { kind: 'default', portrait: null, version: expect.any(String) } },
    })
    expect((await call(t, secret, 'get_me')).user.picture).toEqual(reset.body.picture)
  })

  it('lets an agent retry its replacement picture but refuses the retired number on both transports', async () => {
    const { t, agent, connect, key } = await setup()
    const { secret } = await connect(agent.id)
    const previous = uuid()
    await t.run((ctx) =>
      ctx.db.patch(agent._id, { agent_portrait: 6, agent_picture_version: previous }),
    )
    const { picture } = (await call(t, secret, 'get_me')).user
    const ids = [
      1, 2, 3, 4, 5, 7, 8, 11, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30,
    ]
    expect(picture.kind).toBe('portrait')
    expect(picture.portrait).toBe(26)
    expect((await pictureRequest(t, key, { expected_version: previous, portrait: 3 })).status).toBe(
      409,
    )
    const choice = { expected_version: picture.version, portrait: 6 }
    expect(await call(t, secret, 'set_my_picture', choice)).toEqual({
      error: `portrait must be one of ${ids.join(', ')}, or null.`,
    })
    expect(await pictureRequest(t, key, choice)).toEqual({
      status: 400,
      body: { error: `portrait must be one of ${ids.join(', ')}, or null.` },
    })
    expect(await pictureRequest(t, key, { ...choice, portrait: picture.portrait })).toEqual({
      status: 200,
      body: { picture },
    })
    expect((await pictureRequest(t, key)).body.user.picture).toEqual(picture)
  })

  it('stops a personal agent’s REST write when its owner starts requiring work sign-in', async () => {
    const { t, key, owner, agent } = await setup()
    const { body } = await pictureRequest(t, key)
    const change = beforeBodyRead(() => requireGoogle(t, owner))
    try {
      const response = await pictureRequest(t, key, {
        expected_version: body.user.picture.version,
        portrait: 20,
      })
      expect(response.status).toBe(401)
      expect(change.ran()).toBe(true)
    } finally {
      change.mockRestore()
    }
    expect((await t.run((ctx) => ctx.db.get(agent._id)))?.agent_portrait).toBeUndefined()
  })

  it('refuses a picture target on both transports without changing the agent’s picture', async () => {
    const { t, agent, owner, connect, key } = await setup()
    const { secret } = await connect(agent.id)
    const { user } = await call(t, secret, 'get_me')
    expect(user.picture).toMatchObject({ kind: 'default', version: expect.any(String) })
    const choice = { expected_version: user.picture.version, portrait: 1, agent_id: owner.id }
    expect(await call(t, secret, 'set_my_picture', choice)).toEqual({
      error:
        'Input validation error: Invalid arguments for tool set_my_picture: Unrecognized key: "agent_id"',
    })
    expect(await pictureRequest(t, key, choice)).toEqual({
      status: 400,
      body: {
        error:
          'unknown field "agent_id"; this request takes expected_version, portrait, image_base64, content_type',
      },
    })
    expect((await pictureRequest(t, key)).body.user.picture).toEqual(user.picture)
  })

  it('passes an upload to the same image checks on both transports', async () => {
    const { t, agent, connect, key } = await setup()
    const { secret } = await connect(agent.id)
    const { user } = await call(t, secret, 'get_me')
    expect(user.picture).toMatchObject({ kind: 'default', version: expect.any(String) })
    const upload = {
      expected_version: user.picture.version,
      image_base64: 'data:image/png;base64,AA==',
      content_type: 'image/png',
    }
    const refusal = await call(t, secret, 'set_my_picture', upload)
    expect(refusal).toEqual({
      error: 'image_base64 must contain a picture encoded as standard base64',
    })
    expect(await pictureRequest(t, key, upload)).toEqual({ status: 400, body: refusal })
    expect((await pictureRequest(t, key)).body.user.picture).toEqual(user.picture)
  })

  it('reports the approved agent and token scope even when the caller names the owner', async () => {
    const { t, connect, agent, owner, sub } = await setup()
    const { secret } = await connect(agent.id, ['qivo:read'])
    expect(await call(t, secret, 'get_me', { callerId: owner.id })).toMatchObject({
      user: {
        id: agent.id,
        kind: 'agent',
        personal_owner_id: owner.id,
        personal_owner_name: owner.name,
      },
      credential: { kind: 'oauth', access: 'read', name: 'Editorial assistant' },
      organization: { can_create_projects: false },
    })
    const refused = await request(t, secret, 'create_task', { project: sub.key, title: 'Review' })
    expect(refused.status).toBe(403)
    expect(JSON.parse(await refused.text())).toMatchObject({ error: 'insufficient_scope' })
    expect(await t.run((ctx) => ctx.db.query('issues').collect())).toEqual([])
  })

  it('attributes creation, comments and deletion to the agent and keeps the owner as reporter', async () => {
    const { t, connect, agent, owner, sub } = await setup()
    const { secret, id } = await connect(agent.id)
    const { id: ref } = await call(t, secret, 'create_task', {
      project: sub.key,
      title: 'Proofread',
    })
    expect(await t.run((ctx) => byId(ctx, 'issues', ref))).toMatchObject({
      created_by: agent.id,
      reporter_id: owner.id,
    })
    await call(t, secret, 'add_comment', { ref, body: 'Ready to publish.' })
    expect(await call(t, secret, 'list_comments', { ref })).toMatchObject([
      { author_id: agent.id, author_personal_owner_id: owner.id },
    ])
    expect(await call(t, secret, 'delete_task', { ref })).toMatchObject({ deleted: true })
    expect(await itemFor(t, ref)).toMatchObject({
      deleted_by: agent.id,
      via: { table: 'oauth_connections', id, name: 'Editorial assistant' },
    })
  })

  it('uses the owner’s current project access without inheriting their admin powers', async () => {
    const { t, connect, agent, owner, org, sub, user } = await setup()
    const { secret } = await connect(agent.id)
    const ref = (await plantIssue(t, { org_id: org.id, project_id: sub.id })).id
    expect(await call(t, secret, 'get_task', { ref })).toMatchObject({ id: ref })
    expect(await call(t, secret, 'update_user', { user_id: user.id, plannable_hours: 35 })).toEqual(
      {
        error: expect.stringMatching(/only an organization admin/),
      },
    )
    await t.run(async (ctx) => {
      const grants = await ctx.db
        .query('project_access')
        .withIndex('by_profile', (q) => q.eq('profile_id', owner.id))
        .collect()
      for (const grant of grants) await ctx.db.delete(grant._id)
    })
    expect(await call(t, secret, 'get_task', { ref })).toEqual({
      error: expect.stringMatching(/not found/),
    })
  })

  it('shares read state with the same agent’s key and keeps the human’s Inbox separate', async () => {
    const { t, connect, agent, owner, key, org, sub } = await setup()
    const { secret } = await connect(agent.id)
    const me = await connect()
    const task = await plantIssue(t, { org_id: org.id, project_id: sub.id })
    for (const recipient of [agent, owner]) await deliver(t, recipient, task, { minute: 1 })
    const unread = (token: string) => call(t, token, 'list_inbox', { unread_only: true })
    expect(await unread(secret)).toMatchObject({ items: [{ task: { id: task.id } }] })
    expect(
      await call(t, secret, 'update_inbox', { action: 'read', tasks: [task.id] }),
    ).toMatchObject({
      tasks: [`QN-${task.num}`],
    })
    expect(await unread(key)).toMatchObject({ items: [] })
    expect(await unread(me.secret)).toMatchObject({ items: [{ task: { id: task.id } }] })
  })

  it.each([
    'missing',
    'retired',
    'another owner',
    'another organization',
    'viewer owner',
    'missing created agent id',
  ] as const)(
    'refuses a connection before counting a call when its binding is invalid (%s)',
    async (change) => {
      const { t, connect, agent, owner, user, otherOrg } = await setup()
      const { secret, row } = await connect(agent.id)
      await t.run(async (ctx) => {
        if (change === 'missing') await ctx.db.delete(agent._id)
        if (change === 'retired') await ctx.db.patch(agent._id, { active: false })
        if (change === 'another owner')
          await ctx.db.patch(agent._id, { personal_owner_id: user.id })
        if (change === 'another organization')
          await ctx.db.patch(agent._id, { org_id: otherOrg.id })
        if (change === 'viewer owner') await ctx.db.patch(owner._id, { org_role: 'viewer' })
        if (change === 'missing created agent id')
          await ctx.db.patch(row, { personal_agent_id: undefined, created_personal_agent: true })
      })
      expect((await request(t, secret, 'get_me')).status).toBe(401)
      expect((await t.run((ctx) => ctx.db.get(row)))?.last_used_at).toBeUndefined()
      expect(await t.run((ctx) => ctx.db.query('billing_usage').collect())).toEqual([])
    },
  )

  it.each([
    ['owner first', 403],
    ['agent first', 403],
    ['owner deactivated', 403],
    ['owner now a viewer', 401],
    ['agent retired', 401],
  ] as const)(
    'reports only an otherwise valid grant as stopped by deletion (%s)',
    async (state, status) => {
      const { t, connect, agent, owner, org } = await setup()
      const { secret } = await connect(agent.id)
      const removal = await t.run(async (ctx) => {
        if (state === 'agent first') {
          const { _id, _creationTime, ...fields } = owner
          await ctx.db.delete(_id)
          await ctx.db.insert('profiles', fields)
        }
        if (state === 'owner deactivated') await ctx.db.patch(owner._id, { active: false })
        if (state === 'owner now a viewer') await ctx.db.patch(owner._id, { org_role: 'viewer' })
        if (state === 'agent retired') await ctx.db.patch(agent._id, { active: false })
        return await ctx.db.insert('org_removals', {
          org_id: org.id,
          reason: 'requested',
          ended_at: NOW,
          delete_after: NOW,
          phase: 'profiles',
          created_at: NOW,
        })
      })
      REMOVAL_BUDGET.rows = 3
      const deleting = () => t.run((ctx) => ctx.db.get(org._id))
      for (let i = 0; i < 80 && (await deleting()); i++) {
        const response = await request(t, secret, 'get_me')
        expect(response.status).toBe(status)
        if (status === 403)
          expect(JSON.parse(await response.text())).toEqual({
            error: 'this organization is being deleted',
          })
        await t.run(async (ctx) => deleteOrgStep(ctx, (await ctx.db.get(removal))!))
      }
      expect(await deleting()).toBeNull()
      expect((await request(t, secret, 'get_me')).status).toBe(401)
    },
  )

  it('does not switch to the owner if the connection loses its binding during a call', async () => {
    const { t, connect, agent, sub } = await setup()
    const { secret, row } = await connect(agent.id)
    const change = beforeBodyRead(() =>
      t.run((ctx) => ctx.db.patch(row, { personal_agent_id: undefined })),
    )
    try {
      expect(
        await call(t, secret, 'create_task', { project: sub.key, title: 'Review' }),
      ).toMatchObject({
        error: 'OAuth connection is invalid, expired or disconnected',
      })
      expect(change.ran()).toBe(true)
      expect(await t.run((ctx) => ctx.db.query('issues').collect())).toEqual([])
    } finally {
      change.mockRestore()
    }
  })

  it('counts one call per connection request on the shared owner account and limit', async () => {
    const { t, connect, agent, owner, key } = await setup()
    const { secret, id } = await connect(agent.id)
    const me = await connect()
    expect(await call(t, secret, 'get_me')).toMatchObject({
      user: { id: agent.id },
      credential: { access: 'write' },
    })
    const rate = await t.run((ctx) =>
      ctx.db
        .query('machine_rate_limits')
        .withIndex('by_key', (q) => q.eq('key', `profile:${owner.id}`))
        .unique(),
    )
    expect(rate?.count).toBe(1)
    await t.run((ctx) => ctx.db.patch(rate!._id, { count: 299 }))
    expect((await request(t, key, 'get_me')).status).toBe(200)
    for (const token of [me.secret, secret])
      expect((await request(t, token, 'get_me')).status).toBe(429)
    expect(await t.run((ctx) => ctx.db.query('billing_usage').collect())).toMatchObject([
      { profile_id: owner.id, credential_id: `oauth_connections:${id}`, calls: 1 },
      { profile_id: owner.id, calls: 1 },
    ])
    expect(await t.run((ctx) => ctx.db.query('billing_usage_accounts').collect())).toMatchObject([
      { profile_id: owner.id, calls: 2 },
    ])
  })
})
