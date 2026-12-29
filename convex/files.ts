/* The storage surface (phase 7): attachment upload/attach/remove, avatar
 * set/clear, and the batched short-lived-URL mint the /files//avatars gateway
 * verifies.
 *
 * Ported rights (final SQL state):
 *   uploadUrl          attachments_objects_insert 0090:31-40 — bytes may only
 *                      enter under an issue you hold member on; outside the
 *                      demo through an upload ticket of the caller for that
 *                      task, which stores one file of the declared size
 *   attach             ia_insert 0081:307-311 ('member'→'user' by 0098) +
 *                      attachments_check_size 0089 (size from storage
 *                      metadata, NEVER the client; binary MiB cap) +
 *                      storage_path unique 0018:22 (→ by_storage uniqueness);
 *                      outside the demo only a file the caller's own ticket
 *                      for that task stored
 *   removeAttachment   ia_delete 0018:38-40 — ANY project member, not
 *                      uploader-only
 *   setAvatar/clear    set_avatar 0099:189-210 (self-or-admin, one sentence
 *                      for absent AND invisible) + the avatars bucket's mime
 *                      allowlist and 2 MiB cap (0096:548-554 — no other
 *                      successor exists)
 *   mintUrls           ia_select (can_see_project) / profiles_select
 *                      disjunction (0099:246-248); invisible ids are OMITTED,
 *                      never errors (RLS silence, no existence oracle)
 *
 * Oversize-delete PROBE VERDICT (run live against admired-wildcat-470):
 * ctx.storage.delete ROLLS BACK when the same mutation throws — mutations are
 * transactional storage included. attach's oversize path therefore deletes
 * the bytes and RETURNS a structured refusal ({ refused }) instead of
 * throwing, so the commit carries the delete. Every
 * other refusal throws as usual and deletes nothing.
 *
 * attach writes activity ('attached a file to' / 'added an image to' — the
 * verbs are icon-load-bearing) but does NOT notify and does NOT stamp
 * issue.updated_at: the SQL had neither (issues_touch was UPDATE-only, and
 * issue_attachments had no notify trigger). ATTACH_SLOT in model/messages.ts
 * is the PARENT-attach narration sentinel — none of this file's business.
 *
 * mintUrls is a QUERY but must be consumed ONE-SHOT (convex.query), never
 * subscribed: exp comes from Date.now(), which is not a reactive dependency —
 * a subscription would pin a stale exp forever. One call names at most 100
 * attachment ids and 100 profile ids (MINT_IDS) and is refused whole past
 * either, before its handler reads anything. It reads each task and each
 * project's sight once a call, and the app asks for 100 ids a call. */

import { makeFunctionReference } from 'convex/server'
import { type Infer, type ObjectType, v } from 'convex/values'
import { components } from './_generated/api'
import type { Doc, Id } from './_generated/dataModel'
import type { MutationCtx, QueryCtx } from './_generated/server'
import { internalMutation, internalQuery } from './_generated/server'
import { canSeeProject, hasProjectLevel } from './lib/access'
import {
  type AgentPicture,
  type AgentPictureJson,
  agentPictureJson,
  agentPictureVersion,
  currentProfilePicture,
  isAgentPortrait,
  vAgentPicture,
} from './lib/agentPicture'
import { assertOrgWritable, deletionBegun } from './lib/billingAccess'
import { seesProject } from './lib/core'
import { byId } from './lib/db'
import { isDemoDeployment, refuseDemoFeature } from './lib/demo'
import {
  attachmentFileUrl,
  avatarFileUrl,
  FILE_TOKEN_TTL_SECONDS,
  filePolicy,
  mintFileToken,
} from './lib/fileTokens'
import {
  authedMutation,
  badRequest,
  conflict,
  forbidden,
  notFound,
  orgMutation,
  orgQuery,
  rule,
} from './lib/functions'
import { BY_IDS_MAX, LIMITS, MIB } from './lib/limits'
import { ownedPersonalAgent } from './lib/personalAgents'
import { audit } from './model/admin'
import { clearAccountAppearance } from './model/appearance'
import {
  type AttachResult,
  assertAttachmentRoom,
  attachFileCore,
  attachUploadedFile,
  cleanAttachmentName,
  openUploadTicket,
  removeAttachmentCore,
  storageIdInUse,
  uploadSize,
} from './model/attachments'
import {
  assertDemoFileOwnership,
  demoCanRead,
  demoFileExpiry,
  demoUploadFor,
  reserveDemoUpload,
} from './model/demoUploads'
import { reapDroppedImage as reapDropped } from './model/descriptionImages'
import {
  dropTicketFile,
  type EraseCounts,
  eraseDueFiles,
  eraseFile,
  eraseOnTime,
  holdAfterRestore,
  noteRestore,
  releaseFile,
  releaseFileNow,
  restoreHoldEnd,
  restoreState,
} from './model/fileHolds'
import { newUuid } from './model/orgs'
import { assertProfileExpected, organizationSeat } from './model/people'

/* The byte-reference fence lives in model/attachments.ts; other modules still
 * import it from here. */
export { storageIdInUse } from './model/attachments'

type MeCtx = MutationCtx & { me: Doc<'profiles'> }
type AuthedCtx = MutationCtx & { authUserId: string; myProfiles: Map<string, Doc<'profiles'>> }

/* Missing and foreign-org issues are indistinguishable (0056). */
async function myIssue(ctx: MeCtx, id: string): Promise<Doc<'issues'>> {
  const issue = await byId(ctx, 'issues', id)
  if (issue === null || issue.org_id !== ctx.me.org_id) throw notFound('task not found')
  return issue
}

async function assertWritable(ctx: MeCtx, projectId: string): Promise<void> {
  if (!(await hasProjectLevel(ctx, ctx.me, projectId, 'user'))) {
    throw forbidden('no write access to this project')
  }
}

