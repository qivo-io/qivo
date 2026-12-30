/* The operator console's people reads, the Users page and an organization's
 * page (src/admin/views/Users.tsx and Orgs.tsx). They port admin_list_users
 * (LAST def 0096:425-455) and admin_org_detail (LAST def 0096:377-418), and
 * their response shapes match what the views destructure, field by field.
 *
 * Both are platform actions that page through the data with bounded internal
 * queries, as adminStats.ts does, so no transaction reads the whole
 * deployment or organization. A page reads at most its PEOPLE_PAGE rows and
 * PEOPLE_PAGE.bytes of its range, and up to one more than PEOPLE_PAGE.invites
 * audit rows of each pending seat or PEOPLE_PAGE.children members and
 * projects of each team on it. A longer list is paged on its own. The answer
 * is built from many snapshots, so a write during a load can show in one
 * page and not yet in another. The console loads on demand, so that is
 * accepted.
 *
 * The Users page reads its rows a page at a time too, fewer than twice
 * PEOPLE_PAGE.users rows an action: the seats of every organization
 * (userPage), and the logins that hold no seat (orphanLoginPage). The
 * console asks for each list's pages one after another. Only these lists
 * read account preferences, once per distinct login in each action.
 * An organization's page still returns all its members and teams in one
 * action result.
 *
 * Two auth.users columns the SQL joined have no Better Auth twin:
 * - last_sign_in_at is when the login last signed in: the createdAt of its
 *   newest session, the one the component stored last, or, when later, the
 *   sign-in kept as an ended session was deleted at sign-out, a ban or the
 *   nightly cleanup of expired sessions (model/usage.ts keptSignInAt). One
 *   session and the login's kept months are read per login. A login whose
 *   last sign-in is older than usage retention, or ended before Qivo kept
 *   sign-ins, reads "—".
 * - banned_until keeps its wire name (isBanned() and both views read it) but
 *   is mapped from Better Auth's { banned, banExpires }. Not banned is null,
 *   banned with banExpires is its ISO time, and banned forever is a
 *   far-future sentinel.
 * Both come from the component, PEOPLE_PAGE.logins logins per query, and
 * degrade to null when the login row is unreachable, as the SQL's LEFT JOIN
 * did. */

import { v } from 'convex/values'
import { literals } from 'convex-helpers/validators'
import { components, internal } from './_generated/api'
import type { Doc } from './_generated/dataModel'
import type { QueryCtx } from './_generated/server'
import { internalQuery } from './_generated/server'
import { inParallel, nextOf, type Runner } from './adminStats'
import { subscriptionFor } from './lib/billingAccess'
import { byId } from './lib/db'
import type { OrgRole, ProfileKind } from './lib/enums'
import { badRequest, notFound, platformAction, require } from './lib/functions'
import type { Locale } from './lib/locales'
import { allWordsMatcher } from './lib/search'
import { type SignInMethod, signInDomain, signInRequirement } from './lib/signInPolicy'
import { organizationSeats, type PendingSignIn, pendingSignIn } from './model/people'
import { savedLocale } from './model/preferences'
import { keptSignInAt } from './model/usage'

/** Rows per internal page, and the bytes one page's range may read. Tests
 * lower them. */
export const PEOPLE_PAGE = {
  /** Profiles per page of the Users page. Each reads its organization's
   * name once per page. */
  profiles: 2000,
  /** Profiles one userPage read takes, or logins one orphanLoginPage read
   * takes, which also looks up one profile of each login. Either action
   * reads until this many rows match, so it returns fewer than twice as
   * many. */
  users: 1000,
  /** An organization's profiles per page. Each pending seat on it reads up
   * to `invites` + 1 audit rows. */
  members: 500,
  /** Audit rows read per pending seat on a members page. A seat with more is
   * left out of the page, and its rows are paged on their own. */
  invites: 20,
  /** A seat's audit rows per page once it is paged on its own. */
  audit: 2000,
  /** Teams per page. Each reads up to `children` + 1 members and projects. */
  teams: 100,
  /** Members or projects counted per team on a teams page. A team with more
   * is counted on its own. */
  children: 50,
  /** Rows per page of one team's members or projects counted on their own. */
  rows: 2000,
  /** Logins whose auth columns, or sign-in methods, one query reads. */
  logins: 50,
  /** A login's Better Auth accounts read per page, one for each way in. */
  accounts: 10,
  /** Bytes the paged range of one page may read. */
  bytes: 8 * 1024 * 1024,
}

