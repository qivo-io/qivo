import type { Doc } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { billingEnabled } from '../lib/billingAccess'
import { byId } from '../lib/db'
import { isDemoDeployment } from '../lib/demo'
import { marketingId } from '../lib/marketingId'
import { monthOf } from '../lib/usage'
import { addRankedCalls } from './billingUsage'

const STAGING_ORIGIN = 'https://preview.qivo.io'
const NORTHSTAR = 'northstar-labs'

// The staging check reserves these exact names in the Northstar fixture.
const TAG = 'stgchk-[0-9a-f]{6}'
const RUN_TOKEN = new RegExp(`^${TAG} (?:read|write|cleanup) token$`)
const RUN_CLIENT = new RegExp(`^${TAG} OAuth (?:read|write) client$`)
const RUN_AGENT = new RegExp(`^(${TAG}) (Standard|Viewer) agent$`)
const DEFAULT_KEY = 'Default key'

type DeletedCredential =
  | { table: 'mcp_tokens'; row: Doc<'mcp_tokens'> }
  | { table: 'agent_keys'; row: Doc<'agent_keys'>; agent: Doc<'profiles'> }
  | { table: 'oauth_connections'; row: Doc<'oauth_connections'> }

async function stagingNora(ctx: QueryCtx): Promise<Doc<'profiles'> | null> {
  if (
    process.env.QIVO_ENVIRONMENT !== 'staging' ||
    process.env.SITE_URL !== STAGING_ORIGIN ||
    isDemoDeployment() ||
    billingEnabled()
  )
    return null
  const receipt = await ctx.db
    .query('marketing_demo')
    .withIndex('by_key', (q) => q.eq('key', NORTHSTAR))
    .unique()
  if (receipt?.state !== 'ready' || receipt.org_id !== (await marketingId(NORTHSTAR, 'org')))
    return null
  const nora = await byId(ctx, 'profiles', await marketingId(NORTHSTAR, 'person:nora'))
  return nora?.org_id === receipt.org_id &&
    nora.kind === 'person' &&
    nora.auth_user_id !== undefined &&
    nora.auth_user_id === receipt.auth_ids.nora
    ? nora
    : null
}

function runUsageOf(
  credential: DeletedCredential,
  nora: Doc<'profiles'>,
): { profileId: string; name: string } | null {
  if (credential.table === 'mcp_tokens') {
    const { row } = credential
    return row.profile_id === nora.id && RUN_TOKEN.test(row.name)
      ? { profileId: nora.id, name: row.name }
      : null
  }
  if (credential.table === 'oauth_connections') {
    const { row } = credential
    // An owner can repeat a deletion. Leave history from earlier deletions alone.
    return row.revocation_reason !== 'deleted' &&
      row.profile_id === nora.id &&
      row.auth_user_id === nora.auth_user_id &&
      RUN_CLIENT.test(row.client_name)
      ? { profileId: nora.id, name: row.client_name }
      : null
  }
  const { row, agent } = credential
  const run = RUN_AGENT.exec(agent.name)
  if (
    run === null ||
    agent.kind !== 'agent' ||
    agent.org_id !== nora.org_id ||
    row.profile_id !== agent.id ||
    row.created_by !== nora.id
  )
    return null
  const [, tag, role] = run
  return row.name === DEFAULT_KEY || (role === 'Standard' && row.name === `${tag} Standard key`)
    ? { profileId: agent.id, name: row.name }
    : null
}

async function forgetUsageRow(ctx: MutationCtx, usage: Doc<'billing_usage'>): Promise<void> {
  await ctx.db.delete(usage._id)
  // a row stored before ranks counts on no aggregate
  if (usage.neg_calls === undefined) return
  await addRankedCalls(ctx, usage.org_id, usage.period_start, usage.profile_id, usage.neg_calls)
  const account = await ctx.db
    .query('billing_usage_accounts')
    .withIndex('by_org_period_profile', (q) =>
      q
        .eq('org_id', usage.org_id)
        .eq('period_start', usage.period_start)
        .eq('profile_id', usage.profile_id),
    )
    .unique()
  if (account?.calls === 0) await ctx.db.delete(account._id)
}

export async function forgetStagingRunUsage(
  ctx: MutationCtx,
  credential: DeletedCredential,
): Promise<void> {
  const nora = await stagingNora(ctx)
  const { row } = credential
  if (!nora || row.org_id !== nora.org_id) return
  const owner = runUsageOf(credential, nora)
  if (!owner) return
  const rows = await ctx.db
    .query('billing_usage')
    .withIndex('by_subject_credential_period', (q) =>
      q
        .eq('org_id', nora.org_id)
        .eq('profile_id', owner.profileId)
        .eq('credential_id', `${credential.table}:${row.id}`)
        .gte('period_start', `month:${monthOf(row._creationTime)}`)
        .lte('period_start', `month:${monthOf(Date.now())}`),
    )
    .collect()
  // A prior credential can have used the same application id.
  for (const usage of rows)
    if (usage.credential_name === owner.name && usage._creationTime >= row._creationTime)
      await forgetUsageRow(ctx, usage)
}
