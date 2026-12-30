// Data layer for the platform-operator admin area: thin wrappers over the
// operator-gated Convex functions (admin.ts platform* queries/mutations, the
// adminStats.ts, adminPeople.ts and usage.ts paged actions and the adminAuth.ts
// session-bound actions).
// Every call throws on error; views catch and surface the message. Changes
// go through ./convex.ts, which refuses them while Qivo cannot save.
import type { FunctionArgs, FunctionReturnType } from 'convex/server'
import { ConvexError } from 'convex/values'
import { api } from '../../convex/_generated/api'
import type { DemoMetricsResult } from '../../convex/lib/demoMetricsReport'
import { LIMITS } from '../../convex/lib/limits'
import { currentLocale, messages } from '../i18n/text'
import { convex } from '../lib/convex'
import { limitSentence } from '../lib/fieldLimits'
import { runAction, sendMutation } from './convex'

// Admin responses normalize absent optional fields to null on the wire.
export type OrgRow = FunctionReturnType<typeof api.adminStats.listOrgs>[number]

/* A Users page row: a seat in an organization, or a login that holds no seat
   in any organization, which has no profile_id. */
export type SeatRow = FunctionReturnType<typeof api.adminPeople.userPage>['rows'][number]
export type OrphanLoginRow = FunctionReturnType<
  typeof api.adminPeople.orphanLoginPage
>['rows'][number]
export type UserRow = SeatRow | OrphanLoginRow

export type AuditRow = {
  id: string
  ts: string
  actor_email: string
  action: string
  target_org_id: string | null
  target_profile_id: string | null
  detail: unknown
}

export type PlatformStats = FunctionReturnType<typeof api.adminStats.platformStats>

export type OrgDetail = FunctionReturnType<typeof api.adminPeople.orgDetail>
export type OrgMember = OrgDetail['members'][number]

/* Organization creation and invitations (convex/adminOrgs.ts). */
type NewOrganization = FunctionArgs<typeof api.adminOrgs.createOrganization>
export type PersonInput = NewOrganization['people'][number]
export type InviteRole = PersonInput['role']
type InviteResult = FunctionReturnType<typeof api.adminOrgs.resendInvite>
export type PeopleCheck = FunctionReturnType<typeof api.adminOrgs.checkPeople>[number]
export type BillingPlans = FunctionReturnType<typeof api.adminBilling.listPlans>

/* Monthly usage per organization (convex/usage.ts). */
export type UsageMonth = FunctionReturnType<typeof api.usage.monthTable>
export type UsageRow = UsageMonth['rows'][number]
export type OrgUsageMonths = FunctionReturnType<typeof api.usage.orgMonths>
export type OrgUsageMonth = OrgUsageMonths['months'][number]
export type UsagePeople = FunctionReturnType<typeof api.usage.orgPeople>

const t = messages('adminShell')
const org = messages('adminOrgs')

function mapError(e: unknown): never {
  if (e instanceof ConvexError) {
    const data = e.data as { code?: string; reason?: string; message?: string } | string
    if (typeof data === 'object' && data !== null) {
      if (data.code === 'conflict') {
        if (data.reason === 'row_out_of_date') throw new Error(t('rowOutOfDate'))
        if (data.reason === 'member_exists') throw new Error(t('memberExists'))
        if (data.reason === 'slug_taken') throw new Error(t('addressTaken'))
        if (data.reason === 'slug_reserved') throw new Error(org('reserved'))
        if (data.reason === 'slug_shape') throw new Error(limitSentence(LIMITS.slug))
      }
      if (typeof data.message === 'string') throw new Error(data.message)
    }
    throw new Error(String(data))
  }
  throw e
}

export const listOrgs = (): Promise<OrgRow[]> =>
  runAction(api.adminStats.listOrgs, {}).catch(mapError)
/* Every organization's id and name, without the counts listOrgs reads. */
export const listOrgNames = () => runAction(api.adminStats.orgNames, {}).catch(mapError)
/* Every Users page row matching `search`: the seats, then the logins that
   hold no seat, each list read one bounded page after another
   (adminPeople.ts userPage and orphanLoginPage), both lists at once. The view
   orders them. Once `wanted` answers false, no further page is read and the
   rows read so far return. */
export async function listUsers(
  search: string,
  wanted: () => boolean = () => true,
): Promise<UserRow[]> {
  const pages = async <Row>(
    read: (cursor: string | null) => Promise<{ rows: Row[]; next: string | null }>,
  ): Promise<Row[]> => {
    const rows: Row[] = []
    let cursor: string | null = null
    do {
      const page = await read(cursor).catch(mapError)
      rows.push(...page.rows)
      cursor = page.next
    } while (cursor !== null && wanted())
    return rows
  }
  const [seats, logins] = await Promise.all([
    pages((cursor) => runAction(api.adminPeople.userPage, { search, cursor })),
    pages((cursor) => runAction(api.adminPeople.orphanLoginPage, { search, cursor })),
  ])
  return [...seats, ...logins]
}
/** A page of the audit log, newest first, from `cursor` (the `next` of the
    page before, null for the newest); `next` is null on the last page. */
export const auditLog = (
  cursor: string | null = null,
  limit = 200,
): Promise<{ rows: AuditRow[]; next: string | null }> =>
  convex.query(api.admin.auditLog, { cursor, limit }).catch(mapError)
export const orgDetail = (orgId: string): Promise<OrgDetail> =>
  runAction(api.adminPeople.orgDetail, { org_id: orgId }).catch(mapError)
export const platformStats = (): Promise<PlatformStats> =>
  runAction(api.adminStats.platformStats, {}).catch(mapError)