/* ---------------------------------------------------------------- uploads
 * Every URL is gated by write level on the target issue's project
 * (attachments) or the set_avatar right (avatars). An attachment or
 * description image goes on an upload ticket, as REST and MCP uploads do
 * (model/attachments.ts openUploadTicket). Its URL stores one file of the
 * declared size, and only the caller's attach of that file to that task
 * takes it. On the demo the upload reserves room in the demo's budget
 * instead (model/demoUploads.ts). A picture outside the demo still gets
 * generateUploadUrl, a blank cheque for one POST of any size, which can
 * park bytes without a picture until reapOrphans erases them. */

export const uploadUrl = orgMutation({
  args: {
    issue_id: v.string(),
    // the file's size in bytes and its name
    size: v.number(),
    name: v.string(),
  },
  handler: async (ctx, { issue_id, size, name }) => {
    const issue = await myIssue(ctx, issue_id)
    await assertWritable(ctx, issue.project_id)
    // a full task is refused before any bytes are sent
    await assertAttachmentRoom(ctx, issue.id)
    // the attach names the file; this only refuses a name it would refuse
    const fileName = cleanAttachmentName(name)
    uploadSize(size)
    if (isDemoDeployment()) return demoUploadUrl(ctx, ctx.authUserId, 'attachment', issue_id, size)
    const { uploadUrl } = await openUploadTicket(ctx, {
      me: ctx.me,
      issue,
      name: fileName,
      size,
      nowMs: Date.now(),
    })
    return uploadUrl
  },
})

export const cancelAttachmentUpload = orgMutation({
  args: { issue_id: v.string(), id: v.string() },
  handler: async (ctx, { issue_id, id }) => {
    if (isDemoDeployment()) return null
    const issue = await myIssue(ctx, issue_id)
    await assertWritable(ctx, issue.project_id)
    const ticket = await byId(ctx, 'attachment_uploads', id)
    const now = Date.now()
    if (
      ticket === null ||
      ticket.org_id !== issue.org_id ||
      ticket.issue_id !== issue.id ||
      ticket.profile_id !== ctx.me.id ||
      ticket.expires_at <= now
    )
      return null
    if (ticket.storage_id !== undefined)
      await dropTicketFile(ctx, ticket.storage_id, await restoreState(ctx), now)
    await ctx.db.delete(ticket._id)
    return null
  },
})

/* set_avatar's one sentence for absent AND invisible targets (0099:203, the
 * 0049 no-existence-oracle rule). authedMutation, not orgMutation: an admin
 * sets pictures for organization seats; the org resolves from the TARGET. */
const AVATAR_RIGHT = 'only this person or an organization admin can change their picture'

async function avatarTarget(ctx: AuthedCtx, profileId: string): Promise<Doc<'profiles'>> {
  const target = await organizationSeat(ctx, profileId)
  if (target === null) throw forbidden(AVATAR_RIGHT)
  const me = ctx.myProfiles.get(target.org_id)
  const mine = me !== undefined && me.id === target.id
  const admin = me !== undefined && me.org_role === 'admin'
  if (!mine && !admin) throw forbidden(AVATAR_RIGHT)
  // Personal account settings remain available during billing recovery.
  // Managing another org account's picture is an organization write.
  if (!mine) await assertOrgWritable(ctx, target.org_id)
  return target
}

async function agentPictureTarget(ctx: QueryCtx, me: Doc<'profiles'> | undefined, id: string) {
  if (me?.org_role === 'admin') {
    const seat = await organizationSeat(ctx, id)
    if (seat?.kind === 'agent' && seat.org_id === me.org_id) return seat
  }
  refuseDemoFeature()
  const agent = me && (await ownedPersonalAgent(ctx, me, id))
  if (!agent) throw notFound('agent not found')
  return agent
}

export const avatarUploadUrl = authedMutation({
  args: { profile_id: v.string(), size: v.number(), agent_org_id: v.optional(v.string()) },
  handler: async (ctx, { profile_id, size, agent_org_id }) => {
    if (agent_org_id === undefined) await avatarTarget(ctx, profile_id)
    else {
      await agentPictureTarget(ctx, ctx.myProfiles.get(agent_org_id), profile_id)
      await assertOrgWritable(ctx, agent_org_id)
    }
    uploadSize(size)
    if (isDemoDeployment()) return demoUploadUrl(ctx, ctx.authUserId, 'avatar', profile_id, size)
    return await ctx.storage.generateUploadUrl()
  },
})

/* Cancels reservation `id` of the private demo, made for an attachment,
 * description image or profile picture whose POST ended without an answer
 * from the receiver, so its declared bytes stop counting at once instead of
 * when it expires (model/demoUploads.ts). The app reads `id` from the
 * /demo-uploads/ URL it was given. Only the caller's own reservation that no
 * POST began goes, the rule appearance.cancelUpload keeps for a background.
 * One the receiver began or stored stays for the receiver and the minute
 * sweep, and another login's is refused as not found. An unknown id, and
 * any call outside the demo, change nothing. */
export const cancelDemoUpload = authedMutation({
  args: { id: v.string() },
  handler: async (ctx, { id }) => {
    if (!isDemoDeployment()) return null
    const row = await demoUploadFor(ctx, id)
    if (row === null) return null
    if (row.auth_user_id !== ctx.authUserId || (row.kind !== 'attachment' && row.kind !== 'avatar'))
      throw notFound('upload not found')
    if (row.state === 'pending') await ctx.db.delete(row._id)
    return null
  },
})

/* ----------------------------------------------------------------- attach
 * Order is load-bearing: every throw happens BEFORE any write, and the
 * oversize refusal-return happens before the row insert — the committed
 * transaction then carries exactly one effect, the byte delete. The name and
 * type limits, the cap, the byte fence, the row and the activity row are
 * model/attachments.ts attachFileCore, which REST and MCP uploads run too.
 * Outside the demo the file must be one the caller's own unexpired upload
 * ticket for this task stored, which the attach then spends
 * (model/attachments.ts attachUploadedFile); the demo checks its own
 * ledger's ticket instead (assertDemoFileOwnership). */
