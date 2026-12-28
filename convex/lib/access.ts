// Indexed permission predicates over an already-resolved profile, plus the
// credential access rule, live credential check and login ban rule the
// machine surfaces share (end of file).
// Identity and active-seat checks belong to lib/functions.ts.

import type { GenericDocument } from 'convex/server'
import { ConvexError, getDocumentSize } from 'convex/values'
import { components } from '../_generated/api'
import type { Doc, Id } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'
import { readyRow } from '../model/nameKeys'
import { byId } from './db'
import { type AccessLevel, type CredentialAccess, LEVEL_RANK, type OrgRole } from './enums'
import { badRequest, forbidden, notFound, type Refusal } from './functions'
import { MIB } from './limits'
import { namedCeiling, readGuard } from './namedPages'
import {
  activeAgent,
  isPersonalAgentOwner,
  ownedPersonalAgent,
  personalOwner,
  personalOwnerIncludingInactive,
} from './personalAgents'
import { signInRequirement } from './signInPolicy'
import type { EventOwner } from './taskEvents'
import { inWorkingSet } from './workingSet'

export function levelRank(l: AccessLevel | null): number {
  // No grant ranks below every permission level.
  return l === null ? 0 : LEVEL_RANK[l]
}

// Viewer seats cannot exceed viewer access; a missing grant stays missing.
export function cappedLevel(role: OrgRole, level: AccessLevel | null): AccessLevel | null {
  if (role === 'viewer' && level !== null && LEVEL_RANK[level] > LEVEL_RANK.viewer) return 'viewer'
  return level
}

// Enumerate staff roles positively so new roles fail closed.
export function isOrgStaff(me: Pick<Doc<'profiles'>, 'org_role'>): boolean {
  return me.org_role === 'admin' || me.org_role === 'user'
}

// Resolve the root defensively: dangling parents and cycles fail closed.
export async function rootMetaOf(
  ctx: QueryCtx,
  project: Doc<'projects'>,
): Promise<Doc<'projects'>> {
  let current = project
  const seen = new Set<string>([project.id])
  while (current.parent_id !== undefined) {
    const parentId = current.parent_id
    const parent = await ctx.db
      .query('projects')
      .withIndex('by_uuid', (q) => q.eq('id', parentId))
      .unique()
    if (parent === null || seen.has(parent.id)) {
      throw notFound('project not found')
    }
    seen.add(parent.id)
    current = parent
  }
  return current
}

/* The project fields that decide levels: the hierarchy and the leads. */
type LevelProject = Pick<Doc<'projects'>, 'id' | 'org_id' | 'type' | 'parent_id' | 'lead_id'>

/** Whether `project` is in the tree of `root`, a top-level meta. Access
 * lives on a top-level meta and its direct sub-projects, where `root` is the
 * project itself or the top-level project above it. A row outside that
 * tree, such as a top-level project that is not a meta or a sub-project of
 * a sub-project, carries no access for anyone, so the per-project
 * predicates and levelsFrom (behind projectLevelsForOrg and the levels of a
 * project item in Deleted items) hide it alike, and it has no project_reach
 * rows (model/projectNav.ts). */
export function inMetaTree(
  project: Pick<LevelProject, 'id' | 'type' | 'parent_id'>,
  root: Pick<LevelProject, 'id' | 'type' | 'parent_id'>,
): boolean {
  return (
    root.parent_id === undefined &&
    root.type === 'meta' &&
    (project.id === root.id || project.parent_id === root.id)
  )
}

async function grantOn(ctx: QueryCtx, projectId: string, profileId: string) {
  return await ctx.db
    .query('project_access')
    .withIndex('by_project_profile', (q) =>
      q.eq('project_id', projectId).eq('profile_id', profileId),
    )
    .unique()
}

const higherLevel = (a: AccessLevel | null, b: AccessLevel | null): AccessLevel | null =>
  levelRank(a) >= levelRank(b) ? a : b

// Guests participate through individual invitations, never through teams.
// Positively enumerate membership roles so future roles fail closed.
export const receivesTeamAccess = (me: Doc<'profiles'>): boolean =>
  isOrgStaff(me) || me.org_role === 'viewer'

async function teamGrantOn(ctx: QueryCtx, me: Doc<'profiles'>, root: Doc<'projects'>) {
  if (!receivesTeamAccess(me)) return null
  let level: AccessLevel | null = null
  const grants = ctx.db
    .query('project_team_access')
    .withIndex('by_project', (q) => q.eq('project_id', root.id))
  for await (const grant of grants) {
    const team = await ctx.db
      .query('teams')
      .withIndex('by_uuid', (q) => q.eq('id', grant.team_id))
      .unique()
    if (team === null || team.org_id !== me.org_id) continue
    const membership = await ctx.db
      .query('team_members')
      .withIndex('by_team_profile', (q) => q.eq('team_id', team.id).eq('profile_id', me.id))
      .unique()
    if (membership !== null) level = higherLevel(level, grant.level)
  }
  return level
}

// Raw membership predicate; isTeamLeader adds the role and kind restriction.
async function leadsTeam(
  ctx: QueryCtx,
  profileId: string,
  teamId: string | null | undefined,
): Promise<boolean> {
  if (teamId === null || teamId === undefined) return false
  const tm = await ctx.db
    .query('team_members')
    .withIndex('by_team_profile', (q) => q.eq('team_id', teamId).eq('profile_id', profileId))
    .unique()
  return tm?.is_leader ?? false
}

export const canLeadProjects = (
  me: Pick<Doc<'profiles'>, 'org_role' | 'personal_owner_id'>,
): boolean =>
  me.personal_owner_id === undefined &&
  (me.org_role === 'admin' || me.org_role === 'user' || me.org_role === 'guest')

/** Resolve only for project levels. The original profile remains the actor
 * for writes, the Inbox and checks of management rights. */
export async function projectSeat(
  ctx: QueryCtx,
  profile: Doc<'profiles'>,
): Promise<Doc<'profiles'> | null> {
  return profile.personal_owner_id === undefined ? profile : await personalOwner(ctx, profile)
}

/* A named lead controls its project. A parent lead has Edit on children
 * with a different lead; legacy children without a lead use their parent's.
 * Team leadership never confers project authority. */
function isProjectLead(
  me: Doc<'profiles'>,
  project: Pick<LevelProject, 'lead_id'>,
  root: Pick<LevelProject, 'lead_id'>,
) {
  return canLeadProjects(me) && (project.lead_id ?? root.lead_id) === me.id
}

async function directLevel(ctx: QueryCtx, me: Doc<'profiles'>, project: Doc<'projects'>) {
  return higherLevel(
    (await grantOn(ctx, project.id, me.id))?.level ?? null,
    await teamGrantOn(ctx, me, project),
  )
}

/* The effective level of `me` on a live project, the one rule behind
 * canSeeProject, canAccessProject and hasProjectLevel. includeNavigation:
 * whether a parent visible only for navigation to one of its sub-projects
 * counts (it then answers 'viewer').
 *
 * With navigation, for a top-level project `me` holds no level on,
 * navigates reads every sub-project of it through by_parent, live and
 * archived, each with directLevel's grant and team share reads, until one
 * gives a level. At the design size that is 70 sub-projects, about 143
 * index ranges when only the last one answers (3 for the parent and 2 for
 * each sub-project without shares of its own), a read accepted at the
 * design size's sum and tested there (tests/accessFlags.test.ts, "the
 * navigation walk"). Past the design size Convex's own read limit refuses
 * the call with a generic server error, which widens nothing and shows
 * nothing as complete. The figure is per call, so a request that
 * asks about one parent twice walks it twice, as a REST or MCP sub-project
 * create does for a caller who does not manage the parent
 * (machine/projects.ts managedProject, then model/projects.ts
 * subProjectParent); a manager's create walks it neither time.
 * canSeeProject, profileCanSeeProject and subProjectParent's default level
 * ask with navigation; canAccessProject and hasProjectLevel ask without
 * it, since navigation only ever gives 'viewer'. The walk never runs for a
 * sub-project, so a task in a
 * sub-project never walks; a legacy task stored on a top-level project does
 * (snapshot.ts threadTask, lib/core.ts findIssue). */
export async function projectLevel(
  ctx: QueryCtx,
  profile: Doc<'profiles'>,
  project: Doc<'projects'>,
  includeNavigation = true,
): Promise<AccessLevel | null> {
  const me = await projectSeat(ctx, profile)
  if (me === null) return null
  const root = await rootMetaOf(ctx, project)
  const direct = (p: Doc<'projects'>) => directLevel(ctx, me, p)
  return await levelUnder(me, project, root, includeNavigation, {
    direct,
    // A child grant exposes its parent for navigation, without granting
    // permissions on siblings or control over the parent.
    navigates: async (parent) => {
      const children = ctx.db
        .query('projects')
        .withIndex('by_parent', (q) => q.eq('parent_id', parent.id))
      for await (const child of children) {
        if (child.org_id !== me.org_id) continue
        if (isProjectLead(me, child, parent) || (await direct(child)) !== null) return true
      }
      return false
    },
  })
}

/* projectLevel's rule once `root` is known. `direct` gives the person's own
 * and team level on one project, and `navigates` whether a sub-project of
 * root `parent` is led by them or gives them a level of their own. */
async function levelUnder(
  me: Doc<'profiles'>,
  project: Doc<'projects'>,
  root: Doc<'projects'>,
  includeNavigation: boolean,
  {
    direct,
    navigates,
  }: {
    direct: (project: Doc<'projects'>) => Promise<AccessLevel | null>
    navigates: (parent: Doc<'projects'>) => Promise<boolean>
  },
): Promise<AccessLevel | null> {
  if (project.org_id !== me.org_id || root.org_id !== me.org_id) return null
  if (!inMetaTree(project, root)) return null
  if (isProjectLead(me, project, root)) return 'lead'
  let level = await direct(project)
  if (project.id !== root.id) {
    const inherited = isProjectLead(me, root, root) ? 'user' : await direct(root)
    level = higherLevel(level, inherited)
  } else if (level === null && includeNavigation && (await navigates(root))) {
    level = 'viewer'
  }
  return cappedLevel(me.org_role, level)
}

/* The cached promise of `key`, read once. */
function once<T>(cache: Map<string, Promise<T>>, key: string, read: () => Promise<T>): Promise<T> {
  let known = cache.get(key)
  if (known === undefined) {
    known = read()
    cache.set(key, known)
  }
  return known
}

/** The reason of the refusal of an access check that a bound of OWN_READS
 * stopped before it could tell the person's level (accessUnchecked). */
export const ACCESS_UNCHECKED = 'access_unchecked'

/** The refusal of an access check that a bound of OWN_READS stopped: Qivo
 * could not finish checking which projects the person can see, so it says
 * so instead of answering that they see nothing. projectLevelsOf rejects a
 * question with it, and each caller turns it into its own incomplete or
 * unavailable answer, or passes it on. */
export const accessUnchecked = (): ConvexError<Refusal> =>
  new ConvexError<Refusal>({
    code: 'rule',
    reason: ACCESS_UNCHECKED,
    message:
      'Qivo could not finish checking which projects you can see in one request. Contact support@qivo.io so we can help.',
  })

/** Whether `e` is accessUnchecked's refusal, roomSpent's included. A catch
 * that takes it rethrows everything else. */
export const isAccessUnchecked = (e: unknown): e is ConvexError<Refusal> =>
  e instanceof ConvexError && (e.data as Partial<Refusal> | null)?.reason === ACCESS_UNCHECKED

/* accessUnchecked where what ran out is one instance's room for single-row
 * reads (OWN_READS.teamReads), which a read asking about fewer projects
 * does not use up. */
class RoomSpent extends ConvexError<Refusal> {}

/** accessUnchecked where the bound that stopped the check is
 * OWN_READS.teamReads, which one instance spends on all the projects it is
 * asked about. A client gets the same refusal. A caller that can ask about
 * fewer projects at a time, as a workspace part can cut its window, tells
 * it apart (isRoomSpent) and asks again in pieces. */
const roomSpent = (): ConvexError<Refusal> => new RoomSpent(accessUnchecked().data)

/** Whether `e` is roomSpent's refusal. */
export const isRoomSpent = (e: unknown): boolean => e instanceof RoomSpent

