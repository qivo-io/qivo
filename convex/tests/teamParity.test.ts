/* Teams over REST and MCP (machine/teams.ts) and the shared team rules the
 * app runs too (model/teams.ts, model/projectAccess.ts removeAndSettle).
 *
 *   1. Listing teams as summaries with their member counts, and a team's
 *      members with who leads it, a page at a time.
 *   2. Creating teams (organization admins) and renaming them (admins and
 *      the team's leaders), with names trimmed and never blank.
 *   3. Adding members and making or unmaking leaders: people only, a leader
 *      is a person with a staff role, and a refused leader change adds
 *      nobody.
 *   4. Removing a member settles the open tasks they can no longer see
 *      (leave, keep_as_viewer, reassign_to) in one transaction, for REST,
 *      MCP and the app alike, and deleting a team in the app settles its
 *      members' tasks the same way.
 *   5. The routes over HTTP with a personal token, which refuse a body field
 *      or an argument the change does not take. */
/// <reference types="vite/client" />

import { describe, expect, it } from 'vitest'
import { api, internal } from '../_generated/api'
import type { Doc } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { ACCESS_NEEDS_A_PERSON } from '../lib/access'
import type { Refusal, RefusalCode } from '../lib/functions'
import { LIMITS } from '../lib/limits'
import { nameKey } from '../lib/nameKey'
import { sha256hex } from '../machine/auth'
import { deleteTeamDeep } from '../model/cascade'
import { LAST_TEAM_RULE } from '../model/orgs'
import { HELD_TASKS_SHAPE, KEEP_TOO_LARGE, REMOVAL_FULL } from '../model/projectAccess'
import { insertTeamCount } from '../model/teamCounts'
import { deleteTeamCore, memberPage, TEAM_RUNS_RULE, teamPage } from '../model/teams'
import {
  activityFor,
  as,
  expectRefusal,
  NOW,
  newT,
  type OrgFixture,
  plantIssue,
  plantSeat,
  type T,
  uuid,
  withReadingAdmin,
} from './helpers.setup'
import { keyOrg } from './nameKeys.setup'
import { teamsJson } from './teamMembers.setup'

const VIA_REST = 'via the REST API (drive)'

async function refused(p: Promise<unknown>, code: RefusalCode, sentence: string): Promise<void> {
  const e = await expectRefusal(p, code)
  expect((e.data as Refusal).message).toBe(sentence)
}

type Json = Record<string, unknown>
const parsed = async (p: Promise<string>): Promise<Json> => JSON.parse(await p) as Json

/* MCP and REST internal calls as a profile, with a credential that writes. */
const as_ = (p: Doc<'profiles'>) => ({ callerId: p.id, access: 'write' as const })
const rest = (p: Doc<'profiles'>) => ({ ...as_(p), keyName: 'drive' })

type Fx = OrgFixture & {
  t: T
  emil: Doc<'profiles'>
  pia: Doc<'profiles'>
  open: Doc<'issues'>
  reviewing: Doc<'issues'>
  done: Doc<'issues'>
}

/* withOrg plus Hardware shared with User on TBED. Emil is a member who sees
 * TBED only through the team: he is assigned an open task in FW, reviews
 * another and was assigned a Done one. Pia, outside the team, holds User on
 * FW. The fixture's user leads both Hardware and TBED; the admin is a plain
 * member. Hardware is counted with its three members, and every row holds
 * its name key, as on a deployment (nameKeys.setup.ts keyOrg). */
async function setup(): Promise<Fx> {
  const t = newT()
  const f = await withReadingAdmin(t)
  const person = (name: string) =>
    plantSeat(t, {
      org_id: f.org.id,
      name,
      email: `${name}@testbed.test`,
      auth_user_id: `auth_${name}_${f.org.id}`,
      accepted_at: NOW,
    })
  const emil = await person('emil')
  const pia = await person('pia')
  await t.run(async (ctx) => {
    await ctx.db.insert('team_members', {
      team_id: f.team.id,
      profile_id: emil.id,
      is_leader: false,
    })
    await ctx.db.insert('project_team_access', {
      project_id: f.meta.id,
      team_id: f.team.id,
      level: 'user',
    })
    await ctx.db.insert('project_access', {
      project_id: f.sub.id,
      profile_id: pia.id,
      level: 'user',
    })
  })
  const task = (extra: Partial<Doc<'issues'>>) =>
    plantIssue(t, { org_id: f.org.id, project_id: f.sub.id, ...extra })
  const open = await task({ title: 'Open', assignee_id: emil.id })
  const reviewing = await task({
    title: 'Reviewing',
    status: 'review',
    assignee_id: pia.id,
    reviewer_id: emil.id,
  })
  const done = await task({ title: 'Done', status: 'done', assignee_id: emil.id })
  await t.run((ctx) => insertTeamCount(ctx, f.team, 3))
  await keyOrg(t, f.org.id)
  return { ...f, t, emil, pia, open, reviewing, done }
}

const membership = (t: T, teamId: string, profileId: string) =>
  t.run((ctx) =>
    ctx.db
      .query('team_members')
      .withIndex('by_team_profile', (q) => q.eq('team_id', teamId).eq('profile_id', profileId))
      .unique(),
  )

const grantsOf = (t: T, profileId: string) =>
  t.run(async (ctx) =>
    (
      await ctx.db
        .query('project_access')
        .withIndex('by_profile', (q) => q.eq('profile_id', profileId))
        .collect()
    ).map((g) => [g.project_id, g.level]),
  )

const taskRow = (t: T, id: string) =>
  t.run((ctx) =>
    ctx.db
      .query('issues')
      .withIndex('by_uuid', (q) => q.eq('id', id))
      .unique(),
  )

const teamRow = (t: T, id: string) =>
  t.run((ctx) =>
    ctx.db
      .query('teams')
      .withIndex('by_uuid', (q) => q.eq('id', id))
      .unique(),
  )

/* A leader row written straight to the table, as an older rule allowed,
 * with its copy of the person's name key and without moving the count. */
const plantLeaderRow = (fx: Fx, profile: Doc<'profiles'>) =>
  fx.t.run(async (ctx) => {
    await ctx.db.insert('team_members', {
      team_id: fx.team.id,
      profile_id: profile.id,
      is_leader: true,
      name_key: nameKey(profile.name),
    })
  })

/* A second team row in `orgId`, keyed and counted with no members. */
const plantTeam = (fx: Fx, orgId: string, name: string) =>
  fx.t.run(async (ctx) => {
    const id = uuid()
    const _id = await ctx.db.insert('teams', {
      id,
      org_id: orgId,
      name,
      name_key: nameKey(name),
      track_delay_default: true,
      created_at: NOW,
    })
    const team = await ctx.db.get(_id)
    if (team !== null) await insertTeamCount(ctx, team, 0)
    return id
  })

/* ------------------------------------------------------------- 1. lists */