export const attach = orgMutation({
  args: {
    // the attachment's uuid, which the app takes from its upload ticket's
    // URL outside the demo and makes itself in the demo
    id: v.string(),
    issue_id: v.string(),
    storage_id: v.id('_storage'),
    name: v.string(),
    mime: v.optional(v.string()),
    inline: v.boolean(),
  },
  handler: async (ctx, { id, issue_id, storage_id, name, mime, inline }): Promise<AttachResult> => {
    const nowMs = Date.now()
    const issue = await myIssue(ctx, issue_id)
    await assertWritable(ctx, issue.project_id)
    if (!isDemoDeployment())
      return await attachUploadedFile(ctx, {
        me: ctx.me,
        issue,
        storageId: storage_id,
        row: { id, name, mime, inline },
        nowMs,
      })
    await assertDemoFileOwnership(ctx, ctx.authUserId, storage_id, 'attachment', issue_id)
    const now = new Date(nowMs).toISOString()
    return await attachFileCore(ctx, { me: ctx.me, issue, id, storage_id, name, mime, inline, now })
  },
})

/** Removes a file or a draft image. A delayed discard succeeds without
 * removing an image the saved description names or keeps for Undo. */
export const removeAttachment = orgMutation({
  args: { id: v.string() },
  handler: async (ctx, { id }) => {
    const now = new Date().toISOString()
    const att = await byId(ctx, 'issue_attachments', id)
    if (att === null) throw notFound('attachment not found')
    const issue = await byId(ctx, 'issues', att.issue_id)
    if (issue === null || issue.org_id !== ctx.me.org_id) throw notFound('attachment not found')
    await assertWritable(ctx, issue.project_id)
    await removeAttachmentCore(ctx, { me: ctx.me, attachment: att, issue, now })
    return null
  },
})

/* The step a description save schedules for each image it drops, which
 * deletes it with its bytes unless a later save brought it back
 * (model/descriptionImages.ts reapDroppedImage). */
export const reapDroppedImage = internalMutation({
  args: { id: v.string() },
  handler: async (ctx, { id }): Promise<null> => {
    await reapDropped(ctx, id)
    return null
  },
})

/* ---------------------------------------------------------------- avatars
 * The old avatars bucket enforced these at the storage layer (0096:548-554);
 * generateUploadUrl enforces nothing, so the mutation must — or an SVG
 * "avatar" walks into the cookie-carrying gateway origin. */
const AVATAR_TYPES = ['image/webp', 'image/png', 'image/jpeg', 'image/gif']
const AVATAR_MAX_BYTES = LIMITS.avatarSize.max * MIB

async function checkAvatarFile(ctx: QueryCtx, id: Id<'_storage'>) {
  const meta = await ctx.db.system.get(id)
  if (meta === null) throw badRequest('avatar bytes not found in storage')
  if (!meta.contentType || !AVATAR_TYPES.includes(meta.contentType)) {
    throw rule('a profile picture must be a PNG, JPEG, WebP, or GIF image')
  }
  if (meta.size > AVATAR_MAX_BYTES) throw rule(LIMITS.avatarSize.refusal)
  if (await storageIdInUse(ctx, id)) throw badRequest('this file is already in use')
  return meta
}

async function saveProfilePicture(
  ctx: MutationCtx,
  profile: Doc<'profiles'>,
  picture: AgentPicture,
) {
  const update = {
    avatar_storage_id: typeof picture === 'string' ? picture : undefined,
    ...(profile.kind === 'agent' && {
      agent_portrait: typeof picture === 'number' ? picture : undefined,
      agent_picture_version: newUuid(),
    }),
  }
  await ctx.db.patch(profile._id, update)
  await releaseFile(ctx, profile.avatar_storage_id)
  return { ...profile, ...update }
}

function agentPictureConflict(caller: 'settings' | 'agent') {
  return conflict(
    caller === 'settings'
      ? 'This agent’s picture changed. Reload the page and try again.'
      : 'This agent’s picture changed. Read the current picture and try again with its version.',
    'agent_picture_changed',
  )
}

export async function changeAgentPicture(
  ctx: MutationCtx,
  agent: Doc<'profiles'>,
  picture: AgentPicture,
  expectedVersion: string,
  caller: 'settings' | 'agent',
): Promise<AgentPictureJson> {
  if (typeof picture === 'number' && !isAgentPortrait(picture))
    throw rule('That robot is unavailable. Reload the page and choose another picture.')
  const current = currentProfilePicture(agent)
  if (picture === current) return agentPictureJson(agent)
  const stale = expectedVersion !== agentPictureVersion(agent)
  if (typeof picture === 'string' && (!stale || caller === 'agent')) {
    const file = await checkAvatarFile(ctx, picture)
    if (caller === 'agent' && typeof current === 'string') {
      const previous = await ctx.db.system.get(current)
      if (previous?.sha256 === file.sha256 && previous.contentType === file.contentType) {
        await eraseFile(ctx, picture)
        return agentPictureJson(agent)
      }
    }
  }
  if (stale) throw agentPictureConflict(caller)
  return agentPictureJson(await saveProfilePicture(ctx, agent, picture))
}

export const setAgentPicture = orgMutation({
  args: { agent_id: v.string(), picture: vAgentPicture, expected_version: v.string() },
  handler: async (ctx, { agent_id, picture, expected_version }) => {
    const agent = await agentPictureTarget(ctx, ctx.me, agent_id)
    if (typeof picture === 'string')
      await assertDemoFileOwnership(ctx, ctx.authUserId, picture, 'avatar', agent.id)
    await changeAgentPicture(ctx, agent, picture, expected_version, 'settings')
    return null
  },
})

const vAvatarExpected = v.object({ avatar_storage_id: v.union(v.string(), v.null()) })

async function changeAvatar(
  ctx: AuthedCtx,
  profileId: string,
  picture: Id<'_storage'> | null,
  expected: Infer<typeof vAvatarExpected> | undefined,
) {
  const target = await avatarTarget(ctx, profileId)
  await assertProfileExpected(ctx, {
    me: ctx.myProfiles.get(target.org_id) ?? target,
    seat: target,
    expected,
    next: { avatar_storage_id: picture },
  })
  if (picture !== null)
    await assertDemoFileOwnership(ctx, ctx.authUserId, picture, 'avatar', profileId)
  if (currentProfilePicture(target) === picture) return null
  // An older tab can identify an upload, but sends null for both a chosen
  // portrait and the default. It cannot tell when another admin reset either.
  if (target.agent_picture_version !== undefined && (!expected || !target.avatar_storage_id))
    throw agentPictureConflict('settings')
  if (picture !== null) await checkAvatarFile(ctx, picture)
  await saveProfilePicture(ctx, target, picture)
  return null
}