/** The bounds of projectLevelsOf's reads, which tests lower and set back
 * with structuredClone.
 *
 * Own rows at once. After `steps` projects asked about one by one it reads
 * the person's grants and their memberships, each while they are at most as
 * many rows as projects asked, as a range costs about as much as two or
 * three rows; and then the shares of their teams, while those teams are at
 * most as many as the projects asked, at most `teams` (one range a team),
 * and their shares at most `rows`. The largest step runs once, whether a
 * step or sharesOn starts it. Membership is asked team by team for the
 * first `lookups` teams, then from all their memberships, read once while
 * they are at most `members`; past that a question that needs one more
 * team refuses (accessUnchecked).
 *
 * Shares on one project. A project's team shares are read while they are
 * at most `projectShares`. Past that the question takes the person's own
 * rows at the largest step, and answers from their teams' shares when those
 * fit; else it asks each of the person's teams that may hold one
 * (project_team_access by_project_team). Once the organization's reach rows
 * are complete, those are, for a top-level project, their teams whose root
 * row on it records a source on it (on_root), and for a sub-project, their
 * teams that hold a root row on its top-level project; else all their
 * teams.
 *
 * Navigation from reach rows, once the organization's rows are complete
 * (org_ready nav_at), reads the person's memberships, at most `navTeams`
 * teams, and the root rows of their seat and those teams, at most `roots`
 * in all, each once. For a parent it then reads the child rows of the
 * grantees that hold a root row on it, or of every grantee past `roots`,
 * at most `children` rows checked in all, each with one read of the source
 * the row records. Past `navTeams` every navigation question takes the
 * legacy path, and a parent whose rows past `children` may still show it
 * takes it for that parent.
 *
 * Reads of one row at a time past those bounds come out of `teamReads` for
 * the instance: a team asked by itself on a project, a team's row, a
 * grantee's child rows past a parent's first grantee and a row's check past
 * a parent's first. Past it a question refuses with roomSpent, which a
 * caller that can ask about fewer projects at once, as a workspace part can
 * cut its window, answers by asking again in pieces.
 *
 * The legacy path reads the person's grants and their teams' shares, at
 * most `navRows` rows each, at most `teams` teams, and the parent's
 * sub-projects, at most `subProjects` rows and `subBytes` bytes as Convex
 * counts them.
 * From `manyTeams` teams to ask about, here or for the teams of the
 * person's shares, it reads the organization's teams in
 * one range instead, while they are at most `orgTeams` for each of those
 * teams, at most `orgTeamsMost` and at most `bytes` as JSON, as the part's
 * hard budget counts this read too; past that it asks team by team.
 * `orgTeamsMost` teams are about 12.4 MB at the largest team row the name
 * cap allows (about 3.1 KB) and about 16.4 MB at lib/limits.ts
 * TEAM_ROW_MAX_BYTES. The 512 KiB of `bytes` allows for about 1,700 teams
 * of 273 bytes each (about 307 JSON characters). JSON counts characters
 * where Convex counts UTF-8 bytes, so at the name caps the read can take up
 * to about 2.3 times `bytes` (U+3307, whose name key is six katakana, stores
 * 1,905 bytes for 819 JSON characters), about 1.2 MiB, which the margins
 * that count it hold: lib/mainSearch.ts SEARCH_RESERVE's extra 2 MiB and the
 * shared reads in lib/taskWindow.ts TASK_WINDOW. Past any other bound the
 * question refuses.
 *
 * What one instance reads, at these values, in index ranges and documents
 * as Convex counts them. Rows of the person's own (grants, memberships,
 * shares, reach rows) hold ids, a level and a name key, a few hundred bytes
 * at ordinary name lengths and up to about 3 KB at the 80-character name
 * caps, so their bytes follow their documents.
 *
 * - One question, a project not asked before: a sub-project, its parent,
 *   the person's grant on each and the team shares on each, at most 6
 *   ranges and 134 documents (2 + 2 + 2 × 65), none of the grants and
 *   shares once those are known at once; a top-level project that shows
 *   only for navigation, its row, grant and shares and its first grantee's
 *   child rows with the first row's project and source, 6 ranges and at
 *   most 74 documents. On the legacy path navigation adds 1 range and up
 *   to 4,001 sub-projects or 4 MiB.
 * - Once an instance, beside its questions: membership asked team by team,
 *   at most 65 ranges and documents, and `teamReads`, at most 128 ranges
 *   and 640 documents (a grantee's child rows are at most `children` + 1);
 *   the team rows among them count in `shared` too.
 * - Once an instance, in `shared`: the readiness row (1 range, 1 document),
 *   the steps' grants and memberships (6 ranges, at most 675 documents
 *   each), the legacy path's grants (1, 1,001) and their teams' shares (one
 *   range a team, 1,001 documents, read once for the steps, sharesOn and the
 *   legacy path). On the reach path, at most 128 teams, those add all their
 *   memberships (1 range), the root rows (129 ranges, 1,001 documents) and
 *   the organization's teams (1 range, 2,049 rows): at most 266 ranges and
 *   6,020 documents. Past navTeams, at most 256 teams, the legacy path adds
 *   the memberships and the organization's teams (1 range, 4,001 rows): at
 *   most 265 ranges and 7,098 documents, or 521 ranges where the
 *   organization's teams are past their bounds and it reads each of the
 *   person's teams by itself. Past `teams` teams it refuses after the
 *   memberships (4,001): at most 9 ranges and 6,353 documents.
 *
 * A caller keeps room for those past its last look at its reads. A batch
 * of 64 questions, as the workspace's tasks part asked them before it went,
 * takes at most 384 ranges and 8,576 documents of questions, and with every
 * shared and instance read in the same batch at most 843 ranges and 15,995
 * documents, inside the 896 and 16,000 Convex leaves past a hard budget of
 * 3,200 ranges and 16,000 documents. One case passes them: on the legacy
 * path, for a person in 129 to 256 teams of an organization whose teams are
 * past the organization-teams read's bounds (more than 16 for each of those
 * teams, or 512 KiB as JSON), the 256 reads of their teams make 1,098
 * ranges, which a batch reaches only when that read comes after the
 * budget's last look. A person in 20 teams of 1,600 shares reads 24 ranges
 * and 362 documents in `shared`. lib/mainSearch.ts searchReads lowers these
 * for main Search, whose one check and its shared reads stay
 * inside SEARCH_RESERVE. */
export const OWN_READS = {
  steps: [32, 128, 512],
  lookups: 64,
  rows: 1000,
  teams: 256,
  manyTeams: 8,
  orgTeams: 16,
  orgTeamsMost: 4000,
  bytes: 512 * 1024,
  navTeams: 128,
  roots: 1000,
  children: 4,
  navRows: 1000,
  subProjects: 4000,
  subBytes: 4 * MIB,
  projectShares: 64,
  members: 4000,
  teamReads: 128,
}

/** The bounds one projectLevelsOf reads within (OWN_READS). */
export type OwnReads = typeof OWN_READS

/** projectLevel of `me` on the projects of one organization asked about one
 * at a time, each project, root and direct level read once, every read
 * within OWN_READS. A caller that needs a few hundred of an organization's
 * thousands of projects reads only those, where projectLevelsForOrg reads
 * them all with every share of the person's teams. A caller that asks about
 * many projects reads the person's own rows once instead of once a project
 * (OWN_READS): their grants, their memberships and the shares of their
 * teams, each team a share names checked once (teamInOrg).
 *
 * Whether a top-level project the person holds no level on shows for
 * navigation (navigates) is answered, once the organization's reach rows
 * are complete (org_ready nav_at), from the project_reach rows of their
 * seat and teams, a few rows a project, never from all their shares or the
 * parent's sub-projects; else from their grants and team shares and the
 * parent's sub-projects (the legacy path).
 *
 * A bound never makes an answer wider, and a check a bound stops is never
 * answered as no level: the question rejects with accessUnchecked, for the
 * rest of the transaction, and every caller says what that means for its
 * answer. Below every bound the answers are projectLevel's. Whether a
 * question refuses depends on the person's own rows, except where it reads
 * other rows: OWN_READS.teamReads, which a project shared with more than
 * OWN_READS.projectShares teams, a parent's further reach rows and team
 * rows spend, depends on the other projects the instance asked about, and
 * its refusal (roomSpent) tells a caller that fewer projects may answer;
 * and on the legacy path a parent's sub-projects count, which the person
 * may not see. A missing reach row narrows an answer, never widens it: it
 * hides a sub-project shown only through that row's source, and a team's
 * share on a project shared with more than OWN_READS.projectShares teams.
 * visible and accessible (accessOf) settle a sub-project from its own
 * or its inherited level,
 * whichever is not null (sees). A missing project, a
 * dangling parent or a cycle answers null instead of throwing, as
 * projectLevelsForOrg hides them, and a team id that names two rows
 * throws, as projectLevel does. `read` holds projects the caller already
 * read, and `bounds` replaces OWN_READS for a caller that keeps less room
 * (lib/mainSearch.ts). */
export function projectLevelsOf(
  ctx: QueryCtx,
  me: Doc<'profiles'>,
  read: readonly Doc<'projects'>[] = [],
  bounds: OwnReads = OWN_READS,
) {
  const projects = new Map(read.map((p) => [p.id, Promise.resolve<Doc<'projects'> | null>(p)]))
  const project = (id: string) => once(projects, id, () => byId(ctx, 'projects', id))
  /* what the reads of the person's own rows cost so far, the same for every
   * part of the person */
  const shared = { ranges: 0, documents: 0, bytes: 0 }
  const forSeat = (seat: Doc<'profiles'>) => levelsForSeat(ctx, seat, project, shared, bounds)
  const seen = (p: Doc<'projects'>) => {
    if (!projects.has(p.id)) projects.set(p.id, Promise.resolve(p))
  }
  if (me.personal_owner_id === undefined) return { shared, project, seen, ...forSeat(me) }
  let inherited: Promise<ReturnType<typeof forSeat> | null> | undefined
  const levels = () =>
    (inherited ??= personalOwner(ctx, me).then((owner) => (owner ? forSeat(owner) : null)))
  return {
    shared,
    project,
    seen,
    level: async (id: string, navigation = true) => (await levels())?.level(id, navigation) ?? null,
    sees: async (id: string, navigation = true) => (await levels())?.sees(id, navigation) ?? false,
  }
}

