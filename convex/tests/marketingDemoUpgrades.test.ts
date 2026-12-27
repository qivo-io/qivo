import { describe, expect, it } from 'vitest'
import { api, components } from '../_generated/api'
import type { Id } from '../_generated/dataModel'
import { MARKETING_DEMO, MARKETING_DEMO_VERSION } from '../internal/marketingDemoData'
import { as, expectRefusal, NOW, uuid } from './helpers.setup'
import {
  apply,
  avatarRef,
  CREDENTIAL_SET,
  checkReserved,
  componentRow,
  demoId,
  fixtureSnapshot,
  HASH,
  inspectRef,
  newAuthT,
  profiles,
  provision,
  provisionRef,
  reset,
  seed,
  seeded,
  storeImage,
  TARGET,
  wipe,
} from './marketingDemo.setup'
import { assertNoDanglingRefs } from './refs.setup'

describe('marketing demo dataset upgrades', () => {
  it.each([1, 2, 3, 12, MARKETING_DEMO_VERSION + 1])(
    'preserves every row on seed from dataset version %s and requires an explicit reset',
    async (version) => {
      const t = newAuthT()
      const demo = await seeded(t)
      const avatar = await storeImage(t)
      await t.mutation(avatarRef, { ...TARGET, person: 'nora', storage_id: avatar })
      const roster = await profiles(t, demo.org_id)
      const oldRobot =
        version === 12
          ? await storeImage(t, {
              sha256: 'GJ+OUq9AcDTG4n9srFjnHyQVICxJrOTpsZBvqZ8OV8g=',
              size: 248461,
            })
          : undefined
      const task = (await t.run(async (ctx) => ctx.db.query('issues').collect()))[0]
      await t.run(async (ctx) => {
        await ctx.db.patch(task._id, { title: 'Preserve this edited task until reset' })
        if (oldRobot) {
          const agent = roster.find((p) => p.kind === 'agent')!
          await ctx.db.patch(agent._id, {
            name: 'Atlas',
            name_key: 'atlas',
            initials: 'AT',
            sample_avatar: undefined,
            avatar_storage_id: oldRobot,
            agent_picture_version: 'previous-picture',
          })
        }
        const receipt = await ctx.db.query('marketing_demo').unique()
        await ctx.db.patch(receipt!._id, { version })
      })
      const before = await fixtureSnapshot(t)
      await expectRefusal(apply(t, 'seed'), 'rule', /use reset to change dates or dataset version/)
      expect(await fixtureSnapshot(t)).toEqual(before)
      expect(await reset(t)).toMatchObject({
        version: MARKETING_DEMO_VERSION,
        state: 'ready',
        counts: { ...demo.counts, avatars: 2 },
      })
      const updated = await profiles(t, demo.org_id)
      if (oldRobot) {
        const agent = updated.find((p) => p.kind === 'agent')!
        expect(agent.avatar_storage_id).toBeUndefined()
        expect(agent.agent_picture_version).not.toBe('previous-picture')
        roster.find((p) => p.kind === 'agent')!.agent_picture_version = expect.any(String)
      }
      expect(updated).toEqual(roster)
      expect(await t.run(async (ctx) => ctx.db.get(task._id))).toBeNull()
      expect(await t.run(async (ctx) => ctx.db.system.get(avatar))).not.toBeNull()
      await assertNoDanglingRefs(t, 'marketing demo version reset')
    },
    30_000,
  )
})

describe('marketing demo newcomers', () => {
  it('adds the login and seat of a person the dataset gained to a demo provisioned before them, and changes no work until then', async () => {
    const t = newAuthT()
    const demo = await seeded(t)
    await wipe(t)
    // the demo as a release before Ingrid provisioned it, with no seat,
    // login or receipt entry of hers
    const address = 'ingrid@demo.qivo.io'
    const seat = (await profiles(t, demo.org_id)).find((p) => p.email === address)!
    await t.run(async (ctx) => {
      await ctx.db.delete(seat._id)
      await ctx.runMutation(components.betterAuth.adapter.deleteMany, {
        input: { model: 'account', where: [{ field: 'userId', value: seat.auth_user_id! }] },
        paginationOpts: { numItems: 10, cursor: null },
      })
      await ctx.runMutation(components.betterAuth.adapter.deleteOne, {
        input: { model: 'user', where: [{ field: '_id', value: seat.auth_user_id! }] },
      })
      const receipt = (await ctx.db.query('marketing_demo').unique())!
      const { ingrid: _, ...auth_ids } = receipt.auth_ids
      await ctx.db.patch(receipt._id, { auth_ids })
    })
    const old = await t.query(inspectRef, TARGET)
    expect(old).toMatchObject({ state: 'empty', counts: { users: 8 } })
    expect(old.people.filter((p) => p.provisioned === false).map((p) => p.key)).toEqual(['ingrid'])
    const before = await fixtureSnapshot(t)
    await expectRefusal(apply(t, 'seed'), 'rule', /holds no login for; run reset/)
    await expectRefusal(apply(t, 'wipe'), 'rule', /holds no login for; run reset/)
    await expectRefusal(checkReserved(t), 'rule', /holds no login for; run reset/)
    expect(await fixtureSnapshot(t)).toEqual(before)

    const added = await t.mutation(provisionRef, {
      ...TARGET,
      credential_set_id: CREDENTIAL_SET,
      password_hashes: { ingrid: HASH },
    })
    expect(added).toMatchObject({ state: 'empty', counts: { users: 9 } })
    const ingrid = (await profiles(t, demo.org_id)).find((p) => p.email === address)!
    expect(ingrid).toMatchObject({ id: seat.id, org_role: 'viewer', kind: 'person', active: true })
    expect(await componentRow(t, 'user', 'email', address)).toMatchObject({
      _id: ingrid.auth_user_id,
      emailVerified: true,
    })
    expect(await componentRow(t, 'account', 'userId', ingrid.auth_user_id!)).toMatchObject({
      providerId: 'credential',
      password: HASH,
    })
    // the other logins stay as they were
    expect((await fixtureSnapshot(t)).auth.slice(0, -1)).toEqual(before.auth.slice(0, -1))
    expect(await seed(t)).toMatchObject({ state: 'ready', counts: { ...demo.counts } })
    expect(await profiles(t, demo.org_id)).toHaveLength(MARKETING_DEMO.people.length)
    await assertNoDanglingRefs(t, 'marketing demo newcomer')
  })
})