export const setAvatar = authedMutation({
  args: {
    profile_id: v.string(),
    storage_id: v.id('_storage'),
    expected: v.optional(vAvatarExpected),
  },
  handler: (ctx, { profile_id, storage_id, expected }) =>
    changeAvatar(ctx, profile_id, storage_id, expected),
})

export const clearAvatar = authedMutation({
  args: { profile_id: v.string(), expected: v.optional(vAvatarExpected) },
  handler: (ctx, { profile_id, expected }) => changeAvatar(ctx, profile_id, null, expected),
})

/* --------------------------------------------------------------- mintUrls
 * Batched signed-URL mint. Access is checked per item with the SAME
 * predicates the gateway re-checks per request; invisible/missing ids are
 * silently omitted (the caller renders "Image unavailable"). minter =
 * caller's profile uuid (attachments) / auth-user id (avatars — the gateway
 * re-derives "active profile in the target's org" itself). ONE-SHOT ONLY —
 * see the header. */

/** The most ids one files.mintUrls call may name, by kind. A longer array
 * refuses the whole call before the handler reads anything, so no call
 * answers part of what it asked.
 *
 * Both are BY_IDS_MAX, the chunk the app's one queue asks in
 * (src/lib/mintQueue.ts MINT_QUEUE). Each stays under Convex's 1,024
 * fields an answer object may hold, which binds on the ids answered.
 * Design specification row 443 holds the bound, and tests/mintUrls.test.ts
 * logs what a call reads at the design size, one figure raised a case. */
export const MINT_IDS = { attachments: BY_IDS_MAX, profiles: BY_IDS_MAX }

/** Who asks files.mintUrls: the orgQuery wrapper's membership reads. */
type Minter = {
  me: Doc<'profiles'>
  authUserId: string
  myProfiles: Map<string, Doc<'profiles'>>
}

type MintArgs = { attachment_ids?: string[]; profile_ids?: string[] }
type Minted = Record<string, { url: string; exp: number }>

/** The cached promise of `key` in `cache`, read once. */
function once<T>(cache: Map<string, Promise<T>>, key: string, read: () => Promise<T>): Promise<T> {
  let known = cache.get(key)
  if (known === undefined) {
    known = read()
    cache.set(key, known)
  }
  return known
}

/** files.mintUrls' handler for `caller`, exported so the tests can count
 * its reads inside one transaction.
 *
 * Its first step refuses a call that names more ids of a kind than
 * MINT_IDS allows, counted on the arrays as sent, before it reads
 * anything. Then it reads each task and each project's sight once a call,
 * so the 100 images of one description cost one access check, not one an
 * image. Both maps live inside this one run for this one caller and are
 * keyed by the task's and the project's own id, so no answer is ever
 * another caller's or another item's. A project whose parent is missing
 * or sits in a cycle answers not visible (lib/core.ts seesProject), so it
 * omits its own files and refuses no others in the batch. A missing,
 * foreign or invisible id is omitted alike, never an error. */
export async function mintFileUrls(
  ctx: QueryCtx,
  { me, authUserId, myProfiles }: Minter,
  { attachment_ids, profile_ids }: MintArgs,
): Promise<{ attachments: Minted; avatars: Minted }> {
  if ((attachment_ids?.length ?? 0) > MINT_IDS.attachments)
    throw badRequest(`attachment_ids must name at most ${MINT_IDS.attachments} attachments`)
  if ((profile_ids?.length ?? 0) > MINT_IDS.profiles)
    throw badRequest(`profile_ids must name at most ${MINT_IDS.profiles} profiles`)
  const exp = await demoFileExpiry(
    ctx,
    authUserId,
    Math.floor(Date.now() / 1000) + FILE_TOKEN_TTL_SECONDS,
  )
  const attachments: Minted = {}
  const avatars: Minted = {}
  const tasks = new Map<string, Promise<Doc<'issues'> | null>>()
  const sight = new Map<string, Promise<boolean>>()
  const policies = new Map<string, ReturnType<typeof filePolicy>>()
  const policyOf = (seat: Doc<'profiles'>) => once(policies, seat._id, () => filePolicy(ctx, seat))
  const taskOf = (id: string) => once(tasks, id, () => byId(ctx, 'issues', id))
  const sees = (projectId: string) =>
    once(sight, projectId, async () => {
      const project = await byId(ctx, 'projects', projectId)
      return project !== null && (await seesProject(ctx, me, project))
    })
  for (const id of new Set(attachment_ids ?? [])) {
    const att = await byId(ctx, 'issue_attachments', id)
    if (att === null || att.org_id !== me.org_id) continue
    const issue = await taskOf(att.issue_id)
    if (issue === null || issue.org_id !== me.org_id) continue
    if (!(await sees(issue.project_id))) continue
    const minter = me.id
    const policy = await policyOf(me)
    const token = await mintFileToken({ kind: 'attachment', id: att.id, minter, exp, policy })
    attachments[att.id] = { url: attachmentFileUrl({ id: att.id, minter, exp, token }), exp }
  }
  for (const id of new Set(profile_ids ?? [])) {
    const target = await byId(ctx, 'profiles', id)
    if (target === null) continue
    const seat = myProfiles.get(target.org_id)
    if (!seat) continue
    const sid = target.avatar_storage_id
    if (sid === undefined) continue
    const minter = authUserId
    const policy = await policyOf(seat)
    const token = await mintFileToken({ kind: 'avatar', id: target.id, minter, exp, policy })
    avatars[target.id] = {
      url: avatarFileUrl({ id: target.id, minter, exp, token, v: sid }),
      exp,
    }
  }
  return { attachments, avatars }
}

/** URLs for at most MINT_IDS.attachments attachment ids and
 * MINT_IDS.profiles profile ids a call (mintFileUrls). The app asks for
 * 100 ids a call, two calls at a time (src/lib/mintQueue.ts). */