function levelsForSeat(
  ctx: QueryCtx,
  me: Doc<'profiles'>,
  project: (id: string) => Promise<Doc<'projects'> | null>,
  shared: { ranges: number; documents: number; bytes: number },
  bounds: OwnReads,
) {
  const counted = <R>(rows: R[]) => {
    shared.ranges += 1
    shared.documents += rows.length
    for (const row of rows) shared.bytes += JSON.stringify(row).length
    return rows
  }
  /* `promise`, marked handled: a read that fails fails every answer that
   * awaits it, and none left unawaited rejects unhandled */
  const handled = <P extends Promise<unknown>>(promise: P) => {
    promise.catch(() => {})
    return promise
  }
  /* how many more single-row reads past the bounds the instance may make
   * (OWN_READS.teamReads): a team's share on one project, a team's row, a
   * grantee's child rows past a parent's first and a row check past its
   * first. Spends `n` of them, or refuses with roomSpent. */
  let teamReadsLeft = bounds.teamReads
  const spend = (n: number) => {
    if (n > teamReadsLeft) throw roomSpent()
    teamReadsLeft -= n
  }
  /* the rows of `query`, or null when it holds more than `most` */
  const atMost = <R>(query: { take(n: number): Promise<R[]> }, most: number) =>
    query
      .take(Math.max(0, most) + 1)
      .then(counted)
      .then((rows) => (rows.length > most ? null : rows))
  /* atMost for rows of any size: also null past bounds.bytes, read row
   * by row, as take() reads, so it stops at the first row past either
   * bound */
  const atMostBytes = async <R>(query: AsyncIterable<R>, most: number) => {
    const rows: R[] = []
    let bytes = 0
    shared.ranges += 1
    for await (const row of query) {
      const size = JSON.stringify(row).length
      shared.documents += 1
      shared.bytes += size
      bytes += size
      rows.push(row)
      if (rows.length > most || bytes > bounds.bytes) return null
    }
    return rows
  }
  const grantRows = () =>
    ctx.db.query('project_access').withIndex('by_profile', (q) => q.eq('profile_id', me.id))
  const memberRows = () =>
    ctx.db.query('team_members').withIndex('by_profile', (q) => q.eq('profile_id', me.id))
  /* all the person's grants by project, and the ids of all their teams,
   * once read */
  let grants: Map<string, Doc<'project_access'>[]> | undefined
  let teams: Set<string> | undefined
  /* grantOn's level on the project with this id */
  const grantLevel = async (id: string): Promise<AccessLevel | null> => {
    if (grants === undefined) return (await grantOn(ctx, id, me.id))?.level ?? null
    const rows = grants.get(id) ?? []
    // grantOn reads with unique(), which throws on a second row
    if (rows.length > 1) throw new Error('more than one grant of one person on one project')
    return rows[0]?.level ?? null
  }
  /* reads all the person's memberships once, while they are at most
   * bounds.members, which then give `teams`; `teams` stays unknown past it */
  let members: Promise<void> | undefined
  const allMembers = () =>
    (members ??= handled(
      atMost(memberRows(), bounds.members).then((rows) => {
        if (rows !== null) teams ??= new Set(rows.map((m) => m.team_id))
      }),
    ))
  /* whether the person is a member of the team with this id, each team
   * asked once: by the team for the first bounds.lookups teams, then from
   * all their memberships (allMembers), refused past bounds.members */
  const member = new Map<string, Promise<boolean>>()
  const isMember = (teamId: string) =>
    once(member, teamId, async () => {
      if (teams === undefined && member.size > bounds.lookups) {
        await allMembers()
        if (teams === undefined) throw accessUnchecked()
      }
      if (teams !== undefined) return teams.has(teamId)
      return (
        (await ctx.db
          .query('team_members')
          .withIndex('by_team_profile', (q) => q.eq('team_id', teamId).eq('profile_id', me.id))
          .first()) !== null
      )
    })
  /* the ids of the teams of the person's organization, read once where
   * many teams are asked about, or null past bounds or where one id names
   * two of its rows */
  let orgTeams: Promise<Set<string> | null> | undefined
  /* reads the organization's teams for `asking` teams not asked yet, from
   * bounds.manyTeams of them, while they are at most bounds.orgTeams for
   * each of those teams, at most bounds.orgTeamsMost and at most
   * bounds.bytes as JSON */
  const readOrgTeams = (asking: number) => {
    if (asking >= bounds.manyTeams)
      orgTeams ??= handled(
        atMostBytes(
          ctx.db.query('teams').withIndex('by_org', (q) => q.eq('org_id', me.org_id)),
          Math.min(bounds.orgTeams * asking, bounds.orgTeamsMost),
        ).then((rows) => {
          const ids = new Set(rows?.map((team) => team.id))
          // two rows with one id: the read by the team refuses them
          return rows !== null && ids.size === rows.length ? ids : null
        }),
      )
  }
  /* whether the team with this id is one of the person's organization,
   * each asked once and counted in `shared`: from orgTeams once read, which
   * a person whose teams are known and many reads at the first such
   * question, else by the team, a read spent from bounds.teamReads unless
   * the legacy path (`own`) makes it for one of the person's teams, at most
   * bounds.teams. The client chooses a team's id, and createTeamCore keeps it
   * unique across organizations (lib/db.ts insertUnique on teams by_uuid),
   * so orgTeams does not look for a second row with the same id in another
   * organization, which the read by the team refuses. */
  const inOrg = new Map<string, Promise<boolean>>()
  const teamInOrg = (id: string, own = false) =>
    once(inOrg, id, async () => {
      if (orgTeams === undefined && teams !== undefined) {
        let asking = 0
        for (const team of teams) if (!inOrg.has(team)) asking += 1
        readOrgTeams(asking)
      }
      const all = orgTeams === undefined ? null : await orgTeams
      if (all !== null) return all.has(id)
      if (!own) spend(1)
      const team = await ctx.db
        .query('teams')
        .withIndex('by_uuid', (q) => q.eq('id', id))
        .unique()
      counted(team === null ? [] : [team])
      return team !== null && team.org_id === me.org_id
    })
  /* the shares of the person's teams by project, once read, or null when
   * they are more than `most`. One team after another, each up to the rows
   * left, so the reads stay within `most` and one more however the shares
   * fall on the teams. */
  let ofTeams: Promise<Map<string, Doc<'project_team_access'>[]> | null> | undefined
  const sharesOfTeams = async (ids: readonly string[], most: number) => {
    const all: Doc<'project_team_access'>[] = []
    for (const teamId of ids) {
      const rows = await atMost(
        ctx.db.query('project_team_access').withIndex('by_team', (q) => q.eq('team_id', teamId)),
        most - all.length,
      )
      if (rows === null) return null
      all.push(...rows)
    }
    return all
  }
  /* how many projects were asked about one by one */
  let asked = 0
  /* the latest attempt to read the person's own rows at once */
  let trying: Promise<unknown> | undefined
  /* reads the person's grants and memberships still unknown, each while
   * they are at most `most` rows, and then the shares of their teams while
   * those are at most `most` teams */
  const readOwn = (most: number) =>
    Promise.all([
      grants === undefined &&
        atMost(grantRows(), most).then((rows) => {
          if (rows !== null) grants ??= byProjectId(rows)
        }),
      teams === undefined &&
        receivesTeamAccess(me) &&
        atMost(memberRows(), most).then((rows) => {
          if (rows !== null) teams ??= new Set(rows.map((m) => m.team_id))
        }),
    ]).then(() => {
      if (
        ofTeams === undefined &&
        teams !== undefined &&
        teams.size <= Math.min(most, bounds.teams)
      )
        ofTeams = handled(
          sharesOfTeams([...teams], bounds.rows).then((rows) => rows && byProjectId(rows)),
        )
    })
  /* readOwn at the largest step, one attempt for the instance, whether the
   * step or a project shared with many teams (sharesOn) starts it */
  let ownMost: Promise<unknown> | undefined
  const readOwnMost = () => (ownMost ??= handled(readOwn(Math.max(...bounds.steps))))
  /* the shares of the person's teams on project `p`, once read, else null */
  const knownShares = async (p: Pick<Doc<'projects'>, 'id'>) => {
    const known = ofTeams === undefined ? null : await ofTeams
    return known === null ? null : (known.get(p.id) ?? [])
  }
  /* the teams of the person that may hold a share on `p`, once the shares on
   * it are too many to read. Once the organization's reach rows are
   * complete those are, for a top-level project, their teams whose root row
   * on it records a source on the project itself (on_root), and for a
   * sub-project, those that hold a root row on its top-level project, as a
   * share on a sub-project gives the team one (model/projectNav.ts
   * planReach). Else, and past bounds.roots, all their teams, refused only
   * where their memberships are past bounds.members. */
  const mayShare = async (p: Pick<Doc<'projects'>, 'id' | 'parent_id'>) => {
    const reached = await reachOf()
    if (reached?.roots) {
      const held = reached.roots.get(p.parent_id ?? p.id)
      return (p.parent_id === undefined ? held?.onRoot : held?.teams) ?? []
    }
    if (teams === undefined) await allMembers()
    if (teams === undefined) throw accessUnchecked()
    return [...teams]
  }
  /* the team shares on project `p` that may reach the person: those of
   * their teams once read, else the project's, at most
   * bounds.projectShares; past that the person's own rows at the largest
   * step, and else the share of each team of theirs that may hold one
   * (mayShare), each a read spent from bounds.teamReads */
  const sharesOn = async (p: Doc<'projects'>) => {
    const known = await knownShares(p)
    if (known !== null) return known
    const rows = await ctx.db
      .query('project_team_access')
      .withIndex('by_project', (q) => q.eq('project_id', p.id))
      .take(bounds.projectShares + 1)
    if (rows.length <= bounds.projectShares) return rows
    await readOwnMost()
    const theirs = await knownShares(p)
    if (theirs !== null) return theirs
    const ids = await mayShare(p)
    spend(ids.length)
    const found = await Promise.all(
      ids.map((teamId) =>
        ctx.db
          .query('project_team_access')
          .withIndex('by_project_team', (q) => q.eq('project_id', p.id).eq('team_id', teamId))
          .take(2),
      ),
    )
    // a second share of one team on one project, which grantOf's unique()
    // refuses to write over, is refused here too
    if (found.some((one) => one.length > 1)) throw accessUnchecked()
    return found.flat()
  }
  /* the shares of `shares` that reach the person: through a team of their
   * organization they are a member of */
  const reaching = async <S extends { team_id: string }>(shares: readonly S[]) => {
    const ok = await Promise.all(
      shares.map(
        async (share) => (await isMember(share.team_id)) && (await teamInOrg(share.team_id)),
      ),
    )
    return shares.filter((_, i) => ok[i])
  }
  const direct = new Map<string, Promise<AccessLevel | null>>()
  /* directLevel over the cached reads; a role that receives no team access
   * reads no shares */
  const directOf = (p: Doc<'projects'>) =>
    once(direct, p.id, async () => {
      asked += 1
      const most = Math.max(...bounds.steps)
      if (bounds.steps.includes(asked)) trying = asked === most ? readOwnMost() : readOwn(asked)
      await trying
      const [grant, shares] = await Promise.all([
        grantLevel(p.id),
        receivesTeamAccess(me) ? sharesOn(p).then(reaching) : [],
      ])
      let level: AccessLevel | null = grant
      for (const share of shares) level = higherLevel(level, share.level)
      return level
    })
  /* rootMetaOf over the cached reads, null where it throws */
  const rootOf = async (p: Doc<'projects'>) => {
    let current = p
    const seen = new Set([p.id])
    while (current.parent_id !== undefined) {
      const parent = await project(current.parent_id)
      if (parent === null || seen.has(parent.id)) return null
      seen.add(parent.id)
      current = parent
    }
    return current
  }
  /* whether the organization's reach rows are complete (org_ready nav_at),
   * read once */
  let ready: Promise<boolean> | undefined
  const navReadyOf = () =>
    (ready ??= handled(
      readyRow(ctx, me.org_id).then((row) => {
        counted(row === null ? [] : [row])
        return row?.nav_at !== undefined
      }),
    ))
  /* The person's reach rows, read once: their grantees, the teams first
   * and the seat last, and who of them holds a root row on each top-level
   * project of their organization, live or archived, as navigation counts
   * archived sub-projects, with the teams whose row records a source on the
   * project itself (on_root). Null while the organization's rows are not
   * complete, or past bounds.navTeams teams; `roots` is null past
   * bounds.roots root rows. */
  let reach: Promise<{ grantees: Grantee[]; roots: Map<string, Held> | null } | null> | undefined
  const reachOf = () =>
    (reach ??= handled(
      (async () => {
        if (!(await navReadyOf())) return null
        if (receivesTeamAccess(me) && teams === undefined) await allMembers()
        const mine = receivesTeamAccess(me) ? teams : new Set<string>()
        if (mine === undefined || mine.size > bounds.navTeams) return null
        const grantees: Grantee[] = [...[...mine].map(teamOf), seatOf(me)]
        const roots = new Map<string, Held>()
        let left = bounds.roots
        for (const g of grantees) {
          const rows = await atMost(
            ctx.db
              .query('project_reach')
              .withIndex('by_grantee_list', (q) =>
                q
                  .eq('grantee_kind', g.grantee_kind)
                  .eq('grantee_id', g.grantee_id)
                  .eq('kind', 'root'),
              ),
            left,
          )
          if (rows === null) return { grantees, roots: null }
          left -= rows.length
          for (const row of rows) {
            if (row.org_id !== me.org_id) continue
            const held = roots.get(row.project_id) ?? { teams: [], onRoot: [], seat: false }
            if (g.grantee_kind === 'team') {
              held.teams.push(g.grantee_id)
              if (row.on_root) held.onRoot.push(g.grantee_id)
            } else held.seat = true
            roots.set(row.project_id, held)
          }
        }
        return { grantees, roots }
      })(),
    ))
  /* the projects the person has a level of their own on, for the legacy
   * path, read once */
  let ownLevels: Promise<Set<string>> | undefined
  /* projectLevel's navigation over the person's grants and team shares and
   * the sub-projects of `parent`, each bounded */
  const legacyNavigates = async (parent: Doc<'projects'>) => {
    // accessRowsOf's rows, each team checked once
    if (ownLevels === undefined) {
      const teamIds = receivesTeamAccess(me)
        ? (async () => {
            if (teams === undefined) await allMembers()
            if (teams === undefined || teams.size > bounds.teams) throw accessUnchecked()
            return [...teams]
          })()
        : Promise.resolve([])
      // The shares of the person's teams: those sharesOn read, or else read
      // here team by team, each up to the rows left, which then answer
      // sharesOn too.
      const before = ofTeams
      const shares = teamIds.then(async (mine) => {
        const known = before === undefined ? null : await before
        // readOwn found more than bounds.rows of them, so more than
        // bounds.navRows unless that is larger
        if (before !== undefined && known === null && bounds.navRows <= bounds.rows)
          throw accessUnchecked()
        const read = known === null ? null : [...known.values()].flat()
        // Navigation asks whether each of these teams is the organization's,
        // so for many teams not asked yet it reads the organization's teams
        // at once instead, while they are at most bounds.orgTeams rows for
        // each of those teams.
        const asking = new Set(
          (read?.map((share) => share.team_id) ?? mine).filter((id) => !inOrg.has(id)),
        )
        readOrgTeams(asking.size)
        if (read !== null) return read
        const ours = await Promise.all(mine.map((teamId) => teamInOrg(teamId, true)))
        const all = await sharesOfTeams(
          mine.filter((_, i) => ours[i]),
          bounds.navRows,
        )
        if (all === null) throw accessUnchecked()
        return all
      })
      // a refused read leaves sharesOn to read project by project
      ofTeams = handled(
        shares.then(byProjectId, (e) => {
          if (isAccessUnchecked(e)) return null
          throw e
        }),
      )
      ownLevels = handled(
        Promise.all([
          grants !== undefined
            ? [...grants.values()].flat()
            : atMost(grantRows(), bounds.navRows).then((rows) => {
                if (rows === null) throw accessUnchecked()
                grants ??= byProjectId(rows)
                return rows
              }),
          // only the shares of teams of the person's organization
          shares.then(async (rows) => {
            const ok = await Promise.all(rows.map((share) => teamInOrg(share.team_id, true)))
            return rows.filter((_, i) => ok[i])
          }),
        ]).then(([grants, own]) => new Set([...grants, ...own].map((g) => g.project_id))),
      )
    }
    // the person's own rows first, so a check they stop reads no
    // sub-projects
    const own = await ownLevels
    const children = await subProjectsOf(parent)
    return children.some(
      (child) =>
        child.org_id === me.org_id && (isProjectLead(me, child, parent) || own.has(child.id)),
    )
  }
  /* the sub-projects of `parent`, archived ones included, refused past
   * bounds.subProjects rows or bounds.subBytes bytes */
  const subProjectsOf = async (parent: Doc<'projects'>) => {
    const children: Doc<'projects'>[] = []
    let bytes = 0
    const rows = ctx.db
      .query('projects')
      .withIndex('by_parent', (q) => q.eq('parent_id', parent.id))
    for await (const child of rows) {
      bytes += getDocumentSize(child)
      children.push(child)
      if (children.length > bounds.subProjects || bytes > bounds.subBytes) throw accessUnchecked()
    }
    return children
  }
  /* Whether the source that grantee `g`'s reach row records on sub-project
   * `sub` of top-level project `parent` gives the person a level there:
   * for their seat, its lead (isProjectLead, which a viewer's lead fails) or
   * its grant; for a team of theirs, the team's share on `sub` (one read,
   * however many teams share it) through a team of their organization.
   * While they hold no level on `parent` this is projectLevel's navigation
   * test for that source, as no inherited level is left to add. */
  const rowShows = async (g: Grantee, sub: Doc<'projects'>, parent: Doc<'projects'>) => {
    if (g.grantee_kind === 'profile')
      return isProjectLead(me, sub, parent) || (await grantLevel(sub.id)) !== null
    if (!receivesTeamAccess(me)) return false
    const share = await ctx.db
      .query('project_team_access')
      .withIndex('by_project_team', (q) => q.eq('project_id', sub.id).eq('team_id', g.grantee_id))
      .first()
    return share !== null && (await isMember(g.grantee_id)) && (await teamInOrg(g.grantee_id))
  }
  /* Whether a sub-project of top-level project `parent` shows the person
   * a level of their own, which shows `parent` for navigation (levelUnder),
   * asked while they hold no level on `parent`. Once the organization's
   * reach rows are complete (reachOf), only the grantees that hold a root
   * row on `parent` can reach one of its sub-projects, because every source
   * on a sub-project writes its grantee a child row there and a root row
   * on its top-level project in the same transaction (model/projectNav.ts
   * planReach); past bounds.roots it asks every grantee. It reads their
   * child rows under `parent` (project_reach by_grantee_root, live and
   * archived, as navigation counts archived sub-projects), the teams' first
   * and the seat's last, as a viewer's leads give the seat rows that show
   * nothing, at most bounds.children rows in all. A row records a source and
   * grants nothing, so each row's project and source decide (rowShows): a
   * project of the person's organization whose parent_id is `parent`
   * (parent_id never changes, so a row naming another top-level project's
   * sub-project says nothing of this one) whose source still gives them a
   * level. A row that fails is stale, as one a Deleted items move or
   * restore leaves on a project it no longer describes or one on a reused
   * id, or a viewer's lead, so a few suffice. Past those rows with none
   * shown it takes the legacy path for `parent`, which is exact or refuses.
   * The first grantee's read and the first row's check are the question's
   * own; every further read spends bounds.teamReads. */
  const navigates = async (parent: Doc<'projects'>): Promise<boolean> => {
    const reached = await reachOf()
    if (reached === null) return await legacyNavigates(parent)
    let who = reached.grantees
    if (reached.roots !== null) {
      const held = reached.roots.get(parent.id)
      if (held === undefined) return false
      who = [...held.teams.map(teamOf), ...(held.seat ? [seatOf(me)] : [])]
    }
    let left = bounds.children
    let checked = 0
    for (const [i, g] of who.entries()) {
      if (left === 0) return await legacyNavigates(parent)
      if (i > 0) spend(1)
      const rows = await ctx.db
        .query('project_reach')
        .withIndex('by_grantee_root', (q) =>
          q
            .eq('grantee_kind', g.grantee_kind)
            .eq('grantee_id', g.grantee_id)
            .eq('root_id', parent.id)
            .eq('kind', 'child'),
        )
        .take(left + 1)
      for (const row of rows) {
        if (left === 0) return await legacyNavigates(parent)
        left -= 1
        if (checked > 0) spend(2)
        checked += 1
        const sub = await project(row.project_id)
        if (sub === null || sub.org_id !== me.org_id || sub.parent_id !== parent.id) continue
        if (await rowShows(g, sub, parent)) return true
      }
    }
    return false
  }
  const levels = new Map<string, Promise<AccessLevel | null>>()
  /* projectLevel on the project with this id, null when it is missing */
  const level = (id: string, includeNavigation = true) =>
    once(levels, `${includeNavigation}:${id}`, async () => {
      const p = await project(id)
      const root = p === null ? null : await rootOf(p)
      if (p === null || root === null) return null
      return await levelUnder(me, p, root, includeNavigation, { direct: directOf, navigates })
    })
  const seen = new Map<string, Promise<boolean>>()
  /* whether level() of the project with this id is not null, settled by
   * whichever of a sub-project's own level and the level it inherits from
   * its top-level project answers first: either not null shows it, so a
   * bound that stops one of them refuses only where the other gives none.
   * Any other error of either throws, as projectLevel does. A top-level
   * project asks level() itself. */
  const sees = (id: string, includeNavigation = true) =>
    once(seen, `${includeNavigation}:${id}`, async () => {
      const p = await project(id)
      const root = p === null ? null : await rootOf(p)
      if (p === null || root === null || p.id === root.id)
        return (await level(id, includeNavigation)) !== null
      // levelUnder's checks before the direct levels
      if (p.org_id !== me.org_id || root.org_id !== me.org_id || !inMetaTree(p, root)) return false
      if (isProjectLead(me, p, root)) return true
      const both = await Promise.allSettled([
        directOf(p),
        isProjectLead(me, root, root) ? 'user' : directOf(root),
      ])
      for (const one of both)
        if (one.status === 'rejected' && !isAccessUnchecked(one.reason)) throw one.reason
      if (both.some((one) => one.status === 'fulfilled' && one.value !== null)) return true
      for (const one of both) if (one.status === 'rejected') throw one.reason
      return false
    })
  return {
    /** projectLevel on the project with this id, null when it is missing.
     * Rejects with accessUnchecked where a bound stopped the check. */
    level,
    /** Whether level() of the project with this id is not null, settled by
     * either a sub-project's own or its inherited level, so it rejects
     * with accessUnchecked only where neither gives a level. */
    sees,
  }
}

