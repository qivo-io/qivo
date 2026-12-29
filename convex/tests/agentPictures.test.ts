import { beforeEach, expect, it, vi } from 'vitest'
import { api, internal } from '../_generated/api'
import type { Id } from '../_generated/dataModel'
import { byId } from '../lib/db'
import { as, expectRefusal, fileState, newT, plantSeat, uuid, withOrg } from './helpers.setup'
import { installTrashTimers, runSteps } from './trash.setup'

installTrashTimers()
beforeEach(() => {
  vi.stubEnv('BILLING_ENABLED', 'false')
  vi.stubEnv('APP_MODE', '')
})

type Picture = Id<'_storage'> | number | null
const defaults = [7, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30]

async function fixture(kind: 'personal' | 'organization' = 'personal') {
  const t = newT({ transactionLimits: true })
  const f = await withOrg(t)
  const org_id = f.org.id
  const owner = as(t, f.user)
  const admin = as(t, f.admin)
  const agent_id =
    kind === 'personal'
      ? await owner.mutation(api.personalAgents.create, { org_id, name: 'Proofreader' })
      : uuid()
  if (kind === 'organization') {
    await admin.mutation(api.profiles.create, {
      org_id,
      id: agent_id,
      name: 'Proofreader',
      kind: 'agent',
      org_role: 'user',
      color: '#50b070',
    })
  }
  const editor = kind === 'personal' ? owner : admin
  const upload = { profile_id: agent_id, agent_org_id: org_id, size: 128 }
  const set = (expected_version: string, picture: Picture) =>
    editor.mutation(api.files.setAgentPicture, { org_id, agent_id, expected_version, picture })
  const listed = async () => (await owner.query(api.personalAgents.list, { org_id })).agents[0]
  const face = async (viewer = admin) =>
    (await viewer.query(api.people.byIds, { org_id, ids: [agent_id] })).rows[0]
  const version = async () =>
    kind === 'personal' ? (await listed()).picture_version : (await face()).picture_version!
  const file = (contentType = 'image/webp', size = 128) =>
    t.run(async (ctx) => {
      const id = await ctx.storage.store(new Blob([new Uint8Array(size)]))
      await ctx.db.patch(id as never, { contentType } as never)
      return id
    })
  return { t, f, org_id, owner, admin, agent_id, upload, set, listed, version, face, file }
}

it('lets admins choose, upload and reset an organization agent’s picture even after deactivation', async () => {
  const { t, f, admin, owner, org_id, agent_id, face, version, set, upload, file } =
    await fixture('organization')
  const created = await face()
  expect(defaults).toContain(created.default_portrait)
  expect(created).toMatchObject({
    avatar: null,
    portrait: null,
    picture_version: expect.any(String),
  })
  const initial = created.picture_version!
  await set(initial, 8)
  const memberView = await face(owner)
  expect(memberView).toMatchObject({
    portrait: 8,
    avatar: null,
    default_portrait: created.default_portrait,
  })
  expect(memberView).not.toHaveProperty('picture_version')
  const chosen = await version()
  await admin.mutation(api.profiles.deactivate, { org_id, id: agent_id })
  expect(await admin.mutation(api.files.avatarUploadUrl, upload)).toMatch(/^https?:/)
  const id = await file()
  await set(chosen, id)
  await expectRefusal(set(chosen, 8), 'conflict')
  expect(await face()).toMatchObject({ active: false, portrait: null, avatar: id })
  expect(
    await t.query(internal.files.gatewayAvatar, { minter: f.user.auth_user_id!, id: agent_id }),
  ).toMatchObject({ storage_id: id })
  await set(await version(), null)
  await expectRefusal(set(initial, 8), 'conflict')
  expect(await face(owner)).toMatchObject({
    avatar: null,
    portrait: null,
    default_portrait: created.default_portrait,
  })
  expect(await fileState(t, id)).toBe('held')
})

it('restricts organization agent pictures to admins of that writable organization and excludes people', async () => {
  const { t, f, org_id, admin, owner, agent_id, upload, version, set } =
    await fixture('organization')
  const expected_version = await version()
  const change = { org_id, agent_id, expected_version, picture: 21 }
  for (const [caller, org, target] of [
    [owner, org_id, agent_id],
    [as(t, f.otherAdmin), f.otherOrg.id, agent_id],
    [admin, org_id, f.user.id],
    [admin, org_id, f.admin.id],
  ] as const) {
    await expectRefusal(
      caller.mutation(api.files.setAgentPicture, { ...change, org_id: org, agent_id: target }),
      'not_found',
    )
    await expectRefusal(
      caller.mutation(api.files.avatarUploadUrl, {
        ...upload,
        agent_org_id: org,
        profile_id: target,
      }),
      'not_found',
    )
  }
  vi.stubEnv('BILLING_ENABLED', 'true')
  await expectRefusal(admin.mutation(api.files.avatarUploadUrl, upload), 'forbidden', /read-only/)
  await expectRefusal(set(expected_version, 21), 'forbidden', /read-only/)
  vi.stubEnv('BILLING_ENABLED', 'false')
  await set(expected_version, 21)
  await t.run((ctx) => ctx.db.patch(f.admin._id, { active: false }))
  await expectRefusal(admin.mutation(api.files.avatarUploadUrl, upload), 'not_found')
  await expectRefusal(set(expected_version, 7), 'forbidden')
})