export const mintUrls = orgQuery({
  args: {
    attachment_ids: v.optional(v.array(v.string())),
    profile_ids: v.optional(v.array(v.string())),
  },
  handler: (ctx, args) => mintFileUrls(ctx, ctx, args),
})

/* ---------------------------------------------------------------- gateway
 * Per-request re-checks for the /files//avatars HTTP gateway (http.ts). The
 * request itself carries no identity (an <img> fetch is credential-less
 * cross-site), so after the MAC verifies the check runs against the MINTER
 * named in the token — the same predicates mintUrls applied at mint time.
 * Access revoked after mint dies on the NEXT fetch, not at token expiry.
 * One shape, one null: the gateway answers a uniform 404 (no existence
 * oracle). mime is the ROW's fallback — the gateway prefers the stored
 * blob's contentType. */

type GatewayFile = { storage_id: Id<'_storage'>; name: string; mime: string | null }

export const gatewayAttachment = internalQuery({
  args: { id: v.string(), minter: v.string(), policy: v.optional(v.string()) },
  handler: async (ctx, { id, minter, policy }): Promise<GatewayFile | null> => {
    const att = await byId(ctx, 'issue_attachments', id)
    if (att === null || (await deletionBegun(ctx, att.org_id))) return null
    const issue = await byId(ctx, 'issues', att.issue_id)
    if (issue === null) return null
    const project = await byId(ctx, 'projects', issue.project_id)
    if (project === null) return null
    // minter = profile uuid; must still be ACTIVE (mint ran under loadMember,
    // which only surfaces active profiles) and still pass ia_select's
    // can_see_project (0018:31-33)
    const me = await byId(ctx, 'profiles', minter)
    if (me === null || !me.active || (await filePolicy(ctx, me)) !== policy) return null
    if (!(await demoCanRead(ctx, me.auth_user_id ?? '', issue.org_id))) return null
    if (!(await canSeeProject(ctx, me, project))) return null
    return { storage_id: att.storage_id, name: att.name, mime: att.mime ?? null }
  },
})

export const gatewayAvatar = internalQuery({
  args: { id: v.string(), minter: v.string(), policy: v.optional(v.string()) },
  handler: async (ctx, { id, minter, policy }): Promise<GatewayFile | null> => {
    const target = await byId(ctx, 'profiles', id)
    if (target === null || (await deletionBegun(ctx, target.org_id))) return null
    if (!(await demoCanRead(ctx, minter, target.org_id))) return null
    const sid = target.avatar_storage_id
    if (sid === undefined) return null
    // minter = auth-user id; profiles_select disjunction (0099:246-248):
    // the login holds an ACTIVE profile in the target's org (guests and
    // viewers qualify — 0097:20-26), or the target is the login's own
    // active row
    const mine =
      target.auth_user_id === minter && target.active
        ? [target]
        : await ctx.db
            .query('profiles')
            .withIndex('by_org_auth', (q) =>
              q.eq('org_id', target.org_id).eq('auth_user_id', minter),
            )
            .collect()
    for (const seat of mine) {
      if (seat.active && (await filePolicy(ctx, seat)) === policy)
        return { storage_id: sid, name: 'avatar', mime: null }
    }
    return null
  },
})