/* Whose project_reach rows navigation reads (model/projectNav.ts Grantee):
 * a seat by its profile id, or a team. */
type Grantee = { grantee_kind: 'profile' | 'team'; grantee_id: string }
const seatOf = (me: Pick<Doc<'profiles'>, 'id'>): Grantee => ({
  grantee_kind: 'profile',
  grantee_id: me.id,
})
const teamOf = (id: string): Grantee => ({ grantee_kind: 'team', grantee_id: id })

/* Who of a person's grantees holds a root row on one top-level project: their
 * teams, those of the teams whose row records a source on the project itself
 * (on_root), and whether their seat. */
type Held = { teams: string[]; onRoot: string[]; seat: boolean }

/** The caller's access as one read asks it, project by project, each
 * project and its levels read once (projectLevelsOf). A read asks only
 * about the projects its rows name, not every project of the organization,
 * so thousands of projects cost each read only its own, and a change to a
 * project reruns only the reads that read it. A read that asks about many
 * projects reads the caller's own grants, memberships and team shares once
 * instead of once a project (OWN_READS), so tasks spread over thousands of
 * projects do not cost a window two more ranges a project. `read` holds
 * projects the read already read, and `bounds` the reads' bounds
 * (OWN_READS). Every answer rejects with accessUnchecked where a bound
 * stopped its check, never answering no access for it. The workspace parts
 * (lib/workspaceParts.ts), the inbox reads (model/inboxReads.ts), the
 * Inbox's pages (model/inboxPage.ts, which leave out a group whose check
 * stopped and say so), the task window (lib/taskWindow.ts), main Search
 * (lib/mainSearch.ts), the Board
 * (lib/board.ts, which answers it `unavailable` with access_unchecked), the
 * Overview's reads (lib/overview.ts, which answer it the same way),
 * project settings (model/projectSettings.ts), the project navigation
 * reads (model/projectNavReads.ts, which answer it `unavailable` with
 * access_unchecked as well), a member's task history
 * (lib/activityVisibility.ts, whose pages in the task window, REST and MCP
 * refuse a page whose check stopped, and whose receivedRows leaves such a
 * row out, so model/issues.ts taskWriters names nobody for it), the REST
 * and MCP single-task read with its related lists (lib/core.ts taskOut and
 * relatedPage, which refuse the whole call where a check stopped, and whose
 * delay answers it unavailable, lib/machineDelay.ts taskForecaster), and
 * the REST and MCP project lists, single-project read and project write
 * answers (machine/projects.ts projectPage and projectRead, which refuse
 * the whole call, and roll a write back, where a check of a row or of the
 * project's level stopped, and whose completion answers it unavailable,
 * lib/core.ts projectCompletion), the REST and MCP Inbox's pages
 * (machine/discussion.ts inboxPage, through the Inbox's walk, which refuse
 * the whole page where a check stopped) and the answer of its bulk change
 * with `all` (lib/core.ts machineShown, which refuses the change, rolled
 * back, where a check stopped) apply this one rule, each with its own
 * answer for that refusal. */
export function accessOf(
  ctx: QueryCtx,
  me: Doc<'profiles'>,
  read: readonly Doc<'projects'>[] = [],
  bounds: OwnReads = OWN_READS,
) {
  const levels = projectLevelsOf(ctx, me, read, bounds)
  /* the project of the caller's organization with this id */
  const projectOf = async (id: string) => {
    const p = await levels.project(id)
    return p !== null && p.org_id === me.org_id ? p : undefined
  }
  const visible = (id: string) => levels.sees(id)
  return {
    /** What the caller's own grants and team shares cost to read so far,
     * alike in every part (lib/workspaceParts.ts softSplit). */
    shared: levels.shared,
    /** The project with this id, of any organization, or null, read once
     * for every answer here (lib/mainSearch.ts names a result's projects
     * with it). */
    project: levels.project,
    /** Keeps a project the caller read in this transaction, so the answers
     * here do not read it again (main Search's name candidates). */
    seen: levels.seen,
    /** Whether the caller can see the project with this id
     * (canSeeProject), which a sub-project's own or inherited level settles,
     * whichever is not null, so it refuses only where neither does
     * (projectLevelsOf sees). */
    visible,
    /** Whether the caller can see the project with this id for a reason
     * other than navigation to one of its sub-projects (canAccessProject):
     * as its lead or through a grant or a team share on it or above it,
     * settled as `visible` is. An organization admin is judged the same way.
     * It never reads a top-level project's sub-projects. */
    accessible: (id: string) => levels.sees(id, false),
    /** The caller's level on the project with this id (projectLevel), null
     * where they cannot see it. */
    level: (id: string) => levels.level(id),
    /** Whether the project belongs to the caller's organization and is live. */
    live: async (id: string) => {
      const p = await projectOf(id)
      return p !== undefined && p.archived_at === undefined
    },
    /** Whether `task` is in the caller's working set (lib/workingSet.ts). */
    holds: async (task: Doc<'issues'>) => {
      const p = await projectOf(task.project_id)
      if (p === undefined || p.archived_at !== undefined) return false
      return inWorkingSet(task, p, await visible(p.id))
    },
  }
}

/** What accessOf answers. */
export type Access = ReturnType<typeof accessOf>

/* `rows` by their project_id. */
function byProjectId<R extends { project_id: string }>(rows: readonly R[]): Map<string, R[]> {
  const out = new Map<string, R[]>()
  for (const row of rows) out.set(row.project_id, [...(out.get(row.project_id) ?? []), row])
  return out
}

/** Whether `me` sees `project`, which takes any level on it, navigation
 * included (projectLevel). canSeeProjectFor answers it for every profile of
 * the project's organization at once, from the project's side. */
export async function canSeeProject(
  ctx: QueryCtx,
  me: Doc<'profiles'>,
  project: Doc<'projects'>,
): Promise<boolean> {
  return (await projectLevel(ctx, me, project)) !== null
}

/* Access for a reason other than read-only navigation, the per-profile
 * counterpart of accessOf's accessible. On a parent it means its lead, or
 * an individual or team grant on the parent itself, for an organization
 * admin as for anyone. On a sub-project it equals canSeeProject. The REST
 * and MCP project user list (lib/core.ts projectUserPage) answers it for
 * every profile at once through projectLevelsForProfiles. */
export async function canAccessProject(
  ctx: QueryCtx,
  profile: Doc<'profiles'>,
  project: Doc<'projects'>,
): Promise<boolean> {
  return (await projectLevel(ctx, profile, project, false)) !== null
}

// Inactive people can receive notices. A personal agent needs a live owner
// even as a recipient.
export async function profileCanSeeProject(
  ctx: QueryCtx,
  profile: Doc<'profiles'>,
  project: Doc<'projects'>,
): Promise<boolean> {
  return await canSeeProject(ctx, profile, project)
}