const vCursor = v.union(v.string(), v.null())

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

/* banned with no banExpires, "the ban will never expire" (Better Auth admin
 * plugin). Far-future, so isBanned()'s `> Date.now()` reads it as banned
 * forever. */
const BAN_NEVER_EXPIRES = '9999-12-31T00:00:00.000Z'

/* ------------------------------------------------------------- auth columns */

type AuthColumns = {
  last_sign_in_at: string | null
  banned_until: string | null
  locale: Locale | null
}

const NO_AUTH_COLUMNS: AuthColumns = { last_sign_in_at: null, banned_until: null, locale: null }

/* The two approximated auth.users columns for one Better Auth login. The
 * catch is the LEFT JOIN's null arm. A vanished or unreadable user row means
 * no auth columns, never a failed console view. */
async function authColumnsFor(
  ctx: QueryCtx,
  authUserId: string,
  includeLocale: boolean,
): Promise<AuthColumns> {
  const locale = includeLocale ? ((await savedLocale(ctx, authUserId)) ?? 'en') : null
  try {
    const user = (await ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: 'user',
      where: [{ field: '_id', value: authUserId }],
    })) as { banned?: boolean | null; banExpires?: number | null } | null
    if (user === null) return NO_AUTH_COLUMNS
    // The adapter sorts by createdAt through the userId index's creation
    // order, so this reads one session however many the login holds.
    const newest = (await ctx.runQuery(components.betterAuth.adapter.findMany, {
      model: 'session',
      where: [{ field: 'userId', value: authUserId }],
      sortBy: { field: 'createdAt', direction: 'desc' },
      paginationOpts: { numItems: 1, cursor: null },
    })) as { page: Array<{ createdAt?: number }> }
    const live = newest.page[0]?.createdAt
    const signedIn = Math.max(
      typeof live === 'number' && live > 0 ? live : 0,
      (await keptSignInAt(ctx, authUserId)) ?? 0,
    )
    return {
      locale,
      last_sign_in_at: signedIn > 0 ? new Date(signedIn).toISOString() : null,
      banned_until:
        user.banned !== true
          ? null
          : typeof user.banExpires === 'number'
            ? new Date(user.banExpires).toISOString()
            : BAN_NEVER_EXPIRES,
    }
  } catch {
    return NO_AUTH_COLUMNS
  }
}

type LoginColumns = AuthColumns & { auth_user_id: string }

/** The auth columns of up to PEOPLE_PAGE.logins logins. */
export const loginPage = internalQuery({
  args: { auth_user_ids: v.array(v.string()), include_locale: v.boolean() },
  handler: async (ctx, { auth_user_ids, include_locale }): Promise<LoginColumns[]> => {
    require(auth_user_ids.length <= PEOPLE_PAGE.logins, badRequest('too many logins for one page'))
    const rows: LoginColumns[] = []
    for (const auth_user_id of auth_user_ids)
      rows.push({ auth_user_id, ...(await authColumnsFor(ctx, auth_user_id, include_locale)) })
    return rows
  },
})

/** The distinct logins among `ids`, PEOPLE_PAGE.logins to a batch. */
function loginBatches(ids: ReadonlyArray<string | undefined>): string[][] {
  const distinct = [...new Set(ids.filter((id): id is string => id !== undefined))]
  const batches: string[][] = []
  for (let i = 0; i < distinct.length; i += PEOPLE_PAGE.logins)
    batches.push(distinct.slice(i, i + PEOPLE_PAGE.logins))
  return batches
}

/** The auth columns of every distinct login among `ids`, PEOPLE_PAGE.logins
 * per query. */
async function authColumns(
  ctx: Runner,
  ids: ReadonlyArray<string | undefined>,
  view: 'users' | 'orgDetail',
): Promise<Map<string, AuthColumns>> {
  const pages = await inParallel(loginBatches(ids), (auth_user_ids) =>
    ctx.runQuery(internal.adminPeople.loginPage, {
      auth_user_ids,
      include_locale: view === 'users',
    }),
  )
  return new Map(pages.flat().map(({ auth_user_id, ...cols }) => [auth_user_id, cols]))
}

type LoginMethods = { auth_user_id: string; sign_in_methods: string[] }

/** The ways in of up to PEOPLE_PAGE.logins logins, one for each provider of
 * their Better Auth accounts: 'password' for a password, or the provider,
 * such as 'google' or 'microsoft'. */