describe('marketing demo avatar ownership', () => {
  it('protects the sample, versions the first upload on an older agent and preserves admin choices', async () => {
    const t = newAuthT()
    const { org_id } = await provision(t)
    const roster = await profiles(t, org_id)
    const admin = as(t, roster.find((p) => p.org_role === 'admin')!)
    const agent_id = await demoId('person:atlas')
    const face = async () =>
      (await admin.query(api.people.byIds, { org_id, ids: [agent_id] })).rows[0]
    const set = (expected_version: string, picture: number | null) =>
      admin.mutation(api.files.setAgentPicture, { org_id, agent_id, expected_version, picture })
    const adopt = (storage_id: Id<'_storage'>) =>
      t.mutation(avatarRef, { ...TARGET, person: 'atlas', storage_id })
    const first = await storeImage(t)
    const sample = await face()
    expect(sample).toMatchObject({ avatar: null, portrait: null, sample_avatar: 'atlas' })
    await adopt(first)
    expect(await face()).toEqual(sample)
    const agent = roster.find((p) => p.id === agent_id)!
    await t.run((ctx) => ctx.db.patch(agent._id, { sample_avatar: undefined }))
    const original = await face()
    await adopt(first)
    await expectRefusal(set(original.picture_version!, 2), 'conflict')
    const uploaded = await face()
    expect(uploaded).toMatchObject({ avatar: first, portrait: null })
    const late = await storeImage(t)
    await adopt(late)
    expect(await face()).toEqual(uploaded)
    await seed(t)
    expect(await face()).toEqual({ ...uploaded, sample_avatar: 'atlas' })
    for (const picture of [3, null]) {
      await set((await face()).picture_version!, picture)
      const selected = await face()
      expect(selected).toMatchObject({ avatar: null, portrait: picture, sample_avatar: 'atlas' })
      const inspection = await t.query(inspectRef, TARGET)
      expect(inspection.people.find((p) => p.key === 'atlas')).toMatchObject({ has_avatar: true })
      expect(inspection.counts.avatars).toBe(1)
      await adopt(late)
      expect(await face()).toEqual(selected)
    }
    const chosenDefault = await face()
    await reset(t)
    expect(await face()).toEqual(chosenDefault)
  })

  it('adopts fresh bytes idempotently and refuses bytes belonging to another profile or an attachment', async () => {
    const t = newAuthT()
    const result = await seeded(t)
    const avatar = await storeImage(t)
    await t.mutation(avatarRef, { ...TARGET, person: 'nora', storage_id: avatar })
    await t.mutation(avatarRef, { ...TARGET, person: 'nora', storage_id: avatar })
    await expectRefusal(
      t.mutation(avatarRef, { ...TARGET, person: 'leo', storage_id: avatar }),
      'bad_request',
      /already belong/,
    )
    const file = await storeImage(t)
    const task = (await t.run(async (ctx) => ctx.db.query('issues').collect()))[0]
    await t.run(async (ctx) =>
      ctx.db.insert('issue_attachments', {
        org_id: task.org_id,
        id: uuid(),
        issue_id: task.id,
        name: 'already-attached.jpg',
        size_bytes: 13,
        storage_id: file,
        inline: false,
        created_at: NOW,
      }),
    )
    await expectRefusal(
      t.mutation(avatarRef, { ...TARGET, person: 'leo', storage_id: file }),
      'bad_request',
      /already belong/,
    )
    const roster = await profiles(t, result.org_id)
    expect(roster.find((p) => p.email === 'leo@demo.qivo.io')?.avatar_storage_id).toBeUndefined()
    expect(await t.run(async (ctx) => ctx.db.system.get(avatar))).not.toBeNull()
    expect(await t.run(async (ctx) => ctx.db.system.get(file))).not.toBeNull()
  })
})