/* A closed month's stored rows, or the current month computed now. */
export const usageMonth = (month: string): Promise<UsageMonth> =>
  runAction(api.usage.monthTable, { month }).catch(mapError)
export const orgUsageMonths = (orgId: string): Promise<OrgUsageMonths> =>
  runAction(api.usage.orgMonths, { org_id: orgId }).catch(mapError)
export const orgUsagePeople = (orgId: string, month: string): Promise<UsagePeople> =>
  runAction(api.usage.orgPeople, { org_id: orgId, month }).catch(mapError)
export const demoMetrics = (): Promise<DemoMetricsResult> =>
  convex.query(api.adminDemo.metrics, {}).catch(mapError)

export function roleTarget(member: OrgMember | SeatRow) {
  const { profile_id, name, email, org_role, active, sign_in_method } = member
  return {
    profile_id,
    expected: { name, email, org_role, active, sign_in_method: sign_in_method ?? null },
  }
}

export const promoteOrgAdmin = (seat: SeatRow): Promise<null> =>
  sendMutation(api.admin.promoteOrgAdmin, roleTarget(seat)).catch(mapError)

export const listPlans = (): Promise<BillingPlans> =>
  convex.query(api.adminBilling.listPlans, {}).catch(mapError)
/* The address the server would generate for a name. */
export const suggestAddress = (name: string): Promise<string> =>
  convex.query(api.adminOrgs.suggestAddress, { name }).catch(mapError)
/* ok, or the reason code: slug_shape, slug_reserved or slug_taken. */
export const checkAddress = (slug: string) =>
  convex.query(api.adminOrgs.checkAddress, { slug }).catch(mapError)
/* Omit orgId for an organization that does not exist yet. */
export const checkPeople = (emails: string[], orgId?: string): Promise<PeopleCheck[]> =>
  convex
    .query(api.adminOrgs.checkPeople, orgId === undefined ? { emails } : { emails, org_id: orgId })
    .catch(mapError)
export const createOrganization = (input: NewOrganization) =>
  runAction(api.adminOrgs.createOrganization, input).catch(mapError)
export const invitePeople = (orgId: string, people: PersonInput[]) =>
  runAction(api.adminOrgs.invitePeople, { org_id: orgId, people }).catch(mapError)
export const resendInvite = (profileId: string, email: string): Promise<InviteResult> =>
  runAction(api.adminOrgs.resendInvite, { profile_id: profileId, expected_email: email }).catch(
    mapError,
  )
export const invitationAccess = (args: FunctionArgs<typeof api.adminOrgs.invitationAccess>) =>
  convex.query(api.adminOrgs.invitationAccess, args).catch(mapError)
type InviteEdit = FunctionArgs<typeof api.adminOrgs.editInvite>
export const editInvite = (input: InviteEdit & { expected: NonNullable<InviteEdit['expected']> }) =>
  runAction(api.adminOrgs.editInvite, input).catch(mapError)
export const cancelInvite = (member: OrgMember): Promise<null> =>
  sendMutation(api.adminOrgs.cancelInvite, roleTarget(member)).catch(mapError)
export const setMemberRole = (member: OrgMember, role: InviteRole): Promise<null> =>
  sendMutation(api.adminOrgs.setMemberRole, { ...roleTarget(member), role }).catch(mapError)

export const inviteLink = (args: FunctionArgs<typeof api.adminOrgs.inviteLink>) =>
  convex.query(api.adminOrgs.inviteLink, args).catch(mapError)

// Auth-account operations run as session-bound Convex actions (the server
// re-verifies the caller as a platform operator and audits as them). A login
// action acts on the login of the row, named by auth_user_id for a login with
// no seat or by the seat's profile_id, rather than on the address's.
type LoginAction = FunctionArgs<typeof api.adminAuth.recoveryLink>

/* A recovery link, with whom it resets as the server found the login. */
export type RecoveryLink = FunctionReturnType<typeof api.adminAuth.recoveryLink>

export const recoveryLink = (login: LoginAction): Promise<RecoveryLink> =>
  runAction(api.adminAuth.recoveryLink, login).catch(mapError)
export const banLogin = (login: LoginAction) =>
  runAction(api.adminAuth.banUser, login).catch(mapError)
export const unbanLogin = (login: LoginAction) =>
  runAction(api.adminAuth.unbanUser, login).catch(mapError)
/* A new org admin login for `email` in organization `orgId`, and its link. */
export const createBreakGlassLogin = (orgId: string, email: string): Promise<RecoveryLink> =>
  runAction(api.adminAuth.createBreakGlass, { org_id: orgId, email }).catch(mapError)

export function fmtBytes(n: number): string {
  const locale = currentLocale()
  const size = (
    value: number,
    digits: number,
    unit: 'bytes' | 'kilobytes' | 'megabytes' | 'gigabytes',
  ) =>
    t(unit, {
      size: value.toLocaleString(locale, {
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
        useGrouping: locale !== 'en',
      }),
    })
  if (n < 1024) return size(n, 0, 'bytes')
  if (n < 1024 ** 2) return size(n / 1024, 1, 'kilobytes')
  if (n < 1024 ** 3) return size(n / 1024 ** 2, 1, 'megabytes')
  return size(n / 1024 ** 3, 2, 'gigabytes')
}

export function fmtWhen(ts: string | null): string {
  if (!ts) return '—'
  const locale = currentLocale()
  const d = new Date(ts)
  const days = (Date.now() - d.getTime()) / 86400000
  if (days >= 0 && days < 1)
    return d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  if (days >= 1 && days < 7) return t('daysAgo', { count: Math.floor(days) })
  return d.toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric' })
}

export const isBanned = (bannedUntil: string | null) =>
  bannedUntil != null && new Date(bannedUntil).getTime() > Date.now()