it('detects conflicting picture changes between older tabs and the agent picker', async () => {
  const { t, admin, agent_id, version, file, set, face } = await fixture('organization')
  const profile_id = agent_id
  const expected = { avatar_storage_id: null }
  const original = await version()
  const first = await file()
  await admin.mutation(api.files.setAvatar, { profile_id, storage_id: first, expected })
  const uploaded = await version()
  await expectRefusal(set(original, 4), 'conflict')
  await expectRefusal(admin.mutation(api.files.clearAvatar, { profile_id }), 'conflict')
  await admin.mutation(api.files.clearAvatar, {
    profile_id,
    expected: { avatar_storage_id: first },
  })
  await expectRefusal(set(uploaded, 4), 'conflict')
  expect(await fileState(t, first)).toBe('held')
  await set(await version(), 30)
  const storage_id = await file()
  await expectRefusal(
    admin.mutation(api.files.setAvatar, { profile_id, storage_id, expected }),
    'conflict',
  )
  await expectRefusal(
    admin.mutation(api.files.clearAvatar, { profile_id, expected: { avatar_storage_id: first } }),
    'conflict',
  )
  expect(await face()).toMatchObject({ portrait: 30, avatar: null })
  await set(await version(), null)
  await expectRefusal(
    admin.mutation(api.files.setAvatar, { profile_id, storage_id, expected }),
    'conflict',
  )
})

it('keeps Settings and history on the same personal agent through preset, upload and reset', async () => {
  const { t, f, owner, org_id, agent_id, upload, set, listed, version, face, file } =
    await fixture()
  const created = await listed()
  expect(defaults).toContain(created.default_portrait)
  expect(created).toMatchObject({ id: agent_id, name: 'Proofreader', avatar: null, portrait: null })
  const identity = { id: agent_id, name: 'Editor', default_portrait: created.default_portrait }
  await owner.mutation(api.personalAgents.rename, { org_id, agent_id, name: identity.name })
  await set(await version(), 1)
  await set(await version(), 20)
  expect(await listed()).toMatchObject({ ...identity, avatar: null, portrait: 20 })
  const adminFace = await face()
  expect(adminFace).toMatchObject({ ...identity, personal_owner_id: f.user.id, portrait: 20 })
  expect(adminFace).not.toHaveProperty('picture_version')
  const chosen = await version()
  expect(await face(owner)).toMatchObject({ portrait: 20, picture_version: chosen })
  expect(await owner.mutation(api.files.avatarUploadUrl, upload)).toMatch(/^https?:/)
  const first = await file()
  const second = await file('image/png')
  await set(chosen, first)
  expect(await listed()).toMatchObject({ ...identity, avatar: first, portrait: null })
  await set(await version(), second)
  expect(await fileState(t, first)).toBe('held')
  expect(await face()).toMatchObject({ ...identity, avatar: second, personal_owner_id: f.user.id })
  await set(await version(), 4)
  expect(await fileState(t, second)).toBe('held')
  expect(await face()).toMatchObject({ ...identity, avatar: null, portrait: 4 })
  await set(await version(), null)
  expect(await listed()).toMatchObject({ ...identity, avatar: null, portrait: null })
})

it('replaces a removed portrait consistently and preserves the old default on reset', async () => {
  const { t, agent_id, listed, face, set } = await fixture()
  const previous = uuid()
  await t.run(async (ctx) => {
    const agent = await byId(ctx, 'profiles', agent_id)
    await ctx.db.patch(agent!._id, {
      agent_default_portrait: undefined,
      agent_portrait: 6,
      agent_picture_version: previous,
    })
  })
  const settings = await listed()
  await expectRefusal(set(previous, 3), 'conflict')
  expect(settings.portrait).toBe(26)
  expect(settings).not.toHaveProperty('default_portrait')
  const history = await face()
  expect(history.portrait).toBe(settings.portrait)
  expect(history).not.toHaveProperty('default_portrait')
  await set(settings.picture_version, null)
  const reset = await listed()
  expect(reset).toMatchObject({ avatar: null, portrait: null })
  expect(reset).not.toHaveProperty('default_portrait')
})