export const methodsPage = internalQuery({
  args: { auth_user_ids: v.array(v.string()) },
  handler: async (ctx, { auth_user_ids }): Promise<LoginMethods[]> => {
    require(auth_user_ids.length <= PEOPLE_PAGE.logins, badRequest('too many logins for one page'))
    const rows: LoginMethods[] = []
    for (const auth_user_id of auth_user_ids) {
      const methods = new Set<string>()
      let cursor: string | null = null
      do {
        const page = (await ctx.runQuery(components.betterAuth.adapter.findMany, {
          model: 'account',
          where: [{ field: 'userId', value: auth_user_id }],
          paginationOpts: { cursor, numItems: PEOPLE_PAGE.accounts },
        })) as { page: Array<{ providerId: string }>; isDone: boolean; continueCursor: string }
        for (const { providerId } of page.page)
          methods.add(providerId === 'credential' ? 'password' : providerId)
        cursor = nextOf(page)
      } while (cursor !== null)
      rows.push({ auth_user_id, sign_in_methods: [...methods].sort() })
    }
    return rows
  },
})

/* ---------------------------------------------------------------- listUsers */

/** `own_login` marks a row of the calling operator's own login, which
 * Better Auth's ban refuses (no self-ban), so the console offers no Ban on
 * it. */
type OwnLogin = { own_login: boolean }

type AdminUserRow = OwnLogin &
  AuthColumns & {
    profile_id: string
    name: string
    email: string | null
    org_id: string
    org_name: string
    org_role: OrgRole
    sign_in_method?: SignInMethod
    active: boolean
    has_login: boolean
    created_at: string
  }

/* The profile fields the Users page and an organization's page show. */
type PersonFields = Pick<
  Doc<'profiles'>,
  | 'id'
  | 'name'
  | 'email'
  | 'org_id'
  | 'org_role'
  | 'kind'
  | 'active'
  | 'auth_user_id'
  | 'created_at'
>

const personFields = (p: Doc<'profiles'>): PersonFields => ({
  id: p.id,
  name: p.name,
  email: p.email,
  org_id: p.org_id,
  org_role: p.org_role,
  kind: p.kind,
  active: p.active,
  auth_user_id: p.auth_user_id,
  created_at: p.created_at,
})

/** A profile on the Users page, with its organization's name. */
type ListedPerson = PersonFields & { org_name: string; sign_in_method?: SignInMethod }

type ProfilePage = { profiles: ListedPerson[]; next: string | null }

/** Reads up to `size` profiles and returns the seats with their
 * organization's name. Profiles without an organization are omitted. */
export const profilePage = internalQuery({
  args: { cursor: vCursor, size: v.optional(v.number()) },
  handler: async (ctx, { cursor, size }): Promise<ProfilePage> => {
    const page = await ctx.db.query('profiles').paginate({
      cursor,
      numItems: Math.max(1, Math.min(size ?? PEOPLE_PAGE.profiles, PEOPLE_PAGE.profiles)),
      maximumBytesRead: PEOPLE_PAGE.bytes,
    })
    const names = new Map<string, string | null>()
    const methods = new Map<string, SignInMethod>()
    const profiles: ListedPerson[] = []
    for (const p of page.page) {
      if (p.personal_owner_id !== undefined) continue
      let name = names.get(p.org_id)
      if (name === undefined) {
        name = (await byId(ctx, 'organizations', p.org_id))?.name ?? null
        names.set(p.org_id, name)
      }
      if (name === null) continue
      const person: ListedPerson = { ...personFields(p), org_name: name }
      if (
        p.kind === 'person' &&
        p.auth_user_id === undefined &&
        (p.org_role === 'user' || p.org_role === 'viewer')
      ) {
        const key = JSON.stringify([p.org_id, signInDomain(p), p.sign_in_method])
        let method = methods.get(key)
        if (!method) {
          method = (await signInRequirement(ctx, p)).method
          methods.set(key, method)
        }
        person.sign_in_method = method
      }
      profiles.push(person)
    }
    return { profiles, next: nextOf(page) }
  },
})

/** A Users page row with the auth columns of its login, for the operator
 * whose login is `operatorId`. */
