/* Team member counts (schema.ts team_counts): every write keeps each
 * team's count equal to the members the whole-team reader lists
 * (teamMembers.setup.ts teamJson, model/teamCounts.ts), apart from the
 * memberships a profile removal leaves to its steps, a team's count goes
 * with the team, and the backfill (internal/teamCountsBackfill.ts) counts a
 * team exactly while writes go on between its steps. */

import { afterEach, describe, expect, it } from 'vitest'
import { api, internal } from '../_generated/api'
import type { Doc } from '../_generated/dataModel'
import { ACCESS_FIRST_PASS } from '../model/cascade'
import { wipeWorkStep } from '../model/orgDeletion'
import { memberCount, teamCountRow } from '../model/teamCounts'
import {
  as,
  expectListCounts,
  newT,
  type OrgFixture,
  plantSeat,
  type T,
  uuid,
  withOrg,
} from './helpers.setup'
import { plantNorthstar } from './northstar.setup'
import { assertNoDanglingRefs } from './refs.setup'
import { teamJson } from './teamMembers.setup'
import { installTrashTimers, runSteps } from './trash.setup'

installTrashTimers()
const DEFAULT_FIRST_PASS = { ...ACCESS_FIRST_PASS }
afterEach(() => {
  Object.assign(ACCESS_FIRST_PASS, DEFAULT_FIRST_PASS)
})

/** Each team of the organization with the members teamJson lists. */
const truth = (t: T, orgId: string) =>
  t.run(async (ctx) => {
    const out: Record<string, number> = {}
    const teams = ctx.db.query('teams').withIndex('by_org', (q) => q.eq('org_id', orgId))
    for await (const team of teams) out[team.id] = (await teamJson(ctx, team)).members.length
    return out
  })

/** Each team of the organization with the count a reader may show. */
const shown = (t: T, orgId: string) =>
  t.run(async (ctx) => {
    const out: Record<string, number | null> = {}
    const teams = ctx.db.query('teams').withIndex('by_org', (q) => q.eq('org_id', orgId))
    for await (const team of teams) out[team.id] = await memberCount(ctx, team)
    return out
  })

/** The count a reader may show for team `teamId`, and the members teamJson
 * lists for it. */
const both = (t: T, teamId: string) =>
  t.run(async (ctx) => {
    const team = (await ctx.db
      .query('teams')
      .withIndex('by_uuid', (q) => q.eq('id', teamId))
      .unique()) as Doc<'teams'>
    return {
      shown: await memberCount(ctx, team),
      truth: (await teamJson(ctx, team)).members.length,
    }
  })

/** Expects team `teamId` counted with `members`, as teamJson lists them. */
async function expectMembers(t: T, teamId: string, members: number): Promise<void> {
  expect(await both(t, teamId)).toEqual({ shown: members, truth: members })
}

const newTeam = async (t: T, f: OrgFixture, name: string): Promise<string> => {
  const id = uuid()
  await as(t, f.admin).mutation(api.teams.create, { org_id: f.org.id, id, name })
  return id
}

/** Creates a team with id `id` in the fixture's organization. */
const newTeamWithId = (t: T, f: OrgFixture, id: string) =>
  as(t, f.admin).mutation(api.teams.create, { org_id: f.org.id, id, name: 'Reused' })

const add = (t: T, f: OrgFixture, team_id: string, profile_id: string) =>
  as(t, f.admin).mutation(api.teams.addMember, { org_id: f.org.id, team_id, profile_id })

const remove = (t: T, f: OrgFixture, team_id: string, profile_id: string) =>
  as(t, f.admin).mutation(api.teams.removeMember, { org_id: f.org.id, team_id, profile_id })

const update = (t: T, f: OrgFixture, id: string, patch: Record<string, unknown>) =>
  as(t, f.admin).mutation(api.profiles.update, { org_id: f.org.id, id, patch })