/* The tables `read` queries through ctx.db.query, in order. */
async function tablesRead<R>(fx: Fx, read: (ctx: QueryCtx) => Promise<R>) {
  const tables: string[] = []
  const out = await fx.t.run(async (ctx) => {
    const db = new Proxy(ctx.db, {
      get(target, prop) {
        const value: unknown = Reflect.get(target, prop)
        if (prop === 'query') {
          return (table: 'profiles') => {
            tables.push(table)
            return target.query(table)
          }
        }
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    return await read({ ...ctx, db } as QueryCtx)
  })
  return { out, tables }
}

describe('listing teams', () => {
  it('lists each team with its count and its members with who leads it, alike on both surfaces', async () => {
    const fx = await setup()
    // an agent's leader row from before agents were refused grants nothing,
    // and a guest's old row is no membership at all, as on Team settings;
    // planted straight, neither moves the count
    await plantLeaderRow(fx, fx.agent)
    await plantLeaderRow(fx, fx.guest)
    const assembly = await plantTeam(fx, fx.org.id, 'Assembly')
    const hardware = { id: fx.team.id, name: 'Hardware', member_count: 3 }
    const expected = {
      next_cursor: null,
      teams: [{ id: assembly, name: 'Assembly', member_count: 0 }, hardware],
    }
    // a Viewer reads them like anyone in the organization
    const read = { callerId: fx.viewer.id, access: 'read' as const }
    const mcp = JSON.parse(await fx.t.query(internal.machine.mcp.listTeams, read))
    expect(mcp).toEqual(expected)
    expect(Object.keys(mcp.teams[1])).toEqual(['id', 'name', 'member_count'])
    expect(await fx.t.query(internal.machine.teams.restListTeams, read)).toEqual(expected)
    expect(
      await fx.t.query(internal.machine.teams.restGetTeam, { ...read, ref: fx.team.id }),
    ).toEqual(hardware)
    const members = {
      next_cursor: null,
      team: hardware,
      members: [
        { id: fx.admin.id, name: 'admin', leader: false },
        { id: fx.emil.id, name: 'emil', leader: false },
        { id: fx.agent.id, name: 'Relay', leader: false },
        { id: fx.user.id, name: 'user', leader: true },
      ],
    }
    expect(
      JSON.parse(
        await fx.t.query(internal.machine.mcp.listTeamMembers, { ...read, team_id: fx.team.id }),
      ),
    ).toEqual(members)
    expect(
      await fx.t.query(internal.machine.teams.restListTeamMembers, { ...read, ref: fx.team.id }),
    ).toEqual(members)
    // the old whole-team reader lists the same members
    const whole = await fx.t.run((ctx) => teamsJson(ctx, fx.viewer))
    expect(whole.map((t) => t.members)).toEqual([[], members.members])
  })

  it('reads no profile for a page of teams, and one for each member a page lists', async () => {
    const fx = await setup()
    const assembly = await plantTeam(fx, fx.org.id, 'Assembly')
    await fx.t.run(async (ctx) => {
      for (const who of [fx.pia, fx.emil, fx.viewer]) {
        await ctx.db.insert('team_members', {
          team_id: assembly,
          profile_id: who.id,
          is_leader: false,
          name_key: nameKey(who.name),
        })
      }
    })
    const paging = { limit: 50, cursor: null, search: '' }
    const teams = await tablesRead(fx, (ctx) => teamPage(ctx, fx.viewer, paging))
    expect(teams.out.teams.map((t) => t.name)).toEqual(['Assembly', 'Hardware'])
    expect(teams.tables.filter((t) => t === 'profiles')).toEqual([])
    const team = (await teamRow(fx.t, assembly)) as Doc<'teams'>
    const members = await tablesRead(fx, (ctx) => memberPage(ctx, fx.viewer, team, paging))
    expect(members.out.members.map((m) => m.name)).toEqual(['emil', 'pia', 'viewer'])
    // the unkeyed check reads no profile when every membership holds a copy
    expect(members.tables.filter((t) => t === 'profiles')).toEqual([
      'profiles',
      'profiles',
      'profiles',
    ])
    // a search that matches no member reads no profile
    const miss = await tablesRead(fx, (ctx) =>
      memberPage(ctx, fx.viewer, team, { ...paging, search: 'nobody here' }),
    )
    expect(miss.out).toMatchObject({ next_cursor: null, members: [] })
    expect(miss.tables.filter((t) => t === 'profiles')).toEqual([])
  })

  it('answers a team outside the organization like a missing one', async () => {
    const fx = await setup()
    const foreign = await plantTeam(fx, fx.otherOrg.id, 'Elsewhere')
    for (const ref of [foreign, uuid(), 'Hardware']) {
      await refused(
        fx.t.query(internal.machine.teams.restGetTeam, { ...as_(fx.user), ref }),
        'not_found',
        'team not found',
      )
    }
  })
})

/* -------------------------------------------------- 2. create and rename */

describe('creating and renaming teams', () => {
  it('lets an organization admin create a team on both surfaces, without narration', async () => {
    const fx = await setup()
    const mcp = await parsed(
      fx.t.mutation(internal.machine.teams.mcpSetTeam, { ...as_(fx.admin), name: '  Optics ' }),
    )
    // the new team's summary, counted from its new row, with no members array
    expect(mcp).toEqual({ id: mcp.id, name: 'Optics', member_count: 0, created: true })
    expect(await teamRow(fx.t, mcp.id as string)).toMatchObject({
      org_id: fx.org.id,
      name: 'Optics',
      track_delay_default: true,
    })
    const restOut = await fx.t.mutation(internal.machine.teams.restCreateTeam, {
      ...as_(fx.admin),
      body: JSON.stringify({ name: 'Firmware' }),
    })
    expect(restOut).toEqual({ id: restOut.id, name: 'Firmware', member_count: 0 })
    expect(await activityFor(fx.t, fx.org.id)).toEqual([])
  })

  it('refuses everyone else, and a blank name', async () => {
    const fx = await setup()
    for (const who of [fx.user, fx.agent, fx.viewer]) {
      await refused(
        fx.t.mutation(internal.machine.teams.mcpSetTeam, { ...as_(who), name: 'Coup' }),
        'forbidden',
        'only organization admins can create teams',
      )
    }
    await refused(
      fx.t.mutation(internal.machine.teams.mcpSetTeam, { ...as_(fx.admin), name: '   ' }),
      'rule',
      'a team name cannot be blank',
    )
    const post = (body: unknown) =>
      fx.t.mutation(internal.machine.teams.restCreateTeam, {
        ...as_(fx.admin),
        body: JSON.stringify(body),
      })
    await refused(post({}), 'bad_request', 'name is required')
    await refused(post({ name: 7 }), 'bad_request', 'name must be a string')
    // the app's create follows the same name rule
    await refused(
      as(fx.t, fx.admin).mutation(api.teams.create, { org_id: fx.org.id, id: uuid(), name: ' ' }),
      'rule',
      'a team name cannot be blank',
    )
  })

  it('lets an admin or a leader of the team rename it; others are refused', async () => {
    const fx = await setup()
    const rename = (name: string) =>
      fx.t.mutation(internal.machine.teams.mcpSetTeam, {
        ...as_(fx.user),
        team_id: fx.team.id.toUpperCase(),
        name,
      })
    const renamed = await parsed(rename(' HW '))
    expect(renamed).toEqual({ id: fx.team.id, name: 'HW', member_count: 3, created: false })
    await refused(rename('  '), 'rule', 'a team name cannot be blank')
    const patch = (who: Doc<'profiles'>, body: unknown, ref = fx.team.id) =>
      fx.t.mutation(internal.machine.teams.restUpdateTeam, {
        ...as_(who),
        ref,
        body: JSON.stringify(body),
      })
    await refused(patch(fx.admin, { name: ' ' }), 'rule', 'a team name cannot be blank')
    expect((await teamRow(fx.t, fx.team.id))?.name).toBe('HW')
    // a field REST does not change is refused, and the name stays
    await refused(
      patch(fx.admin, { name: 'Renamed', icon: 'zap' }),
      'bad_request',
      'unknown field "icon"; this request takes name, expected',
    )
    expect((await teamRow(fx.t, fx.team.id))?.name).toBe('HW')
    // names are trimmed
    expect(await patch(fx.admin, { name: ' Hardware ' })).toEqual({
      id: fx.team.id,
      name: 'Hardware',
      member_count: 3,
    })
    // an agent's leader row grants nothing, so the agent does not lead
    await plantLeaderRow(fx, fx.agent)
    for (const who of [fx.emil, fx.agent]) {
      await refused(patch(who, { name: 'Mine' }), 'forbidden', TEAM_RUNS_RULE)
    }
    await refused(patch(fx.admin, {}), 'bad_request', 'no recognized fields to update')
    await refused(patch(fx.admin, { name: 'X' }, uuid()), 'not_found', 'team not found')
    const missing = uuid()
    await refused(
      fx.t.mutation(internal.machine.teams.mcpSetTeam, {
        ...as_(fx.admin),
        team_id: missing,
        name: 'X',
      }),
      'not_found',
      `team "${missing}" not found in your organization`,
    )
    expect((await teamRow(fx.t, fx.team.id))?.name).toBe('Hardware')
    expect(await activityFor(fx.t, fx.org.id)).toEqual([])
  })
})

/* ------------------------------------------------ 3. members and leaders */

describe('adding members and leaders', () => {
  it('adds a member and makes them a leader in one call, signed by the surface', async () => {
    const fx = await setup()
    const put = (body: unknown) =>
      fx.t.mutation(internal.machine.teams.restPutMember, {
        ...rest(fx.user),
        ref: fx.team.id,
        user: fx.pia.id,
        body: body === undefined ? '' : JSON.stringify(body),
      })
    const user = { id: fx.pia.id, name: 'pia' }
    expect(await put(undefined)).toEqual({
      team_id: fx.team.id,
      user,
      leader: false,
      changed: true,
    })
    expect(await put({})).toMatchObject({ leader: false, changed: false })
    expect(await put({ leader: true })).toMatchObject({ leader: true, changed: true })
    const out = await parsed(
      fx.t.mutation(internal.machine.teams.mcpSetTeamMember, {
        ...as_(fx.admin),
        team_id: fx.team.id,
        user_id: fx.pia.id,
        member: true,
        leader: false,
      }),
    )
    expect(out).toEqual({
      team: { id: fx.team.id, name: 'Hardware' },
      user,
      member: true,
      leader: false,
      changed: true,
    })
    const events = await activityFor(fx.t, fx.org.id)
    expect(events.map((e) => [e.verb, e.target_id, e.detail, e.team_id])).toEqual([
      ['added', fx.pia.id, `to Hardware, ${VIA_REST}`, fx.team.id],
      ['made', fx.pia.id, `a leader of Hardware, ${VIA_REST}`, fx.team.id],
      ['demoted', fx.pia.id, 'from leader of Hardware, via MCP', fx.team.id],
    ])
  })

  it('never makes an agent, a viewer or a guest a leader, and then adds nobody', async () => {
    const fx = await setup()
    const put = (who: Doc<'profiles'>, body: unknown) =>
      fx.t.mutation(internal.machine.teams.restPutMember, {
        ...rest(fx.admin),
        ref: fx.team.id,
        user: who.id,
        body: JSON.stringify(body),
      })
    await refused(put(fx.agent, { leader: true }), 'rule', 'an agent cannot lead a team')
    await refused(put(fx.viewer, { leader: true }), 'forbidden', 'a viewer is never a team leader')
    await refused(put(fx.guest, {}), 'forbidden', 'a guest is never a team member')
    for (const who of [fx.agent, fx.viewer, fx.guest]) {
      expect(await membership(fx.t, fx.team.id, who.id)).toBeNull()
    }
    // as plain members, the agent and the viewer join
    for (const who of [fx.agent, fx.viewer]) {
      expect(await put(who, {})).toMatchObject({ leader: false, changed: true })
    }
    expect(await activityFor(fx.t, fx.org.id)).toHaveLength(2)
  })

  it('answers whether the user leads afterwards, so an old agent leader row reads false', async () => {
    const fx = await setup()
    await plantLeaderRow(fx, fx.agent)
    const put = (who: Doc<'profiles'>) =>
      fx.t.mutation(internal.machine.teams.restPutMember, {
        ...rest(fx.admin),
        ref: fx.team.id,
        user: who.id,
        body: '{}',
      })
    expect(await put(fx.agent)).toMatchObject({ leader: false, changed: false })
    expect(await put(fx.user)).toMatchObject({ leader: true, changed: false })
    const set = await parsed(
      fx.t.mutation(internal.machine.teams.mcpSetTeamMember, {
        ...as_(fx.admin),
        team_id: fx.team.id,
        user_id: fx.agent.id,
        member: true,
      }),
    )
    expect(set).toMatchObject({ member: true, leader: false, changed: false })
  })

  it('lets only a person who runs the team change its members', async () => {
    const fx = await setup()
    // an agent with an older leader row is refused as an agent, like any agent
    await plantLeaderRow(fx, fx.agent)
    const set = (who: Doc<'profiles'>, args: { member: boolean; leader?: boolean }) =>
      fx.t.mutation(internal.machine.teams.mcpSetTeamMember, {
        ...as_(who),
        team_id: fx.team.id,
        user_id: fx.pia.id,
        ...args,
      })
    for (const args of [{ member: true }, { member: true, leader: true }, { member: false }]) {
      await refused(set(fx.agent, args), 'forbidden', ACCESS_NEEDS_A_PERSON)
      await refused(set(fx.emil, args), 'forbidden', TEAM_RUNS_RULE)
    }
    await refused(
      fx.t.mutation(internal.machine.teams.restDeleteMember, {
        ...rest(fx.agent),
        ref: fx.team.id,
        user: fx.emil.id,
        body: '',
      }),
      'forbidden',
      ACCESS_NEEDS_A_PERSON,
    )
    expect(await membership(fx.t, fx.team.id, fx.pia.id)).toBeNull()
    expect(await membership(fx.t, fx.team.id, fx.emil.id)).not.toBeNull()
  })

  it('refuses arguments that do not fit the change, and people outside the organization', async () => {
    const fx = await setup()
    const set = (args: Json) =>
      fx.t.mutation(internal.machine.teams.mcpSetTeamMember, {
        ...as_(fx.admin),
        team_id: fx.team.id,
        user_id: fx.pia.id,
        member: true,
        ...args,
      })
    await refused(
      set({ member: false, leader: true }),
      'bad_request',
      'leader applies only when member is true',
    )
    await refused(
      set({ on_held_tasks: 'leave' }),
      'bad_request',
      'on_held_tasks applies only when member is false',
    )
    await refused(
      set({ user_id: fx.otherAdmin.id }),
      'bad_request',
      `user "${fx.otherAdmin.id}" not found in your organization`,
    )
    const put = (user: string, body: string) =>
      fx.t.mutation(internal.machine.teams.restPutMember, {
        ...rest(fx.admin),
        ref: fx.team.id,
        user,
        body,
      })
    await refused(put(fx.otherAdmin.id, ''), 'not_found', 'user not found')
    await refused(put(fx.pia.id, '{"leader":"yes"}'), 'bad_request', 'leader must be a boolean')
    expect(await membership(fx.t, fx.team.id, fx.pia.id)).toBeNull()
  })
})

/* -------------------------------------------- 4. removing settles tasks */

const del = (fx: Fx, who: Doc<'profiles'>, body: unknown) =>
  fx.t.mutation(internal.machine.teams.restDeleteMember, {
    ...rest(who),
    ref: fx.team.id,
    user: fx.emil.id,
    body: body === undefined ? '' : JSON.stringify(body),
  })

const holding = (task: Doc<'issues'>, userId: string, role: 'assignee' | 'reviewer') => ({
  id: task.id,
  key: `QN-${task.num}`,
  title: task.title,
  user_id: userId,
  role,
})

describe('removing a member settles their open tasks', () => {
  it('leaves the tasks by default and lists them, and Done work is not listed', async () => {
    const fx = await setup()
    expect(await del(fx, fx.user, undefined)).toEqual({
      team_id: fx.team.id,
      user: { id: fx.emil.id, name: 'emil' },
      removed: true,
      stranded: [
        holding(fx.open, fx.emil.id, 'assignee'),
        holding(fx.reviewing, fx.emil.id, 'reviewer'),
      ],
      kept_as_viewer: [],
      reassigned: [],
      hidden: { tasks: 0, user_ids: [] },
    })
    expect(await membership(fx.t, fx.team.id, fx.emil.id)).toBeNull()
    expect((await taskRow(fx.t, fx.open.id))?.assignee_id).toBe(fx.emil.id)
    expect((await activityFor(fx.t, fx.org.id)).map((e) => [e.verb, e.detail])).toEqual([
      ['removed', `from Hardware, ${VIA_REST}`],
    ])
    // removing them again changes nothing
    expect(await del(fx, fx.user, undefined)).toMatchObject({ removed: false, stranded: [] })
  })

  it('counts the tasks a remover cannot see in hidden with their holders, over REST and MCP', async () => {
    const fx = await setup()
    // Ada, an admin who takes part in no project, runs the team and reads
    // none of FW's tasks
    const ada = await plantSeat(fx.t, {
      org_id: fx.org.id,
      name: 'Ada',
      org_role: 'admin',
      accepted_at: NOW,
    })
    const viaRest = await del(fx, ada, undefined)
    expect(viaRest).toMatchObject({
      removed: true,
      stranded: [],
      reassigned: [],
      hidden: { tasks: 2, user_ids: [fx.emil.id] },
    })
    await fx.t.run((ctx) =>
      ctx.db.insert('team_members', {
        team_id: fx.team.id,
        profile_id: fx.emil.id,
        is_leader: false,
      }),
    )
    const viaMcp = JSON.parse(
      await fx.t.mutation(internal.machine.teams.mcpSetTeamMember, {
        ...as_(ada),
        team_id: fx.team.id,
        user_id: fx.emil.id,
        member: false,
      }),
    ) as Record<string, unknown>
    expect(viaMcp).toMatchObject({ stranded: [], hidden: { tasks: 2, user_ids: [fx.emil.id] } })
    for (const out of [viaRest, viaMcp])
      for (const task of [fx.open, fx.reviewing]) expect(JSON.stringify(out)).not.toContain(task.id)
  })

  it('keeps them as a Viewer of the project the team shared', async () => {
    const fx = await setup()
    const out = await parsed(
      fx.t.mutation(internal.machine.teams.mcpSetTeamMember, {
        ...as_(fx.admin),
        team_id: fx.team.id,
        user_id: fx.emil.id,
        member: false,
        on_held_tasks: 'keep_as_viewer',
      }),
    )
    expect(out).toMatchObject({
      member: false,
      leader: false,
      changed: true,
      stranded: [],
      kept_as_viewer: [fx.emil.id],
      reassigned: [],
    })
    // the team shared TBED, which showed the FW tasks
    expect(await grantsOf(fx.t, fx.emil.id)).toEqual([[fx.meta.id, 'viewer']])
    expect(
      (await activityFor(fx.t, fx.org.id)).map((e) => [e.verb, e.target_id, e.detail]),
    ).toEqual([
      ['changed access on', fx.meta.id, 'via MCP'],
      ['removed', fx.emil.id, 'from Hardware, via MCP'],
    ])
  })

  it('keeps the Viewer grant on a sub-project the team shared itself', async () => {
    const fx = await setup()
    await fx.t.run(async (ctx) => {
      await ctx.db.insert('project_team_access', {
        project_id: fx.sub2.id,
        team_id: fx.team.id,
        level: 'user',
      })
      // the TBED share goes, so only PCB stays in the team's reach
      const share = await ctx.db
        .query('project_team_access')
        .withIndex('by_project_team', (q) =>
          q.eq('project_id', fx.meta.id).eq('team_id', fx.team.id),
        )
        .unique()
      if (share !== null) await ctx.db.delete(share._id)
    })
    const there = await plantIssue(fx.t, {
      org_id: fx.org.id,
      project_id: fx.sub2.id,
      assignee_id: fx.emil.id,
    })
    expect(await del(fx, fx.user, { on_held_tasks: 'keep_as_viewer' })).toMatchObject({
      kept_as_viewer: [fx.emil.id],
      stranded: [],
    })
    expect(await grantsOf(fx.t, fx.emil.id)).toEqual([[fx.sub2.id, 'viewer']])
    expect((await taskRow(fx.t, there.id))?.assignee_id).toBe(fx.emil.id)
  })

  it('hands the tasks over, or changes nothing when one cannot be handed over', async () => {
    const fx = await setup()
    await refused(
      del(fx, fx.user, { on_held_tasks: { reassign_to: fx.viewer.id } }),
      'rule',
      'a task can only be assigned to an active user with User or Lead access to its project',
    )
    // nor to the member who loses sight of them
    await refused(
      del(fx, fx.user, { on_held_tasks: { reassign_to: fx.emil.id } }),
      'rule',
      'a task can only be assigned to an active user with User or Lead access to its project',
    )
    expect(await membership(fx.t, fx.team.id, fx.emil.id)).not.toBeNull()
    expect((await taskRow(fx.t, fx.open.id))?.assignee_id).toBe(fx.emil.id)
    expect((await taskRow(fx.t, fx.reviewing.id))?.reviewer_id).toBe(fx.emil.id)
    const out = await del(fx, fx.user, { on_held_tasks: { reassign_to: fx.pia.id.toUpperCase() } })
    expect(out).toMatchObject({ removed: true, stranded: [], kept_as_viewer: [] })
    expect((out.reassigned as Json[]).map((h) => [h.id, h.role])).toEqual([
      [fx.open.id, 'assignee'],
      [fx.reviewing.id, 'reviewer'],
    ])
    expect((await taskRow(fx.t, fx.open.id))?.assignee_id).toBe(fx.pia.id)
    expect((await taskRow(fx.t, fx.reviewing.id))?.reviewer_id).toBe(fx.pia.id)
    expect((await taskRow(fx.t, fx.done.id))?.assignee_id).toBe(fx.emil.id)
  })

  it('refuses to keep a Viewer on a project the leader cannot share, and changes nothing', async () => {
    const fx = await setup()
    // Pia leads Hardware but not TBED, where the Viewer grant would go
    await fx.t.run(async (ctx) => {
      await ctx.db.insert('team_members', {
        team_id: fx.team.id,
        profile_id: fx.pia.id,
        is_leader: true,
      })
    })
    await refused(
      del(fx, fx.pia, { on_held_tasks: 'keep_as_viewer' }),
      'forbidden',
      'no permission to manage users on this project',
    )
    // the app's removal window tells this refusal from one of the removal
    const keeping = await expectRefusal(
      as(fx.t, fx.pia).mutation(api.teams.removeMember, {
        org_id: fx.org.id,
        team_id: fx.team.id,
        profile_id: fx.emil.id,
        on_held_tasks: 'keep_as_viewer',
      }),
      'forbidden',
    )
    expect((keeping.data as Refusal).reason).toBe('held_tasks')
    expect(await membership(fx.t, fx.team.id, fx.emil.id)).not.toBeNull()
    expect(await grantsOf(fx.t, fx.emil.id)).toEqual([])
    // leaving the tasks needs no project authority, as in the app
    expect(await del(fx, fx.pia, undefined)).toMatchObject({ removed: true })
  })

  it('lists nothing for a member who keeps sight through their own grant', async () => {
    const fx = await setup()
    await fx.t.run(async (ctx) => {
      await ctx.db.insert('project_access', {
        project_id: fx.meta.id,
        profile_id: fx.emil.id,
        level: 'user',
      })
    })
    expect(await del(fx, fx.user, { on_held_tasks: 'keep_as_viewer' })).toMatchObject({
      removed: true,
      stranded: [],
      kept_as_viewer: [],
    })
    expect(await grantsOf(fx.t, fx.emil.id)).toEqual([[fx.meta.id, 'user']])
  })

  it("runs the app's removal through the same rule, leaving the tasks by default", async () => {
    const fx = await setup()
    const remove = (on_held_tasks?: 'keep_as_viewer') =>
      as(fx.t, fx.user).mutation(api.teams.removeMember, {
        org_id: fx.org.id,
        team_id: fx.team.id,
        profile_id: fx.emil.id,
        ...(on_held_tasks === undefined ? {} : { on_held_tasks }),
      })
    await remove('keep_as_viewer')
    expect(await grantsOf(fx.t, fx.emil.id)).toEqual([[fx.meta.id, 'viewer']])
    expect((await activityFor(fx.t, fx.org.id)).map((e) => [e.verb, e.detail])).toEqual([
      ['changed access on', undefined],
      ['removed', 'from Hardware'],
    ])
    // back in the team without the Viewer grant, then removed with no choice
    await fx.t.run(async (ctx) => {
      await ctx.db.insert('team_members', {
        team_id: fx.team.id,
        profile_id: fx.emil.id,
        is_leader: false,
      })
      for (const g of await ctx.db
        .query('project_access')
        .withIndex('by_profile', (q) => q.eq('profile_id', fx.emil.id))
        .collect()) {
        await ctx.db.delete(g._id)
      }
    })
    await remove()
    expect(await membership(fx.t, fx.team.id, fx.emil.id)).toBeNull()
    expect(await grantsOf(fx.t, fx.emil.id)).toEqual([])
    expect((await taskRow(fx.t, fx.open.id))?.assignee_id).toBe(fx.emil.id)
  })
})

/* The app's deletion of Hardware as the admin. `held` is 'keep_as_viewer'
 * or the user to hand the tasks to (null for nobody); absent leaves them. */
function deleteHardware(fx: Fx, held?: string | null) {
  return as(fx.t, fx.admin).mutation(api.teams.deleteDeep, {
    org_id: fx.org.id,
    id: fx.team.id,
    ...(held === undefined
      ? {}
      : { on_held_tasks: held === 'keep_as_viewer' ? held : { reassign_to: held } }),
  })
}

/* deleteTeamCore deleting Hardware as the admin, with the tables it queried. */
async function deleteCounting(fx: Fx, held: 'leave' | 'keep_as_viewer'): Promise<string[]> {
  const tables: string[] = []
  await fx.t.run(async (ctx) => {
    const db = new Proxy(ctx.db, {
      get(target, prop) {
        const value: unknown = Reflect.get(target, prop)
        if (prop === 'query') {
          return (table: 'profiles') => {
            tables.push(table)
            return target.query(table)
          }
        }
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    await deleteTeamCore({ ...ctx, db } as MutationCtx, {
      me: fx.admin,
      team: fx.team,
      held,
      now: NOW,
    })
  })
  return tables
}

/* What deleting Hardware takes away: the team, its memberships and shares. */
const hardwareLeft = (fx: Fx) =>
  fx.t.run(async (ctx) => ({
    team: await ctx.db
      .query('teams')
      .withIndex('by_uuid', (q) => q.eq('id', fx.team.id))
      .unique(),
    members: (
      await ctx.db
        .query('team_members')
        .withIndex('by_team', (q) => q.eq('team_id', fx.team.id))
        .collect()
    ).length,
    shares: (
      await ctx.db
        .query('project_team_access')
        .withIndex('by_team', (q) => q.eq('team_id', fx.team.id))
        .collect()
    ).length,
  }))

describe("deleting a team settles its members' open tasks", () => {
  it('leaves the tasks by default, and narrates nothing', async () => {
    const fx = await setup()
    await plantTeam(fx, fx.org.id, 'Design')
    await deleteHardware(fx)
    expect(await hardwareLeft(fx)).toEqual({ team: null, members: 0, shares: 0 })
    expect((await taskRow(fx.t, fx.open.id))?.assignee_id).toBe(fx.emil.id)
    expect(await grantsOf(fx.t, fx.emil.id)).toEqual([])
    expect(await activityFor(fx.t, fx.org.id)).toEqual([])
  })

  it('keeps the members as Viewers of the project the team shared, in the same write', async () => {
    const fx = await setup()
    await plantTeam(fx, fx.org.id, 'Design')
    await deleteHardware(fx, 'keep_as_viewer')
    expect(await hardwareLeft(fx)).toEqual({ team: null, members: 0, shares: 0 })
    // the team shared TBED, which showed the FW tasks
    expect(await grantsOf(fx.t, fx.emil.id)).toEqual([[fx.meta.id, 'viewer']])
    expect((await taskRow(fx.t, fx.open.id))?.assignee_id).toBe(fx.emil.id)
    expect(
      (await activityFor(fx.t, fx.org.id)).map((e) => [e.verb, e.target_id, e.detail]),
    ).toEqual([['changed access on', fx.meta.id, undefined]])
  })

  it('keeps the Viewer grant on a sub-project the team shared itself, read before its shares go', async () => {
    const fx = await setup()
    await plantTeam(fx, fx.org.id, 'Design')
    await fx.t.run(async (ctx) => {
      await ctx.db.insert('project_team_access', {
        project_id: fx.sub.id,
        team_id: fx.team.id,
        level: 'user',
      })
      const share = await ctx.db
        .query('project_team_access')
        .withIndex('by_project_team', (q) =>
          q.eq('project_id', fx.meta.id).eq('team_id', fx.team.id),
        )
        .unique()
      if (share !== null) await ctx.db.delete(share._id)
    })
    await deleteHardware(fx, 'keep_as_viewer')
    expect(await grantsOf(fx.t, fx.emil.id)).toEqual([[fx.sub.id, 'viewer']])
  })

  it('hands the tasks over, or keeps the team and every task when one cannot be handed over', async () => {
    const fx = await setup()
    await plantTeam(fx, fx.org.id, 'Design')
    await refused(
      deleteHardware(fx, fx.viewer.id),
      'rule',
      'a task can only be assigned to an active user with User or Lead access to its project',
    )
    // nor to the member who loses sight of them
    const e = await expectRefusal(deleteHardware(fx, fx.emil.id), 'rule')
    expect((e.data as Refusal).reason).toBe('held_tasks')
    expect(await hardwareLeft(fx)).toMatchObject({ members: 3, shares: 1 })
    expect((await hardwareLeft(fx)).team).not.toBeNull()
    expect((await taskRow(fx.t, fx.open.id))?.assignee_id).toBe(fx.emil.id)
    expect((await taskRow(fx.t, fx.reviewing.id))?.reviewer_id).toBe(fx.emil.id)
    await deleteHardware(fx, fx.pia.id)
    expect(await hardwareLeft(fx)).toEqual({ team: null, members: 0, shares: 0 })
    expect((await taskRow(fx.t, fx.open.id))?.assignee_id).toBe(fx.pia.id)
    expect((await taskRow(fx.t, fx.reviewing.id))?.reviewer_id).toBe(fx.pia.id)
    expect((await taskRow(fx.t, fx.done.id))?.assignee_id).toBe(fx.emil.id)
    // Unassigned clears them instead
    const fy = await setup()
    await plantTeam(fy, fy.org.id, 'Design')
    await deleteHardware(fy, null)
    expect((await taskRow(fy.t, fy.open.id))?.assignee_id).toBeUndefined()
  })

  it('reads the organization profiles once, however many members the team has', async () => {
    const fx = await setup()
    await plantTeam(fx, fx.org.id, 'Design')
    await fx.t.run(async (ctx) => {
      for (const who of [fx.pia, fx.viewer]) {
        await ctx.db.insert('team_members', {
          team_id: fx.team.id,
          profile_id: who.id,
          is_leader: false,
        })
      }
    })
    const tables = await deleteCounting(fx, 'keep_as_viewer')
    expect(await hardwareLeft(fx)).toEqual({ team: null, members: 0, shares: 0 })
    expect(await grantsOf(fx.t, fx.emil.id)).toEqual([[fx.meta.id, 'viewer']])
    expect(tables.filter((t) => t === 'profiles')).toEqual(['profiles'])
  })

  it('deletes without reading tasks or people when the tasks stay with their holders', async () => {
    const fx = await setup()
    await plantTeam(fx, fx.org.id, 'Design')
    const tables = await deleteCounting(fx, 'leave')
    expect(await hardwareLeft(fx)).toEqual({ team: null, members: 0, shares: 0 })
    expect(tables.filter((t) => t === 'issues' || t === 'profiles')).toEqual([])
  })

  it('keeps each member as a Viewer of the shared projects that hold their own tasks', async () => {
    const fx = await setup()
    await plantTeam(fx, fx.org.id, 'Design')
    const ola = await plantSeat(fx.t, {
      org_id: fx.org.id,
      name: 'ola',
      email: 'ola@testbed.test',
      auth_user_id: `auth_ola_${fx.org.id}`,
      accepted_at: NOW,
    })
    // Hardware shares FW and PCB themselves rather than TBED
    await fx.t.run(async (ctx) => {
      await ctx.db.insert('team_members', {
        team_id: fx.team.id,
        profile_id: ola.id,
        is_leader: false,
      })
      for (const project_id of [fx.sub.id, fx.sub2.id])
        await ctx.db.insert('project_team_access', {
          project_id,
          team_id: fx.team.id,
          level: 'user',
        })
      const share = await ctx.db
        .query('project_team_access')
        .withIndex('by_project_team', (q) =>
          q.eq('project_id', fx.meta.id).eq('team_id', fx.team.id),
        )
        .unique()
      if (share !== null) await ctx.db.delete(share._id)
    })
    await plantIssue(fx.t, { org_id: fx.org.id, project_id: fx.sub2.id, assignee_id: ola.id })
    await deleteHardware(fx, 'keep_as_viewer')
    expect(await grantsOf(fx.t, fx.emil.id)).toEqual([[fx.sub.id, 'viewer']])
    expect(await grantsOf(fx.t, ola.id)).toEqual([[fx.sub2.id, 'viewer']])
  })

  /* How many room checks deleting the setup's Hardware with keep_as_viewer
   * makes before its Viewer grants: every read that finds who loses sight and
   * the deletion itself (model/projectAccess.ts removeAndFindLost,
   * model/cascade.ts deleteTeamDeep). Counted in a run stopped, and rolled
   * back, at the first grant, which checks twice first: for its project and
   * for the grant. */
  async function sightChecks(fx: Fx): Promise<number> {
    let checks = 0
    let atGrant = -1
    await fx.t
      .run(async (ctx) => {
        const db = new Proxy(ctx.db, {
          get(target, prop) {
            const value: unknown = Reflect.get(target, prop)
            if (prop === 'insert') {
              return (...args: unknown[]) => {
                if (args[0] === 'project_access') {
                  atGrant = checks
                  throw new Error('first grant')
                }
                return Reflect.apply(target.insert, target, args)
              }
            }
            return typeof value === 'function' ? value.bind(target) : value
          },
        })
        await deleteTeamCore(
          {
            ...ctx,
            db,
            meta: {
              getTransactionMetrics: async () => {
                checks++
                return { databaseQueries: { used: 0, remaining: 100 } }
              },
            },
          } as unknown as MutationCtx,
          { me: fx.admin, team: fx.team, held: 'keep_as_viewer', now: NOW },
        )
      })
      .catch((e: unknown) => {
        if (!String(e).includes('first grant')) throw e
      })
    expect((await hardwareLeft(fx)).team).not.toBeNull()
    return atGrant - 2
  }

  it('refuses a removal whose sight would fill the transaction, and keeps the team', async () => {
    const fx = await setup()
    await plantTeam(fx, fx.org.id, 'Design')
    // the deployment reports the transaction nearly full from the start
    const e = await expectRefusal(
      fx.t.run((ctx) =>
        deleteTeamCore(
          {
            ...ctx,
            meta: {
              getTransactionMetrics: async () => ({ databaseQueries: { used: 99, remaining: 1 } }),
            },
          } as unknown as MutationCtx,
          { me: fx.admin, team: fx.team, held: 'keep_as_viewer', now: NOW },
        ),
      ),
      'rule',
    )
    expect((e.data as Refusal).message).toBe(REMOVAL_FULL)
    expect((e.data as Refusal).reason).toBeUndefined()
    expect(await hardwareLeft(fx)).toMatchObject({ members: 3, shares: 1 })
  })

  it('refuses Viewer grants that would fill the transaction, and keeps the team', async () => {
    const fx = await setup()
    await plantTeam(fx, fx.org.id, 'Design')
    // the deployment reports the transaction nearly full before the first
    // grant, once Emil's sight has been worked out
    const sight = await sightChecks(fx)
    let checks = 0
    const e = await expectRefusal(
      fx.t.run((ctx) =>
        deleteTeamCore(
          {
            ...ctx,
            meta: {
              getTransactionMetrics: async () => ({
                databaseQueries:
                  ++checks > sight ? { used: 99, remaining: 1 } : { used: 0, remaining: 100 },
              }),
            },
          } as unknown as MutationCtx,
          { me: fx.admin, team: fx.team, held: 'keep_as_viewer', now: NOW },
        ),
      ),
      'rule',
    )
    expect((e.data as Refusal).message).toBe(KEEP_TOO_LARGE)
    // the app quotes the sentence rather than blaming one grant
    expect((e.data as Refusal).reason).toBeUndefined()
    expect(await hardwareLeft(fx)).toMatchObject({ members: 3, shares: 1 })
    expect(await grantsOf(fx.t, fx.emil.id)).toEqual([])
  })

  it('checks the room only for each new Viewer grant and project, not for each task', async () => {
    const fx = await setup()
    await plantTeam(fx, fx.org.id, 'Design')
    // Emil's third task in FW needs the same grant on TBED as the first two
    await plantIssue(fx.t, { org_id: fx.org.id, project_id: fx.sub.id, assignee_id: fx.emil.id })
    // the transaction reads as full from the fourth check after his sight
    // on: the project, the grant, and the reach rows of the grants
    // (model/projectNav.ts grantBatch)
    const sight = await sightChecks(fx)
    let checks = 0
    await fx.t.run((ctx) =>
      deleteTeamCore(
        {
          ...ctx,
          meta: {
            getTransactionMetrics: async () => ({
              databaseQueries:
                ++checks > sight + 3 ? { used: 99, remaining: 1 } : { used: 0, remaining: 100 },
            }),
          },
        } as unknown as MutationCtx,
        { me: fx.admin, team: fx.team, held: 'keep_as_viewer', now: NOW },
      ),
    )
    expect(checks).toBe(sight + 3)
    expect(await grantsOf(fx.t, fx.emil.id)).toEqual([[fx.meta.id, 'viewer']])
  })

  it(`deletes a team with ${LIMITS.teamDeleteRows.max} memberships and shares, and refuses one more before reading anything else`, async () => {
    const fx = await setup()
    await plantTeam(fx, fx.org.id, 'Design')
    // Hardware has three members and one share; profiles need not exist
    const plant = (n: number) =>
      fx.t.run(async (ctx) => {
        for (let i = 0; i < n; i++)
          await ctx.db.insert('team_members', {
            team_id: fx.team.id,
            profile_id: uuid(),
            is_leader: false,
          })
      })
    // one row past the bound: 3 + (MAX - 3) memberships and the share
    await plant(LIMITS.teamDeleteRows.max - 3)
    const e = await expectRefusal(deleteHardware(fx, 'keep_as_viewer'), 'rule')
    expect((e.data as Refusal).message).toBe(LIMITS.teamDeleteRows.refusal)
    await refused(
      as(fx.t, fx.admin).mutation(api.teams.deleteDeep, {
        org_id: fx.org.id,
        id: fx.team.id,
        on_held_tasks: 'leave',
      }),
      'rule',
      LIMITS.teamDeleteRows.refusal,
    )
    expect(await hardwareLeft(fx)).toMatchObject({ members: LIMITS.teamDeleteRows.max, shares: 1 })
    // at the bound it fits
    await fx.t.run(async (ctx) => {
      const one = await ctx.db
        .query('team_members')
        .withIndex('by_team', (q) => q.eq('team_id', fx.team.id))
        .first()
      if (one !== null) await ctx.db.delete(one._id)
    })
    await as(fx.t, fx.admin).mutation(api.teams.deleteDeep, {
      org_id: fx.org.id,
      id: fx.team.id,
      on_held_tasks: 'leave',
    })
    expect(await hardwareLeft(fx)).toMatchObject({ team: null, members: 0, shares: 0 })
  }, 60_000)

  it('reads a legacy owned project once, however long its old description', async () => {
    const t = newT({ transactionLimits: true })
    const f = await withReadingAdmin(t)
    await t.run(async (ctx) => {
      await ctx.db.insert('teams', {
        id: uuid(),
        org_id: f.org.id,
        name: 'Design',
        track_delay_default: false,
        created_at: NOW,
      })
    })
    // eight projects stored before the description cap, 900 KiB each: read
    // twice they pass Convex's 16 MiB
    for (let i = 0; i < 8; i++)
      await t.run((ctx) =>
        ctx.db.insert('projects', {
          id: uuid(),
          org_id: f.org.id,
          type: 'meta',
          key: `OLD${i}`,
          name: `Old ${i}`,
          description: 'x'.repeat(900 * 1024),
          sort_order: 10 + i,
          num: 10 + i,
          track_delay: false,
          created_at: NOW,
          team_id: f.team.id,
        }),
      )
    await as(t, f.admin).mutation(api.teams.deleteDeep, {
      org_id: f.org.id,
      id: f.team.id,
      on_held_tasks: 'leave',
    })
    const owned = await t.run((ctx) =>
      ctx.db
        .query('projects')
        .withIndex('by_team', (q) => q.eq('team_id', f.team.id))
        .collect(),
    )
    expect(owned).toEqual([])
  }, 60_000)

  it('checks the room every 100 rows while a deletion that settles tasks deletes them', async () => {
    const fx = await setup()
    let checks = 0
    await fx.t.run(async (ctx) => {
      for (let i = 0; i < 250; i++)
        await ctx.db.insert('team_members', {
          team_id: fx.team.id,
          profile_id: uuid(),
          is_leader: false,
        })
      await deleteTeamDeep(ctx, {
        team: fx.team,
        actor: fx.admin,
        now: NOW,
        guard: async () => {
          checks++
        },
      })
    })
    // 254 rows: three members, one share and 250 more
    expect(checks).toBe(3)
  })

  it('refuses the last team and anyone but an admin before anything is settled', async () => {
    const fx = await setup()
    // handing the tasks to the Viewer would be refused with its own sentence
    await refused(deleteHardware(fx, fx.viewer.id), 'rule', LAST_TEAM_RULE)
    await plantTeam(fx, fx.org.id, 'Design')
    // the fixture's user leads Hardware and TBED but is no organization admin
    await refused(
      as(fx.t, fx.user).mutation(api.teams.deleteDeep, {
        org_id: fx.org.id,
        id: fx.team.id,
        on_held_tasks: { reassign_to: fx.viewer.id },
      }),
      'rule',
      'only organization admins can delete teams',
    )
    expect((await hardwareLeft(fx)).team).not.toBeNull()
    expect((await taskRow(fx.t, fx.open.id))?.assignee_id).toBe(fx.emil.id)
  })
})

/* ------------------------------------------------------- 5. over HTTP */

/* A request through the deployment's HTTP routes as `person`, with a new
 * personal token that writes. `call` answers a REST status and parsed body,
 * `tool` one MCP tools/call result. */
async function httpAs(fx: Fx, person: Doc<'profiles'>) {
  const token = `qvt_${uuid().replace(/-/g, '')}${'0'.repeat(16)}`
  const token_hash = await sha256hex(token)
  await fx.t.run((ctx) =>
    ctx.db.insert('mcp_tokens', {
      id: uuid(),
      profile_id: person.id,
      name: 'Leader token',
      token_prefix: token.slice(0, 11),
      token_hash,
      access: 'write',
      created_at: NOW,
    }),
  )
  const send = (method: string, path: string, headers: Record<string, string>, body?: unknown) =>
    (
      fx.t as unknown as {
        fetch(
          path: string,
          init: { method: string; headers: Record<string, string>; body?: string },
        ): Promise<{ status: number; text(): Promise<string> }>
      }
    ).fetch(path, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await send(method, path, {}, body)
    return { status: res.status, body: JSON.parse(await res.text()) as unknown }
  }
  const tool = async (name: string, args: Json) => {
    const res = await send(
      'POST',
      '/mcp',
      { 'Mcp-Method': 'tools/call', 'Mcp-Name': name },
      {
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
      },
    )
    const body = JSON.parse(await res.text()) as {
      result: { content: { text: string }[]; isError?: boolean }
    }
    return { text: body.result.content[0].text, isError: body.result.isError === true }
  }
  return { call, tool }
}

describe('team routes over HTTP', () => {
  it('keeps accepting older clients that omit the guard after a recipient change', async () => {
    const fx = await setup()
    const { call, tool } = await httpAs(fx, fx.user)
    const path = `/v1/teams/${fx.team.id}/members/${fx.pia.id}`
    await fx.t.run((ctx) => ctx.db.patch(fx.pia._id, { invitation_revision: uuid() }))
    expect(await call('PUT', path)).toMatchObject({ status: 200, body: { changed: true } })
    const removed = await tool('set_team_member', {
      team_id: fx.team.id,
      user_id: fx.pia.id,
      member: false,
    })
    expect(JSON.parse(removed.text)).toMatchObject({ member: false, changed: true })
  })

  it('guards adding, promoting and removing the selected team member over REST and MCP', async () => {
    const fx = await setup()
    const { call, tool } = await httpAs(fx, fx.user)
    const path = `/v1/teams/${fx.team.id}/members/${fx.pia.id}`
    const revision = uuid()
    await fx.t.run((ctx) => ctx.db.patch(fx.pia._id, { invitation_revision: revision }))
    const member = { team_id: fx.team.id, user_id: fx.pia.id, expected_recipient: null }
    const changed = 'The invitation recipient changed. Select the person again before saving.'
    const stale = { status: 400, body: { error: changed } }
    expect(await call('PUT', path, { expected_recipient: null })).toEqual(stale)
    expect(await call('PUT', path, { expected_recipient: revision })).toMatchObject({
      status: 200,
      body: { leader: false, changed: true },
    })
    expect(await tool('set_team_member', { ...member, member: true, leader: true })).toEqual({
      isError: true,
      text: changed,
    })
    expect(await tool('set_team_member', { ...member, member: false })).toEqual({
      isError: true,
      text: changed,
    })
    expect(await call('DELETE', path, { expected_recipient: uuid() })).toEqual(stale)
    expect(await membership(fx.t, fx.team.id, fx.pia.id)).toMatchObject({ is_leader: false })
    const removed = await tool('set_team_member', {
      ...member,
      member: false,
      expected_recipient: revision,
    })
    expect(JSON.parse(removed.text)).toMatchObject({ member: false, changed: true })
  })

  it('checks the people who would get Viewer grants when removing a team share', async () => {
    const fx = await setup()
    const { call, tool } = await httpAs(fx, fx.user)
    const revision = uuid()
    await fx.t.run((ctx) => ctx.db.patch(fx.emil._id, { invitation_revision: revision }))
    const changed = 'The invitation recipient changed. Select the person again before saving.'
    const path = `/v1/projects/TBED/access/teams/${fx.team.id}`
    const keep = (expected_recipients: Json) => ({
      on_held_tasks: 'keep_as_viewer',
      expected_recipients,
    })
    const remove = (recipients: Json) =>
      tool('set_project_access', {
        project: 'TBED',
        team_id: fx.team.id,
        level: null,
        ...keep(recipients),
      })
    expect(await call('DELETE', path, keep({ [fx.emil.id]: null }))).toEqual({
      status: 400,
      body: { error: changed },
    })
    expect(await remove({ [fx.user.id]: null })).toEqual({ isError: true, text: changed })
    expect(await grantsOf(fx.t, fx.emil.id)).toEqual([])
    const removed = await remove({ [fx.emil.id.toUpperCase()]: revision, [uuid()]: uuid() })
    expect(JSON.parse(removed.text)).toMatchObject({ changed: true, kept_as_viewer: [fx.emil.id] })
  })

  it('checks the replacement before handing over a departing member’s tasks', async () => {
    const fx = await setup()
    const { call, tool } = await httpAs(fx, fx.user)
    const revision = uuid()
    await fx.t.run((ctx) => ctx.db.patch(fx.pia._id, { invitation_revision: revision }))
    const changed = 'The invitation recipient changed. Select the person again before saving.'
    const path = `/v1/teams/${fx.team.id}/members/${fx.emil.id}`
    const handover = {
      expected_recipient: null,
      on_held_tasks: { reassign_to: fx.pia.id },
      expected_recipients: { [fx.emil.id]: null, [fx.pia.id]: revision },
    }
    expect(
      await call('DELETE', path, { ...handover, expected_recipients: { [fx.emil.id]: null } }),
    ).toEqual({ status: 400, body: { error: changed } })
    expect(
      await tool('set_team_member', {
        team_id: fx.team.id,
        user_id: fx.emil.id,
        member: false,
        ...handover,
        expected_recipients: { [fx.emil.id]: null, [fx.pia.id]: null },
      }),
    ).toEqual({ isError: true, text: changed })
    expect((await taskRow(fx.t, fx.open.id))?.assignee_id).toBe(fx.emil.id)
    expect(await call('DELETE', path, handover)).toMatchObject({
      status: 200,
      body: { removed: true },
    })
    expect((await taskRow(fx.t, fx.open.id))?.assignee_id).toBe(fx.pia.id)
  })

  it('rejects malformed or unused recipient maps without changing membership', async () => {
    const fx = await setup()
    const { call, tool } = await httpAs(fx, fx.user)
    const path = `/v1/teams/${fx.team.id}/members/${fx.emil.id}`
    const member = { team_id: fx.team.id, user_id: fx.emil.id, member: false }
    const malformed = 'expected_recipients must map user IDs to strings or null'
    const unused = 'expected_recipients requires keep_as_viewer or reassign_to'
    for (const expected_recipients of [null, [], { bad: null }, { [fx.emil.id]: false }]) {
      const body = { on_held_tasks: 'keep_as_viewer', expected_recipients }
      expect(await call('DELETE', path, body)).toEqual({ status: 400, body: { error: malformed } })
      expect(await tool('set_team_member', { ...member, ...body })).toEqual({
        isError: true,
        text: malformed,
      })
    }
    const guard = { expected_recipients: { [fx.emil.id]: null } }
    expect(await call('DELETE', path, guard)).toEqual({ status: 400, body: { error: unused } })
    expect(await tool('set_team_member', { ...member, ...guard, on_held_tasks: 'leave' })).toEqual({
      isError: true,
      text: unused,
    })
    expect(await tool('set_team_member', { ...member, ...guard, member: true })).toEqual({
      isError: true,
      text: unused,
    })
    expect(await membership(fx.t, fx.team.id, fx.emil.id)).toMatchObject({ is_leader: false })
  })

  it('rejects malformed recipient guards before removing a member', async () => {
    const fx = await setup()
    const { call, tool } = await httpAs(fx, fx.user)
    const path = `/v1/teams/${fx.team.id}/members/${fx.emil.id}`
    expect(await call('DELETE', path, { expected_recipient: false })).toEqual({
      status: 400,
      body: { error: 'expected_recipient must be a string or null' },
    })
    expect(
      await tool('set_team_member', {
        team_id: fx.team.id,
        user_id: fx.emil.id,
        member: false,
        expected_recipient: false,
      }),
    ).toEqual({
      isError: true,
      text: 'Input validation error: Invalid arguments for tool set_team_member: expected_recipient: Invalid input: expected string, received boolean',
    })
    expect(await membership(fx.t, fx.team.id, fx.emil.id)).toMatchObject({ is_leader: false })
  })

  it('serves the list, PUT and DELETE with their bodies to a personal token', async () => {
    const fx = await setup()
    const { call } = await httpAs(fx, fx.user)
    const listed = await call('GET', '/v1/teams')
    expect(listed.status).toBe(200)
    expect(listed.body).toEqual({
      next_cursor: null,
      teams: [{ id: fx.team.id, name: 'Hardware', member_count: 3 }],
    })
    const members = `/v1/teams/${fx.team.id}/members`
    // one member a page, by name, with the team on every page
    const first = await call('GET', `${members}?limit=1`)
    expect(first).toMatchObject({
      status: 200,
      body: {
        team: { id: fx.team.id, member_count: 3 },
        members: [{ id: fx.admin.id, name: 'admin', leader: false }],
      },
    })
    const cursor = (first.body as { next_cursor: string }).next_cursor
    expect(
      await call('GET', `${members}?limit=2&cursor=${encodeURIComponent(cursor)}`),
    ).toMatchObject({
      status: 200,
      body: {
        next_cursor: null,
        members: [
          { id: fx.emil.id, name: 'emil', leader: false },
          { id: fx.user.id, name: 'user', leader: true },
        ],
      },
    })
    expect(await call('GET', `${members}?search=emi`)).toMatchObject({
      status: 200,
      body: { team: { member_count: 3 }, members: [{ id: fx.emil.id }] },
    })
    expect(await call('GET', `${members}?page=2`)).toEqual({
      status: 400,
      body: {
        error: 'unknown query parameter "page"; this request takes search, limit, cursor, offset',
      },
    })
    expect(await call('GET', `/v1/teams/${uuid()}/members`)).toEqual({
      status: 404,
      body: { error: 'team not found' },
    })
    expect(await call('PUT', `${members}/${fx.pia.id}`, { leader: true })).toMatchObject({
      status: 200,
      body: { leader: true, changed: true },
    })
    expect(
      await call('DELETE', `${members}/${fx.emil.id}`, { on_held_tasks: 'keep_as_viewer' }),
    ).toMatchObject({ status: 200, body: { removed: true, kept_as_viewer: [fx.emil.id] } })
    expect(await call('DELETE', `${members}/${fx.pia.id}`, { on_held_tasks: 'later' })).toEqual({
      status: 400,
      body: { error: HELD_TASKS_SHAPE },
    })
    expect(await call('POST', '/v1/teams', { name: 'Optics' })).toEqual({
      status: 403,
      body: { error: 'only organization admins can create teams' },
    })
    expect(await call('GET', `/v1/teams/${uuid()}`)).toEqual({
      status: 404,
      body: { error: 'team not found' },
    })
    // a person's REST writes are signed without a token name
    expect((await activityFor(fx.t, fx.org.id)).at(-1)).toMatchObject({
      verb: 'removed',
      detail: 'from Hardware, via the REST API',
    })
  })

  it('refuses a body field or an argument the change does not take, so nothing falls back to leave', async () => {
    const fx = await setup()
    const { call, tool } = await httpAs(fx, fx.user)
    const members = `/v1/teams/${fx.team.id}/members`
    // a misspelled on_held_tasks would otherwise remove Emil and leave his tasks
    expect(
      await tool('set_team_member', {
        team_id: fx.team.id,
        user_id: fx.emil.id,
        member: false,
        on_held_task: 'keep_as_viewer',
      }),
    ).toEqual({
      text: 'Input validation error: Invalid arguments for tool set_team_member: Unrecognized key: "on_held_task"',
      isError: true,
    })
    expect(
      await call('DELETE', `${members}/${fx.emil.id}`, { on_held_task: 'keep_as_viewer' }),
    ).toEqual({
      status: 400,
      body: {
        error:
          'unknown field "on_held_task"; this request takes on_held_tasks, expected_recipients, expected_recipient',
      },
    })
    expect(await membership(fx.t, fx.team.id, fx.emil.id)).not.toBeNull()
    expect(
      await call('PUT', `${members}/${fx.pia.id}`, { leader: true, leadr: false, x: 1 }),
    ).toEqual({
      status: 400,
      body: { error: 'unknown fields "leadr", "x"; this request takes leader, expected_recipient' },
    })
    expect(await membership(fx.t, fx.team.id, fx.pia.id)).toBeNull()
    // the body is checked before the team and user, as on DELETE
    expect(await call('PUT', `/v1/teams/${uuid()}/members/${uuid()}`, { leadr: true })).toEqual({
      status: 400,
      body: { error: 'unknown field "leadr"; this request takes leader, expected_recipient' },
    })
    expect(await call('PUT', `/v1/teams/${uuid()}/members/${uuid()}`, { leader: 'yes' })).toEqual({
      status: 400,
      body: { error: 'leader must be a boolean' },
    })
    expect(await activityFor(fx.t, fx.org.id)).toEqual([])
    // the fields each route takes still pass, and an empty object is no field
    expect(await call('PUT', `${members}/${fx.pia.id}`, {})).toMatchObject({
      status: 200,
      body: { leader: false, changed: true },
    })
    expect(await call('DELETE', `${members}/${fx.pia.id}`, {})).toMatchObject({
      status: 200,
      body: { removed: true },
    })
    // leave lists the tasks Emil loses sight of, as an empty body does
    expect(await call('DELETE', `${members}/${fx.emil.id}`, { on_held_tasks: 'leave' })).toEqual({
      status: 200,
      body: {
        team_id: fx.team.id,
        user: { id: fx.emil.id, name: 'emil' },
        removed: true,
        stranded: [
          holding(fx.open, fx.emil.id, 'assignee'),
          holding(fx.reviewing, fx.emil.id, 'reviewer'),
        ],
        kept_as_viewer: [],
        reassigned: [],
        hidden: { tasks: 0, user_ids: [] },
      },
    })
  })
})
