import { v } from 'convex/values'
import { internal } from './_generated/api'
import type { Doc } from './_generated/dataModel'
import { internalMutation, type MutationCtx, type QueryCtx } from './_generated/server'
import { agentPictureVersion } from './lib/agentPicture'
import { chosenPortrait, newAgentPortrait } from './lib/agentPortraits'
import { AVATAR_COLORS, shownAvatarColor } from './lib/avatarColors'
import { byId, insertUnique } from './lib/db'
import { refuseDemoFeature } from './lib/demo'
import { authedMutation, forbidden, notFound, orgMutation, orgQuery, rule } from './lib/functions'
import { DEFAULT_MESSAGE_RETENTION_DAYS, LIMITS } from './lib/limits'
import { named, nameKey } from './lib/nameKey'
import { isPersonalAgent, isPersonalAgentOwner, personalAgentsOf } from './lib/personalAgents'
import { signInRequirement } from './lib/signInPolicy'
import { logActivity } from './model/activity'
import { REMOVAL_BUDGET, sweep } from './model/cascade'
import { nameInitials, newUuid } from './model/orgs'
import { assertNameShape, cleanName } from './model/people'
import { CONNECTION_END, revokeConnectionTokensAndRecheck } from './oauthConnectionEnd'
import { agentKeyArgs, insertAgentKey, revokeKeyForAgent } from './tokens'

type Profile = Doc<'profiles'>

function requireOwner(me: Profile | undefined): Profile {
  refuseDemoFeature()
  if (!me || !isPersonalAgentOwner(me)) {
    throw forbidden('only Standard users and organization admins can manage personal agents')
  }
  return me
}

function ownAgent(agents: Profile[], id: string): Profile {
  const agent = agents.find((a) => a.id === id)
  if (!agent) throw notFound('personal agent not found')
  return agent
}

function agentName(raw: string, siblings: Profile[], exceptId?: string) {
  const name = cleanName(raw)
  assertNameShape(name)
  const fields = named(name)
  if (!/[^\p{Cf}\p{M}\s]/u.test(fields.name_key) || /[\p{Cc}\p{Bidi_Control}\u200b]/u.test(name)) {
    throw rule('choose a visible name without control characters')
  }
  if (siblings.some((p) => p.id !== exceptId && nameKey(p.name) === fields.name_key)) {
    throw rule('you already have a personal agent with that name')
  }
  return { ...fields, initials: nameInitials(name) }
}

async function unrevokedKeys(ctx: QueryCtx, agent: Profile) {
  const keys = await ctx.db
    .query('agent_keys')
    .withIndex('by_profile_revoked', (q) =>
      q.eq('profile_id', agent.id).eq('revoked_at', undefined),
    )
    .order('desc')
    .take(LIMITS.personalAgentKeys.max + 1)
  if (keys.length > LIMITS.personalAgentKeys.max) throw rule(LIMITS.personalAgentKeys.refusal)
  return keys
}

export const list = orgQuery({
  args: {},
  handler: async (ctx) => {
    refuseDemoFeature()
    const agents = await personalAgentsOf(ctx, ctx.me)
    const { version } = await signInRequirement(ctx, ctx.me)
    return {
      eligible: isPersonalAgentOwner(ctx.me),
      agents: await Promise.all(
        agents.map(async (agent) => ({
          id: agent.id,
          name: agent.name,
          color: shownAvatarColor(agent.color),
          initials: agent.initials,
          avatar: agent.avatar_storage_id ?? null,
          portrait: chosenPortrait(agent),
          ...(agent.agent_default_portrait !== undefined && {
            default_portrait: agent.agent_default_portrait,
          }),
          picture_version: agentPictureVersion(agent),
          keys: (await unrevokedKeys(ctx, agent)).map((key) => ({
            id: key.id,
            name: key.name,
            prefix: key.key_prefix,
            ...(key.sign_in_version !== version && { signInChanged: true as const }),
          })),
        })),
      ),
    }
  },
})

export async function createPersonalAgent(ctx: MutationCtx, profile: Profile, name: string) {
  const owner = requireOwner(profile)
  const agents = await personalAgentsOf(ctx, owner)
  if (agents.length >= LIMITS.personalAgents.max) throw rule(LIMITS.personalAgents.refusal)
  const usedColors = new Set([owner, ...agents].map((p) => shownAvatarColor(p.color).toLowerCase()))
  const color = AVATAR_COLORS.find((candidate) => !usedColors.has(candidate.toLowerCase()))
  if (!color) throw new Error('No unused avatar color for a personal agent')
  const id = newUuid()
  const fields = agentName(name, agents)
  const now = new Date().toISOString()
  await insertUnique(
    ctx,
    'profiles',
    'by_uuid',
    { id },
    {
      id,
      org_id: owner.org_id,
      personal_owner_id: owner.id,
      ...fields,
      color,
      active: true,
      kind: 'agent',
      agent_default_portrait: newAgentPortrait(id),
      org_role: 'user',
      message_retention_days: DEFAULT_MESSAGE_RETENTION_DAYS,
      created_at: now,
    },
    rule('could not create the personal agent. Try again.'),
  )
  await logActivity(ctx, {
    org_id: owner.org_id,
    actor_id: owner.id,
    verb: 'added',
    target_type: 'user',
    target_id: id,
    label: fields.name,
    detail: 'as a personal agent',
    ts: now,
  })
  return id
}

export const create = orgMutation({
  args: { name: v.string() },
  handler: (ctx, { name }) => createPersonalAgent(ctx, ctx.me, name),
})