/* Effective level is the highest leadership, individual or team grant,
 * capped by the org viewer ceiling. Unknown projects answer false. */
export async function hasProjectLevel(
  ctx: QueryCtx,
  me: Doc<'profiles'>,
  projectId: string,
  min: 'user' | 'lead' | 'admin',
): Promise<boolean> {
  const project = await ctx.db
    .query('projects')
    .withIndex('by_uuid', (q) => q.eq('id', projectId))
    .unique()
  return project !== null && (await hasLevelOn(ctx, me, project, min))
}

/** hasProjectLevel for a project the caller has already read. It asks
 * projectLevel without navigation, which only ever gives 'viewer', below
 * every level it is asked for, so it answers as it would with navigation
 * and never reads a top-level project's sub-projects. */
export async function hasLevelOn(
  ctx: QueryCtx,
  me: Doc<'profiles'>,
  project: Doc<'projects'>,
  min: 'user' | 'lead' | 'admin',
): Promise<boolean> {
  return levelRank(await projectLevel(ctx, me, project, false)) >= levelRank(min)
}

/** The seat half of profileCanBeAssigned: an active profile whose role can
 * hold work. Positively enumerate eligible org roles so new roles fail
 * closed. */
export const canHoldWork = (
  profile: Pick<Doc<'profiles'>, 'active' | 'org_role' | 'personal_owner_id'>,
): boolean =>
  profile.active &&
  profile.personal_owner_id === undefined &&
  (isOrgStaff(profile) || profile.org_role === 'guest')

/* Assignment is new work: the recipient must be active and hold effective
 * Edit access, including inherited individual/team grants and leadership.
 * canBeAssignedFor answers it for every profile of the project's
 * organization at once. */
export async function profileCanBeAssigned(
  ctx: QueryCtx,
  profile: Doc<'profiles'>,
  project: Doc<'projects'>,
): Promise<boolean> {
  return canHoldWork(profile) && (await hasProjectLevel(ctx, profile, project.id, 'user'))
}

/* Only a person with an org staff role can lead a team. The kind is named
 * positively, so agents and any future kind never lead one. */
export function canLeadTeams(me: Doc<'profiles'>): boolean {
  return isOrgStaff(me) && me.kind === 'person'
}

/* Only a person changes who sees what: project access grants, a project's
 * lead and team membership and leadership. The kind is named positively, so
 * agents and any future kind cannot, whatever their role and grants. */
export function canChangeAccess(me: Pick<Doc<'profiles'>, 'kind'>): boolean {
  return me.kind === 'person'
}

export const ACCESS_NEEDS_A_PERSON = 'only people can change who has access, not agents'

/** The refusal of a caller who may not manage a project's users or teams
 * (canManageProjectUsers, canManageProjectTeams). */
export const NO_USER_MANAGEMENT = 'no permission to manage users on this project'

/* Team leadership requires canLeadTeams and a same-org leader row; leader
 * rows held by guests, viewers or agents grant nothing. */
export async function isTeamLeader(
  ctx: QueryCtx,
  me: Doc<'profiles'>,
  teamId: string | null | undefined,
): Promise<boolean> {
  if (teamId === null || teamId === undefined) return false
  if (!canLeadTeams(me)) return false
  const team = await ctx.db
    .query('teams')
    .withIndex('by_uuid', (q) => q.eq('id', teamId))
    .unique()
  if (team === null || team.org_id !== me.org_id) return false
  return await leadsTeam(ctx, me.id, teamId)
}

/** Whether `me` manages every project of their organization: an active
 * organization admin. The Settings project lists (model/projectSettingsLists.ts)
 * ask it to choose management sight, which reads the organization's own
 * indexes and never asks ordinary access (accessOf, projectLevelsOf), so an
 * admin lists every project of their organization whether or not they take
 * part in it. The level rule (levelUnder, projectLevelsOf's sees and
 * levelsFrom) gives an admin no level of their own, so this, managesIn and
 * the organization's label and administration checks are the only places
 * the role reaches projects. */
export const managesEveryProject = (me: Pick<Doc<'profiles'>, 'active' | 'org_role'>): boolean =>
  me.active && me.org_role === 'admin'

/** canManageOwnProjectAccess once the caller has the top-level project
 * `root` above `project`, or `project` itself for a top-level one: an
 * active seat of the project's organization, the project in `root`'s meta
 * tree (inMetaTree), and an organization admin or the project's effective
 * lead (isProjectLead). It reads nothing, so a list that holds the root
 * works out every row's right for free. A sub-project whose parent is not
 * a top-level meta, or a top-level project that is not a meta, answers
 * false where rootMetaOf would throw or the tree check fail. The Settings
 * project lists' rights (can_create_sub_project, can_restore, can_delete)
 * and a project's Settings page (model/projectSettings.ts settingsRights)
 * are this predicate, and so are the writes they offer: model/projects.ts
 * assertManages for settings, a sub-project's lead, archive and restore,
 * subProjectParent for a new sub-project, projects.deleteDeep and
 * removalSummary, and the access changes (canManageProjectUsers). */
export function managesIn(
  me: Doc<'profiles'>,
  project: Pick<Doc<'projects'>, 'id' | 'org_id' | 'type' | 'parent_id' | 'lead_id'>,
  root: Pick<Doc<'projects'>, 'id' | 'org_id' | 'type' | 'parent_id' | 'lead_id'>,
): boolean {
  return (
    me.active &&
    project.org_id === me.org_id &&
    root.org_id === me.org_id &&
    inMetaTree(project, root) &&
    (me.org_role === 'admin' || isProjectLead(me, project, root))
  )
}

/* Only the named lead and organization administrators control permissions,
 * and nobody controls those of a project outside a meta tree (inMetaTree).
 * managesIn decides once the root is read. */
export async function canManageOwnProjectAccess(
  ctx: QueryCtx,
  me: Doc<'profiles'>,
  project: Doc<'projects'>,
): Promise<boolean> {
  if (!me.active || project.org_id !== me.org_id) return false
  return managesIn(me, project, await rootMetaOf(ctx, project))
}

export const canManageProjectUsers = canManageOwnProjectAccess

export const canManageProjectTeams = canManageProjectUsers

export type OrgProjectLevels = {
  levelOf: (project: Pick<Doc<'projects'>, 'id' | 'org_id'>) => AccessLevel | null
  /* true when levelOf answers 'viewer' only because the person can access
   * one of the project's sub-projects */
  navigationOnly: (projectId: string) => boolean
}

const noLevels: OrgProjectLevels = { levelOf: () => null, navigationOnly: () => false }

/** Every project of organization `orgId`, archived ones included, oldest
 * first. At the design size that is the catalogue's 2,000 projects and
 * sub-projects, a read at the design size's sum that projectLevelsForOrg
 * makes beside accessRowsOf (whose docstring has the figures and why it
 * stays). */
export const orgProjects = (ctx: QueryCtx, orgId: string): Promise<Doc<'projects'>[]> =>
  ctx.db
    .query('projects')
    .withIndex('by_org', (q) => q.eq('org_id', orgId))
    .collect()

/* Amortized counterpart of projectLevel, used by REST and MCP access flags
 * and lists (lib/core.ts accessFlags), Deleted items
 * (model/deletedItems.ts seenBy) and projectLevelsForPeople for people of
 * another organization. Evaluate actual projects rather than reusing the
 * parent's answer for all siblings. Navigation-only parent visibility is
 * never inherited back down. Callers that already loaded the complete org
 * project list can reuse it. It reads every project of the organization
 * (orgProjects) and every grant and team share of the person
 * (accessRowsOf), a read at the design size's sum: 13 index ranges, 3,710
 * documents and 1.15 MiB as convex-test counts them for the catalogue of
 * 2,000 projects and accessRowsOf's person, accepted as accessRowsOf says. */
export async function projectLevelsForOrg(
  ctx: QueryCtx,
  profile: Doc<'profiles'>,
  loadedProjects?: readonly Doc<'projects'>[],
): Promise<OrgProjectLevels> {
  const me = await projectSeat(ctx, profile)
  if (me === null) return noLevels
  const [projects, { grants, shares }] = await Promise.all([
    loadedProjects ?? orgProjects(ctx, me.org_id),
    accessRowsOf(ctx, me),
  ])
  return levelsFrom(me, projects, grants, shares)
}

/** `me`'s own grants and the shares of the teams of its organization it
 * belongs to, the rows projectLevelsForOrg reads: shares only for a role
 * that receives team access. A caller that also needs the rows reads them
 * here once and passes them to levelsFrom. The teams are read at once, as
 * the memberships of a person in hundreds of teams would take as many
 * reads one after another.
 *
 * It collects every grant, membership and team share of the person, with
 * each of their teams, a read at the design size's sum. For a person who
 * reads the 200 live and 500 archived sub-projects one person can read,
 * each by a grant, in 5 teams that each share 50 live and 150 archived of
 * them, it reads 12 index ranges, 1,710 documents and 0.28 MiB as
 * convex-test counts them; with the catalogue of 2,000 projects
 * (projectLevelsForOrg) 13 ranges, 3,710 documents and 1.15 MiB, and with
 * Deleted items' sight of a seat beside
 * 1,000 people (model/deletedItems.ts sightOf) 15 ranges, 4,716 documents
 * and 1.46 MiB (tests/accessFlags.test.ts, "the access reads at the design
 * size"). It stays as it is. Inside the design size it fits Convex's limits
 * with room, and past it Convex's own read limit refuses the call with a
 * generic server error, which widens nothing and shows nothing as complete,
 * where a bounded design would add refusal paths and a second level rule
 * beside levelsFrom for sizes the design size says not to build for. Its
 * readers are the REST and MCP task routes' access flags (lib/core.ts
 * accessFlags), through projectLevelsForOrg, and Deleted items
 * (model/deletedItems.ts sightOf, pendingAccess and seenBy). Callers that ask for many people at
 * once keep their own bounds: projectLevelsForPeople with LEVELS_READ. */
export async function accessRowsOf(
  ctx: QueryCtx,
  profile: Doc<'profiles'>,
): Promise<{ grants: Doc<'project_access'>[]; shares: Doc<'project_team_access'>[] }> {
  const me = await projectSeat(ctx, profile)
  if (me === null) return { grants: [], shares: [] }
  const [grants, perTeam] = await Promise.all([
    ctx.db
      .query('project_access')
      .withIndex('by_profile', (q) => q.eq('profile_id', me.id))
      .collect(),
    receivesTeamAccess(me)
      ? ctx.db
          .query('team_members')
          .withIndex('by_profile', (q) => q.eq('profile_id', me.id))
          .collect()
          .then((memberships) =>
            Promise.all(
              memberships.map(async (membership) => {
                const team = await ctx.db
                  .query('teams')
                  .withIndex('by_uuid', (q) => q.eq('id', membership.team_id))
                  .unique()
                if (team === null || team.org_id !== me.org_id) return []
                return await ctx.db
                  .query('project_team_access')
                  .withIndex('by_team', (q) => q.eq('team_id', team.id))
                  .collect()
              }),
            ),
          )
      : [],
  ])
  return { grants, shares: perTeam.flat() }
}

/** The bounds of projectLevelsForPeople's reads. `max` is how many
 * membership rows it reads from the organization's teams before it reads
 * each person's memberships alone instead, so memberships of people it does
 * not ask about cannot fill the transaction; 4,000 is an eighth of Convex's
 * 32,000 documents. `guardRows` is how many rows it reads between two runs
 * of its guard, well under the 5% of Convex's 32,000 documents a removal
 * keeps (model/projectAccess.ts REASSIGN_ROOM). Tests lower both. */
export const LEVELS_READ = { max: 4000, guardRows: 500 }

/** The rows an access removal takes away, which projectLevelsForPeople
 * leaves out to answer sight as it will be once they are gone, without the
 * write (model/projectAccess.ts findLost): one person's grant, one team
 * share, one membership, or a whole team with its shares and memberships. */
export type RemovedAccess = {
  grant?: Id<'project_access'>
  share?: Id<'project_team_access'>
  membership?: { team_id: string; profile_id: string }
  team?: string
}

/** projectLevelsForOrg for each of `people`, by profile id, over `projects`,
 * every project of one organization. Each personal agent costs one owner
 * lookup and shares that person's result. Each person costs one index range
 * for their own grants. Their teams come from every membership of the
 * organization's teams, one range a team, when there are more people than
 * teams and those memberships are at most LEVELS_READ.max rows, and
 * otherwise from one range a person. Each team's shares are read once for
 * everyone. Removing a large team's access asked each member alone, about
 * four ranges before the change and four after, and passed Convex's 4,096.
 * `guard`, when given, runs before each read and after every
 * LEVELS_READ.guardRows rows of it, so a caller can stop before the reads
 * fill the transaction (model/projectAccess.ts removeAndSettle). `without`
 * names rows to leave out as if they were deleted, and changes nothing for
 * a person of another organization, who sees none of `projects` anyway. */
