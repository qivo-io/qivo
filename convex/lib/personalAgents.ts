import type { Doc } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'
import { byId } from './db'
import { LIMITS } from './limits'

function hasOwnerRole(p: Doc<'profiles'>): boolean {
  return (
    p.kind === 'person' &&
    p.personal_owner_id === undefined &&
    !!p.auth_user_id &&
    (p.org_role === 'admin' || p.org_role === 'user')
  )
}

export function isPersonalAgentOwner(p: Doc<'profiles'>): boolean {
  return p.active && hasOwnerRole(p)
}

export function isPersonalAgent(
  agent: Doc<'profiles'>,
): agent is Doc<'profiles'> & { personal_owner_id: string } {
  return (
    agent.kind === 'agent' &&
    !!agent.personal_owner_id &&
    agent.org_role === 'user' &&
    agent.auth_user_id === undefined &&
    agent.email === undefined
  )
}

export function activeAgent(
  agent: Doc<'profiles'>,
): agent is Doc<'profiles'> & { personal_owner_id: string } {
  return agent.active && isPersonalAgent(agent)
}

export async function ownedPersonalAgent(
  ctx: QueryCtx,
  owner: Doc<'profiles'>,
  agentId: string,
): Promise<Doc<'profiles'> | null> {
  if (!isPersonalAgentOwner(owner)) return null
  const agent = await byId(ctx, 'profiles', agentId)
  return agent &&
    agent.org_id === owner.org_id &&
    activeAgent(agent) &&
    agent.personal_owner_id === owner.id
    ? agent
    : null
}

export async function personalOwnerIncludingInactive(
  ctx: QueryCtx,
  agent: Doc<'profiles'>,
  profile = (id: string) => byId(ctx, 'profiles', id),
): Promise<Doc<'profiles'> | null> {
  if (!isPersonalAgent(agent)) return null
  const owner = await profile(agent.personal_owner_id)
  return owner && owner.org_id === agent.org_id && hasOwnerRole(owner) ? owner : null
}

export async function personalOwner(
  ctx: QueryCtx,
  agent: Doc<'profiles'>,
  profile?: (id: string) => Promise<Doc<'profiles'> | null>,
): Promise<Doc<'profiles'> | null> {
  if (!agent.active) return null
  const owner = await personalOwnerIncludingInactive(ctx, agent, profile)
  return owner?.active ? owner : null
}

export async function personalAgentsOf(
  ctx: QueryCtx,
  owner: Doc<'profiles'>,
): Promise<Doc<'profiles'>[]> {
  if (!isPersonalAgentOwner(owner)) return []
  const agents = await ctx.db
    .query('profiles')
    .withIndex('by_personal_owner', (q) => q.eq('personal_owner_id', owner.id).eq('active', true))
    .take(LIMITS.personalAgents.max)
  return agents.filter((agent) => agent.org_id === owner.org_id && activeAgent(agent))
}