/* ------------------------------------------------------------ reapOrphans
 * Deletes bytes nothing references: an app upload never attached, a REST or
 * MCP upload never confirmed, and the private backgrounds of a login that no
 * longer exists. The references are issue_attachments.storage_id, the
 * attachments held in Deleted items (deleted_rows.storage_id),
 * profiles.avatar_storage_id and the panorama_images and custom_backgrounds
 * originals and previews (model/attachments.ts storageIdInUse). A deleted
 * file counts as in use while it is held (model/fileHolds.ts), so the sweep
 * leaves it to its scheduled erase or eraseHeldFiles. Component storage
 * (Better Auth) is isolated from this _storage table.
 *
 * A restore rewinds every table but leaves the stored files, so files that
 * only rows written after the restored backup named are named by nothing
 * afterwards. A second restore, of a later backup, would bring their rows
 * back. So a run holds each such file instead of erasing it, until HOLD_MS
 * after the restore was noticed (model/fileHolds.ts noteRestore and
 * restoreHoldEnd), and the eraser erases it when the hold ends.
 * eraseHeldFiles starts such a run when it notices a restore, with
 * `restored: true`. Until the hold would end, later runs hold the files
 * that existed when the restore was noticed, such as an upload of the hour
 * before, which the floor kept from the first run. A run that began before
 * a restore holds instead of erasing from the first files leg that follows
 * it. A
 * file a release held is not among them: its hold, or after a restore its
 * scheduled erase, still erases it on time.
 *
 * The weekly cron (crons.ts) starts a run with empty arguments, and so does
 * a manual run, which returns when the first leg ends. Name the deployment
 * with the private helper, because a bare `npx convex run` lands on the
 * deployment in .env.local. TARGET is development, staging or production:
 *   "${QIVO_INTERNAL_DIR:-$HOME/projects/qivo-internal}/scripts/with-deployment" \
 *     TARGET npx convex run files:reapOrphans
 * The demo backend's stored key cannot run internal functions, so on the
 * demo the private with-temp-deploy-key helper runs it with a short-lived key
 * (qivo-internal docs/public-demo-operations.md):
 *   "${QIVO_INTERNAL_DIR:-$HOME/projects/qivo-internal}/scripts/with-temp-deploy-key" \
 *     demo --allow deployment:functions:runInternalMutations --purpose reap-orphans -- \
 *     npx convex run files:reapOrphans
 * A run has three phases: expired upload tickets, then account appearance
 * rows, then stored files in creation order. Each leg is one transaction
 * that handles at most one REAP_PAGES page of its phase and schedules the
 * next leg with the running counts. The leg with nothing left writes the
 * run's one reap_orphans audit row and the orphan_reaps row.
 *
 * Most runs are incremental. Every path in the app that drops a file's last
 * reference holds or erases the file in the same transaction, through
 * model/fileHolds.ts: releaseFile, eraseFile for the panorama library and
 * the demo, and releaseFileNow in this sweep's accounts phase. So the
 * orphans a run finds are new files: uploads never attached or confirmed,
 * and cleanups that failed. An incremental run reads only the files created after the
 * last finished run's cutoff (orphan_reaps.files_through) and at or before
 * its own, the run's start less the floor. A younger file falls to the next
 * run. A run is full when no run has finished yet or the last finished full
 * run started REAP_FULL_AFTER_MS or more ago, so every fourth weekly run is
 * full. A full run reads every stored file, so it catches a file whose row
 * was deleted without releaseFile, an edit outside the app, up to 4 weeks
 * later, and erases it at once unless a restore makes it hold the file.
 * Only a run's last leg moves the cutoff, so after a run fails or stops the
 * next run reads the same files again. Deleting the orphan_reaps row makes
 * the next run full.
 *
 * Every run, full or incremental, checks every appearance row, so a login
 * removed without the auth API's hook or Admin's removal (removeAuthUserRows)
 * is found within a week.
 * Its appearance goes, and its backgrounds and previews are erased at once
 * with no hold (model/fileHolds.ts releaseFileNow): the login went up to a
 * week before the run found it, and a hold would keep its files about 14
 * days. A row whose login id is no id at all, such as a string a write
 * outside the app left, is kept, counted as skipped and logged, so it can
 * neither clear an account nor stop the run.
 *
 * A restore rewinds orphan_reaps with every other table, so the next run
 * reads every file uploaded after the restored backup. Reaper legs survive
 * a restore, though, and a run that spans one checked files uploaded after
 * the backup while rows still named them. So a run whose last leg finds a
 * restore it has not noticed yet (restoreState rewound), or one noticed
 * after the run began, deletes orphan_reaps instead of moving the cutoff,
 * and the next run is full. Keep ERASE_EVERY_MS (model/fileHolds.ts) below
 * REAP_FLOOR_MS: a restore the eraser cannot notice comes within
 * ERASE_EVERY_MS of its backup, so the cutoff of a run that spans it, its
 * start less the floor, is still before the backup and hides no file
 * uploaded after it. A file uploaded up to an hour before such a backup and
 * attached only after it can fall before that cutoff, and then waits for the
 * next full run, which erases it, since no backup names it.
 *
 * The 60-minute floor (0033:34-38) keeps a sweep from racing an upload whose
 * attach is seconds away. It is measured from the run's start, which every
 * leg shares, so a late leg never treats a file as older than it was when
 * the run began. A file's reference check and its delete happen in one leg,
 * so a file attached before its leg runs is kept. An attach racing the leg
 * that checks its file makes one of the two transactions retry. The leg
 * then keeps the file, or the attach finds the bytes gone and refuses. A
 * file that loses its last reference after its leg survives until the next
 * full run. A failed leg ends the run without an audit row and earlier legs
 * stay committed, so a missing weekly reap_orphans row in Admin › Audit is
 * the signal. */

/** The most rows one reapOrphans leg handles in each phase. A stored file
 * older than the floor costs storageIdInUse's index ranges, nine with the
 * Deleted items check, the export parts check and the hold, and one more to
 * erase it, so a files leg reads about 2,570 of Convex's 4,096 with the page
 * and the restore check, and has room for more references. A tickets leg reads two ranges
 * and deletes at most two pages. An accounts leg looks up its page's logins
 * in one Better Auth component call (betterAuth/accounts.ts liveLogins),
 * which reads each login, and clears each removed login's appearance and
 * backgrounds. Tests lower these. */
export const REAP_PAGES = { tickets: 1000, accounts: 64, files: 256 }

/* A sweep never deletes a file younger than this when its run starts.
 * Attachment upload tickets (the app, REST and MCP) live exactly this long
 * (model/attachments.ts UPLOAD_TICKET_TTL_MS) and background upload tickets
 * at most 15 minutes (appearance.ts UPLOAD_TTL_SECONDS), so no sweep deletes
 * a file while the ticket it was uploaded for can still confirm it. */
const REAP_FLOOR_MS = 60 * 60 * 1000

/* How long after a full run's start the next run is full again. One day
 * short of four weeks, so a weekly cron that starts a little early still
 * makes every fourth run full. */
const REAP_FULL_AFTER_MS = 27 * 24 * 60 * 60 * 1000

const vReapCounts = v.object({
  deleted: v.number(), // unreferenced files deleted
  // unreferenced files held after a restore instead; optional for legs
  // scheduled before the count existed
  held: v.optional(v.number()),
  kept: v.number(), // files read and kept, in use or younger than the floor
  tickets: v.number(), // expired upload tickets deleted
  accounts: v.number(), // removed logins whose appearance and backgrounds were cleared
  // appearance rows kept because their login id is no id; optional for legs
  // scheduled before the count existed
  skipped: v.optional(v.number()),
})

/** The counts a reapOrphans run records in its reap_orphans audit row. */
export type ReapCounts = Required<Infer<typeof vReapCounts>>

const reapArgs = {
  phase: v.optional(v.union(v.literal('tickets'), v.literal('accounts'), v.literal('files'))),
  cursor: v.optional(v.string()), // the phase's page cursor
  now: v.optional(v.number()), // the run's start, epoch milliseconds
  counts: v.optional(vReapCounts),
  restored: v.optional(v.boolean()), // hold unreferenced files, as after a restore
  // An incremental run's lower bound, the last run's cutoff in epoch
  // milliseconds. A full run, and a leg from before incremental runs, has none.
  since: v.optional(v.number()),
}
type ReapLeg = ObjectType<typeof reapArgs>

const reapLegRef = makeFunctionReference<'mutation', ReapLeg, null>('files:reapOrphans')

/* The lower bound of a run starting at `now`: the last finished run's
 * cutoff, or undefined when the run is full (header above). */
async function reapSince(ctx: MutationCtx, now: number): Promise<number | undefined> {
  const state = await ctx.db.query('orphan_reaps').first()
  if (state === null || now - state.full_at >= REAP_FULL_AFTER_MS) return undefined
  return state.files_through
}