export async function projectLevelsForPeople(
  ctx: QueryCtx,
  people: readonly Doc<'profiles'>[],
  projects: readonly Doc<'projects'>[],
  guard: () => Promise<void> = async () => {},
  without: RemovedAccess = {},
): Promise<Map<string, OrgProjectLevels>> {
  const out = new Map<string, OrgProjectLevels>()
  if (people.length === 0 || projects.length === 0) return out
  if (people.some((p) => p.personal_owner_id !== undefined)) {
    const seats = new Map<string, Doc<'profiles'>>()
    const byProfile = new Map<string, string>()
    for (const profile of people) {
      if (profile.personal_owner_id !== undefined) await guard()
      const seat = await projectSeat(ctx, profile)
      if (!seat) continue
      seats.set(seat.id, seat)
      byProfile.set(profile.id, seat.id)
    }
    const levels = await projectLevelsForPeople(ctx, [...seats.values()], projects, guard, without)
    for (const profile of people) {
      const seat = byProfile.get(profile.id)
      out.set(profile.id, seat === undefined ? noLevels : (levels.get(seat) ?? noLevels))
    }
    return out
  }
  const orgId = projects[0].org_id
  // a deleted team's shares and memberships go with it
  const teams = (
    await ctx.db
      .query('teams')
      .withIndex('by_org', (q) => q.eq('org_id', orgId))
      .collect()
  ).filter((t) => t.id !== without.team)
  const orgTeams = new Set(teams.map((t) => t.id))
  const teamsOf =
    people.length > teams.length ? await teamsOfPeople(ctx, people, teams, guard) : null
  const sharesOfTeam = new Map<string, Doc<'project_team_access'>[]>()
  for (const person of people) {
    if (person.org_id !== orgId) {
      await guard()
      out.set(person.id, await projectLevelsForOrg(ctx, person, projects))
      continue
    }
    const grants = (
      await guardedRows(
        ctx.db
          .query('project_access')
          .withIndex('by_profile', (q) => q.eq('profile_id', person.id)),
        guard,
      )
    ).filter((g) => g._id !== without.grant)
    const shares: Doc<'project_team_access'>[] = []
    if (receivesTeamAccess(person)) {
      const mine = teamsOf
        ? (teamsOf.get(person.id) ?? [])
        : (
            await guardedRows(
              ctx.db
                .query('team_members')
                .withIndex('by_profile', (q) => q.eq('profile_id', person.id)),
              guard,
            )
          ).map((m) => m.team_id)
      const left = without.membership
      for (const teamId of mine) {
        if (!orgTeams.has(teamId)) continue
        if (left?.profile_id === person.id && left.team_id === teamId) continue
        let teamShares = sharesOfTeam.get(teamId)
        if (teamShares === undefined) {
          teamShares = (
            await guardedRows(
              ctx.db
                .query('project_team_access')
                .withIndex('by_team', (q) => q.eq('team_id', teamId)),
              guard,
            )
          ).filter((s) => s._id !== without.share)
          sharesOfTeam.set(teamId, teamShares)
        }
        shares.push(...teamShares)
      }
    }
    out.set(person.id, levelsFrom(person, projects, grants, shares))
  }
  return out
}

/* Every row of `rows`, running `guard` before the first and after every
 * LEVELS_READ.guardRows more. */
async function guardedRows<T>(rows: AsyncIterable<T>, guard: () => Promise<void>): Promise<T[]> {
  const out: T[] = []
  await guard()
  for await (const row of rows) {
    out.push(row)
    if (out.length % LEVELS_READ.guardRows === 0) await guard()
  }
  return out
}

/* The ids of the teams among `teams` each of `people` belongs to, from every
 * membership of those teams, or null once that passes LEVELS_READ.max rows. */
async function teamsOfPeople(
  ctx: QueryCtx,
  people: readonly Doc<'profiles'>[],
  teams: readonly Doc<'teams'>[],
  guard: () => Promise<void>,
): Promise<Map<string, string[]> | null> {
  const ids = new Set(people.map((p) => p.id))
  const out = new Map<string, string[]>()
  let rows = 0
  for (const team of teams) {
    await guard()
    const memberships = ctx.db
      .query('team_members')
      .withIndex('by_team', (q) => q.eq('team_id', team.id))
    for await (const { profile_id } of memberships) {
      if (++rows > LEVELS_READ.max) return null
      if (rows % LEVELS_READ.guardRows === 0) await guard()
      if (ids.has(profile_id)) out.set(profile_id, [...(out.get(profile_id) ?? []), team.id])
    }
  }
  return out
}

/** The levels `me` holds on `projects`, the pure part of
 * projectLevelsForOrg. `grants` are `me`'s own grants and `shares` the
 * shares of the teams `me` belongs to (counted only for roles that receive
 * team access); each project gets the higher of the two. A project item in
 * Deleted items is evaluated over its stored rows the same way
 * (model/deletedItems.ts). */
export function levelsFrom(
  me: Doc<'profiles'>,
  projects: readonly LevelProject[],
  grants: Iterable<Pick<Doc<'project_access'>, 'project_id' | 'level'>>,
  shares: Iterable<Pick<Doc<'project_team_access'>, 'project_id' | 'level'>>,
): OrgProjectLevels {
  if (me.personal_owner_id !== undefined) return noLevels
  const byUuid = new Map(projects.map((p) => [p.id, p]))
  const levels = new Map<string, AccessLevel>()
  const add = (g: { project_id: string; level: AccessLevel }) =>
    levels.set(g.project_id, higherLevel(levels.get(g.project_id) ?? null, g.level) ?? g.level)
  for (const grant of grants) add(grant)
  if (receivesTeamAccess(me)) for (const share of shares) add(share)
  const effective = new Map<string, AccessLevel | null>()
  for (const project of projects) {
    const root = project.parent_id === undefined ? project : byUuid.get(project.parent_id)
    if (!root || !inMetaTree(project, root)) continue
    let level = levels.get(project.id) ?? null
    if (isProjectLead(me, project, root)) level = 'lead'
    else if (project.id !== root.id) {
      level = higherLevel(
        level,
        isProjectLead(me, root, root) ? 'user' : (levels.get(root.id) ?? null),
      )
    }
    effective.set(project.id, cappedLevel(me.org_role, level))
  }
  const navigation = new Set<string>()
  for (const project of projects) {
    if (
      project.parent_id &&
      effective.get(project.id) != null &&
      effective.get(project.parent_id) === null
    ) {
      effective.set(project.parent_id, 'viewer')
      navigation.add(project.parent_id)
    }
  }
  return {
    levelOf: (project) =>
      project.org_id === me.org_id ? (effective.get(project.id) ?? null) : null,
    navigationOnly: (projectId) => navigation.has(projectId),
  }
}

/** What projectLevelsForProfiles read about projects and the teams that
 * share them: each project's grants and shares, and each sharing team's
 * members in the organization. A caller that asks about several projects of
 * one organization passes one of these (projectLevelReads) to every call, so
 * a top-level project's rows and a team's members are read once however
 * many of its sub-projects it asks about. */
type ProjectLevelReads = {
  rows: Map<string, { grants: Doc<'project_access'>[]; shares: Doc<'project_team_access'>[] }>
  members: Map<string, string[]>
}

/** An empty ProjectLevelReads. */
export const projectLevelReads = (): ProjectLevelReads => ({ rows: new Map(), members: new Map() })

type ProfileLevelOptions = {
  guard?: () => Promise<void>
  reads?: ProjectLevelReads
  /** The live human profile whose private choices this list can include.
   * Without it a synchronous predicate cannot validate a personal agent. */
  personalOwner?: Doc<'profiles'>
}

function listedSeat(profile: Doc<'profiles'>, owner?: Doc<'profiles'>): Doc<'profiles'> | null {
  if (profile.personal_owner_id === undefined) return profile
  return owner &&
    owner.id === profile.personal_owner_id &&
    owner.org_id === profile.org_id &&
    isPersonalAgentOwner(owner) &&
    activeAgent(profile)
    ? owner
    : null
}

/** The level of each organization profile and any personal agents of
 * `o.personalOwner`, excluding read-only navigation to sub-projects. It is
 * projectLevel(ctx, profile, project, false) for many profiles at once, so a
 * profile with a level is one canAccessProject admits, and one at User or
 * above passes hasProjectLevel 'user'. It reads the individual grants and
 * team shares on the project and its root, and each sharing team, a few
 * index ranges however many profiles it answers. The per-profile walk read
 * each profile's own grants and team memberships, about two ranges per
 * profile plus one per sharing team, so the project user list of a large
 * organization passed Convex's 4,096. A profile of another organization, and
 * every profile on a project whose root is in another organization, gets
 * null. A missing parent or a cycle throws not found, as in rootMetaOf.
 *
 * The removal window's Reassign picker (model/removalPreview.ts
 * reassignChoicesOf) asks it for the levels as they will be once an access
 * removal is done. `without` names the rows the removal takes away, which
 * it leaves out as projectLevelsForPeople does: the grant and the share it
 * names, every share of a deleted team, whose members it then does not
 * read, and the one membership that goes. Each profile's answer then equals
 * projectLevelsForPeople's level with the same `without`, navigation aside,
 * which tests/projectUsers.test.ts pins over every access shape. `guard`
 * runs before each read and after every LEVELS_READ.guardRows rows of one,
 * so the picker stops before the reads fill the transaction, and `reads`
 * keeps what one call read for the next (ProjectLevelReads). Without them
 * it reads as it always has.
 *
 * canBeAssignedFor and canSeeProjectFor answer from it whether each
 * profile could take work on a project and whether each sees it, for the
 * task owner pickers and Team sync's mention recipients
 * (model/pickers.ts), with a guard and shared `reads` of their own. */
export async function projectLevelsForProfiles(
  ctx: QueryCtx,
  project: Doc<'projects'>,
  o: ProfileLevelOptions & { without?: RemovedAccess } = {},
): Promise<(profile: Doc<'profiles'>) => AccessLevel | null> {
  const { without = {}, guard = async () => {}, reads = projectLevelReads() } = o
  await guard()
  const root = await rootMetaOf(ctx, project)
  if (root.org_id !== project.org_id) return () => null
  const tree = project.id === root.id ? [project] : [root, project]
  type Level = Pick<Doc<'project_access'>, 'project_id' | 'level'>
  // each profile's grants, and each share once for every member of its
  // team, as levelsFrom takes them
  const grantsOf = new Map<string, Level[]>()
  const sharesOf = new Map<string, Level[]>()
  const add = (to: Map<string, Level[]>, profileId: string, level: Level) => {
    const held = to.get(profileId)
    if (held === undefined) to.set(profileId, [level])
    else held.push(level)
  }
  const left = without.membership
  for (const { id } of tree) {
    let rows = reads.rows.get(id)
    if (rows === undefined) {
      rows = {
        grants: await guardedRows(
          ctx.db.query('project_access').withIndex('by_project', (q) => q.eq('project_id', id)),
          guard,
        ),
        shares: await guardedRows(
          ctx.db
            .query('project_team_access')
            .withIndex('by_project', (q) => q.eq('project_id', id)),
          guard,
        ),
      }
      reads.rows.set(id, rows)
    }
    for (const grant of rows.grants)
      if (grant._id !== without.grant) add(grantsOf, grant.profile_id, grant)
    for (const share of rows.shares) {
      // a deleted team's shares go with it, so its members are not read
      if (share._id === without.share || share.team_id === without.team) continue
      let members = reads.members.get(share.team_id)
      if (members === undefined) {
        members = await sameOrgTeamMembers(ctx, share.team_id, project.org_id, guard)
        reads.members.set(share.team_id, members)
      }
      for (const profileId of members) {
        if (left?.team_id === share.team_id && left.profile_id === profileId) continue
        add(sharesOf, profileId, share)
      }
    }
  }
  return (candidate) => {
    const profile = listedSeat(candidate, o.personalOwner)
    if (!profile || profile.org_id !== project.org_id) return null
    const { levelOf, navigationOnly } = levelsFrom(
      profile,
      tree,
      grantsOf.get(profile.id) ?? [],
      sharesOf.get(profile.id) ?? [],
    )
    return navigationOnly(project.id) ? null : levelOf(project)
  }
}

/** profileCanBeAssigned for the profiles in projectLevelsForProfiles.
 * A person can delegate to their personal agent only if they can hold
 * the work themselves. It reads a few index ranges for the project, its
 * top-level project and each team sharing them, then answers for each
 * profile without a read. `guard` and
 * `reads` go to projectLevelsForProfiles, so a caller stops it before its
 * reads fill the transaction and shares its reads with later calls. A
 * profile of another organization answers false. The task owner pickers
 * ask it for a new assignee or reviewer (model/pickers.ts ownerRule), the
 * rule the task writes ask one person at a time (model/issues.ts
 * assertAssigneeRule), and REST and MCP project users take `assignable`
 * from it (lib/core.ts projectUserPage). Levels come only from
 * levelsFrom, so an organization admin passes only with a level of their
 * own, like anyone else. */
export async function canBeAssignedFor(
  ctx: QueryCtx,
  project: Doc<'projects'>,
  o: ProfileLevelOptions = {},
): Promise<(profile: Doc<'profiles'>) => boolean> {
  const levelOf = await projectLevelsForProfiles(ctx, project, o)
  return (candidate) => {
    const profile = listedSeat(candidate, o.personalOwner)
    return (
      profile !== null && canHoldWork(profile) && levelRank(levelOf(profile)) >= LEVEL_RANK.user
    )
  }
}

