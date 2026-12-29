// @vitest-environment node
import sharp from 'sharp'
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { api, internal } from '../_generated/api'
import { as, expectRefusal, fileState, newT, plantSeat, type T, withOrg } from './helpers.setup'
import { installTrashTimers, plantCredential } from './trash.setup'

installTrashTimers()
beforeEach(() => {
  vi.stubEnv('BILLING_ENABLED', 'false')
  vi.stubEnv('APP_MODE', '')
})

const png = {
  content_type: 'image/png',
  image_base64:
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
}

async function fixture() {
  const t = newT({ transactionLimits: true })
  const { org, user, agent: organizationAgent } = await withOrg(t)
  const org_id = org.id
  const owner = as(t, user)
  const agent = await plantSeat(t, {
    org_id,
    name: 'Proofreader',
    kind: 'agent',
    personal_owner_id: user.id,
    plannable_hours: undefined,
  })
  const principal = { callerId: agent.id, access: 'write' as const }
  const credential = await plantCredential(t, agent, 'agent_keys', 'Proofreading')
  const read = async () =>
    (await t.query(internal.machine.rest.getMe, { ...principal, credential })).user.picture!
  const change = (input: unknown) =>
    t.action(internal.machine.agentPictures.setMyPicture, { ...principal, input })
  const settings = (expected_version: string, picture: number | null) =>
    owner.mutation(api.files.setAgentPicture, {
      org_id,
      agent_id: agent.id,
      expected_version,
      picture,
    })
  const listed = async () => (await owner.query(api.personalAgents.list, { org_id })).agents[0]
  const files = () => t.run((ctx) => ctx.db.system.query('_storage').collect())
  return { t, user, organizationAgent, agent, principal, read, change, settings, listed, files }
}

it('keeps Settings and the agent from overwriting one another and accepts a lost reply', async () => {
  const { read, change, settings, listed } = await fixture()
  const start = await read()
  expect(start).toEqual({ kind: 'default', portrait: null, version: expect.any(String) })
  expect((await listed()).picture_version).toBe(start.version)
  await settings(start.version, 20)
  const chosen = await read()
  expect(chosen).toEqual({ kind: 'portrait', portrait: 20, version: expect.any(String) })
  await expectRefusal(change({ expected_version: start.version, portrait: 1 }), 'conflict')
  const request = { expected_version: chosen.version, portrait: 1 }
  const changed = await change(request)
  expect(changed.picture).toEqual(await read())
  expect(await change(request)).toEqual(changed)
  await expectRefusal(settings(chosen.version, null), 'conflict')
  expect(await listed()).toMatchObject({ portrait: 1, avatar: null })
  const reset = await change({ expected_version: changed.picture.version, portrait: null })
  expect(reset.picture.version).not.toBe(start.version)
  expect(await listed()).toMatchObject({
    portrait: null,
    avatar: null,
    picture_version: reset.picture.version,
  })
})

it('rejects a delayed retry after the owner resets the agent’s picture', async () => {
  const { read, change, settings, listed } = await fixture()
  const request = { expected_version: (await read()).version, portrait: 7 }
  await change(request)
  const chosen = await listed()
  await settings(chosen.picture_version, null)
  await expectRefusal(change(request), 'conflict', /Read the current picture/)
  expect(await read()).toMatchObject({ kind: 'default', portrait: null })
})

it('rejects an old Settings save after the agent switches portraits and restores the first', async () => {
  const { read, change, settings, listed } = await fixture()
  await change({ expected_version: (await read()).version, portrait: 3 })
  const opened = await listed()
  const other = await change({ expected_version: (await read()).version, portrait: 7 })
  const restored = await change({ expected_version: other.picture.version, portrait: 3 })
  await expectRefusal(settings(opened.picture_version, 21), 'conflict', /Reload the page/)
  expect(await read()).toEqual(restored.picture)
})

it('refuses another target, mixed or incomplete choices, and malformed versions and portraits', async () => {
  const { user, change, read } = await fixture()
  const start = await read()
  const expected_version = start.version
  for (const input of [
    { expected_version, portrait: 1, agent_id: user.id },
    { expected_version, portrait: null, ...png },
    { expected_version, portrait: 1, content_type: png.content_type },
    { expected_version, image_base64: png.image_base64 },
    { expected_version, content_type: png.content_type },
    { expected_version },
    { portrait: 1 },
    { expected_version: ' ', portrait: 1 },
    { expected_version: 1, portrait: 1 },
    ...[0, 6, 9, 10, 12, 13, 31, 1.5, '1'].map((portrait) => ({ expected_version, portrait })),
    [],
    null,
  ]) {
    const error = await expectRefusal(change(input), 'bad_request')
    expect(error.data.message).not.toContain(png.image_base64)
  }
  expect(await read()).toEqual(start)
})