export const rename = orgMutation({
  args: { agent_id: v.string(), name: v.string() },
  handler: async (ctx, { agent_id, name }) => {
    const owner = requireOwner(ctx.me)
    const agents = await personalAgentsOf(ctx, owner)
    const agent = ownAgent(agents, agent_id)
    const fields = agentName(name, agents, agent.id)
    if (fields.name === agent.name) return true
    await ctx.db.patch(agent._id, fields)
    await logActivity(ctx, {
      org_id: owner.org_id,
      actor_id: owner.id,
      verb: 'renamed',
      target_type: 'user',
      target_id: agent.id,
      label: fields.name,
      detail: `from “${agent.name}”`,
      ts: new Date().toISOString(),
    })
    return true
  },
})

export const createKey = orgMutation({
  args: agentKeyArgs,
  handler: async (ctx, args) => {
    const agent = ownAgent(await personalAgentsOf(ctx, requireOwner(ctx.me)), args.agent_id)
    const { version } = await signInRequirement(ctx, ctx.me)
    const keys = await unrevokedKeys(ctx, agent)
    const stale = keys.filter((key) => key.sign_in_version !== version)
    if (keys.length - stale.length >= LIMITS.personalAgentKeys.max)
      throw rule(LIMITS.personalAgentKeys.refusal)
    const revoked_at = new Date().toISOString()
    for (const key of stale) await ctx.db.patch(key._id, { revoked_at })
    return insertAgentKey(ctx, agent, args, version)
  },
})

export const revokeKey = authedMutation({
  args: { org_id: v.string(), agent_id: v.string(), id: v.string() },
  handler: async (ctx, { org_id, agent_id, id }) => {
    const owner = requireOwner(ctx.myProfiles.get(org_id))
    const agent = ownAgent(await personalAgentsOf(ctx, owner), agent_id)
    const key = await byId(ctx, 'agent_keys', id)
    if (!key || key.profile_id !== agent.id || key.org_id !== org_id) {
      throw notFound('key not found')
    }
    return revokeKeyForAgent(ctx, owner, agent, key)
  },
})

async function removeSubscriptions(ctx: MutationCtx, agent: Profile): Promise<void> {
  const rows = ctx.db
    .query('issue_subscriptions')
    .withIndex('by_profile_task_archived', (q) => q.eq('profile_id', agent.id))
  const done = await sweep({ ...REMOVAL_BUDGET }, rows, (row) => ctx.db.delete(row._id))
  if (!done) {
    await ctx.scheduler.runAfter(0, internal.personalAgents.removeRetiredSubscriptions, {
      profile: agent._id,
    })
  }
}

export const removeRetiredSubscriptions = internalMutation({
  args: { profile: v.id('profiles') },
  handler: async (ctx, { profile }): Promise<null> => {
    const agent = await ctx.db.get(profile)
    if (agent?.kind === 'agent' && agent.personal_owner_id !== undefined && !agent.active) {
      await removeSubscriptions(ctx, agent)
    }
    return null
  },
})

async function revokeAgentTokens(
  ctx: MutationCtx,
  agent: Profile,
  owner: Profile,
  cursor: string | null,
): Promise<void> {
  const page = await ctx.db
    .query('oauth_connections')
    .withIndex('by_personal_agent', (q) => q.eq('personal_agent_id', agent.id))
    .paginate({ cursor, numItems: CONNECTION_END.agentConnections })
  for (const row of page.page) {
    if (
      row.profile_id === owner.id &&
      row.org_id === owner.org_id &&
      row.auth_user_id === owner.auth_user_id
    )
      await revokeConnectionTokensAndRecheck(ctx, row)
  }
  if (!page.isDone) {
    await ctx.scheduler.runAfter(0, internal.personalAgents.revokeRetiredTokens, {
      profile: agent._id,
      owner: owner._id,
      cursor: page.continueCursor,
    })
  }
}

export const revokeRetiredTokens = internalMutation({
  args: { profile: v.id('profiles'), owner: v.id('profiles'), cursor: v.string() },
  handler: async (ctx, args): Promise<null> => {
    const agent = await ctx.db.get(args.profile)
    const owner = await ctx.db.get(args.owner)
    if (
      agent &&
      !agent.active &&
      isPersonalAgent(agent) &&
      owner?.kind === 'person' &&
      agent.personal_owner_id === owner.id &&
      agent.org_id === owner.org_id
    )
      await revokeAgentTokens(ctx, agent, owner, args.cursor)
    return null
  },
})

export const retire = authedMutation({
  args: { org_id: v.string(), agent_id: v.string() },
  handler: async (ctx, { org_id, agent_id }) => {
    const owner = requireOwner(ctx.myProfiles.get(org_id))
    const agent = ownAgent(await personalAgentsOf(ctx, owner), agent_id)
    const revoked_at = new Date().toISOString()
    const keys = await unrevokedKeys(ctx, agent)
    for (const key of keys) {
      await ctx.db.patch(key._id, { revoked_at })
    }
    await ctx.db.patch(agent._id, { active: false })
    await revokeAgentTokens(ctx, agent, owner, null)
    await removeSubscriptions(ctx, agent)
    await logActivity(ctx, {
      org_id,
      actor_id: owner.id,
      verb: 'retired',
      target_type: 'user',
      target_id: agent.id,
      label: agent.name,
      detail: `and revoked ${keys.length} ${keys.length === 1 ? 'key' : 'keys'}`,
      ts: revoked_at,
    })
    return true
  },
})