describe('team counts', () => {
  it('every membership write keeps the count equal to the members a team lists', async () => {
    const t = newT()
    const f = await withOrg(t)
    const org_id = f.org.id
    // a team stored before this release has no count to show
    expect(await shown(t, org_id)).toEqual({ [f.team.id]: null })
    const team = await newTeam(t, f, 'Firmware')
    await expectMembers(t, team, 0)

    // people, an agent and a viewer count; a guest never joins
    for (const p of [f.user, f.viewer, f.agent, f.admin]) await add(t, f, team, p.id)
    await add(t, f, team, f.user.id)
    await expectMembers(t, team, 4)
    // an inactive member still counts, and leadership changes nothing
    await as(t, f.admin).mutation(api.profiles.deactivate, { org_id, id: f.viewer.id })
    await as(t, f.admin).mutation(api.teams.setLeader, {
      org_id,
      team_id: team,
      profile_id: f.user.id,
      is_leader: true,
    })
    await expectMembers(t, team, 4)
    await remove(t, f, team, f.viewer.id)
    await expectMembers(t, team, 3)

    // a seat created into the team, then moved out and back by its teams
    const seat = uuid()
    await as(t, f.admin).mutation(api.profiles.create, {
      org_id,
      id: seat,
      name: 'Nadia',
      email: 'nadia@testbed.test',
      org_role: 'user',
      kind: 'person',
      color: '#7a7ad0',
      teams: [team],
    })
    await expectMembers(t, team, 4)
    await update(t, f, seat, { teams: [] })
    await expectMembers(t, team, 3)
    await update(t, f, seat, { teams: [team] })
    await expectMembers(t, team, 4)
    // becoming a guest drops the seat's memberships with their count
    await update(t, f, seat, { org_role: 'guest', teams: [] })
    await expectMembers(t, team, 3)

    // a guest's membership from before the guest rule stays stored and
    // does not count; leaving the guest role replaces it with a counted one
    await t.run((ctx) =>
      ctx.db.insert('team_members', { team_id: team, profile_id: f.guest.id, is_leader: false }),
    )
    await expectMembers(t, team, 3)
    await update(t, f, f.guest.id, { org_role: 'user', teams: [team] })
    await expectMembers(t, team, 4)

    // a login with a home seat elsewhere claims an invitation as a guest,
    // which leaves its teams
    await as(t, f.admin).mutation(api.profiles.create, {
      org_id,
      id: uuid(),
      name: 'Other',
      email: 'otheradmin@testbed.test',
      org_role: 'user',
      kind: 'person',
      color: '#7a7ad0',
      teams: [team],
    })
    await expectMembers(t, team, 5)
    await t.mutation(internal.identity.claimSeatsInternal, {
      userId: f.otherAdmin.auth_user_id as string,
      email: 'otheradmin@testbed.test',
      emailVerified: true,
    })
    await expectMembers(t, team, 4)

    // a team's count goes with it, and a new team in another organization
    // that takes its id starts from its own members
    await as(t, f.admin).mutation(api.teams.deleteDeep, { org_id, id: team })
    expect(await t.run((ctx) => teamCountRow(ctx, team))).toBeNull()
    await as(t, f.otherAdmin).mutation(api.teams.create, {
      org_id: f.otherOrg.id,
      id: team,
      name: 'Again',
    })
    await expectMembers(t, team, 0)
    // a row an earlier release left never passes to a new team with its id
    const reused = uuid()
    await t.run((ctx) =>
      ctx.db.insert('team_counts', { team_id: reused, org_id, members: 7, revision: 2 }),
    )
    await newTeamWithId(t, f, reused)
    await expectMembers(t, reused, 0)
    await assertNoDanglingRefs(t, 'team counts')
  }, 60_000)

  it('a removal counts the memberships it leaves until its steps delete them', async () => {
    const t = newT()
    const f = await withOrg(t)
    const org_id = f.org.id
    ACCESS_FIRST_PASS.rows = 2
    const person = await plantSeat(t, { org_id, name: 'Busy', email: 'busy@testbed.test' })
    const teams: string[] = []
    for (let n = 0; n < 4; n++) {
      const team = await newTeam(t, f, `Team ${n}`)
      await add(t, f, team, person.id)
      teams.push(team)
    }
    // a guest's stale memberships, which a removal never counts
    for (const team of teams.slice(0, 2))
      await t.run((ctx) =>
        ctx.db.insert('team_members', { team_id: team, profile_id: f.guest.id, is_leader: false }),
      )
    for (const team of teams) await expectMembers(t, team, 1)

    await as(t, f.admin).mutation(api.profiles.remove, { org_id, id: person.id })
    await as(t, f.admin).mutation(api.profiles.remove, { org_id, id: f.guest.id })
    const removal = await t.run((ctx) =>
      ctx.db
        .query('profile_removals')
        .withIndex('by_profile', (q) => q.eq('profile_id', person.id))
        .unique(),
    )
    expect(removal?.counted_org_id).toBe(org_id)
    // the first pass took two off; the two left still count, though no
    // member list shows them
    const window = await Promise.all(teams.map((team) => both(t, team)))
    expect(window).toEqual([
      { shown: 0, truth: 0 },
      { shown: 0, truth: 0 },
      { shown: 1, truth: 0 },
      { shown: 1, truth: 0 },
    ])
    await runSteps(t)
    for (const team of teams) await expectMembers(t, team, 0)
    expect(
      await t.run((ctx) =>
        ctx.db
          .query('team_members')
          .withIndex('by_profile', (q) => q.eq('profile_id', f.guest.id))
          .collect(),
      ),
    ).toEqual([])
  }, 60_000)

  it('the seeds count their teams, and the Northstar wipe takes the counts with the teams', async () => {
    const t = newT()
    const { org, profiles } = await plantNorthstar(t)
    const counts = await truth(t, org.id)
    expect(await shown(t, org.id)).toEqual(counts)
    expect(Object.values(counts).every((n) => n > 0)).toBe(true)
    // small steps, with a count step for each team between two, as a
    // backfill run meanwhile would take
    let done = false
    for (let n = 0; n < 200 && !done; n++) {
      done = await t.run((ctx) =>
        wipeWorkStep(
          ctx,
          org.id,
          profiles.map((p) => p.id),
          { rows: 16, bytes: 4 * 1024 * 1024 },
        ),
      )
      await expectListCounts(t, org.id)
    }
    expect(done).toBe(true)
    expect(
      await t.run((ctx) =>
        ctx.db
          .query('team_counts')
          .withIndex('by_org', (q) => q.eq('org_id', org.id))
          .collect(),
      ),
    ).toEqual([])

    const { org_id } = await t.mutation(internal.internal.guestOrg.zzGuestOrg, {})
    expect(Object.values(await shown(t, org_id))).toEqual([0])
    const made = await t.mutation(internal.adminOrgs.insertOrganization, {
      name: 'Starter Labs',
      people: [{ name: 'Ada', email: 'ada@starter.test', role: 'admin' }],
      actor: { auth_user_id: 'operator', email: 'operator@qivo.test' },
    })
    // the starter team's leader counts from the start
    expect(Object.values(await shown(t, made.org_id))).toEqual([1])
    expect(await shown(t, made.org_id)).toEqual(await truth(t, made.org_id))
  }, 60_000)
})
