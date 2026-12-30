/* Audit log: what platform operators have done in the last 90 days. Older
 * entries are deleted nightly (convex/auditRetention.ts). The newest 200
 * load first; when more exist the page says so, its search and filters
 * cover the loaded entries, and Load older entries adds the next 200. Each
 * action uses its stored identifier for filtering and its local label for search. */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { FilterSearch } from '@/components/FilterSearch'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { NativeSelect } from '@/components/ui/native-select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { useCurrentLocale, useText } from '@/i18n/text'
import type { AuditAction } from '../../../convex/lib/auditActions'
import { type AuditRow, auditLog, listOrgNames } from '../api'
import { adminSearch } from '../search'
import { adminTimestamp } from '../timestamp'
import {
  AdminEmptyState,
  AdminPageHeader,
  AdminRefresh,
  AdminToolbar,
  ErrorNote,
  Loading,
} from '../ui'

/* Billing actions taken in Qivo Admin store this word in place of the
   administrator's address (convex/adminBilling.ts). */
const STORED_ADMIN_ACTOR = 'operator'
const actionKeys = {
  'billing.subscription': 'auditBillingSubscription',
  'billing.usage_delivery_stopped': 'auditBillingUsageDeliveryStopped',
  'billing.storage_sample_failed': 'auditBillingStorageSampleFailed',
  'billing.storage_sample_restarted': 'auditBillingStorageSampleRestarted',
  'billing.storage_unavailable': 'auditBillingStorageUnavailable',
  'billing.storage_finalize_stopped': 'auditBillingStorageFinalizeStopped',
  'billing.storage_finalize_requested': 'auditBillingStorageFinalizeRequested',
  'billing.webhook_failed': 'auditBillingWebhookFailed',
  'billing.create_plan': 'auditBillingCreatePlan',
  'billing.connect_plan': 'auditBillingConnectPlan',
  'billing.set_default_plan': 'auditBillingSetDefaultPlan',
  'billing.assign_plan': 'auditBillingAssignPlan',
  'billing.grant_complimentary': 'auditBillingGrantComplimentary',
  create_org: 'auditCreateOrg',
  invite_member: 'auditInviteMember',
  edit_invite: 'auditEditInvite',
  invite_email: 'auditInviteEmail',
  notice_email_unsent: 'auditNoticeEmailUnsent',
  cancel_invite: 'auditCancelInvite',
  set_member_role: 'auditSetMemberRole',
  promote_org_admin: 'auditPromoteOrgAdmin',
  'org.deletion_requested': 'auditOrgDeletionRequested',
  'org.deletion_stopped': 'auditOrgDeletionStopped',
  add_operator: 'auditAddOperator',
  remove_operator: 'auditRemoveOperator',
  recovery_link: 'auditRecoveryLink',
  ban: 'auditBan',
  unban: 'auditUnban',
  create_break_glass: 'auditCreateBreakGlass',
  delete_orphan: 'auditDeleteOrphan',
  retire_legacy_fixture_credentials: 'auditRetireLegacyFixtureCredentials',
  expire_sessions: 'auditExpireSessions',
  expire_oauth_tokens: 'auditExpireOauthTokens',
  expire_audit_log: 'auditExpireAuditLog',
  archive_done_issues: 'auditArchiveDoneIssues',
  sweep_read_messages: 'auditSweepReadMessages',
  reap_orphans: 'auditReapOrphans',
  usage_month: 'auditUsageMonth',
  credential_keys_backfill: 'auditCredentialKeysBackfill',
  usage_ranks_backfill: 'auditUsageRanksBackfill',
  live_counts_backfill: 'auditLiveCountsBackfill',
  inbox_items_backfill: 'auditInboxItemsBackfill',
  archived_reads_backfill: 'auditArchivedReadsBackfill',
  descriptions_backfill: 'auditDescriptionsBackfill',
  name_keys_backfill: 'auditNameKeysBackfill',
  storage_totals_backfill: 'auditStorageTotalsBackfill',
  comment_counts_backfill: 'auditCommentCountsBackfill',
  label_counts_backfill: 'auditLabelCountsBackfill',
  team_counts_backfill: 'auditTeamCountsBackfill',
  overview_counts_backfill: 'auditOverviewCountsBackfill',
  used_ids_backfill: 'auditUsedIdsBackfill',
  nav_backfill: 'auditNavBackfill',
  panorama_library_image_added: 'auditPanoramaLibraryImageAdded',
  panorama_manual_image_added: 'auditPanoramaManualImageAdded',
  panorama_image_approved: 'auditPanoramaImageApproved',
  panorama_image_removed: 'auditPanoramaImageRemoved',
  panorama_date_assigned: 'auditPanoramaDateAssigned',
  panorama_override_saved: 'auditPanoramaOverrideSaved',
  panorama_override_removed: 'auditPanoramaOverrideRemoved',
  panorama_default_image_set: 'auditPanoramaDefaultImageSet',
  panorama_curation_key_created: 'auditPanoramaCurationKeyCreated',
  panorama_curation_key_revoked: 'auditPanoramaCurationKeyRevoked',
  panorama_agent_precheck: 'auditPanoramaAgentPrecheck',
  panorama_agent_submission: 'auditPanoramaAgentSubmission',
  panorama_agent_submission_precheck: 'auditPanoramaAgentSubmissionPrecheck',
  panorama_submission_declined: 'auditPanoramaSubmissionDeclined',
  panorama_submission_accepted: 'auditPanoramaSubmissionAccepted',
  panorama_submission_file_attached: 'auditPanoramaSubmissionFileAttached',
  panorama_refill_started: 'auditPanoramaRefillStarted',
  panorama_refill_completed: 'auditPanoramaRefillCompleted',
  panorama_refill_failed: 'auditPanoramaRefillFailed',
  panorama_library_settings_updated: 'auditPanoramaLibrarySettingsUpdated',
  legacy_icons_backfill: 'auditLegacyIconsBackfill',
  window_keys_backfill: 'auditWindowKeysBackfill',
  unread_fields_removal: 'auditUnreadFieldsRemoval',
} as const satisfies Record<AuditAction, string> & Record<string, string>