/* One leg of the orphan sweep (header above). Empty arguments start a run. */
export const reapOrphans = internalMutation({
  args: reapArgs,
  handler: async (ctx, a): Promise<null> => {
    const now = a.now ?? Date.now()
    const counts: ReapCounts = {
      held: 0,
      skipped: 0,
      ...(a.counts ?? { deleted: 0, kept: 0, tickets: 0, accounts: 0 }),
    }
    // whether a restore came after the run began (header above)
    let spansRestore = false
    // the first leg chooses the run's kind and every later leg carries it
    const since = a.now === undefined ? await reapSince(ctx, now) : a.since
    let next: Pick<ReapLeg, 'phase' | 'cursor'> | null = null
    if ((a.phase ?? 'tickets') === 'tickets') {
      // Tickets own no bytes until the receiver commits the completed upload.
      // An expired attachment ticket that holds a file stays for
      // reapUploadTickets, which erases the file with it within the hour.
      // Nothing else finds that file before the next weekly run, since the
      // files phase keeps one younger than the floor. That cleanup deletes
      // the attachment tickets without a file every hour too.
      let more = false
      for (const table of ['background_uploads', 'attachment_uploads'] as const) {
        const expired = await ctx.db
          .query(table)
          .withIndex('by_expiry', (q) => q.lte('expires_at', now))
          .take(REAP_PAGES.tickets + 1)
        let deleted = 0
        for (const ticket of expired.slice(0, REAP_PAGES.tickets)) {
          if ('storage_id' in ticket && ticket.storage_id !== undefined) continue
          await ctx.db.delete(ticket._id)
          deleted += 1
        }
        counts.tickets += deleted
        // a leg that deleted nothing would read the same page again
        more ||= expired.length > REAP_PAGES.tickets && deleted > 0
      }
      next = { phase: more ? 'tickets' : 'accounts' }
    } else if (a.phase === 'accounts') {
      // Raw component/CLI deletion can bypass the auth API hook. Preserve a
      // banned user's preferences; only an absent login makes them orphaned.
      const page = await ctx.db
        .query('account_appearance')
        .paginate({ cursor: a.cursor ?? null, numItems: REAP_PAGES.accounts })
      // one lookup for the page; a failed one throws, so the leg clears nothing
      const logins = (await ctx.runQuery(components.betterAuth.accounts.liveLogins, {
        ids: page.page.map((settings) => settings.auth_user_id),
      })) as { live: string[]; invalid: string[] }
      const live = new Set(logins.live)
      const invalid = new Set(logins.invalid)
      // a removed login's cleanup takes all its rows, duplicates included
      const cleared = new Set<string>()
      for (const settings of page.page) {
        const id = settings.auth_user_id
        if (live.has(id) || cleared.has(id)) continue
        if (invalid.has(id)) {
          console.warn('Orphan sweep kept an appearance row whose login id is no id', {
            row: settings._id,
          })
          counts.skipped += 1
          continue
        }
        await clearAccountAppearance(ctx, id, releaseFileNow)
        cleared.add(id)
        counts.accounts += 1
      }
      next = page.isDone ? { phase: 'files' } : { phase: 'accounts', cursor: page.continueCursor }
    } else {
      const cutoff = now - REAP_FLOOR_MS
      const restore = await restoreState(ctx)
      spansRestore = restore.rewound || (restore.restored_at ?? 0) > now
      const stored = ctx.db.system.query('_storage')
      const page = await (since === undefined
        ? stored
        : stored.withIndex('by_creation_time', (q) =>
            q.gt('_creationTime', since).lte('_creationTime', cutoff),
          )
      ).paginate({ cursor: a.cursor ?? null, numItems: REAP_PAGES.files })
      for (const file of page.page) {
        if (file._creationTime > cutoff || (await storageIdInUse(ctx, file._id))) {
          counts.kept += 1
          continue
        }
        const erase_at = restoreHoldEnd(restore, a.restored === true, file._creationTime, now)
        if (erase_at !== null) {
          await holdAfterRestore(ctx, file, erase_at)
          counts.held += 1
        } else {
          await eraseFile(ctx, file._id)
          counts.deleted += 1
        }
      }
      if (!page.isDone) next = { phase: 'files', cursor: page.continueCursor }
    }
    if (next !== null) {
      await ctx.scheduler.runAfter(0, reapLegRef, {
        ...next,
        now,
        counts,
        since,
        ...(a.restored ? { restored: true } : {}),
      })
      return null
    }
    await audit(ctx, {
      ts: new Date(now).toISOString(),
      actor_email: 'system',
      action: 'reap_orphans',
      detail: counts,
    })
    const state = await ctx.db.query('orphan_reaps').first()
    if (spansRestore) {
      // the files it checked may be named by nothing now (header above)
      if (state !== null) await ctx.db.delete(state._id)
      return null
    }
    // every file created up to the cutoff has now been checked by a finished run
    const done = {
      files_through: now - REAP_FLOOR_MS,
      // an incremental run keeps the last full run's start, and 0 makes the next run full
      full_at: since === undefined ? now : (state?.full_at ?? 0),
    }
    if (state === null) await ctx.db.insert('orphan_reaps', done)
    else await ctx.db.patch(state._id, done)
    return null
  },
})

/* ----------------------------------------------------- reapUploadTickets
 * Deletes the attachment upload tickets that have expired, and erases the
 * file each one holds unless something names it, so an upload that never
 * attaches stops taking storage within an hour of its ticket's end instead
 * of waiting for the weekly reapOrphans (LIMITS.uploadsInProgress). Erasing
 * at the expiry is safe, because neither the app's attach nor the REST and
 * MCP confirm takes an expired ticket's file (model/attachments.ts
 * completeUpload), and a POST still storing one deletes it when it finds
 * the ticket expired or gone (finishTicketUpload). A file a row names, such
 * as a picture set from it, stays. After a restore it holds the file
 * instead, by the orphan sweep's rule (model/fileHolds.ts dropTicketFile),
 * since a row written after the restored backup may have named it. The
 * hourly cron (crons.ts) starts a run with empty arguments. Each leg
 * handles one UPLOAD_TICKET_PAGE of the tickets expired at the run's start
 * and schedules the next while more are left; the last leg logs its counts
 * when it handled any. reapOrphans's tickets phase deletes only the
 * expired tickets that hold no file, and leaves the others to this one. */