/** canSeeProject for the profiles in projectLevelsForProfiles,
 * from the project's side. A profile sees the project with a level from
 * projectLevelsForProfiles. A top-level meta project also shows, read-only,
 * to whoever holds a level on one of its sub-projects, live or archived,
 * which is projectLevel's navigation. It reads the sub-projects by
 * by_parent in one range, and each one's levels through the same `reads`,
 * a few index ranges a sub-project, about 210 for the design size's 30 live
 * and 40 archived ones. A level on a sub-project that comes from the
 * top-level project itself shows it anyway, and a sub-project's lead holds
 * Lead there, so any level on a sub-project counts. It then answers each
 * profile without a read. `guard` runs before each read and after every
 * LEVELS_READ.guardRows rows of one, the sub-projects' range included, and
 * `reads` keeps what one call read for the next (ProjectLevelReads). It
 * adds no budget or refusal of its own; a caller stops it with its guard.
 * A profile of another organization answers false, and a missing parent or
 * a cycle throws not found, as rootMetaOf does. Team sync's mention
 * recipients (model/pickers.ts recipientRule), the mention popup and the
 * task followers list ask it; notice fan-outs ask projectSightForProfiles,
 * which reads what it needs for each follower it is asked about. */
export async function canSeeProjectFor(
  ctx: QueryCtx,
  project: Doc<'projects'>,
  o: ProfileLevelOptions = {},
): Promise<(profile: Doc<'profiles'>) => boolean> {
  const { guard = async () => {}, reads = projectLevelReads() } = o
  const options = { guard, reads, personalOwner: o.personalOwner }
  const own = await projectLevelsForProfiles(ctx, project, options)
  const subs: ((profile: Doc<'profiles'>) => AccessLevel | null)[] = []
  // projectLevel's navigation, which levelUnder asks only inside a meta tree
  if (project.parent_id === undefined && project.type === 'meta') {
    const children = await guardedRows(
      ctx.db.query('projects').withIndex('by_parent', (q) => q.eq('parent_id', project.id)),
      guard,
    )
    for (const child of children) {
      if (child.org_id !== project.org_id) continue
      subs.push(await projectLevelsForProfiles(ctx, child, options))
    }
  }
  return (profile) => own(profile) !== null || subs.some((level) => level(profile) !== null)
}

/** How many grant and team membership rows projectSightForProfiles reads
 * for one project before it asks each profile about the rest alone. A
 * fan-out keeps about 5% of each limit for one follower, 1,600 of Convex's
 * 32,000 documents, and the project's first follower pays this read. Tests
 * lower it. */
export const SIGHT_READ = { max: 1000 }

/** canSeeProject for many profiles of `project`'s organization, for a write
 * that notifies many followers. It reads the grants and team shares on the
 * project and its root, each sharing team and its members once. Only a
 * personal agent needs another index range to read its owner. Past
 * SIGHT_READ rows it looks up incomplete grant and team membership
 * lists per profile, one range for each such project and one for
 * the profile's memberships if any such team remains. canSeeProject costs a
 * few ranges for each profile and two more for each team sharing the
 * project, and a fan-out of some hundreds of followers each asked alone
 * passed Convex's 4,096 ranges or its 1 s. A top-level project also shows
 * to someone who reaches only one of its sub-projects, which this leaves
 * out, so on one a profile without a level of its own is asked alone
 * (canSeeProject). Tasks live in sub-projects only. Each profile's answer
 * is kept. A missing parent or a cycle throws not found, as in rootMetaOf. */
export async function projectSightForProfiles(
  ctx: QueryCtx,
  project: Doc<'projects'>,
): Promise<(profile: Doc<'profiles'>) => Promise<boolean>> {
  const root = await rootMetaOf(ctx, project)
  const tree = project.id === root.id ? [project] : [root, project]
  let rest = SIGHT_READ.max
  // up to the rest of the budget, null when that is not all of them
  const inFull = async <T>(rows: { take: (n: number) => Promise<T[]> }): Promise<T[] | null> => {
    const read = await rows.take(rest + 1)
    if (read.length > rest) {
      rest = 0
      return null
    }
    rest -= read.length
    return read
  }
  type Level = Pick<Doc<'project_access'>, 'project_id' | 'level'>
  // each project's grants by profile, null for a project read per profile
  const grantsOn = new Map<string, Map<string, Level> | null>()
  for (const { id } of tree) {
    const read = await inFull(
      ctx.db.query('project_access').withIndex('by_project', (q) => q.eq('project_id', id)),
    )
    grantsOn.set(id, read && new Map(read.map((grant) => [grant.profile_id, grant])))
  }
  // the shares of the teams teamGrantOn counts, and each such team's
  // members, null for a team read per profile
  const sharesOf = new Map<string, Level[]>()
  const membersOf = new Map<string, Set<string> | null>()
  const skipped = new Set<string>()
  for (const { id } of tree) {
    const shares = await ctx.db
      .query('project_team_access')
      .withIndex('by_project', (q) => q.eq('project_id', id))
      .collect()
    for (const share of shares) {
      if (skipped.has(share.team_id)) continue
      if (!membersOf.has(share.team_id)) {
        const team = await ctx.db
          .query('teams')
          .withIndex('by_uuid', (q) => q.eq('id', share.team_id))
          .unique()
        if (team === null || team.org_id !== project.org_id) {
          skipped.add(share.team_id)
          continue
        }
        const members = await inFull(
          ctx.db.query('team_members').withIndex('by_team', (q) => q.eq('team_id', team.id)),
        )
        membersOf.set(team.id, members && new Set(members.map((m) => m.profile_id)))
      }
      const held = sharesOf.get(share.team_id)
      if (held === undefined) sharesOf.set(share.team_id, [share])
      else held.push(share)
    }
  }
  const someTeamUnread = [...membersOf.values()].includes(null)
  const sees = async (candidate: Doc<'profiles'>): Promise<boolean> => {
    const profile = await projectSeat(ctx, candidate)
    if (profile === null) return false
    if (profile.org_id !== project.org_id || root.org_id !== project.org_id) return false
    const grants: Level[] = []
    for (const { id } of tree) {
      const read = grantsOn.get(id)
      const grant = read ? read.get(profile.id) : await grantOn(ctx, id, profile.id)
      if (grant) grants.push(grant)
    }
    const joined = new Set<string>()
    if (someTeamUnread) {
      const memberships = ctx.db
        .query('team_members')
        .withIndex('by_profile', (q) => q.eq('profile_id', profile.id))
      for await (const { team_id } of memberships) joined.add(team_id)
    }
    const shares: Level[] = []
    for (const [teamId, members] of membersOf) {
      if (members ? members.has(profile.id) : joined.has(teamId))
        shares.push(...(sharesOf.get(teamId) ?? []))
    }
    const { levelOf, navigationOnly } = levelsFrom(profile, tree, grants, shares)
    if (!navigationOnly(project.id) && levelOf(project) !== null) return true
    return project.parent_id === undefined && (await canSeeProject(ctx, profile, project))
  }
  const known = new Map<string, Promise<boolean>>()
  return (profile) => {
    let answer = known.get(profile.id)
    if (answer === undefined) {
      answer = sees(profile)
      known.set(profile.id, answer)
    }
    return answer
  }
}

/* The profile ids of team `teamId`, or none when the team is gone or belongs
 * to another organization than `orgId`, the teams teamGrantOn skips.
 * `guard` runs before each read and as guardedRows runs it. */
async function sameOrgTeamMembers(
  ctx: QueryCtx,
  teamId: string,
  orgId: string,
  guard: () => Promise<void>,
): Promise<string[]> {
  await guard()
  const team = await ctx.db
    .query('teams')
    .withIndex('by_uuid', (q) => q.eq('id', teamId))
    .unique()
  if (team === null || team.org_id !== orgId) return []
  const members = await guardedRows(
    ctx.db.query('team_members').withIndex('by_team', (q) => q.eq('team_id', teamId)),
    guard,
  )
  return members.map((member) => member.profile_id)
}

/** What canWriteOrgLabels reads before it answers that it could not
 * finish, counted from its own start, and how it reads projects.
 *
 * `rows` caps the person's own rows: the projects they lead, their grants
 * and their team memberships. A grant or a membership exists for each
 * project or team someone gave the person, so real people hold far fewer.
 * The shares of the person's teams are not their own rows, since a team's
 * shares grow with the projects it is given, so they count only against the
 * read ceiling: `ranges`, `documents` and `bytes`.
 *
 * Whether a `user` grant or share names a top-level meta is asked of its
 * project, looked up one by one for the first `lookups` projects, then
 * answered from the organization's top-level projects, read once
 * (projects.by_org_parent), so a team shared on thousands of sub-projects
 * costs one range and a document a share.
 *
 * So a led project or a grant costs a document, and a membership a document
 * and two ranges (its team and its team's shares). Past the design size, a
 * person with 2,000 viewer grants and no proof reads 2,000 rows and gets
 * false, and one more grant gets null from `rows`; memberships reach the
 * 1,500 ranges first, after about 750, and a team's shares the 6,000
 * documents. convex/tests/labelReads.test.ts reaches `rows` and `ranges`
 * with those lowered. The task label picker runs the check and then a walk
 * of NAMED_READ (lib/namedPages.ts), so the two read at most 1,500 + 2,000
 * ranges, 6,000 + 8,000 documents and 4 + 4 MiB, inside Convex's 4,096
 * ranges, 32,000 documents and 16 MiB with room for the call's other reads
 * and NAMED_RESERVE. Tests lower these. */
export const LABEL_WRITE_READ = {
  rows: 2000,
  lookups: 64,
  ranges: 1500,
  documents: 6000,
  bytes: 4 * 1024 * 1024,
}

/**
 * Whether `me` may add labels to the organization's list: true, false, or
 * null when the check could not finish, which callers refuse or show as
 * unknown, never as either answer. Organization staff may: an admin always,
 * and a user when a top-level meta project of the organization, archived
 * ones included as orgProjects lists them, gives them User or Lead standing
 * on itself. That holds when they lead it, hold a `user` grant on it, or
 * belong to a team of the organization that holds a `user` share on it.
 * Grants and shares on sub-projects, and `viewer` ones, never count. This is
 * the rule of projectLevelsForOrg over every meta, read from the person's
 * own rows and their teams' shares only, and it stops at the first proof.
 * It answers null past LABEL_WRITE_READ's rows or once its read guard finds
 * LABEL_WRITE_READ's ceiling reached, counted from the check's start and
 * never past the request's room less NAMED_RESERVE (lib/namedPages.ts
 * namedCeiling), in a mutation too. Renaming, recoloring and deleting follow
 * canManageOrgLabels.
 */
export async function canWriteOrgLabels(
  ctx: QueryCtx,
  caller: Doc<'profiles'>,
): Promise<boolean | null> {
  if (!isOrgStaff(caller)) return false
  const me = await projectSeat(ctx, caller)
  if (me === null) return false
  if (caller.org_role === 'admin') return true
  const guard = readGuard(ctx, await namedCeiling(ctx, LABEL_WRITE_READ))
  let rows = 0
  // counts one of the person's own rows, and answers whether the check may go on
  const counted = async (row: GenericDocument) =>
    (await guard.document(row)) && ++rows <= LABEL_WRITE_READ.rows
  // a top-level meta of the organization, where label rights come from
  const isRoot = (project: Doc<'projects'> | null) =>
    project !== null &&
    project.org_id === me.org_id &&
    project.parent_id === undefined &&
    project.type === 'meta'
  // whether the project with this id is one, or null once the reads that
  // would tell pass the ceiling
  const known = new Map<string, boolean>()
  let roots: Set<string> | null = null
  const isRootId = async (id: string): Promise<boolean | null> => {
    const seen = known.get(id)
    if (seen !== undefined) return seen
    if (roots === null && known.size >= LABEL_WRITE_READ.lookups) {
      if (!(await guard.range())) return null
      const read = new Set<string>()
      const tops = ctx.db
        .query('projects')
        .withIndex('by_org_parent', (q) => q.eq('org_id', me.org_id).eq('parent_id', undefined))
      for await (const top of tops) {
        if (isRoot(top)) read.add(top.id)
        if (!(await guard.document(top))) return null
      }
      roots = read
    }
    const answer =
      roots === null ? isRoot(await guard.lookup(() => byId(ctx, 'projects', id))) : roots.has(id)
    // a proof read is a proof, whatever the ceiling says after it
    if (!answer && guard.full) return null
    known.set(id, answer)
    return answer
  }

  if (!(await guard.range())) return null
  const led = ctx.db.query('projects').withIndex('by_lead', (q) => q.eq('lead_id', me.id))
  for await (const p of led) {
    if (canLeadProjects(me) && isRoot(p)) return true
    if (!(await counted(p))) return null
  }
  if (!(await guard.range())) return null
  const grants = ctx.db
    .query('project_access')
    .withIndex('by_profile', (q) => q.eq('profile_id', me.id))
  for await (const grant of grants) {
    if (!(await counted(grant))) return null
    if (grant.level !== 'user') continue
    const root = await isRootId(grant.project_id)
    if (root !== false) return root
  }
  if (!(await guard.range())) return null
  const memberships = ctx.db
    .query('team_members')
    .withIndex('by_profile', (q) => q.eq('profile_id', me.id))
  for await (const membership of memberships) {
    if (!(await counted(membership))) return null
    const team = await guard.lookup(() => byId(ctx, 'teams', membership.team_id))
    if (guard.full) return null
    if (team === null || team.org_id !== me.org_id) continue
    if (!(await guard.range())) return null
    const shares = ctx.db
      .query('project_team_access')
      .withIndex('by_team', (q) => q.eq('team_id', team.id))
    for await (const share of shares) {
      if (!(await guard.document(share))) return null
      if (share.level !== 'user') continue
      const root = await isRootId(share.project_id)
      if (root !== false) return root
    }
  }
  return false
}