const userRow = (
  p: ListedPerson,
  auth: Map<string, AuthColumns>,
  operatorId: string,
): AdminUserRow => {
  const cols = p.auth_user_id !== undefined ? auth.get(p.auth_user_id) : undefined
  return {
    profile_id: p.id,
    name: p.name,
    email: p.email ?? null,
    org_id: p.org_id,
    org_name: p.org_name,
    org_role: p.org_role,
    sign_in_method: p.sign_in_method,
    active: p.active,
    has_login: p.auth_user_id !== undefined,
    ...(cols ?? NO_AUTH_COLUMNS),
    created_at: p.created_at,
    own_login: p.auth_user_id === operatorId,
  }
}

/** Whether a Users page search matches a profile. */
const matcher = (search: string) => {
  const matches = allWordsMatcher(search)
  return (p: ListedPerson) => matches(`${p.name}\n${p.email ?? ''}\n${p.org_name}`)
}

export type AdminUserPage = { rows: AdminUserRow[]; next: string | null }

/* One page of admin_list_users, the Users page's rows. Cross-organization.
 * An empty search lists everyone, and otherwise every case-insensitive
 * fragment must match the profile name, email or organization name. It
 * reads PEOPLE_PAGE.users profiles at a time until that many rows match, so
 * a page holds fewer than twice that many, in the order profiles were
 * stored. Every read is full size, so a search that matches few profiles
 * still reads the deployment in few steps. `next` is the cursor of the page
 * after it, or null after the last one. The console reads every page and orders the rows itself. A profile
 * whose organization row is gone drops out. */
export const userPage = platformAction({
  args: { search: v.string(), cursor: vCursor },
  handler: async (ctx, { search, cursor }): Promise<AdminUserPage> => {
    const matches = matcher(search)
    const matched: ListedPerson[] = []
    let next: string | null = cursor
    do {
      const page: ProfilePage = await ctx.runQuery(internal.adminPeople.profilePage, {
        cursor: next,
        size: PEOPLE_PAGE.users,
      })
      matched.push(...page.profiles.filter(matches))
      next = page.next
    } while (next !== null && matched.length < PEOPLE_PAGE.users)
    const auth = await authColumns(
      ctx,
      matched.map((p) => p.auth_user_id),
      'users',
    )
    return { rows: matched.map((p) => userRow(p, auth, ctx.operator.auth_user_id)), next }
  },
})

/* -------------------------------------------------------- orphan logins */

/** A Better Auth login that no profile references, so it holds no seat in
 * any organization. It can still create one once its address is verified
 * (`email_verified`); until then identity.ts lets it neither create an
 * organization nor take a seat. */
type OrphanLogin = { auth_user_id: string; name: string; email: string; email_verified: boolean }

type OrphanPage = { logins: OrphanLogin[]; next: string | null }

/** One page of every Better Auth login, at most PEOPLE_PAGE.users of them,
 * with the ones no profile references. */
export const orphanLogins = internalQuery({
  args: { cursor: vCursor },
  handler: async (ctx, { cursor }): Promise<OrphanPage> => {
    const page = (await ctx.runQuery(components.betterAuth.adapter.findMany, {
      model: 'user',
      paginationOpts: {
        cursor,
        numItems: PEOPLE_PAGE.users,
        maximumBytesRead: PEOPLE_PAGE.bytes,
      },
    })) as {
      page: Array<{ _id: string; name: string; email: string; emailVerified: boolean }>
      isDone: boolean
      continueCursor: string
    }
    const logins: OrphanLogin[] = []
    for (const user of page.page) {
      const seat = await ctx.db
        .query('profiles')
        .withIndex('by_auth', (q) => q.eq('auth_user_id', user._id))
        .first()
      if (seat === null)
        logins.push({
          auth_user_id: user._id,
          name: user.name,
          email: user.email,
          email_verified: user.emailVerified,
        })
    }
    return { logins, next: nextOf(page) }
  },
})

/** The Users filter needs `sign_in_methods` because password sign-in
 * requires a verified address. Provider sign-in can start a session
 * that reaches "Verify your email address". */
type AdminLoginRow = OrphanLogin & AuthColumns & OwnLogin & { sign_in_methods: string[] }

export type AdminLoginPage = { rows: AdminLoginRow[]; next: string | null }

/* One page of the Users page's logins that hold no seat in any organization,
 * which userPage cannot list because it reads profiles. A platform
 * operator's login is one of them unless it also holds a seat. Search and
 * paging work as in userPage, over the login's name and email address: it
 * reads PEOPLE_PAGE.users logins at a time until that many match, so a page
 * holds fewer than twice that many, in the order the logins were created.
 * The console reads every page and orders the rows itself. */