/** How many expired tickets one reapUploadTickets leg handles. A ticket
 * holding a file nothing names costs eleven index ranges (the file,
 * storageIdInUse's nine and the erase), so a full leg reads about 1,100 of
 * Convex's 4,096 index ranges with the page and the restore check, and its
 * file erases keep a leg's whole execution well inside Convex's 1 s. Tests
 * lower it. */
export const UPLOAD_TICKET_PAGE = { size: 100 }

const vTicketCounts = v.object({
  tickets: v.number(), // expired tickets deleted
  erased: v.number(), // their files erased
  held: v.number(), // their files held after a restore instead
})

const ticketArgs = {
  now: v.optional(v.number()), // the run's start, epoch milliseconds
  counts: v.optional(vTicketCounts),
}

const ticketLegRef = makeFunctionReference<'mutation', ObjectType<typeof ticketArgs>, null>(
  'files:reapUploadTickets',
)

/* One leg of the ticket cleanup (header above). Empty arguments start a run. */
export const reapUploadTickets = internalMutation({
  args: ticketArgs,
  handler: async (ctx, a): Promise<null> => {
    const now = a.now ?? Date.now()
    const counts = a.counts ?? { tickets: 0, erased: 0, held: 0 }
    const restore = await restoreState(ctx)
    const expired = await ctx.db
      .query('attachment_uploads')
      .withIndex('by_expiry', (q) => q.lte('expires_at', now))
      .take(UPLOAD_TICKET_PAGE.size + 1)
    for (const ticket of expired.slice(0, UPLOAD_TICKET_PAGE.size)) {
      const dropped = await dropTicketFile(ctx, ticket.storage_id, restore, now)
      if (dropped !== null) counts[dropped] += 1
      await ctx.db.delete(ticket._id)
      counts.tickets += 1
    }
    if (expired.length > UPLOAD_TICKET_PAGE.size)
      await ctx.scheduler.runAfter(0, ticketLegRef, { now, counts })
    else if (counts.tickets > 0) console.log('deleted expired upload tickets', counts)
    return null
  },
})

/* ---------------------------------------------------------- eraseHeldFiles
 * Erases the deleted files whose hold has ended and whose scheduled erase
 * (eraseHeldFile below) has not, as after a failed erase, an import into
 * another deployment or a hold the orphan sweep made after a restore
 * (model/fileHolds.ts). The cron (crons.ts) starts a run with empty
 * arguments every ERASE_EVERY_MS. The first leg checks for a restore
 * (noteRestore) and, when it finds one, starts an orphan sweep that holds
 * what the restore left named by nothing. Each leg handles one ERASE_PAGE
 * of the holds due at the run's start and schedules the next leg while due
 * holds are left, so a run reads only due holds. A file a row names again,
 * as after a restore, loses its hold and stays. The last leg logs its counts
 * when it handled any hold. `now` lets a test or a manual check move the
 * clock; the cron never passes it. */

const eraseArgs = {
  now: v.optional(v.number()), // the run's start, epoch milliseconds
  counts: v.optional(v.object({ erased: v.number(), kept: v.number() })),
}

const eraseLegRef = makeFunctionReference<'mutation', ObjectType<typeof eraseArgs>, null>(
  'files:eraseHeldFiles',
)

/* One leg of the eraser (header above). Empty arguments start a run. */
export const eraseHeldFiles = internalMutation({
  args: eraseArgs,
  handler: async (ctx, a): Promise<null> => {
    const now = a.now ?? Date.now()
    if (a.counts === undefined && (await noteRestore(ctx, now))) {
      console.log('restore check: holding the files nothing names (a restore, or the first check)')
      await ctx.scheduler.runAfter(0, reapLegRef, { restored: true })
    }
    const counts: EraseCounts = a.counts ?? { erased: 0, kept: 0 }
    if (await eraseDueFiles(ctx, now, counts)) {
      await ctx.scheduler.runAfter(0, eraseLegRef, { now, counts })
    } else if (counts.erased + counts.kept > 0) console.log('erased held files', counts)
    return null
  },
})

/* A held file's scheduled erase, at the end of the hold that releaseFile
 * made (model/fileHolds.ts eraseOnTime). It is a scheduled function, so a
 * restore that rewinds the hold leaves it in place. Keep its name and
 * argument: erases scheduled up to 7 days before a deploy still call it,
 * and one whose function is gone fails, which after a restore leaves the
 * file to the slower hold in HOLD_MS. */
export const eraseHeldFile = internalMutation({
  args: { storage_id: v.id('_storage') },
  handler: async (ctx, { storage_id }): Promise<null> => {
    await eraseOnTime(ctx, storage_id, Date.now())
    return null
  },
})

/* The restore witness (model/fileHolds.ts noteRestore). Only whether it is
 * still scheduled matters, so it does nothing if it ever runs. */
export const restoreWitness = internalMutation({
  args: {},
  handler: async (): Promise<null> => null,
})

/* The /demo-uploads/ URL of a new reservation of the declared `size` for
 * an upload of `kind` to `targetId` (model/demoUploads.ts
 * reserveDemoUpload). */
async function demoUploadUrl(
  ctx: MutationCtx,
  authId: string,
  kind: 'attachment' | 'avatar',
  targetId: string,
  size: number,
) {
  const requested = await demoFileExpiry(ctx, authId, Math.floor(Date.now() / 1000) + 600)
  const ticket = await reserveDemoUpload(ctx, {
    authId,
    kind,
    targetId,
    size,
    expiresAt: requested * 1000,
  })
  const exp = ticket.expiresAt / 1000
  const token = await mintFileToken({ kind: 'demo_upload', id: ticket.id, minter: authId, exp })
  const site = process.env.CONVEX_SITE_URL
  if (!site) throw new Error('CONVEX_SITE_URL is not set')
  return `${site}/demo-uploads/${ticket.id}?e=${exp}&m=${encodeURIComponent(authId)}&t=${token}`
}