it('protects a replaced default from an older tab without invalidating an unchanged picture', async () => {
  const t = newT()
  const { org, admin } = await withOrg(t)
  const editor = as(t, admin)
  const id = '7301c508-52e6-40eb-be5a-5528ffc02316'
  const agent = await plantSeat(t, {
    org_id: org.id,
    id,
    kind: 'agent',
    plannable_hours: undefined,
  })
  const earlier = `initial:${id}`
  const save = (expected_version: string) =>
    editor.mutation(api.files.setAgentPicture, {
      org_id: org.id,
      agent_id: id,
      expected_version,
      picture: 3,
    })
  await expectRefusal(save(earlier), 'conflict')
  const selected = uuid()
  await t.run((ctx) =>
    ctx.db.patch(agent._id, { agent_portrait: 11, agent_picture_version: selected }),
  )
  await save(selected)
})

it('refuses stale changes across resets, presets and uploads without releasing the newer picture', async () => {
  const { t, set, listed, version, file } = await fixture()
  const first = await file()
  const second = await file()
  const start = await version()
  await set(start, 5)
  const chosen = await version()
  await expectRefusal(set(start, first), 'conflict')
  await set(chosen, null)
  await expectRefusal(set(chosen, first), 'conflict')
  const reset = await version()
  await set(reset, first)
  const uploaded = await version()
  await set(uploaded, second)
  const replaced = await version()
  await set(uploaded, second)
  expect(await version()).toBe(replaced)
  await expectRefusal(set(uploaded, null), 'conflict')
  await expectRefusal(set(reset, 2), 'conflict')
  expect(await listed()).toMatchObject({ avatar: second, portrait: null })
  expect(await fileState(t, second)).toBe('kept')
  await set(replaced, null)
  expect(await fileState(t, second)).toBe('held')
})

it('rejects invalid portraits, disallowed files and pictures already used by another profile', async () => {
  const { f, owner, file, set, listed, version } = await fixture()
  const start = await version()
  for (const n of [6, 9, 10, 12, 13]) await expectRefusal(set(start, n), 'rule', /Reload the page/)
  for (const n of [0, 31, 1.5]) await expectRefusal(set(start, n), 'rule')
  await expectRefusal(set(start, await file('image/svg+xml')), 'rule', /PNG/)
  await expectRefusal(set(start, await file('image/png', 2_097_153)), 'rule', /2/)
  const used = await file()
  await owner.mutation(api.files.setAvatar, { profile_id: f.user.id, storage_id: used })
  await expectRefusal(set(start, used), 'bad_request', /already in use/)
  expect(await listed()).toMatchObject({ avatar: null, portrait: null })
})

it('restricts uploads and picture changes to the eligible owner in a writable organization', async () => {
  const { t, f, org_id, owner, admin, agent_id, upload, file, set, version } = await fixture()
  const picture = await file()
  const change = { org_id, agent_id, expected_version: await version(), picture }
  const other = as(t, f.otherAdmin)
  await expectRefusal(admin.mutation(api.files.setAgentPicture, change), 'not_found')
  await expectRefusal(admin.mutation(api.files.avatarUploadUrl, upload), 'not_found')
  await expectRefusal(
    other.mutation(api.files.setAgentPicture, { ...change, org_id: f.otherOrg.id }),
    'not_found',
  )
  await expectRefusal(
    admin.mutation(api.files.setAvatar, { profile_id: agent_id, storage_id: picture }),
    'forbidden',
  )
  await expectRefusal(
    owner.mutation(api.files.setAgentPicture, { ...change, agent_id: f.agent.id }),
    'not_found',
  )
  vi.stubEnv('BILLING_ENABLED', 'true')
  await expectRefusal(owner.mutation(api.files.avatarUploadUrl, upload), 'forbidden', /read-only/)
  await expectRefusal(set(change.expected_version, picture), 'forbidden', /read-only/)
  vi.stubEnv('BILLING_ENABLED', 'false')
  await t.run((ctx) => ctx.db.patch(f.user._id, { org_role: 'viewer' }))
  await expectRefusal(owner.mutation(api.files.avatarUploadUrl, upload), 'not_found')
  await expectRefusal(set(change.expected_version, picture), 'not_found')
})

it('keeps a retired agent’s upload for history until the owner is removed', async () => {
  const { t, f, org_id, owner, admin, agent_id, upload, set, file, face, version } = await fixture()
  const id = await file()
  await set(await version(), id)
  const uploaded = await version()
  await owner.mutation(api.personalAgents.retire, { org_id, agent_id })
  await expectRefusal(set(uploaded, 4), 'not_found')
  await expectRefusal(owner.mutation(api.files.avatarUploadUrl, upload), 'not_found')
  expect(await face()).toMatchObject({ avatar: id, active: false, personal_owner_id: f.user.id })
  const read = (minter: string) => t.query(internal.files.gatewayAvatar, { minter, id: agent_id })
  expect(await read(f.admin.auth_user_id!)).toMatchObject({ storage_id: id })
  expect(await read(f.otherAdmin.auth_user_id!)).toBeNull()
  await admin.mutation(api.profiles.remove, { org_id, id: f.user.id })
  await runSteps(t)
  expect(await read(f.admin.auth_user_id!)).toBeNull()
  expect(await fileState(t, id)).toBe('held')
})