export const orphanLoginPage = platformAction({
  args: { search: v.string(), cursor: vCursor },
  handler: async (ctx, { search, cursor }): Promise<AdminLoginPage> => {
    const matches = allWordsMatcher(search)
    const matched: OrphanLogin[] = []
    let next: string | null = cursor
    do {
      const page: OrphanPage = await ctx.runQuery(internal.adminPeople.orphanLogins, {
        cursor: next,
      })
      matched.push(...page.logins.filter((l) => matches(`${l.name}\n${l.email}`)))
      next = page.next
    } while (next !== null && matched.length < PEOPLE_PAGE.users)
    const ids = matched.map((l) => l.auth_user_id)
    const auth = await authColumns(ctx, ids, 'users')
    const methods = new Map(
      (
        await inParallel(loginBatches(ids), (auth_user_ids) =>
          ctx.runQuery(internal.adminPeople.methodsPage, { auth_user_ids }),
        )
      )
        .flat()
        .map((row) => [row.auth_user_id, row.sign_in_methods]),
    )
    return {
      rows: matched.map((l) => ({
        ...l,
        ...(auth.get(l.auth_user_id) ?? NO_AUTH_COLUMNS),
        own_login: l.auth_user_id === ctx.operator.auth_user_id,
        sign_in_methods: methods.get(l.auth_user_id) ?? [],
      })),
      next,
    }
  },
})

/* ---------------------------------------------------------------- orgDetail */

type AdminMemberRow = OwnLogin &
  PendingSignIn & {
    profile_id: string
    name: string
    email: string | null
    org_role: OrgRole
    kind: ProfileKind
    active: boolean
    can_create_projects?: boolean
    has_login: boolean
    last_sign_in_at: string | null
    banned_until: string | null
    created_at: string
    /* A pending person's newest invitation email to their current address,
     * sent from the console or the app (invites.ts), or null when none was
     * recorded. */
    invite: { sent: boolean; at: string } | null
  }

type Invite = AdminMemberRow['invite']

type AdminOrgDetail = {
  org: { id: string; name: string; created_at: string }
  billing: { plan: string; seats: number; renewal_date: string | null } | null
  members: AdminMemberRow[]
  teams: Array<{ id: string; name: string; member_count: number; project_count: number }>
}

type DetailHead = Pick<AdminOrgDetail, 'org' | 'billing'>

/** An organization's own fields and billing, or null when it is gone. */
export const detailHead = internalQuery({
  args: { org_id: v.string() },
  handler: async (ctx, { org_id }): Promise<DetailHead | null> => {
    const org = await byId(ctx, 'organizations', org_id)
    if (org === null) return null
    const subscription = await subscriptionFor(ctx, org.id)
    const plan = subscription ? await byId(ctx, 'billing_plans', subscription.plan_id) : null
    return {
      org: { id: org.id, name: org.name, created_at: org.created_at },
      billing:
        subscription && plan
          ? {
              plan: plan.name,
              seats: subscription.billed_seats,
              renewal_date: subscription.current_period_end?.slice(0, 10) ?? null,
            }
          : org.billing !== undefined
            ? {
                plan: org.billing.plan,
                seats: org.billing.seats,
                renewal_date: org.billing.renewal_date,
              }
            : null,
    }
  },
})

/* The newest 'invite_email' row in `rows` for address `email`, or undefined
 * when none of them is one. An org admin may correct a pending seat's
 * address, and a letter to the old address says nothing about the new one. */
function inviteIn(
  rows: Doc<'platform_audit_log'>[],
  email: string | undefined,
): Invite | undefined {
  for (const row of rows) {
    if (row.action !== 'invite_email') continue
    const detail = row.detail as { sent?: unknown; email?: unknown }
    if (detail.email !== email) continue
    return { sent: detail.sent === true, at: row.ts }
  }
  return undefined
}

/* A seat's audit rows, newest first. */
const seatAudit = (ctx: QueryCtx, profileId: string) =>
  ctx.db
    .query('platform_audit_log')
    .withIndex('by_target_profile', (q) => q.eq('target_profile_id', profileId))
    .order('desc')

type Member = PersonFields & PendingSignIn & Pick<AdminMemberRow, 'invite' | 'can_create_projects'>

/** A members page also names the pending seats whose audit rows were too
 * many to read on it. Their invite is null until the action reads them. */
