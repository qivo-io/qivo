import type { Doc } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'
import { byId } from './db'
import { activeAgent, personalOwner } from './personalAgents'

export type TaskRole = 'assignee' | 'reviewer'

export async function taskDelegate(
  ctx: QueryCtx,
  issue: Doc<'issues'>,
  role: TaskRole,
  profile = (id: string) => byId(ctx, 'profiles', id),
): Promise<Doc<'profiles'> | null> {
  const holder = issue[`${role}_id`]
  const id = issue[`${role}_agent_id`]
  if (holder === undefined || id === undefined) return null
  const agent = await profile(id)
  if (agent === null || agent.org_id !== issue.org_id || agent.personal_owner_id !== holder)
    return null
  return (await personalOwner(ctx, agent, profile)) === null ? null : agent
}

export async function effectiveRoleId(
  ctx: QueryCtx,
  issue: Doc<'issues'>,
  role: TaskRole,
  viewer?: Doc<'profiles'>,
): Promise<string | undefined> {
  const holder = issue[`${role}_id`]
  if (
    viewer !== undefined &&
    (viewer.org_id !== issue.org_id ||
      (viewer.id !== holder && !(activeAgent(viewer) && viewer.personal_owner_id === holder)))
  )
    return holder
  return (await taskDelegate(ctx, issue, role))?.id ?? holder
}
