/* The Organizations view. It shows the fleet table with New organization,
   and a per-org drill-down with billing, people and their invitations,
   teams, and break-glass admin access. */
import { Plus } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { FilterSearch } from '@/components/FilterSearch'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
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
import { useFocusAfterRender } from '@/lib/focusWhenGone'
import { beginUpdateBlock, useUpdateBlocker } from '@/lib/updateSafety'
import { FREE_PLAN_ID } from '../../../convex/lib/billingAccess'
import {
  createBreakGlassLogin,
  fmtBytes,
  fmtWhen,
  listOrgs,
  type OrgDetail,
  type OrgRow,
  orgDetail,
} from '../api'
import { NewOrganizationDialog } from '../components/InviteDialogs'
import { OrgBilling } from '../components/OrgBilling'
import { OrgPeople } from '../components/OrgPeople'
import { useRecoveryLink } from '../recoveryLink'
import { adminSearch } from '../search'
import {
  AdminEmptyState,
  AdminPageHeader,
  AdminRefresh,
  AdminToolbar,
  ErrorNote,
  LinkReveal,
  Loading,
} from '../ui'
import { usePlanLabels } from '../usePlanLabels'

/* The organization whose page is open. A just-created organization may not
   be in the list yet, and then its size is unknown. */
type OpenOrg = Pick<OrgRow, 'id' | 'name' | 'created_at'> & { approx_bytes: number | null }

const customPlanPrefix = 'plan:'

function planKey(org: OrgRow) {
  if (org.is_free) return FREE_PLAN_ID
  return org.plan ? customPlanPrefix + org.plan : null
}