type MemberPage = { members: Member[]; deferred: string[]; next: string | null }

/** One page of an organization's seats, with each pending seat's newest
 * invitation email when its newest PEOPLE_PAGE.invites audit rows hold it or
 * hold every row it has. */
export const memberPage = internalQuery({
  args: { org_id: v.string(), cursor: vCursor },
  handler: async (ctx, { org_id, cursor }): Promise<MemberPage> => {
    const page = await organizationSeats(ctx, org_id).paginate({
      cursor,
      numItems: PEOPLE_PAGE.members,
      maximumBytesRead: PEOPLE_PAGE.bytes,
    })
    const members: Member[] = []
    const deferred: string[] = []
    for (const p of page.page) {
      const member: Member = { ...personFields(p), ...(await pendingSignIn(ctx, p)), invite: null }
      if (p.kind === 'person' && p.auth_user_id === undefined) {
        member.can_create_projects = p.can_create_projects ?? false
        const rows = await seatAudit(ctx, p.id).take(PEOPLE_PAGE.invites + 1)
        const found = inviteIn(rows.slice(0, PEOPLE_PAGE.invites), p.email)
        if (found !== undefined) member.invite = found
        else if (rows.length > PEOPLE_PAGE.invites) deferred.push(p.id)
      }
      members.push(member)
    }
    return { members, deferred, next: nextOf(page) }
  },
})

type InvitePage = { invite: Invite; next: string | null }

/** One page of a pending seat's audit rows, newest first, with the newest
 * invitation email to the seat's current address. `next` is null once it is
 * found or the rows end. */
export const invitePage = internalQuery({
  args: { profile_id: v.string(), cursor: vCursor },
  handler: async (ctx, { profile_id, cursor }): Promise<InvitePage> => {
    const seat = await byId(ctx, 'profiles', profile_id)
    if (seat === null) return { invite: null, next: null }
    const page = await seatAudit(ctx, profile_id).paginate({
      cursor,
      numItems: PEOPLE_PAGE.audit,
      maximumBytesRead: PEOPLE_PAGE.bytes,
    })
    const invite = inviteIn(page.page, seat.email)
    if (invite !== undefined) return { invite, next: null }
    return { invite: null, next: nextOf(page) }
  },
})

/** A pending seat's newest invitation email to its current address, read
 * page by page. */
async function seatInvite(ctx: Runner, profile_id: string): Promise<Invite> {
  let cursor: string | null = null
  do {
    const page: InvitePage = await ctx.runQuery(internal.adminPeople.invitePage, {
      profile_id,
      cursor,
    })
    if (page.invite !== null) return page.invite
    cursor = page.next
  } while (cursor !== null)
  return null
}

const TEAM_CHILDREN = ['members', 'projects'] as const
type TeamChild = (typeof TEAM_CHILDREN)[number]

/* A team's members, or the projects that keep it as their legacy team. */
function teamChildQuery(ctx: QueryCtx, child: TeamChild, teamId: string) {
  return child === 'members'
    ? ctx.db.query('team_members').withIndex('by_team', (q) => q.eq('team_id', teamId))
    : ctx.db.query('projects').withIndex('by_team', (q) => q.eq('team_id', teamId))
}

type TeamRow = AdminOrgDetail['teams'][number]

/** A teams page also names the counts it left out for being longer than
 * PEOPLE_PAGE.children rows. Those counts are 0 on it. */
type TeamPage = {
  teams: TeamRow[]
  deferred: Array<{ team_id: string; child: TeamChild }>
  next: string | null
}

/** One page of an organization's teams, each with its member and project
 * counts. */
export const teamPage = internalQuery({
  args: { org_id: v.string(), cursor: vCursor },
  handler: async (ctx, { org_id, cursor }): Promise<TeamPage> => {
    const page = await ctx.db
      .query('teams')
      .withIndex('by_org', (q) => q.eq('org_id', org_id))
      .paginate({ cursor, numItems: PEOPLE_PAGE.teams, maximumBytesRead: PEOPLE_PAGE.bytes })
    const teams: TeamRow[] = []
    const deferred: TeamPage['deferred'] = []
    for (const team of page.page) {
      const counts = { members: 0, projects: 0 }
      for (const child of TEAM_CHILDREN) {
        const rows = await teamChildQuery(ctx, child, team.id).take(PEOPLE_PAGE.children + 1)
        if (rows.length > PEOPLE_PAGE.children) deferred.push({ team_id: team.id, child })
        else counts[child] = rows.length
      }
      teams.push({
        id: team.id,
        name: team.name,
        member_count: counts.members,
        project_count: counts.projects,
      })
    }
    return { teams, deferred, next: nextOf(page) }
  },
})