it('excludes people and organization agents from both picture metadata and changes', async () => {
  const { t, user, organizationAgent, read } = await fixture()
  const input = { expected_version: (await read()).version, portrait: 1 }
  for (const profile of [user, organizationAgent]) {
    const caller = { callerId: profile.id, access: 'write' as const }
    const table = profile.kind === 'agent' ? 'agent_keys' : 'mcp_tokens'
    const credential = await plantCredential(t, profile, table, 'Review')
    const me = await t.query(internal.machine.rest.getMe, { ...caller, credential })
    expect(me.user).not.toHaveProperty('picture')
    await expectRefusal(
      t.action(internal.machine.agentPictures.setMyPicture, { ...caller, input }),
      'forbidden',
    )
  }
})

it('refuses read-only access, the demo, paused billing and retirement before storing an image', async () => {
  const { t, principal, read, change, agent, files } = await fixture()
  const input = { expected_version: (await read()).version, ...png }
  const stored = vi.fn()
  onUpload(t, stored)
  await expectRefusal(
    t.action(internal.machine.agentPictures.setMyPicture, { ...principal, access: 'read', input }),
    'forbidden',
  )
  vi.stubEnv('APP_MODE', 'demo')
  await expectRefusal(change(input), 'forbidden')
  vi.stubEnv('APP_MODE', '')
  vi.stubEnv('BILLING_ENABLED', 'true')
  await expectRefusal(change(input), 'forbidden')
  vi.stubEnv('BILLING_ENABLED', 'false')
  await t.run((ctx) => ctx.db.patch(agent._id, { active: false }))
  await expectRefusal(change(input), 'forbidden')
  expect(stored).not.toHaveBeenCalled()
  expect(await files()).toEqual([])
})

// convex-test stores the real bytes and digest but omits the Blob's media type.
function onUpload(t: T, afterStore?: () => Promise<unknown>) {
  const global = globalThis as unknown as {
    Convex: { jsSyscall(op: string, args: { blob: Blob }): Promise<unknown> }
  }
  const real = global.Convex
  global.Convex = Object.create(real, {
    jsSyscall: {
      value: async (op: string, args: { blob: Blob }) => {
        const id = await real.jsSyscall(op, args)
        if (op === 'storage/storeBlob') {
          await t.run((ctx) => ctx.db.patch(id as never, { contentType: args.blob.type } as never))
          await afterStore?.()
        }
        return id
      },
    },
  })
  onTestFinished(() => {
    global.Convex = real
  })
}

it('keeps one copy of a retried upload and refuses to restore it over a newer picture', async () => {
  const { t, read, change, files, listed } = await fixture()
  onUpload(t)
  const input = { expected_version: (await read()).version, ...png }
  const uploaded = await change(input)
  expect(uploaded).toEqual({
    picture: { kind: 'upload', portrait: null, version: expect.any(String) },
  })
  expect(await read()).toEqual(uploaded.picture)
  const [stored] = await files()
  expect(await listed()).toMatchObject({ avatar: stored._id, portrait: null })
  expect(uploaded.picture.version).not.toContain(stored._id)
  expect(await change(input)).toEqual(uploaded)
  expect(await files()).toEqual([stored])
  const second = await sharp(Buffer.from(png.image_base64, 'base64')).negate().png().toBuffer()
  const replacement = await change({
    expected_version: uploaded.picture.version,
    content_type: 'image/png',
    image_base64: second.toString('base64'),
  })
  expect(replacement.picture.version).not.toBe(uploaded.picture.version)
  expect(await fileState(t, stored._id)).toBe('held')
  const current = (await listed()).avatar!
  expect(await fileState(t, current)).toBe('kept')
  await expectRefusal(change(input), 'conflict')
  expect(await read()).toEqual(replacement.picture)
  expect(await files()).toHaveLength(2)
  await change({ expected_version: replacement.picture.version, portrait: 7 })
  expect(await fileState(t, current)).toBe('held')
})

it('rechecks the owner after storage and discards an upload that lost permission', async () => {
  const { t, user, read, change, files, agent } = await fixture()
  const input = { expected_version: (await read()).version, ...png }
  onUpload(t, () => t.run((ctx) => ctx.db.patch(user._id, { org_role: 'viewer' })))
  await expectRefusal(change(input), 'forbidden')
  expect(await files()).toEqual([])
  expect(await t.run((ctx) => ctx.db.get(agent._id))).toEqual(agent)
})