export function Orgs() {
  const t = useText('adminOrgs')
  const locale = useCurrentLocale()
  const [orgs, setOrgs] = useState<OrgRow[] | null>(null)
  const [openOrg, setOpenOrg] = useState<OpenOrg | null>(null)
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const [plan, setPlan] = useState('all')
  const [sort, setSort] = useState('name')
  const [attempt, setAttempt] = useState(0)
  const [loading, setLoading] = useState(true)
  const [creating, setCreating] = useState(false)
  const searchInput = useRef<HTMLInputElement>(null)
  const focusAfterRender = useFocusAfterRender()
  const plans = [...new Set((orgs ?? []).map(planKey).filter((key) => key !== null))]
  const labels = usePlanLabels(
    [...plans, plan]
      .filter((key) => key.startsWith(customPlanPrefix))
      .map((key) => key.slice(customPlanPrefix.length)),
  )

  useEffect(() => {
    let active = true
    setLoading(true)
    setError('')
    listOrgs()
      .then((result) => {
        if (active) setOrgs(result)
      })
      .catch((cause: Error) => {
        if (active) setError(cause.message)
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [attempt])

  /* Reloads the list after New organization, then opens the new page. The
     organization exists even if the reload fails, and its page loads its own
     data, so it opens either way. */
  async function openCreated(created: { org_id: string; name: string }) {
    const fallback: OpenOrg = {
      id: created.org_id,
      name: created.name,
      created_at: new Date().toISOString(),
      approx_bytes: null,
    }
    try {
      const result = await listOrgs()
      setOrgs(result)
      setOpenOrg(result.find((org) => org.id === created.org_id) ?? fallback)
    } catch {
      setOpenOrg(fallback)
    }
    setCreating(false)
  }

  if (openOrg)
    return (
      <OrgDetailView
        org={openOrg}
        onAssigned={(name, free) =>
          setOrgs((rows) =>
            rows
              ? rows.map((row) =>
                  row.id === openOrg.id ? { ...row, plan: name, is_free: free } : row,
                )
              : null,
          )
        }
        onBack={() => {
          focusAfterRender(
            () => document.getElementById(`admin-org-${openOrg.id}`) ?? searchInput.current,
          )
          setOpenOrg(null)
        }}
      />
    )

  function planLabel(key: string) {
    return key === FREE_PLAN_ID ? labels.free : labels.paid(key.slice(customPlanPrefix.length))
  }

  function orgPlan(org: OrgRow) {
    return org.is_free ? labels.free : org.plan && labels.paid(org.plan)
  }

  plans.sort((a, b) => planLabel(a).localeCompare(planLabel(b), locale))
  const matches = adminSearch(search, locale)
  const visible = (orgs ?? [])
    .filter((org) => plan === 'all' || planKey(org) === plan)
    .filter((org) => !matches || matches(`${org.name} ${orgPlan(org) ?? ''}`))
    .sort((a, b) => {
      if (sort === 'recent') return (b.last_activity ?? '').localeCompare(a.last_activity ?? '')
      if (sort === 'members') return b.member_count - a.member_count || a.name.localeCompare(b.name)
      return a.name.localeCompare(b.name)
    })
  const hasFilters = !!search || plan !== 'all'
  const clearFilters = () => {
    setSearch('')
    setPlan('all')
  }

  return (
    <div className="min-w-0 space-y-6">
      <AdminPageHeader
        title={t('orgs')}
        description={t('orgsIntro')}
        actions={
          <>
            <Button type="button" variant="primary" onClick={() => setCreating(true)}>
              <Plus />
              {t('newOrg')}
            </Button>
            <AdminRefresh loading={loading} onClick={() => setAttempt((value) => value + 1)} />
          </>
        }
      />
      {creating && (
        <NewOrganizationDialog onClose={() => setCreating(false)} onCreated={openCreated} />
      )}
      <AdminToolbar>
        <FilterSearch
          ref={searchInput}
          value={search}
          onValue={setSearch}
          placeholder={t('orgsPlaceholder')}
          aria-label={t('orgsSearch')}
          className="min-w-0 flex-1 basis-72"
        />
        <NativeSelect
          aria-label={t('orgsPlan')}
          value={plan}
          onChange={(event) => setPlan(event.target.value)}
        >
          <option value="all">{t('allPlans')}</option>
          {plan !== 'all' && !plans.includes(plan) && (
            <option value={plan}>{planLabel(plan)}</option>
          )}
          {plans.map((value) => (
            <option key={value} value={value}>
              {planLabel(value)}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect
          aria-label={t('orgsSort')}
          value={sort}
          onChange={(event) => setSort(event.target.value)}
        >
          <option value="name">{t('sortName')}</option>
          <option value="members">{t('sortMembers')}</option>
          <option value="recent">{t('sortActivity')}</option>
        </NativeSelect>
        {hasFilters && (
          <Button type="button" variant="ghost" onClick={clearFilters}>
            {t('clearFilters')}
          </Button>
        )}
      </AdminToolbar>
      {error && <ErrorNote message={error} />}
      {loading ? (
        <Loading />
      ) : (
        orgs && (
          <>
            <p role="status" className="text-sm text-text-2">
              {hasFilters
                ? t('matchingOrgs', { count: visible.length })
                : t('orgCount', { count: visible.length })}
            </p>
            {visible.length === 0 ? (
              <AdminEmptyState
                title={hasFilters ? t('noMatchingOrgs') : t('noOrgs')}
                description={hasFilters ? t('orgsHint') : t('orgsEmpty')}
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
                <Table className="min-w-[1080px]">
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t('orgNameColumn')}</TableHead>
                      <TableHead>{t('plan')}</TableHead>
                      <TableHead data-org-column="members">{t('members')}</TableHead>
                      <TableHead data-org-column="guests">{t('guests')}</TableHead>
                      <TableHead>{t('teams')}</TableHead>
                      <TableHead>{t('projects')}</TableHead>
                      <TableHead data-org-column="tasks">{t('tasks')}</TableHead>
                      <TableHead>{t('data')}</TableHead>
                      <TableHead>{t('lastActivity')}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {visible.map((org) => (
                      <TableRow
                        key={org.id}
                        className="cursor-pointer"
                        onClick={() => setOpenOrg(org)}
                      >
                        <TableCell className="max-w-64 whitespace-normal font-semibold">
                          <Button
                            id={`admin-org-${org.id}`}
                            type="button"
                            variant="unstyled"
                            className="text-left"
                            noTooltip
                          >
                            {org.name}
                          </Button>
                        </TableCell>
                        <TableCell>
                          {orgPlan(org) ?? <span className="text-text-2">{t('noPlan')}</span>}
                        </TableCell>
                        <TableCell>
                          {org.member_count.toLocaleString(locale)}{' '}
                          <span className="text-text-2">
                            {t('logins', { count: org.login_count })}
                          </span>
                        </TableCell>
                        <TableCell>{(org.guest_count || 0).toLocaleString(locale)}</TableCell>
                        <TableCell>{org.team_count.toLocaleString(locale)}</TableCell>
                        <TableCell>{org.project_count.toLocaleString(locale)}</TableCell>
                        <TableCell>{org.issue_count.toLocaleString(locale)}</TableCell>
                        <TableCell className="text-sm">{fmtBytes(org.approx_bytes)}</TableCell>
                        <TableCell className="text-xs text-text-2">
                          {fmtWhen(org.last_activity)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </Card>
            )}
          </>
        )
      )}
    </div>
  )
}

function OrgDetailView({
  org,
  onBack,
  onAssigned,
}: {
  org: OpenOrg
  onBack: () => void
  onAssigned: (name: string, free: boolean) => void
}) {
  const t = useText('adminOrgs')
  const [detail, setDetail] = useState<OrgDetail | null>(null)
  const [error, setError] = useState('')
  const bgInput = useRef<HTMLInputElement>(null)
  const links = useRecoveryLink(bgInput)
  const [peopleError, setPeopleError] = useState<Error | null>(null)
  const [bgEmail, setBgEmail] = useState('')
  const [bgBusy, setBgBusy] = useState(false)
  /* What became of the last break-glass request, shown beside its form
     whatever recovery request is newer: its failure, or the account it made
     when a newer request's link took the display. */
  const [bgOutcome, setBgOutcome] = useState<
    { failed: Error } | { made: string; shown: boolean } | null
  >(null)
  /* Counts the reloads, so the billing card recounts seats after people
     are invited, cancelled or added for break-glass access. */
  const [loads, setLoads] = useState(0)
  const heading = useRef<HTMLHeadingElement>(null)
  useUpdateBlocker(!!bgEmail || bgBusy || !!links.link)

  /* Resolves once the page shows the reload, so a row's write stays busy
     until its result is on screen. */
  const refresh = useCallback(
    () =>
      orgDetail(org.id)
        .then((result) => {
          setDetail(result)
          setError('')
          setLoads((n) => n + 1)
        })
        .catch((e: Error) => setError(e.message)),
    [org.id],
  )
  useEffect(() => {
    refresh()
  }, [refresh])
  /* Opened from a row click or a dialog that has closed, focus is nowhere,
     so it starts at the page title. */
  useEffect(() => {
    if (document.activeElement === null || document.activeElement === document.body)
      heading.current?.focus()
  }, [])

  function createBreakGlass(e: React.FormEvent) {
    e.preventDefault()
    const releaseUpdateBlock = beginUpdateBlock()
    setBgBusy(true)
    setError('')
    setPeopleError(null)
    setBgOutcome(null)
    const request = links.begin(bgInput.current)
    createBreakGlassLogin(org.id, bgEmail.trim())
      .then((made) => {
        setBgOutcome({ made: made.email, shown: request.show(made) })
        setBgEmail('')
        refresh()
      })
      .catch((err: Error) => setBgOutcome({ failed: err }))
      .finally(() => {
        setBgBusy(false)
        releaseUpdateBlock()
      })
  }

  return (
    <div className="min-w-0 space-y-6">
      <AdminPageHeader
        title={org.name}
        headingRef={heading}
        description={
          org.approx_bytes === null
            ? t('created', { when: fmtWhen(org.created_at) })
            : t('createdData', { when: fmtWhen(org.created_at), size: fmtBytes(org.approx_bytes) })
        }
        actions={
          <Button type="button" variant="ghost" onClick={onBack}>
            {t('allOrgs')}
          </Button>
        }
      />
      {error && detail && <ErrorNote message={error} />}
      {links.link && <LinkReveal {...links.link} onClose={links.close} />}
      {!detail ? (
        error ? (
          <div className="space-y-2" role="alert">
            <ErrorNote message={error} />
            <Button type="button" variant="outline" onClick={refresh}>
              {t('retryOrg')}
            </Button>
          </div>
        ) : (
          <Loading />
        )
      ) : (
        <>
          <OrgBilling
            orgId={org.id}
            orgName={detail.org.name}
            seatsVersion={loads}
            onAssigned={onAssigned}
          />
          <OrgPeople
            orgId={org.id}
            orgName={detail.org.name}
            members={detail.members}
            onChanged={refresh}
            beginLink={links.begin}
            error={peopleError}
            setError={setPeopleError}
          />
          <div className="grid grid-cols-1 items-start lg:grid-cols-2 gap-6">
            <Card className="gap-0 p-5 shadow-card">
              <div className="mb-2 text-md font-semibold">{t('teams')}</div>
              {detail.teams.length === 0 ? (
                <AdminEmptyState title={t('noTeams')} description={t('teamsEmpty')} />
              ) : (
                detail.teams.map((w) => (
                  <div key={w.id} className="flex justify-between py-2 text-base">
                    <span>{w.name}</span>
                    <span className="text-text-2">
                      {t('teamTotals', {
                        members: t('memberCount', { count: w.member_count }),
                        projects: t('projectCount', { count: w.project_count }),
                      })}
                    </span>
                  </div>
                ))
              )}
            </Card>
            <Card className="gap-0 p-5 shadow-card">
              <div className="mb-2 text-md font-semibold">{t('emergency')}</div>
              <div className="mb-2 text-sm leading-normal text-text-2">{t('emergencyInfo')}</div>
              <form data-break-glass onSubmit={createBreakGlass} className="flex flex-wrap gap-2">
                <Input
                  ref={bgInput}
                  value={bgEmail}
                  onChange={(e) => setBgEmail(e.target.value)}
                  type="email"
                  placeholder={t('emailAddress')}
                  aria-label={t('emergencyEmail')}
                  className="min-w-0 flex-1 basis-40 bg-surface-2"
                />
                <Button variant="primary" type="submit" disabled={bgBusy || !bgEmail.trim()}>
                  {bgBusy ? t('creating') : t('create')}
                </Button>
              </form>
              {bgOutcome && 'failed' in bgOutcome && (
                <p role="alert" className="mt-2 text-sm text-danger">
                  {bgOutcome.failed.message}
                </p>
              )}
              {bgOutcome && 'made' in bgOutcome && !bgOutcome.shown && (
                <p role="status" className="mt-2 text-sm text-text-2">
                  {t('createdAccount', { email: bgOutcome.made })}
                </p>
              )}
            </Card>
          </div>
        </>
      )}
    </div>
  )
}
