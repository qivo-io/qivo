import { v } from 'convex/values'
import type { Doc } from './_generated/dataModel'
import type { QueryCtx } from './_generated/server'
import { AVATAR_COLORS, shownAvatarColor } from './lib/avatarColors'
import { byId, insertUnique } from './lib/db'
import { refuseDemoFeature } from './lib/demo'
import { authedMutation, forbidden, notFound, orgMutation, orgQuery, rule } from './lib/functions'
import { DEFAULT_MESSAGE_RETENTION_DAYS, LIMITS } from './lib/limits'
import { named, nameKey } from './lib/nameKey'
import { isPersonalAgentOwner, personalAgentsOf } from './lib/personalAgents'
import { nameInitials, newUuid } from './model/orgs'
import { assertNameShape, cleanName } from './model/people'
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

async function activeKeys(ctx: QueryCtx, agent: Profile) {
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
    return {
      eligible: isPersonalAgentOwner(ctx.me),
      agents: await Promise.all(
        agents.map(async (agent) => ({
          id: agent.id,
          name: agent.name,
          color: shownAvatarColor(agent.color),
          initials: agent.initials,
          keys: (await activeKeys(ctx, agent)).map((key) => ({
            id: key.id,
            name: key.name,
            prefix: key.key_prefix,
          })),
        })),
      ),
    }
  },
})

export const create = orgMutation({
  args: { name: v.string() },
  handler: async (ctx, { name }) => {
    const owner = requireOwner(ctx.me)
    const agents = await personalAgentsOf(ctx, owner)
    if (agents.length >= LIMITS.personalAgents.max) throw rule(LIMITS.personalAgents.refusal)
    const usedColors = new Set(
      [owner, ...agents].map((p) => shownAvatarColor(p.color).toLowerCase()),
    )
    const color = AVATAR_COLORS.find((candidate) => !usedColors.has(candidate.toLowerCase()))
    if (!color) throw new Error('No unused avatar color for a personal agent')
    const id = newUuid()
    await insertUnique(
      ctx,
      'profiles',
      'by_uuid',
      { id },
      {
        id,
        org_id: owner.org_id,
        personal_owner_id: owner.id,
        ...agentName(name, agents),
        color,
        active: true,
        kind: 'agent',
        org_role: 'user',
        message_retention_days: DEFAULT_MESSAGE_RETENTION_DAYS,
        created_at: new Date().toISOString(),
      },
      rule('could not create the personal agent. Try again.'),
    )
    return id
  },
})

export const rename = orgMutation({
  args: { agent_id: v.string(), name: v.string() },
  handler: async (ctx, { agent_id, name }) => {
    const agents = await personalAgentsOf(ctx, requireOwner(ctx.me))
    const agent = ownAgent(agents, agent_id)
    await ctx.db.patch(agent._id, agentName(name, agents, agent.id))
    return true
  },
})

export const createKey = orgMutation({
  args: agentKeyArgs,
  handler: async (ctx, args) => {
    const agent = ownAgent(await personalAgentsOf(ctx, requireOwner(ctx.me)), args.agent_id)
    const keys = await activeKeys(ctx, agent)
    if (keys.length >= LIMITS.personalAgentKeys.max) throw rule(LIMITS.personalAgentKeys.refusal)
    return insertAgentKey(ctx, agent, args)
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
    if (key.revoked_at !== undefined) return true
    return revokeKeyForAgent(ctx, owner, agent, key)
  },
})

export const retire = authedMutation({
  args: { org_id: v.string(), agent_id: v.string() },
  handler: async (ctx, { org_id, agent_id }) => {
    const owner = requireOwner(ctx.myProfiles.get(org_id))
    const agent = ownAgent(await personalAgentsOf(ctx, owner), agent_id)
    const revoked_at = new Date().toISOString()
    for (const key of await activeKeys(ctx, agent)) {
      await ctx.db.patch(key._id, { revoked_at })
    }
    await ctx.db.patch(agent._id, { active: false })
    return true
  },
})