/* Only organization admins rename, recolor or delete labels, as on the app's
 * admin-only Labels settings page. */
export function canManageOrgLabels(me: Doc<'profiles'>): boolean {
  return me.active && me.org_role === 'admin'
}

/* -------------------------------------------------------- credential access
 * What a machine credential lets its holder do, 'read' or 'write'. It is the
 * credential's own ceiling, and a person still needs their role's project
 * rules to write anything. REST, MCP and webhooks all ask credentialAccess, and
 * every branch names the writing case positively, so a missing field, an
 * unknown role or a new credential kind can only read. */

/** A resolved machine credential, keyed by its table like an EventOwner. */
export type AccessCredential =
  | {
      table: 'mcp_tokens'
      token: Pick<Doc<'mcp_tokens'>, 'access' | 'expires_at'>
      /** epoch milliseconds the expiry is judged against */
      now: number
    }
  | { table: 'oauth_connections'; scopes: readonly string[] }
  | { table: 'agent_keys' }

/**
 * The credential's access. A personal token writes only when it was created
 * with write access and has not expired; an OAuth grant only with both
 * qivo:read and qivo:write; an agent key only for a Standard user agent.
 */
export function credentialAccess(
  credential: AccessCredential,
  profile: Pick<Doc<'profiles'>, 'kind' | 'org_role' | 'personal_owner_id'>,
): CredentialAccess {
  switch (credential.table) {
    case 'mcp_tokens':
      return profile.kind === 'person' &&
        credential.token.access === 'write' &&
        !tokenExpired(credential.token, credential.now)
        ? 'write'
        : 'read'
    case 'oauth_connections':
      return (profile.kind === 'person' ||
        (profile.kind === 'agent' && !!profile.personal_owner_id && profile.org_role === 'user')) &&
        credential.scopes.includes('qivo:read') &&
        credential.scopes.includes('qivo:write')
        ? 'write'
        : 'read'
    case 'agent_keys':
      return profile.kind === 'agent' && profile.org_role === 'user' ? 'write' : 'read'
    default:
      return 'read'
  }
}

/**
 * What a machine caller may do right now. It is the access its credential
 * was resolved with, narrowed for an agent by its live role, which can change
 * between authentication and dispatch. asMachineCaller refuses a write unless
 * this is 'write', and get_me reports it.
 */
export function machineAccess(
  profile: Pick<Doc<'profiles'>, 'kind' | 'org_role'>,
  access: CredentialAccess,
): CredentialAccess {
  const live =
    profile.kind === 'agent' ? credentialAccess({ table: 'agent_keys' }, profile) : 'write'
  return access === 'write' && live === 'write' ? 'write' : 'read'
}

/**
 * Whether Qivo sends `profile` inbox messages and makes it a follower. Every
 * person has an inbox. An agent has one only while it is active and its key
 * can write, because a Viewer or Inactive agent can never mark a message
 * read or remove it, so its unread messages would pile up for good. An
 * unknown kind gets no inbox.
 */
export function keepsInbox(
  profile: Pick<Doc<'profiles'>, 'kind' | 'org_role' | 'active'>,
): boolean {
  switch (profile.kind) {
    case 'person':
      return true
    case 'agent':
      return profile.active && credentialAccess({ table: 'agent_keys' }, profile) === 'write'
    default:
      return false
  }
}

/**
 * Whether a personal token has expired at `now` (epoch milliseconds). A
 * token without an expiry never expires; an unreadable one counts as expired.
 */
export function tokenExpired(token: Pick<Doc<'mcp_tokens'>, 'expires_at'>, now: number): boolean {
  if (token.expires_at === undefined) return false
  return !(Date.parse(token.expires_at) > now)
}

export function credentialActorId(row: Doc<EventOwner['credential_table']>): string {
  return 'personal_agent_id' in row && row.personal_agent_id !== undefined
    ? row.personal_agent_id
    : row.profile_id
}

export async function credentialSignInCurrent(
  ctx: QueryCtx,
  row: Doc<EventOwner['credential_table']>,
  seat?: Doc<'profiles'>,
): Promise<boolean> {
  const ownerId = 'key_hash' in row ? row.personal_owner_id : row.profile_id
  if (ownerId === undefined) return true
  const owner = seat ?? (await byId(ctx, 'profiles', ownerId))
  return (
    owner?.id === ownerId && (await signInRequirement(ctx, owner)).version === row.sign_in_version
  )
}

/** A deactivated owner normally stops the grant. During organization
 * deletion it keeps the deletion response. A retired agent never does. */
export async function oauthBinding(
  ctx: QueryCtx,
  row: Doc<'oauth_connections'>,
): Promise<Doc<'profiles'> | 'deactivated' | null> {
  const owner = await byId(ctx, 'profiles', row.profile_id)
  if (
    owner?.kind !== 'person' ||
    owner.personal_owner_id !== undefined ||
    !owner.auth_user_id ||
    owner.auth_user_id !== row.auth_user_id ||
    owner.org_id !== row.org_id ||
    !(await credentialSignInCurrent(ctx, row, owner))
  )
    return null
  if (row.personal_agent_id === undefined) {
    if (row.created_personal_agent) return null
    return owner.active ? owner : 'deactivated'
  }
  if (owner.active) return await ownedPersonalAgent(ctx, owner, row.personal_agent_id)
  const agent = await byId(ctx, 'profiles', row.personal_agent_id)
  if (!agent?.active || agent.personal_owner_id !== owner.id) return null
  return (await personalOwnerIncludingInactive(ctx, agent)) ? 'deactivated' : null
}

export async function oauthActor(ctx: QueryCtx, row: Doc<'oauth_connections'>) {
  const binding = await oauthBinding(ctx, row)
  return binding === 'deactivated' ? null : binding
}

/**
 * The credential row a machine request or webhook subscription is bound to,
 * while it still authorizes. It must be the exact record the lookup found
 * (app uuids may be reused after deletion), still belong to the same
 * profile, still match its owner's sign-in requirement, not be revoked
 * and, for a personal token, not have expired at
 * `now` (epoch milliseconds). Null otherwise. touchCredential, get_me and
 * webhook ownership all use this one check.
 */
export function liveCredentialRow<T extends EventOwner['credential_table']>(
  ctx: QueryCtx,
  owner: EventOwner & { credential_table: T },
  now: number,
): Promise<Doc<T> | null>
export async function liveCredentialRow(
  ctx: QueryCtx,
  owner: EventOwner,
  now: number,
): Promise<Doc<EventOwner['credential_table']> | null> {
  const row = await byId(ctx, owner.credential_table, owner.credential_id)
  if (
    row === null ||
    row._id !== owner.credential_row_id ||
    credentialActorId(row) !== owner.profile_id ||
    row.revoked_at !== undefined ||
    ('token_hash' in row && tokenExpired(row, now)) ||
    !(await credentialSignInCurrent(ctx, row))
  )
    return null
  return row
}

/** The ban columns Better Auth's admin plugin keeps on its user row. */
type LoginBan = { banned?: boolean | null; banExpires?: number | null }

/**
 * Whether a platform ban on a login is in force at `now` (epoch
 * milliseconds). A ban without `banExpires` never ends. Once `banExpires`
 * has passed the ban no longer counts, even though Better Auth clears the
 * flag only at the login's next sign-in.
 */
export function loginBanned(user: LoginBan, now: number): boolean {
  return user.banned === true && (user.banExpires == null || user.banExpires > now)
}

/**
 * The ban columns of the Better Auth user row behind a login, or null when
 * Better Auth no longer has it. Each call is a query into the Better Auth
 * component, one more read than the app's own tables, so callers make it
 * after their cheaper checks pass. The query loads no Better Auth
 * (betterAuth/lookups.ts userBan), as every REST and MCP call with a
 * personal token, personal agent key or OAuth access token needs it.
 */
export async function findAuthUser(ctx: QueryCtx, authUserId: string): Promise<LoginBan | null> {
  return await ctx.runQuery(components.betterAuth.lookups.userBan, { userId: authUserId })
}

export async function personalOwnerAccess(
  ctx: QueryCtx,
  profile: Doc<'profiles'>,
  now: number,
  key: Doc<'agent_keys'>,
): Promise<'allowed' | 'deactivated' | 'denied' | 'revoked'> {
  if (key.personal_owner_id !== profile.personal_owner_id) return 'denied'
  if (profile.personal_owner_id === undefined) return 'allowed'
  if (key.org_id !== profile.org_id) return 'denied'
  return machineSignInAccess(ctx, profile, now, key.sign_in_version)
}

export async function machineSignInAccess(
  ctx: QueryCtx,
  profile: Doc<'profiles'>,
  now: number,
  signInVersion: string | undefined,
): Promise<'allowed' | 'deactivated' | 'denied' | 'revoked'> {
  if (profile.personal_owner_id === undefined) {
    if (profile.kind === 'agent') return 'allowed'
    return (await signInRequirement(ctx, profile)).version === signInVersion ? 'allowed' : 'revoked'
  }
  const owner = await personalOwnerIncludingInactive(ctx, profile)
  if (!owner?.auth_user_id) return 'denied'
  if ((await signInRequirement(ctx, owner)).version !== signInVersion) return 'revoked'
  const login = await findAuthUser(ctx, owner.auth_user_id)
  if (login === null || loginBanned(login, now)) return 'denied'
  return profile.active && owner.active ? 'allowed' : 'deactivated'
}

export async function personalOwnerAllowsAccess(
  ctx: QueryCtx,
  profile: Doc<'profiles'>,
  now: number,
  key: Doc<'agent_keys'>,
): Promise<boolean> {
  return (await personalOwnerAccess(ctx, profile, now, key)) === 'allowed'
}

/**
 * Whether Better Auth's OAuth client `clientId` is disabled, or null once it
 * no longer has the client. One indexed read of the Better Auth component,
 * which loads no Better Auth (betterAuth/lookups.ts oauthClient).
 */
export async function findOAuthClient(ctx: QueryCtx, clientId: string) {
  return await ctx.runQuery(components.betterAuth.lookups.oauthClient, { clientId })
}

/**
 * Whether an OAuth client may still act for its grants on `resource`: Better
 * Auth still has the client, it is not disabled and it keeps its link to the
 * resource. Better Auth checks the link only when it issues a token, so every
 * use of a grant checks it here: each MCP or REST call
 * (oauthAccess.ts lookupAccess) and each webhook subscription's owner
 * (model/taskEvents.ts eventOwner). It costs two indexed reads of the Better
 * Auth component, so callers make it after their cheaper checks pass.
 */
export async function oauthClientLive(
  ctx: QueryCtx,
  clientId: string,
  resource: string,
): Promise<boolean> {
  const client = await findOAuthClient(ctx, clientId)
  if (!client || client.disabled) return false
  return await ctx.runQuery(components.betterAuth.lookups.clientLinked, {
    clientId,
    resourceId: resource,
  })
}

const VIEWER_AGENT_READS_ONLY = 'this agent is a Viewer and can only read'
const CREDENTIAL_READS_ONLY = 'this credential can only read'

/** The refusal for a write through a credential that can only read. */
export function readOnlyRefusal(
  profile: Pick<Doc<'profiles'>, 'kind' | 'org_role'>,
): ConvexError<Refusal> {
  return forbidden(
    profile.kind === 'agent' && profile.org_role === 'viewer'
      ? VIEWER_AGENT_READS_ONLY
      : CREDENTIAL_READS_ONLY,
  )
}

const UTC_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/

/**
 * A personal token expiry as stored, normalized to toISOString's form so it
 * sorts like every other timestamp. Refuses anything but a real UTC
 * date-time such as 2027-01-31T00:00:00Z (no offsets, no rolled-over days).
 */
export function cleanTokenExpiry(value: string): string {
  const at = UTC_DATE_TIME.test(value) ? new Date(value) : null
  const iso = at !== null && !Number.isNaN(at.getTime()) ? at.toISOString() : null
  if (iso === null || iso.slice(0, 19) !== value.slice(0, 19)) {
    throw badRequest('expires_at must be a UTC date-time such as 2027-01-31T00:00:00Z')
  }
  return iso
}