type CountPage = { rows: number; next: string | null }

/** One page of a team's members or projects, counted. */
export const teamCountPage = internalQuery({
  args: { team_id: v.string(), child: literals(...TEAM_CHILDREN), cursor: vCursor },
  handler: async (ctx, { team_id, child, cursor }): Promise<CountPage> => {
    const page = await teamChildQuery(ctx, child, team_id).paginate({
      cursor,
      numItems: PEOPLE_PAGE.rows,
      maximumBytesRead: PEOPLE_PAGE.bytes,
    })
    return { rows: page.page.length, next: nextOf(page) }
  },
})

/** Every page of one organization's profiles, with the invites the pages
 * left out read on their own. */
async function allMembers(ctx: Runner, org_id: string): Promise<Member[]> {
  const members: Member[] = []
  const deferred: string[] = []
  let cursor: string | null = null
  do {
    const page: MemberPage = await ctx.runQuery(internal.adminPeople.memberPage, {
      org_id,
      cursor,
    })
    members.push(...page.members)
    deferred.push(...page.deferred)
    cursor = page.next
  } while (cursor !== null)
  const invites = new Map(
    await inParallel(deferred, async (id) => [id, await seatInvite(ctx, id)] as const),
  )
  return members.map((m) => (invites.has(m.id) ? { ...m, invite: invites.get(m.id) ?? null } : m))
}

/** Every page of one organization's teams, with the counts the pages left
 * out read on their own. */
async function allTeams(ctx: Runner, org_id: string): Promise<TeamRow[]> {
  const teams: TeamRow[] = []
  const deferred: TeamPage['deferred'] = []
  let cursor: string | null = null
  do {
    const page: TeamPage = await ctx.runQuery(internal.adminPeople.teamPage, { org_id, cursor })
    teams.push(...page.teams)
    deferred.push(...page.deferred)
    cursor = page.next
  } while (cursor !== null)
  const teamById = new Map(teams.map((team) => [team.id, team]))
  await inParallel(deferred, async ({ team_id, child }) => {
    let rows = 0
    let childCursor: string | null = null
    do {
      const page: CountPage = await ctx.runQuery(internal.adminPeople.teamCountPage, {
        team_id,
        child,
        cursor: childCursor,
      })
      rows += page.rows
      childCursor = page.next
    } while (childCursor !== null)
    const team = teamById.get(team_id)
    if (team === undefined) return
    if (child === 'members') team.member_count = rows
    else team.project_count = rows
  })
  return teams
}

/* admin_org_detail. Members and teams are each ordered by name. A missing
 * organization throws the SQL's sentence. */
export const orgDetail = platformAction({
  args: { org_id: v.string() },
  handler: async (ctx, { org_id }): Promise<AdminOrgDetail> => {
    const head: DetailHead | null = await ctx.runQuery(internal.adminPeople.detailHead, { org_id })
    require(head !== null, notFound('organization not found'))
    const profiles = await allMembers(ctx, org_id)
    profiles.sort((a, b) => cmp(a.name, b.name))
    const auth = await authColumns(
      ctx,
      profiles.map((p) => p.auth_user_id),
      'orgDetail',
    )
    const members = profiles.map((p): AdminMemberRow => {
      const cols = p.auth_user_id !== undefined ? auth.get(p.auth_user_id) : undefined
      return {
        profile_id: p.id,
        name: p.name,
        email: p.email ?? null,
        org_role: p.org_role,
        kind: p.kind,
        active: p.active,
        can_create_projects: p.can_create_projects,
        has_login: p.auth_user_id !== undefined,
        sign_in_method: p.sign_in_method,
        sign_in_locked: p.sign_in_locked,
        sign_in_fallback: p.sign_in_fallback,
        last_sign_in_at: cols?.last_sign_in_at ?? null,
        banned_until: cols?.banned_until ?? null,
        created_at: p.created_at,
        invite: p.invite,
        own_login: p.auth_user_id === ctx.operator.auth_user_id,
      }
    })
    const teams = await allTeams(ctx, org_id)
    teams.sort((a, b) => cmp(a.name, b.name))
    return { ...head, members, teams }
  },
})
