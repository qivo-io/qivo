import type { Doc } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { findAuthUser, findOAuthClient, liveCredentialRow } from '../lib/access'
import { byId } from '../lib/db'
import { activeAgent } from '../lib/personalAgents'
import { eventOwner } from './taskEvents'
import { removeWebhookSubscription } from './webhookHealth'

/* A retired personal agent, a deleted login or client and an expired or
 * revoked credential can never authorize the subscription again. A human
 * can be reactivated or unbanned and a client can be enabled or relinked,
 * so a failed eventOwner check alone must never release the quota. */
async function ownerWasRemoved(
  ctx: QueryCtx,
  subscription: Doc<'webhook_subscriptions'>,
): Promise<boolean> {
  const { owner } = subscription
  const profile = await byId(ctx, 'profiles', owner.profile_id)
  if (!profile || profile.org_id !== subscription.org_id) return true
  const credential = await liveCredentialRow(ctx, owner, Date.now())
  if (!credential) return true
  const agentGrant = 'client_id' in credential && credential.personal_agent_id !== undefined
  if (agentGrant && (!activeAgent(profile) || profile.personal_owner_id !== credential.profile_id))
    return true
  let login = profile.auth_user_id
  if (profile.personal_owner_id !== undefined && (agentGrant || 'key_hash' in credential)) {
    const human = await byId(ctx, 'profiles', profile.personal_owner_id)
    if (!human || human.org_id !== subscription.org_id) return true
    login = human.auth_user_id
  }
  if (
    'client_id' in credential &&
    (credential.auth_user_id !== login ||
      credential.org_id !== profile.org_id ||
      (await findOAuthClient(ctx, credential.client_id)) === null)
  )
    return true
  return login !== undefined && (await findAuthUser(ctx, login)) === null
}

/** For each of `subscriptions`, `judge`'s answer for its owner, each owner
 * judged once. */
async function perOwner<R>(
  subscriptions: readonly Doc<'webhook_subscriptions'>[],
  judge: (subscription: Doc<'webhook_subscriptions'>) => Promise<R>,
): Promise<R[]> {
  const judged = new Map<string, R>()
  const out: R[] = []
  for (const subscription of subscriptions) {
    const { owner } = subscription
    const key = JSON.stringify([
      subscription.org_id,
      owner.profile_id,
      owner.credential_table,
      owner.credential_id,
      owner.credential_row_id,
    ])
    let answer = judged.get(key)
    if (answer === undefined) {
      answer = await judge(subscription)
      judged.set(key, answer)
    }
    out.push(answer)
  }
  return out
}

/** How a subscription's owner stands. `removed`: it can never authorize the
 * subscription again (ownerWasRemoved), so the next registration in the
 * organization removes it, and it holds no quota. `suspended`: Qivo refuses
 * the owner for now, as for a deactivated account, a banned login, or a
 * disabled client or one without its link to the MCP resource, so the
 * subscription receives nothing (taskEvents.ts eventOwner, which every
 * event's fan-out, expansion and delivery asks) but keeps its quota, and
 * resumes delivery once the owner is allowed again. `live` otherwise. */
export type OwnerStanding = 'removed' | 'suspended' | 'live'

/** For each of `subscriptions`, how its owner stands (OwnerStanding), for
 * the organization's list. */
export const ownerStandings = (
  ctx: QueryCtx,
  subscriptions: readonly Doc<'webhook_subscriptions'>[],
): Promise<OwnerStanding[]> =>
  perOwner(subscriptions, async (subscription) =>
    (await ownerWasRemoved(ctx, subscription))
      ? 'removed'
      : (await eventOwner(ctx, subscription.owner)) === null
        ? 'suspended'
        : 'live',
  )

/** Reclaim removed owners' quota while preserving temporarily suspended subscriptions. */
export async function pruneRemovedWebhookOwners(
  ctx: MutationCtx,
  subscriptions: Doc<'webhook_subscriptions'>[],
): Promise<Doc<'webhook_subscriptions'>[]> {
  const removed = await perOwner(subscriptions, (subscription) =>
    ownerWasRemoved(ctx, subscription),
  )
  const retained: Doc<'webhook_subscriptions'>[] = []
  for (const [at, subscription] of subscriptions.entries()) {
    if (removed[at]) await removeWebhookSubscription(ctx, subscription)
    else retained.push(subscription)
  }
  return retained
}