function actionKey(action: string) {
  return Object.hasOwn(actionKeys, action) ? actionKeys[action as keyof typeof actionKeys] : null
}

export function Audit() {
  const t = useText('adminOps')
  const locale = useCurrentLocale()
  const actorLabel = useCallback(
    (actor: string) => (actor === STORED_ADMIN_ACTOR ? t('itAdmin') : actor),
    [t],
  )
  const [rows, setRows] = useState<AuditRow[] | null>(null)
  // the cursor of the next older page, null when every entry is loaded
  const [next, setNext] = useState<string | null>(null)
  const [loadingOlder, setLoadingOlder] = useState(false)
  // which load the rows belong to; a refresh starts a new one, and an older
  // page asked for by the one before is dropped
  const load = useRef(0)
  const [orgNames, setOrgNames] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | { key: 'auditLoadFailed' | 'olderLoadFailed' }>('')
  const [search, setSearch] = useState('')
  const [action, setAction] = useState('all')
  const [organization, setOrganization] = useState('all')
  const [sort, setSort] = useState<'newest' | 'oldest'>('newest')
  const [attempt, setAttempt] = useState(0)
  const [loading, setLoading] = useState(true)
  const [loadingNames, setLoadingNames] = useState(true)

  useEffect(() => {
    let active = true
    load.current += 1
    setLoadingOlder(false)
    setLoading(true)
    setError('')
    auditLog()
      .then((audit) => {
        if (!active) return
        setRows(audit.rows)
        setNext(audit.next)
      })
      .catch((cause: unknown) => {
        if (active) setError(cause instanceof Error ? cause.message : { key: 'auditLoadFailed' })
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    setLoadingNames(true)
    listOrgNames()
      .then((orgs) => {
        if (active) setOrgNames(Object.fromEntries(orgs.map((org) => [org.id, org.name])))
      })
      .catch(() => {
        // Organization names are decoration; the audit log still renders.
      })
      .finally(() => {
        if (active) setLoadingNames(false)
      })
    return () => {
      active = false
    }
  }, [attempt])

  const actionOptions = useMemo(() => {
    const actions = [...new Set((rows ?? []).map((row) => row.action))]
    return new Map(
      actions
        .map((action) => {
          const key = actionKey(action)
          return [action, key ? t(key) : action] as const
        })
        .sort(([, a], [, b]) => a.localeCompare(b, locale)),
    )
  }, [rows, t, locale])
  const filtered = useMemo(() => {
    const matches = adminSearch(search, locale)
    return (rows ?? [])
      .filter((row) => action === 'all' || row.action === action)
      .filter((row) => organization === 'all' || row.target_org_id === organization)
      .filter((row) => {
        if (!matches) return true
        const detail =
          row.detail && Object.keys(row.detail as object).length > 0
            ? JSON.stringify(row.detail)
            : ''
        const text = [
          actorLabel(row.actor_email),
          actionOptions.get(row.action),
          orgNames[row.target_org_id ?? ''] ?? '',
          detail,
        ].join(' ')
        return matches(text)
      })
      .sort((a, b) => (sort === 'newest' ? b.ts.localeCompare(a.ts) : a.ts.localeCompare(b.ts)))
  }, [action, organization, orgNames, rows, search, sort, actorLabel, actionOptions, locale])
  const hasFilters = !!search || action !== 'all' || organization !== 'all'
  const entries = t(hasFilters ? 'matchingEntries' : 'entries', { count: filtered.length })
  const loadOlder = () => {
    if (next === null || loadingOlder) return
    const asked = load.current
    setLoadingOlder(true)
    setError('')
    auditLog(next)
      .then((audit) => {
        if (load.current !== asked) return
        setRows((current) => [...(current ?? []), ...audit.rows])
        setNext(audit.next)
      })
      .catch((cause: unknown) => {
        if (load.current === asked)
          setError(cause instanceof Error ? cause.message : { key: 'olderLoadFailed' })
      })
      .finally(() => {
        if (load.current === asked) setLoadingOlder(false)
      })
  }
  const clearFilters = () => {
    setSearch('')
    setAction('all')
    setOrganization('all')
  }

  return (
    <div data-admin-audit className="min-w-0 space-y-6">
      <AdminPageHeader
        title={t('audit')}
        description={t('auditDescription')}
        actions={
          <AdminRefresh
            loading={loading || loadingNames}
            onClick={() => setAttempt((value) => value + 1)}
          />
        }
      />
      <AdminToolbar>
        <FilterSearch
          value={search}
          onValue={setSearch}
          placeholder={t('searchPlaceholder')}
          aria-label={t('searchAudit')}
          className="min-w-0 flex-1 basis-72"
        />
        <NativeSelect
          aria-label={t('filterActions')}
          value={action}
          onChange={(event) => setAction(event.target.value)}
        >
          <option value="all">{t('allActions')}</option>
          {[...actionOptions].map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect
          aria-label={t('filterOrganizations')}
          value={organization}
          onChange={(event) => setOrganization(event.target.value)}
        >
          <option value="all">{t('allOrgs')}</option>
          {Object.entries(orgNames)
            .sort(([, a], [, b]) => a.localeCompare(b))
            .map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
        </NativeSelect>
        <NativeSelect
          aria-label={t('sortAudit')}
          value={sort}
          onChange={(event) => setSort(event.target.value as 'newest' | 'oldest')}
        >
          <option value="newest">{t('newestFirst')}</option>
          <option value="oldest">{t('oldestFirst')}</option>
        </NativeSelect>
        {hasFilters && (
          <Button type="button" variant="ghost" onClick={clearFilters}>
            {t('clearFilters')}
          </Button>
        )}
      </AdminToolbar>
      {error && <ErrorNote message={typeof error === 'string' ? error : t(error.key)} />}
      {loading ? (
        <Loading />
      ) : (
        <>
          <p role="status" className="text-sm text-text-2">
            {next === null
              ? entries
              : t('newestEntries', { entries, total: (rows ?? []).length.toLocaleString(locale) })}
          </p>
          {filtered.length === 0 ? (
            <AdminEmptyState
              title={hasFilters ? t('noMatches') : t('noActions')}
              description={hasFilters ? t('clearSuggestion') : t('actionsHint')}
              action={
                hasFilters ? (
                  <Button type="button" variant="outline" onClick={clearFilters}>
                    {t('clearFilters')}
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <Card className="min-w-0 gap-0 overflow-hidden py-0 shadow-card">
              <Table className="min-w-[960px]">
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('when')}</TableHead>
                    <TableHead>{t('doneBy')}</TableHead>
                    <TableHead>{t('action')}</TableHead>
                    <TableHead>{t('organization')}</TableHead>
                    <TableHead>{t('detail')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filtered.map((row) => {
                    const detail =
                      row.detail && Object.keys(row.detail as object).length > 0
                        ? JSON.stringify(row.detail)
                        : ''
                    return (
                      <TableRow key={row.id}>
                        <TableCell className="whitespace-normal font-mono text-xs text-text-2">
                          {adminTimestamp(row.ts, locale)}
                        </TableCell>
                        <TableCell className="max-w-56 whitespace-normal break-words text-sm">
                          {actorLabel(row.actor_email) || '—'}
                        </TableCell>
                        <TableCell
                          data-audit-action={row.action}
                          className="max-w-64 whitespace-normal"
                        >
                          {actionOptions.get(row.action)}
                        </TableCell>
                        <TableCell className="max-w-48 whitespace-normal">
                          {row.target_org_id
                            ? (orgNames[row.target_org_id] ?? row.target_org_id.slice(0, 8))
                            : '—'}
                        </TableCell>
                        <TableCell className="max-w-[420px] whitespace-normal break-all font-mono text-xs text-text-2">
                          {detail}
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            </Card>
          )}
          {next !== null && (
            <Button
              type="button"
              variant="outline"
              data-audit-older
              disabled={loadingOlder}
              onClick={loadOlder}
            >
              {loadingOlder ? t('loading') : t('olderEntries')}
            </Button>
          )}
        </>
      )}
    </div>
  )
}
